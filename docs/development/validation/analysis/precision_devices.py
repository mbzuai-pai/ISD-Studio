"""CPU against an accelerator, at FP32 and at the head card's BF16, for the 160M-Beta BF16 heads.

Uses the release gate's reference code (upstream backbone, released head, one record per
forward pass) and the gate's prediction fixtures. Run with the provider interpreter:

    python -I precision_devices.py --repo CHECKOUT --data STUDIO_DATA_DIR \
        --accelerator cuda --output precision.json

It computes with the models in this process, so it makes Studio's MKL first-call guard
(``src/isd_studio/providers/mkl_first_call.py``, D13) its first PyTorch calculation, loaded
by path from the checkout as the gate's reference loads it.
"""

import argparse
import importlib.util
import json
from pathlib import Path
from runpy import run_path
from typing import Any

HEADS = {
    "rna_classification": "160M-Beta/function/ncrna_class/seed-44",
    "secondary_structure": "160M-Beta/structure/bprna/seed-44",
    "rna_protein_binding": "160M-Beta/interaction/rbp/PUM2_K562/seed-44",
}
CHECKPOINT = "models/160M-Beta/9fcbc7d73045f4f7045227b245ae198da0da2a30"
HEAD_REVISION = "f3be8025793b921be24a522f036cdd4b0e88faf9"


def load(path: Path, name: str) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def outputs(
    ref: Any,
    torch: Any,
    root: Path,
    workflow: str,
    records: list[dict[str, Any]],
    device: str,
    dtype: str,
) -> tuple[list[Any], float]:
    model, tokenizer = ref.load_backbone(
        "160M-Beta", str(root / CHECKPOINT), dtype, device
    )
    head, config = ref._head(str(root / HEAD_REVISION), HEADS[workflow])
    head = head.to(device)
    result = []
    with torch.inference_mode():
        for record in records:
            encoded = ref.tokens(tokenizer, record["sequence"], device)
            native = ref.states(model, "160M-Beta", encoded, None)
            if config["input"]["state"] == "mean of nucleotide states":
                x = (native.sum(0, keepdim=True) / native.shape[0]).float()
            else:
                x = native.float()
            probs = ref._activation(config, head(x)).float().cpu()
            if workflow == "secondary_structure":
                probs = probs.clone().fill_diagonal_(0.0)
            result.append(probs)
    return result, float(config["output"].get("threshold", 0.5))


def compare(
    torch: Any, a: list[Any], b: list[Any], workflow: str, threshold: float
) -> dict[str, Any]:
    max_abs = max(float((x - y).abs().max()) for x, y in zip(a, b, strict=True))
    row: dict[str, Any] = {"max_abs": max_abs}
    if workflow == "secondary_structure":
        crossings = total = 0
        for x, y in zip(a, b, strict=True):
            upper = torch.triu(torch.ones_like(x, dtype=torch.bool), diagonal=1)
            crossings += int((((x > threshold) != (y > threshold)) & upper).sum())
            total += int(upper.sum())
        row["pair_calls_changed"] = crossings
        row["pair_calls"] = total
    else:
        row["top_label_changes"] = sum(
            int(x.argmax()) != int(y.argmax()) for x, y in zip(a, b, strict=True)
        )
        row["records"] = len(a)
    return row


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--accelerator", default="cuda")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    import torch

    # D13: one small single-threaded MKL call before any model code.
    guard = args.repo / "src/isd_studio/providers/mkl_first_call.py"
    run_path(str(guard))["mkl_first_call"](torch)
    torch.set_grad_enabled(False)
    # FP32 means FP32 (D9): no TF32 in cuDNN or CUDA matrix products. The first CUDA run
    # (9cb6e6c) predates this line and used cuDNN's default TF32.
    torch.backends.cudnn.allow_tf32 = False
    torch.backends.cuda.matmul.allow_tf32 = False
    ref = load(args.repo / "packaging/check_scientific_reference.py", "reference")
    gate = load(args.repo / "packaging/check_scientific_validation.py", "gate")
    root = args.data / "providers/riboloop"
    acc = args.accelerator
    configs = [
        ("cpu", "float32"),
        ("cpu", "bfloat16"),
        (acc, "float32"),
        (acc, "bfloat16"),
    ]
    pairs = [
        ((acc, "float32"), ("cpu", "float32")),
        ((acc, "bfloat16"), ("cpu", "bfloat16")),
        (("cpu", "bfloat16"), ("cpu", "float32")),
        ((acc, "bfloat16"), (acc, "float32")),
    ]
    report: dict[str, Any] = {
        "torch": torch.__version__,
        "cuda": torch.version.cuda,
        "device_name": torch.cuda.get_device_name(0) if acc == "cuda" else acc,
        "bf16_supported": bool(torch.cuda.is_bf16_supported())
        if acc == "cuda"
        else None,
        "heads": {},
    }
    for workflow in HEADS:
        records = gate.prediction_records(workflow)
        runs = {}
        threshold = 0.5
        for device, dtype in configs:
            runs[(device, dtype)], threshold = outputs(
                ref, torch, root, workflow, records, device, dtype
            )
        report["heads"][workflow] = {
            "records": [len(r["sequence"]) for r in records],
            "comparisons": {
                f"{a[0]}/{a[1]} vs {b[0]}/{b[1]}": compare(
                    torch, runs[a], runs[b], workflow, threshold
                )
                for a, b in pairs
            },
        }
        print(
            workflow, json.dumps(report["heads"][workflow]["comparisons"]), flush=True
        )
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
