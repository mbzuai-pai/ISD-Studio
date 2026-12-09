"""Five named prediction tasks with published head and input contracts."""

import json
from pathlib import Path
from typing import Any

from isd_studio.core.provider import JsonValue
from isd_studio.messages import setup_message
from isd_studio.providers import models, resources
from isd_studio.providers import riboloop as rl

# workflow: task folder, released seeds, preferred seed, minimum and maximum input length.
WORKFLOWS: dict[str, tuple[str | None, tuple[int, ...], int | None, int, int]] = {
    "rna_classification": ("function/ncrna_class", (42, 43, 44, 45, 46), 44, 1, 1022),
    "secondary_structure": ("structure/bprna", (42, 43, 44, 45, 46), 44, 1, 499),
    "mutation_effect": (None, (), None, 1, 1022),
    "rna_protein_binding": (
        "interaction/rbp/PUM2_K562",
        (42, 43, 44, 45, 46),
        44,
        100,
        100,
    ),
    "molecular_interface": ("interaction/interface", (0, 1, 2, 3, 4), 0, 1, 1022),
}


# Backbone precisions a head card may declare in ``input.precision``.
PRECISIONS = ("float32", "bfloat16", "float16")
# Precisions a prediction request may ask for.
REQUESTABLE = ("float32", "bfloat16")
# Values of a prediction result's ``precision_source``: Studio's default, the request's
# own precision, or float32 because the device cannot run the default.
SOURCES = ("default", "requested", "fallback")
# D8: the backbone precision used when a request names none. True: the precision the
# head card declares (float32 when it declares none). False: float32 unless requested.
# These two switches are the only place that decides the default.
# On an accelerator (MPS, CUDA), follow the card: BF16 is as fast as FP32 or faster.
FOLLOW_HEAD_CARD = True
# On CPU, run FP32 (maintainer's decision, 2026-12-09). BF16 results differ between CPU
# and GPU about as much as BF16 differs from FP32, and its speed on a CPU depends on the
# processor: the backbone ran 9 to 13 times slower at BF16 than at FP32 on an Apple M4
# Max, but 2.0 to 2.7 times faster on an Intel Xeon w7-2495X (4 x 1,022 nt).
FOLLOW_HEAD_CARD_ON_CPU = False


def declared_precision(root: Path, head_path: str | None) -> str | None:
    """The backbone precision a released head card declares for its input states, if any.

    Heads were trained and evaluated on hidden states at this precision. Mutation
    scoring has no head card.
    """
    if head_path is None:
        return None
    card = json.loads(
        (root / rl.HEAD_REVISION / head_path / "config.json").read_text(
            encoding="utf-8"
        )
    )
    declared = (card.get("input") or {}).get("precision")
    if declared is not None and declared not in PRECISIONS:
        raise ValueError(
            f"The head card of {head_path} declares an unrecognized input precision: {declared}"
        )
    return None if declared is None else str(declared)


def default_precision(declared: str | None, device: str) -> str:
    """The backbone precision on this device for a request that names none."""
    follow = FOLLOW_HEAD_CARD_ON_CPU if device == "cpu" else FOLLOW_HEAD_CARD
    return (declared or "float32") if follow else "float32"


def resolve_precision(
    head_path: str | None, declared: str | None, requested: str | None, device: str
) -> tuple[str, str]:
    """The precision to run and whether it was the default or requested.

    A head can run at float32 or at the precision its card declares; mutation scoring,
    which has no head card, at float32. Other combinations were never validated
    against the released heads and are refused.
    """
    if requested is None:
        return default_precision(declared, device), "default"
    if requested not in REQUESTABLE:
        raise ValueError(f"Choose precision {' or '.join(REQUESTABLE)}.")
    if requested not in {"float32", declared or "float32"}:
        if head_path is None:
            raise ValueError(
                "Mutation scoring has no head card and runs the backbone at float32 only."
            )
        raise ValueError(
            "A head can run at float32 or at the precision its card declares; the "
            f"head card of {head_path} declares "
            f"{declared if declared else 'no precision'}, so request float32."
        )
    return requested, "requested"


def precision_warnings(
    head_path: str | None,
    declared: str | None,
    used: str,
    source: str,
    device: str,
    reason: str | None = None,
) -> list[str]:
    """One sentence when the backbone ran at another precision than the card declares."""
    if declared is None or used == declared:
        return []
    if source == "fallback":
        return [
            (
                f"The head card of {head_path} declares {declared} input states, but the "
                f"{device} device cannot run the backbone at {declared} ({reason}), so "
                f"this prediction ran it at {used} and its outputs can differ from those "
                "at the card's precision by up to about 0.02."
            )
        ]
    why = (
        "as requested"
        if source == "requested"
        else f"Studio's default on {device.upper()}"
    )
    message = (
        f"The head card of {head_path} declares {declared} input states, but this "
        f"prediction ran the backbone at {used} ({why}), so its outputs can differ "
        "from those at the card's precision by up to about 0.02; request precision "
        f'"{declared}" to use the card\'s precision.'
    )
    return [message]


def workflow_info(
    root: Path, model: str, workflow: str, seed: int | None = None
) -> dict[str, Any]:
    resources.model_id(model)
    if workflow not in WORKFLOWS:
        raise ValueError("Unknown prediction workflow.")
    task, seeds, preferred, minimum, maximum = WORKFLOWS[workflow]
    seed = preferred if seed is None or not task else seed
    revision = resources.active_revision(root, model)
    model_ready = rl.runtime_ready(root) and resources.has_files(
        resources.checkpoint_path(root, model, revision), rl.MODEL_FILES
    )
    info: dict[str, Any] = {
        "id": workflow,
        "task": task,
        "model": model,
        "seed": seed,
        "available_seeds": list(seeds),
        "min_length": minimum,
        "max_length": maximum,
        "depth": 12 if model.endswith("Alpha") else None,
        "fixed_depth": None if model.endswith("Alpha") else 5,
    }
    if task is not None and seed not in seeds:
        return {
            **info,
            "head_path": None,
            "ready": False,
            "declared_precision": None,
            "setup_command": None,
            "reason": f"This head supports training seeds {list(seeds)}.",
        }
    path = None if task is None else model + "/" + task
    if path is not None and seed != seeds[0]:
        path += f"/seed-{seed}"
    head_ready = path is None or resources.has_files(
        root / rl.HEAD_REVISION, resources.head_files(path, model)
    )
    if not model_ready:
        command = rl.setup_command("--model-resources", "download", model, revision)
    elif path and not head_ready:
        command = rl.setup_command("--model-resources", "head", path)
    else:
        command = None
    return {
        **info,
        "head_path": path,
        "ready": model_ready and head_ready,
        # The card's input.precision; None if it declares none or is not downloaded.
        "declared_precision": resources.card_precision(root, path) if path else None,
        "setup_command": command,
    }


def checked_variants(sequence: str, variants: Any) -> list[dict[str, Any]]:
    if not isinstance(variants, list) or not variants:
        raise ValueError("Supply at least one explicit substitution per record.")
    mapped = []
    for v in variants:
        if not isinstance(v, dict):
            raise TypeError(
                "Each substitution needs a position, reference and alternate base."
            )
        pos, ref, alt = v.get("position"), v.get("ref"), v.get("alt")
        if type(pos) is not int or not 1 <= pos <= len(sequence):
            raise ValueError(
                "Substitution positions are 1-based and must fall within the RNA."
            )
        if not isinstance(ref, str) or not isinstance(alt, str):
            raise TypeError("Supply reference and alternate RNA bases.")
        ref, alt = ref.upper(), alt.upper()
        if sequence[pos - 1] != ref or alt not in ("A", "C", "G", "U") or alt == ref:
            raise ValueError(
                "Reference must match the input; alternate must be a different A/C/G/U base."
            )
        mapped.append({"position": pos, "ref": ref, "alt": alt})
    return mapped


def length_range(minimum: int, maximum: int) -> str:
    """'exactly 100' or '1–1,022', for messages about accepted input lengths."""
    if minimum == maximum:
        return f"exactly {minimum:,}"
    return f"{minimum:,}–{maximum:,}"


def checked_request(
    workflow: str,
    model: str,
    records: list[dict[str, Any]],
    *,
    seed: int | None = None,
    depth: int | None = None,
    precision: str | None = None,
) -> tuple[dict[str, Any], int | None, list[dict[str, Any]]]:
    """Check a prediction request without running a model: the workflow's settings,
    then each record's ID, sequence, length and substitutions."""
    root = rl.data_root()
    if workflow == "mutation_effect" and seed is not None:
        raise ValueError("Masked mutation scoring has no trained head or seed.")
    if workflow == "mutation_effect":
        # No head card: only float32 can be requested (the device does not matter
        # when a precision is named, and none is refused when it is not).
        resolve_precision(None, None, precision, "cpu")
    info = workflow_info(root, model, workflow, seed)
    if "reason" in info:
        raise ValueError(info["reason"])
    selected = models.model_depth(
        model, depth, pretrained_head=info["head_path"] is not None
    )
    accepted = length_range(info["min_length"], info["max_length"])

    def check(record: dict[str, Any]) -> None:
        n = len(record["sequence"])
        if not info["min_length"] <= n <= info["max_length"]:
            raise ValueError(
                f"It has {n:,} nucleotides; {workflow} accepts {accepted} "
                "nucleotides per record."
            )
        if workflow == "mutation_effect":
            record["variants"] = checked_variants(
                record["sequence"], record.get("variants")
            )
        elif record.get("variants"):
            raise ValueError("Substitutions apply only to mutation_effect.")

    return info, selected, models.mapped_records(records, check)


def missing_resources(root: Path, model: str, info: dict[str, Any]) -> str:
    """What a workflow is missing, with the desktop app's and the terminal's way to
    set it up (the same message through every interface)."""
    missing, controls, commands = [], [], []
    revision = resources.active_revision(root, model)
    if not resources.has_files(
        resources.checkpoint_path(root, model, revision), rl.MODEL_FILES
    ):
        missing.append(f"the {model} checkpoint")
    elif not rl.runtime_ready(root):
        missing.append("the RiboLoop environment")
    if missing:  # the download also installs the RiboLoop environment
        controls.append(f"Download {model}")
        commands.append(
            rl.setup_command("--model-resources", "download", model, revision)
        )
    path = info["head_path"]
    if path and not resources.has_files(
        root / rl.HEAD_REVISION, resources.head_files(path, model)
    ):
        missing.append(f"its prediction head {path}")
        controls.append("Set up this head")
        commands.append(rl.setup_command("--model-resources", "head", path))
    where = "the command" if len(commands) == 1 else "the commands"
    return setup_message(
        f"{info['id']} needs files that are not set up: {' and '.join(missing)}.",
        f"{where} under {' and '.join(controls)} on the Predict page",
        commands,
    )


def predict_batch(
    workflow: str,
    model: str,
    records: list[dict[str, Any]],
    *,
    seed: int | None = None,
    depth: int | None = None,
    device: str = "cpu",
    precision: str | None = None,
    context: models.ExecutionContext | None = None,
) -> dict[str, Any]:
    root = rl.data_root()
    info, selected, checked = checked_request(
        workflow, model, records, seed=seed, depth=depth, precision=precision
    )
    if not info["ready"]:
        raise FileNotFoundError(missing_resources(root, model, info))
    declared = declared_precision(root, info["head_path"])
    used, source = resolve_precision(info["head_path"], declared, precision, device)
    options = {
        "workflow": workflow,
        "task": info["task"],
        "seed": info["seed"],
        "precision": used,
    }
    if source == "default" and used != "float32":
        # A default Studio chose falls back to float32 on a device that cannot run
        # it; a precision the request named is refused there instead.
        options["fallback_precision"] = "float32"
    result = models.run_model(
        "predict", model, checked, device, selected, options, context
    )
    ran = result.pop("worker", {})
    reason = ran.get("fallback_reason")
    if reason is not None:
        used, source = str(ran["precision"]), "fallback"
    return {
        **result,
        "workflow": workflow,
        "head": info["head_path"],
        "head_repository": rl.HEADS if info["head_path"] else None,
        "head_revision": rl.HEAD_REVISION if info["head_path"] else None,
        "seed": info["seed"],
        "precision": used,
        "precision_source": source,
        "declared_precision": declared,
        "warnings": precision_warnings(
            info["head_path"], declared, used, source, device, reason
        ),
    }


def predict_job(
    params: dict[str, JsonValue], context: models.ExecutionContext
) -> JsonValue:
    from isd_studio.providers.models_api import PredictionRequest

    req = PredictionRequest.model_validate(params)
    context.progress(0.05, "Loading local prediction resources")
    result = predict_batch(
        req.workflow,
        req.model,
        [r.model_dump() for r in req.records],
        seed=req.seed,
        depth=req.depth,
        device=context.device,
        precision=req.precision,
        context=context,
    )
    context.progress(1.0, "Predictions ready")
    return result
