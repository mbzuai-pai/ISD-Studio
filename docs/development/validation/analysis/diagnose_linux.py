"""Two diagnostics for the CUDA release-gate failures, through Studio's own prediction worker.

Run with Studio's interpreter from the checkout; the worker runs in the provider interpreter,
started as Studio starts it (``-I models_worker.py predict MODEL CHECKPOINT HEADS``):

    ISD_STUDIO_DATA_DIR=... python diagnose_linux.py --repo CHECKOUT --output diagnose.json

1. FP32 pair-ResNet (secondary_structure) and BiGRU (molecular_interface) heads: CUDA
   against CPU, as Studio's worker runs them (no environment override) and with
   NVIDIA_TF32_OVERRIDE=0. At 9cb6e6c the worker left cuDNN's default TF32 on; from #63's
   D9 fix it switches TF32 off itself.
2. 160M-Beta rna_protein_binding, the gate's five 100-nt records: all five in one request
   (at BF16 Studio runs equal-length records four to a forward pass) against one record per
   request; BF16 and FP32, CPU and CUDA.

It computes nothing with a model itself: every forward pass runs in Studio's prediction
worker, which makes the MKL first-call guard (D13) its first PyTorch calculation.
"""

import argparse
import importlib.util
import json
import os
import subprocess
import time
from pathlib import Path
from typing import Any

import isd_studio.providers.models as studio_models
from isd_studio.providers import predictions, resources
from isd_studio.providers import riboloop as rl


def load(path: Path, name: str) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def worker(
    root: Path,
    model: str,
    workflow: str,
    records: list[dict[str, Any]],
    device: str,
    precision: str,
    extra_env: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    task, _seeds, seed, _low, _high = predictions.WORKFLOWS[workflow]
    argv = [
        str(rl.python_path(root)),
        "-I",
        str(Path(studio_models.__file__).with_name("models_worker.py")),
        "predict",
        model,
        str(resources.checkpoint_path(root, model, resources.MODELS[model][0])),
        str(root / rl.HEAD_REVISION),
    ]
    request = {
        "records": records,
        "depth": 12 if model.endswith("Alpha") else None,
        "device": device,
        "workflow": workflow,
        "task": task,
        "seed": seed,
        "precision": precision,
    }
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"}
    env.update(extra_env or {})
    done = subprocess.run(
        argv,
        input=json.dumps(request),
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    if done.returncode:
        raise RuntimeError(done.stderr[-3000:])
    result = json.loads(done.stdout)
    return result["records"] if isinstance(result, dict) else result


def values(record: dict[str, Any]) -> dict[Any, float]:
    out = record["output"]
    if "scores" in out:
        return {s["label"]: float(s["probability"]) for s in out["scores"]}
    flat: dict[Any, float] = {}

    def walk(x: Any, path: tuple[int, ...]) -> None:
        if isinstance(x, list):
            for i, v in enumerate(x):
                walk(v, (*path, i))
        else:
            flat[path] = float(x)

    walk(
        out["pair_probabilities" if "pair_probabilities" in out else "probabilities"],
        (),
    )
    return flat


def record_diff(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    va, vb = values(a), values(b)
    if va.keys() != vb.keys():
        raise ValueError(f"output shapes differ for {a['id']}")
    row: dict[str, Any] = {
        "id": a["id"],
        "max_abs": max(abs(va[k] - vb[k]) for k in va),
    }
    if "candidate_pairs" in a["output"]:
        pa = {tuple(p) for p in a["output"]["candidate_pairs"]}
        pb = {tuple(p) for p in b["output"]["candidate_pairs"]}
        row["pair_calls_changed"] = len(pa ^ pb)
    return row


def summary(rows: list[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {"max_abs": max(r["max_abs"] for r in rows)}
    if "pair_calls_changed" in rows[0]:
        out["pair_calls_changed"] = sum(r["pair_calls_changed"] for r in rows)
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = Path(os.environ["ISD_STUDIO_DATA_DIR"]) / "providers/riboloop"
    gate = load(args.repo / "packaging/check_scientific_validation.py", "gate")
    flags = subprocess.run(
        [
            str(rl.python_path(root)),
            "-I",
            "-c",
            (
                "import json, torch; print(json.dumps({'torch': torch.__version__, "
                "'cudnn_allow_tf32': torch.backends.cudnn.allow_tf32, "
                "'cuda_matmul_allow_tf32': torch.backends.cuda.matmul.allow_tf32, "
                "'float32_matmul_precision': torch.get_float32_matmul_precision(), "
                "'device': torch.cuda.get_device_name(0)}))"
            ),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    report: dict[str, Any] = {
        "torch_defaults": json.loads(flags.stdout),
        "tf32": {},
        "batching": {},
    }
    print(json.dumps(report["torch_defaults"]), flush=True)

    # 1. FP32 convolution and recurrent heads: CUDA against CPU, TF32 on (default) and off.
    for model in ("10M-Alpha", "33M-Beta", "160M-Beta"):
        for workflow in ("secondary_structure", "molecular_interface"):
            started = time.time()
            records = gate.prediction_records(workflow)
            cpu = worker(root, model, workflow, records, "cpu", "float32")
            entry: dict[str, Any] = {}
            for label, extra in (
                ("cuda, no environment override", None),
                ("cuda NVIDIA_TF32_OVERRIDE=0", {"NVIDIA_TF32_OVERRIDE": "0"}),
            ):
                cuda = worker(root, model, workflow, records, "cuda", "float32", extra)
                rows = [record_diff(a, b) for a, b in zip(cuda, cpu, strict=True)]
                entry[f"{label} vs cpu"] = {**summary(rows), "records": rows}
            entry["seconds"] = round(time.time() - started, 1)
            report["tf32"][f"{model} {workflow} float32"] = entry
            print(
                model,
                workflow,
                json.dumps(
                    {
                        k: v.get("max_abs") if isinstance(v, dict) else v
                        for k, v in entry.items()
                    }
                ),
                flush=True,
            )

    # 2. RBP: one request of five equal-length records against one request per record.
    model, workflow = "160M-Beta", "rna_protein_binding"
    records = gate.prediction_records(workflow)
    for device in ("cpu", "cuda"):
        for precision in ("bfloat16", "float32"):
            together = worker(root, model, workflow, records, device, precision)
            alone = [
                worker(root, model, workflow, [r], device, precision)[0]
                for r in records
            ]
            rows = [record_diff(a, b) for a, b in zip(together, alone, strict=True)]
            report["batching"][f"{device} {precision}"] = {
                "lengths": [len(r["sequence"]) for r in records],
                **summary(rows),
                "records": rows,
            }
            print(device, precision, json.dumps(rows), flush=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
