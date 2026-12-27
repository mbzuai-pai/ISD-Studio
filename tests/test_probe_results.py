"""Training results: baseline warnings, calibration slope and results stored before v1.0 (D6).

These need no PyTorch. Fits with PyTorch are in tests/test_probe_training.py.
"""

import json
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any, cast

import pytest

from isd_studio import bench_api, reports, workspace
from isd_studio.bench import split_records
from isd_studio.core.provider import JsonValue
from isd_studio.jobs import JobContext, Jobs
from isd_studio.probe_worker import (
    SELECTION,
    baseline_warnings,
    calibration_slope,
    metrics,
)
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")


def test_regression_warning_names_partition_and_both_errors() -> None:
    truth: list[str | float] = [0.0, 1.0, 2.0, 3.0]
    head = metrics("regression", truth, [3.0, 2.0, 1.0, 0.0])
    base = metrics("regression", truth, [1.5] * 4)
    good = metrics("regression", truth, [0.1, 0.9, 2.1, 2.9])
    assert baseline_warnings(
        "regression", 1.5, [("validation", 4, good, base), ("test", 4, head, base)]
    ) == [
        (
            "On the 4 test records, the saved head is worse than the baseline, which "
            "predicts the training mean 1.5 for every record: RMSE 2.236 against 1.118."
        )
    ]
    # A head equal to the baseline is not flagged as worse.
    assert baseline_warnings("regression", 1.5, [("test", 4, base, base)]) == []


def test_a_target_without_variance_gets_one_accurate_sentence() -> None:
    truth: list[str | float] = [0.5, 0.5, 0.5]
    base = metrics("regression", truth, [0.5] * 3)
    head = metrics("regression", truth, [0.49, 0.5, 0.52])
    assert baseline_warnings(
        "regression", 0.5, [("validation", 3, head, base), ("test", 3, head, base)]
    ) == [
        (
            "On the 3 validation and 3 test records the target has no variance and "
            "equals the training mean, which the baseline predicts, so comparing the "
            "saved head with the baseline is not meaningful there."
        )
    ]


def test_classification_warning_uses_accuracy_against_the_majority_label() -> None:
    truth: list[str | float] = ["A", "A", "B"]
    head = metrics("classification", truth, ["B", "B", "B"])
    base = metrics("classification", truth, ["A", "A", "A"])
    assert baseline_warnings(
        "classification", "A", [("validation", 1, head, base)]
    ) == [
        (
            "On the 1 validation record, the saved head is less accurate than the baseline, "
            "which predicts the training majority label “A” for every record: "
            "accuracy 0.3333 against 0.6667."
        )
    ]
    assert baseline_warnings("classification", "A", [("test", 3, base, base)]) == []


def test_calibration_slope_is_the_slope_of_targets_on_predictions() -> None:
    truth = [0.0, 1.0, 2.0, 3.0]
    assert calibration_slope(truth, [0.0, 1.0, 2.0, 3.0]) == pytest.approx(1.0)
    # Predictions twice as spread out as the targets: slope 0.5.
    assert calibration_slope(truth, [0.0, 2.0, 4.0, 6.0]) == pytest.approx(0.5)
    assert calibration_slope(truth, [1.5] * 4) is None
    assert calibration_slope([1.0], [1.0]) is None
    assert SELECTION == {
        "classification": "accuracy",
        "regression": "negative_validation_mse",
    }


@pytest.fixture
def project(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[int]:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    created = workspace.create_project("Selection rules", actor=LOCAL)["id"]
    assert isinstance(created, int)
    yield created


def _dataset(project: int) -> int:
    rows = "".join(
        f"r{i},{'ACGU'[i % 4] * 4},{i / 10},{p}\n"
        for i, p in enumerate(["train"] * 4 + ["validation"] * 2 + ["test"] * 2)
    )
    data = workspace.import_dataset(
        project,
        filename="gc.csv",
        text="id,sequence,target,split\n" + rows,
        actor=LOCAL,
    )["id"]
    assert isinstance(data, int)
    return data


def test_training_job_returns_and_saves_the_warnings(
    project: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    dataset = _dataset(project)
    warning = "On the 2 test records, the saved head is worse than the baseline."

    def embed(
        model: str, rows: list[dict[str, Any]], depth: int | None, ctx: JobContext
    ) -> tuple[list[list[float]], dict[str, Any]]:
        meta = {
            "model": model,
            "model_id": "example/model",
            "model_revision": "m1",
            "runtime_revision": "v1",
            "depth": 12,
            "fixed_depth": None,
            "device": "cpu",
        }
        return [[float(i)] for i in range(len(rows))], meta

    def worker(op: str, payload: dict[str, Any], ctx: JobContext) -> Any:
        assert op == "train"
        test = [i for i, p in zip(payload["ids"], payload["partitions"]) if p == "test"]
        return {
            "head": {"classes": [], "weights": {}},
            "best_epoch": 3,
            "selection_metric": "negative_validation_mse",
            "history": [],
            "metrics": {"rmse": 0.5},
            "validation_metrics": {"rmse": 0.4},
            "calibration_slope": 0.8,
            "baseline": {"predictor": "training mean target", "value": 0.15},
            "warnings": [warning],
            "predictions": [{"id": i, "target": 0.0, "prediction": 0.0} for i in test],
        }

    monkeypatch.setattr(bench_api, "_embed", embed)
    monkeypatch.setattr(bench_api, "_run_worker", worker)
    result = cast(
        dict[str, Any],
        bench_api.train_job(
            {
                "dataset_id": dataset,
                "task": "regression",
                "split": {"strategy": "predefined"},
            },
            JobContext("cpu", project, lambda *_: None),
        ),
    )
    assert result["warnings"] == [warning]
    assert result["selection_metric"] == "negative_validation_mse"
    head = json.loads(Path(result["artifact_path"]).read_text())
    assert head["training"]["warnings"] == [warning]
    assert head["training"]["selection_metric"] == "negative_validation_mse"


def _run(queue: Jobs, project: int, op: str, **args: Any) -> dict[str, Any]:
    job = queue.submit(op, args, "cpu", project)
    key = job["id"]
    assert isinstance(key, int)
    for _ in range(200):
        job = queue.get(key)
        if job["status"] not in {"queued", "running"}:
            return job
        time.sleep(0.02)
    raise AssertionError("Job did not finish")


def test_results_stored_before_v1_still_open_and_say_spearman(
    tmp_path: Path, project: int
) -> None:
    """A regression result saved by the old rule: no warnings field, Spearman selection."""
    dataset = _dataset(project)

    def old_result(params: dict[str, JsonValue], ctx: JobContext) -> JsonValue:
        split = split_records(
            workspace.records(project, dataset), strategy="predefined"
        )
        offset = float(str(params.get("offset", 0.0)))
        return cast(
            JsonValue,
            {
                "dataset": workspace.dataset_source(project, dataset),
                "task": "regression",
                "model": "10M-Alpha",
                "model_id": "example/model",
                "model_revision": "m1",
                "runtime_revision": "v1",
                "architecture": "linear",
                "depth": 12,
                "fixed_depth": None,
                "device": "cpu",
                "artifact_id": 1,
                "best_epoch": 1,
                "selection_metric": "spearman",
                "metrics": {"mae": 0.1, "rmse": 0.1, "r2": 0.5, "spearman": 1.0},
                "baseline": {"predictor": "training mean target", "value": 0.15},
                "predictions": [
                    {"id": "r6", "target": 0.6, "prediction": 0.6 + offset},
                    {"id": "r7", "target": 0.7, "prediction": 0.5 + offset},
                ],
                "split": split,
            },
        )

    queue = Jobs(
        tmp_path / "jobs.sqlite3",
        {"models.train_probe": old_result, "bench.compare": reports.compare_job},
    )
    try:
        a = _run(queue, project, "models.train_probe")
        b = _run(queue, project, "models.train_probe", offset=0.1)
        assert a["status"] == "succeeded"
        stored = cast(dict[str, Any], queue.get(cast(int, a["id"]))["result"])
        assert stored["selection_metric"] == "spearman"
        assert "warnings" not in stored
        compared = _run(queue, project, "bench.compare", job_ids=[a["id"], b["id"]])
        assert compared["status"] == "succeeded", compared["error"]
        report = cast(dict[str, Any], compared["result"])
        saved = json.loads(Path(report["paths"]["metrics"]).read_text())
        assert [c["selection_metric"] for c in saved["candidates"]] == [
            "spearman",
            "spearman",
        ]
    finally:
        queue.close()
