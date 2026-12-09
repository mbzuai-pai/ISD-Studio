"""Held-out splits, metrics and disposable training processes for frozen probes."""

import json
import math
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal, cast

from fastapi import APIRouter
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from isd_studio import reports, similarity, workspace
from isd_studio.bench import Split, Strategy, split_records
from isd_studio.core.provider import JsonValue
from isd_studio.external import external_env
from isd_studio.jobs import JobContext, JobHandler
from isd_studio.paths import data_directory
from isd_studio.probe_worker import metrics
from isd_studio.providers import models, riboloop
from isd_studio.workspace_api import request_errors

router = APIRouter(prefix="/bench")
Task = Literal["classification", "regression"]


class SplitOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    strategy: Strategy = "random"
    seed: int = 42
    train_fraction: float = 0.7
    validation_fraction: float = 0.15
    similarity_threshold: float = Field(
        default=0.8,
        description="Similarity split: link records whose aligned identity over the "
        "shorter sequence is at least this value.",
    )
    kmer_size: int | None = Field(
        default=None,
        ge=1,
        description="Ignored. Accepted for requests written for Studio 0.5, whose "
        "similarity split compared k-mer sets; a similarity split that receives it "
        "says so in its warnings.",
        json_schema_extra={"deprecated": True},
    )
    similarity_work_limit: int | None = Field(
        default=None,
        ge=1,
        description="Similarity split in a training job: the most alignment work to "
        "accept, in dynamic-programming cells (default 300000000000, about a minute "
        "on one fast core). A split whose work is larger is refused before it "
        "starts. Raising it accepts a proportionally longer job, which reports its "
        "progress and can be cancelled. The split preview always uses the default.",
    )


class SplitRequest(SplitOptions):
    project_id: int
    dataset_id: int


class EvaluationRequest(BaseModel):
    task: Task
    targets: list[str | float]
    predictions: list[str | float]


class TrainRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dataset_id: int
    model: str = "10M-Alpha"
    depth: int | None = None
    task: Task
    architecture: Literal["linear", "mlp"] = "linear"
    split: SplitOptions = Field(default_factory=SplitOptions)
    epochs: int = Field(default=50, ge=1)
    learning_rate: float = Field(default=0.01, gt=0, allow_inf_nan=False)
    hidden_size: int = Field(default=32, ge=1)
    name: str = "Custom probe"


class SequenceInput(BaseModel):
    id: str = Field(min_length=1)
    sequence: str = Field(min_length=1)


class ApplyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_id: int
    records: list[SequenceInput] = Field(min_length=1)


@router.post("/splits", response_model=None)
def preview_split(body: SplitRequest) -> Split:
    """Preview a split; a similarity preview always keeps the default work limit.

    The preview runs on a server thread that cannot be cancelled, so a larger
    similarity split runs only inside a training job, which can.
    """
    with request_errors():
        rows = workspace.records(body.project_id, body.dataset_id)
        options = body.model_dump(
            exclude={"project_id", "dataset_id", "similarity_work_limit"}
        )
        try:
            split = split_records(rows, **options)
        except similarity.WorkLimitExceeded as exc:
            raise ValueError(
                similarity.refusal(exc.distinct, exc.work, exc.limit, preview=True)
            ) from exc
        if body.strategy == "similarity" and body.similarity_work_limit is not None:
            split.setdefault("warnings", []).append(
                "similarity_work_limit applies to training jobs only; the preview "
                "used the default limit."
            )
        return split


@router.post("/metrics")
def score(body: EvaluationRequest) -> dict[str, float | None]:
    with request_errors():
        return metrics(body.task, body.targets, body.predictions)


def _load_probe(project_id: int, artifact_id: int) -> dict[str, Any]:
    item = workspace.artifact(project_id, artifact_id)
    if item["kind"] != "probe":
        raise ValueError("Choose a trained probe artifact in this project")
    path = Path(str(item["path"]))
    if not path.is_file():
        raise workspace.NotFound(f"Saved probe file does not exist: {path}")
    with path.open(encoding="utf-8") as stream:
        head: dict[str, Any] = json.load(stream)
    return head


@router.get("/projects/{project_id}/probes/{artifact_id}")
def export_probe(project_id: int, artifact_id: int) -> dict[str, Any]:
    with request_errors():
        return _load_probe(project_id, artifact_id)


def _project(context: JobContext) -> int:
    if context.project_id is None:
        raise ValueError("Select a project for a saved probe")
    return context.project_id


def _split_progress(context: JobContext) -> Callable[[float], None]:
    """Stop a long similarity split on cancellation; report progress twice a second."""
    reported = -math.inf

    def checkpoint(fraction: float) -> None:
        nonlocal reported
        context.checkpoint()
        if time.monotonic() - reported >= 0.5:
            reported = time.monotonic()
            context.progress(0.05 * fraction, "Grouping records by aligned identity")

    return checkpoint


def _embed(
    model: str, rows: list[dict[str, Any]], depth: int | None, context: JobContext
) -> tuple[list[list[float]], dict[str, Any]]:
    # The native worker loads its backbone once and batches the supplied sequences.
    data = models.embed_batch(
        model,
        rows,
        depth=depth,
        device=context.device,
        level="sequence",
        context=context,
    )
    features = data.pop("records")
    if [r["id"] for r in features] != [r["id"] for r in rows]:
        raise ValueError("Embedding IDs do not match the requested records")
    return [r["sequence_embedding"] for r in features], data


def _run_worker(op: str, payload: dict[str, Any], context: JobContext) -> Any:
    argv = [
        str(riboloop.python_path(riboloop.data_root())),
        "-I",
        str(Path(__file__).with_name("probe_worker.py")),
        op,
    ]
    return json.loads(
        context.run_process(
            argv,
            input_text=json.dumps(payload, allow_nan=False),
            env=external_env(),
        )
    )


def train_job(params: dict[str, JsonValue], context: JobContext) -> JsonValue:
    req = TrainRequest.model_validate(params)
    project_id = _project(context)
    rows = workspace.records(project_id, req.dataset_id)
    split = split_records(
        rows, **req.split.model_dump(), checkpoint=_split_progress(context)
    )
    for r in rows:
        if r["target"] is None:
            raise ValueError(f"Missing target in record {r['id']!r}")
        if req.task == "regression":
            try:
                value = float(r["target"])
            except ValueError as exc:
                raise ValueError(
                    f"Record {r['id']!r} needs a numeric regression target"
                ) from exc
            if not math.isfinite(value):
                raise ValueError(f"Record {r['id']!r} needs a finite regression target")
    dataset = workspace.dataset_source(project_id, req.dataset_id)
    context.progress(0.05, "Computing fixed sequence embeddings")
    vectors, meta = _embed(
        req.model,
        [{"id": r["id"], "sequence": r["sequence"]} for r in rows],
        req.depth,
        context,
    )
    context.progress(0.65, "Fitting probe using the training partition")
    result = _run_worker(
        "train",
        {
            "vectors": vectors,
            "ids": [r["id"] for r in rows],
            "targets": [r["target"] for r in rows],
            "partitions": [split["assignments"][r["id"]] for r in rows],
            "seed": split["seed"],
            "device": context.device,
            **req.model_dump(
                include={
                    "task",
                    "architecture",
                    "epochs",
                    "hidden_size",
                    "learning_rate",
                }
            ),
        },
        context,
    )
    head = result.pop("head")
    head.update(
        model=req.model,
        model_id=meta["model_id"],
        model_revision=meta["model_revision"],
        runtime_revision=meta["runtime_revision"],
        depth=meta["depth"],
        fixed_depth=meta["fixed_depth"],
        dataset_fingerprint=split["dataset_fingerprint"],
        seed=split["seed"],
        training={
            "dataset": dataset,
            "split": split,
            "epochs": req.epochs,
            "learning_rate": req.learning_rate,
            "best_epoch": result["best_epoch"],
            "selection_metric": result["selection_metric"],
            "warnings": result["warnings"],
        },
    )
    context.progress(0.95, "Saving the selected head and configuration")
    folder = data_directory() / "artifacts" / str(project_id)
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        mode="w",
        dir=folder,
        prefix="probe-",
        suffix=".json",
        encoding="utf-8",
        delete=False,
    ) as file:
        path = Path(file.name)
        try:
            json.dump(head, file, allow_nan=False, separators=(",", ":"))
        except BaseException:
            file.close()
            path.unlink(missing_ok=True)
            raise
    try:
        context.checkpoint()
        experiment, ids = workspace.save_experiment(
            project_id, req.dataset_id, req.name, [(req.name, "probe", path)]
        )
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return cast(
        JsonValue,
        {
            **result,
            **meta,
            "project_id": project_id,
            "dataset": dataset,
            "experiment_id": experiment,
            "artifact_id": ids[0],
            "artifact_path": str(path),
            "task": req.task,
            "architecture": req.architecture,
            "classes": head["classes"],
            "split": split,
            "epochs": req.epochs,
            "learning_rate": req.learning_rate,
            "hidden_size": req.hidden_size,
        },
    )


def apply_job(params: dict[str, JsonValue], context: JobContext) -> JsonValue:
    req = ApplyRequest.model_validate(params)
    head = _load_probe(_project(context), req.artifact_id)
    rows = [r.model_dump() for r in req.records]
    context.progress(0.05, "Computing fixed sequence embeddings")
    vectors, meta = _embed(head["model"], rows, head["depth"], context)
    if any(
        meta[key] != head[key]
        for key in ("model_revision", "runtime_revision", "depth", "fixed_depth")
    ):
        raise ValueError(
            "The available backbone or runtime revision differs from the one used to train this head"
        )
    context.progress(0.8, "Applying the saved head")
    values = _run_worker(
        "apply", {"head": head, "vectors": vectors, "device": context.device}, context
    )
    return cast(
        JsonValue,
        {
            **meta,
            "artifact_id": req.artifact_id,
            "task": head["task"],
            "predictions": [
                {"id": row["id"], "prediction": v}
                for row, v in zip(rows, values, strict=True)
            ],
        },
    )


@router.get("/projects/{project_id}/reports/{artifact_id}", response_class=FileResponse)
def download_report(project_id: int, artifact_id: int) -> FileResponse:
    with request_errors():
        artifact = workspace.artifact(project_id, artifact_id)
        path = Path(str(artifact["path"]))
        media_type = next(
            (
                media
                for _, media, kind in reports.FILES.values()
                if kind == artifact["kind"]
            ),
            None,
        )
        if media_type is None or not path.is_file():
            raise workspace.NotFound("Report artifact unavailable in this project")
        return FileResponse(path, filename=path.name, media_type=media_type)


JOB_HANDLERS: dict[str, JobHandler] = {
    "bench.compare": reports.compare_job,
    "models.train_probe": train_job,
    "models.apply_probe": apply_job,
}
