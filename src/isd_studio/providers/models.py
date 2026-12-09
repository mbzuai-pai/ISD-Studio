"""Run released model operations in RiboLoop's separately installed environment."""

import json
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol

from isd_studio.core.provider import JsonValue
from isd_studio.external import external_dll_search, external_env
from isd_studio.messages import RecordProblems, setup_message
from isd_studio.providers import resources, torch_build
from isd_studio.providers import riboloop as rl

resource_cli = resources.resource_cli


class ExecutionContext(Protocol):
    @property
    def device(self) -> str: ...

    def progress(self, fraction: float, message: str = "") -> None: ...

    def run_process(
        self,
        argv: list[str],
        *,
        input_text: str = "",
        env: dict[str, str] | None = None,
        timeout: float | None = None,
    ) -> str: ...


def model_depth(
    model: str, depth: int | None, *, pretrained_head: bool = False
) -> int | None:
    resources.model_id(model)
    maximum = resources.MODELS[model][2]
    if maximum is None:
        if depth not in (None, 5):
            raise ValueError("Beta checkpoints have fixed depth T=5.")
        return None
    result = 12 if depth is None else depth
    if type(result) is not int or not 4 <= result <= maximum:
        raise ValueError(f"{model} supports Alpha depths 4–{maximum}.")
    if pretrained_head and result != 12:
        raise ValueError("Released Alpha heads require depth K=12.")
    return result


def mapped_records(
    records: list[dict[str, Any]],
    check: Callable[[dict[str, Any]], None] | None = None,
) -> list[dict[str, Any]]:
    """Normalize every record's sequence, then run `check` on it, if given.

    Every record is checked; the problems of the whole batch are reported together,
    each named by its position (from 1) and its shortened ID, never its sequence."""
    if not records:
        raise ValueError("Supply at least one RNA sequence.")
    problems = RecordProblems(len(records))
    result = []
    seen: dict[str, int] = {}
    for position, record in enumerate(records, 1):
        identifier = record.get("id")
        try:
            if not isinstance(identifier, str) or not identifier.strip():
                raise ValueError("Each record needs a unique, nonempty ID.")
            if identifier in seen:
                raise ValueError(
                    f"Its ID is also used by record {seen[identifier]:,}. Each record "
                    "needs a unique, nonempty ID."
                )
            seen[identifier] = position
            sequence = rl.normalize_sequence(record.get("sequence"))
            mapped = {**record, "id": identifier, "sequence": sequence}
            if check is not None:
                check(mapped)
        except (TypeError, ValueError) as exc:
            problems.add(position, identifier, str(exc))
            continue
        result.append(mapped)
    problems.raise_if_any()
    return result


def run_model(
    operation: str,
    model: str,
    records: list[dict[str, Any]],
    device: str,
    depth: int | None,
    options: dict[str, Any],
    context: ExecutionContext | None,
) -> dict[str, Any]:
    root = rl.data_root()
    rev = resources.active_revision(root, model)
    checkpoint = resources.checkpoint_path(root, model, rev)
    if not rl.runtime_ready(root) or not resources.has_files(
        checkpoint, rl.MODEL_FILES
    ):
        raise FileNotFoundError(
            setup_message(
                f"{model} ({rev[:8]}) is not set up.",
                f"the command under Download {model} on the Predict page",
                [rl.setup_command("--model-resources", "download", model, rev)],
            )
        )
    if device not in {"cpu", "mps", "cuda"}:
        raise ValueError("Select cpu, mps or cuda for local inference.")
    argv = [
        str(rl.python_path(root)),
        "-I",
        str(Path(__file__).with_name("models_worker.py")),
        operation,
        model,
        str(checkpoint),
        str(root / rl.HEAD_REVISION),
    ]
    env = external_env()
    env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    payload = json.dumps(
        {"records": records, "depth": depth, "device": device, **options}
    )
    if context is not None:
        stdout = context.run_process(argv, input_text=payload, env=env)
    else:
        with external_dll_search():
            process = subprocess.Popen(
                argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                env=env,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        stdout, error = process.communicate(payload)
        if process.returncode:
            raise RuntimeError(
                f"RiboLoop failed: {error.splitlines()[-1] if error else process.returncode}"
            )
    output = json.loads(stdout)
    # A worker may return {"records": [...], ...} with facts about the run itself.
    worker = (
        {k: v for k, v in output.items() if k != "records"}
        if isinstance(output, dict)
        else {}
    )
    return {
        "model": model,
        "model_id": resources.model_id(model),
        "model_revision": rev,
        "runtime_revision": rl.RUNTIME_REVISION,
        "device": device,
        # The device and PyTorch build that computed this result.
        "device_name": "CPU" if device == "cpu" else rl.device_options().get(device),
        "torch": torch_build.installed_version(root / rl.RUNTIME_REVISION),
        "depth": depth,
        "fixed_depth": None if model.endswith("Alpha") else 5,
        "records": output["records"] if isinstance(output, dict) else output,
        **({"worker": worker} if worker else {}),
    }


def embed_batch(
    model: str,
    records: list[dict[str, Any]],
    *,
    device: str = "cpu",
    depth: int | None = None,
    level: str = "both",
    context: ExecutionContext | None = None,
) -> dict[str, Any]:
    if level not in {"sequence", "nucleotide", "both"}:
        raise ValueError("Embedding level must be sequence, nucleotide or both.")
    checked = mapped_records(records)
    selected = model_depth(model, depth)
    return {
        **run_model(
            "embed", model, checked, device, selected, {"level": level}, context
        ),
        "level": level,
        "width": resources.MODELS[model][1],
    }


def embed_job(params: dict[str, JsonValue], context: ExecutionContext) -> JsonValue:
    from isd_studio.providers.models_api import EmbeddingRequest

    req = EmbeddingRequest.model_validate(params)
    context.progress(0.05, "Loading local checkpoint")
    result = embed_batch(
        req.model,
        [r.model_dump() for r in req.records],
        device=context.device,
        depth=req.depth,
        level=req.level,
        context=context,
    )
    context.progress(1.0, "Embeddings ready")
    return result
