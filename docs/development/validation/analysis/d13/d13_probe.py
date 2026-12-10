"""D13 probe: run one path of one gate row in this process, with stage digests.

Run with the provider interpreter (as Studio and the gate's reference run):

    python -I d13_probe.py --requests requests.json --case CASE --path studio|reference \
        --checkout CHECKOUT --out OUT.json [--repeats N] [--studio-output FILE] [--save FILE]

- ``studio`` calls Studio's own worker code (src/isd_studio/atlas/worker.py ``inspect`` or
  providers/models_worker.py, in the order its ``main`` uses) in this process.
- ``reference`` calls the gate's reference operation (packaging/check_scientific_reference.py)
  in this process, set up as its ``__main__`` sets it up.

Global PyTorch hooks record, in call order, a SHA-256 digest with min/max/mean of: the input
IDs reaching every embedding, the output of every module except plain linear layers and
activations (linear layers included), the inputs and output of every scaled dot-product
attention call, the input of every TopK over 4,096 or more features (the SAE pre-activation),
and the final output. Nothing in Studio, the gate or the reference is changed.

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import argparse
import hashlib
import importlib.util
import json
import os
import platform
import sys
import time
from pathlib import Path
from runpy import run_path
from typing import Any

import torch

SKIP = {
    "Dropout",
    "Identity",
    "GELU",
    "SiLU",
    "ReLU",
    "Softmax",
    "Tanh",
    "Sigmoid",
    "ModuleList",
    "ModuleDict",
    "Sequential",
}
LOG: list[dict[str, Any]] = []


def digest(t: Any) -> dict[str, Any]:
    t = t.detach()
    try:
        raw = t.contiguous().cpu().view(torch.uint8).numpy().tobytes()
    except Exception:  # noqa: BLE001 - dtypes without a byte view
        raw = t.float().contiguous().cpu().numpy().tobytes()
    f = t.float() if t.numel() else t
    return {
        "sha": hashlib.sha256(raw).hexdigest()[:24],
        "shape": list(t.shape),
        "dtype": str(t.dtype).replace("torch.", ""),
        "min": float(f.min()) if t.numel() else None,
        "max": float(f.max()) if t.numel() else None,
        "mean": float(f.mean()) if t.numel() else None,
    }


def first_tensor(x: Any) -> Any:
    if torch.is_tensor(x):
        return x
    if isinstance(x, (tuple, list)):
        for item in x:
            found = first_tensor(item)
            if found is not None:
                return found
    for name in ("last_hidden_state", "hidden_states"):
        value = getattr(x, name, None)
        if torch.is_tensor(value):
            return value
    return None


def instrument() -> None:
    def pre(module: Any, args: Any) -> None:
        if type(module).__name__ == "Embedding" and args and torch.is_tensor(args[0]):
            LOG.append({"stage": "input_ids", "module": "Embedding", **digest(args[0])})

    def post(module: Any, _args: Any, output: Any) -> None:
        name = type(module).__name__
        if name in SKIP:
            return
        t = first_tensor(output)
        if t is not None:
            LOG.append({"stage": "module", "module": name, **digest(t)})

    torch.nn.modules.module.register_module_forward_pre_hook(pre)
    torch.nn.modules.module.register_module_forward_hook(post)
    topk = torch.Tensor.topk

    def traced_topk(self: Any, *args: Any, **kwargs: Any) -> Any:
        out = topk(self, *args, **kwargs)
        if self.dim() >= 2 and self.shape[-1] >= 4096:
            LOG.append(
                {"stage": "sae_pre_activation", "module": "topk", **digest(self)}
            )
            LOG.append({"stage": "topk_indices", "module": "topk", **digest(out[1])})
        return out

    torch.Tensor.topk = traced_topk
    sdpa = torch.nn.functional.scaled_dot_product_attention

    def traced_sdpa(q: Any, k: Any, v: Any, *args: Any, **kwargs: Any) -> Any:
        for name, x in (("sdpa_q", q), ("sdpa_k", k), ("sdpa_v", v)):
            LOG.append({"stage": name, "module": "sdpa", **digest(x)})
        out = sdpa(q, k, v, *args, **kwargs)
        LOG.append({"stage": "sdpa_out", "module": "sdpa", **digest(out)})
        return out

    # Installed before Studio's worker saves the function it wraps, so both paths call this.
    torch.nn.functional.scaled_dot_product_attention = traced_sdpa


def load(path: Path, name: str) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def without_timings(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: without_timings(v) for k, v in value.items() if k != "timings_s"}
    if isinstance(value, list):
        return [without_timings(v) for v in value]
    return value


def output_digest(value: Any) -> str:
    text = json.dumps(without_timings(value), sort_keys=True)
    return hashlib.sha256(text.encode()).hexdigest()[:24]


def run_studio(case: dict[str, Any], checkout: Path) -> Any:
    studio = case["studio"]
    argv, request = studio["argv"], studio["stdin"]
    if studio["kind"] == "atlas_worker":
        worker = load(
            checkout / "src/isd_studio/atlas/worker.py", "studio_atlas_worker"
        )
        return worker.inspect(Path(argv[3]), Path(argv[4]), request)
    # providers/models_worker.py, in the order of its main().
    folder = checkout / "src/isd_studio/providers"
    worker = load(folder / "models_worker.py", "studio_models_worker")
    strict = run_path(str(folder / "strict_float32.py"))
    t = strict["strict_float32"](torch)
    precision, _problem = worker.choose_precision(
        t,
        request["device"],
        request.get("precision", "float32"),
        request.get("fallback_precision"),
    )
    model, tokenizer = worker.load_backbone(
        argv[4], Path(argv[5]), request["device"], precision
    )
    with t.inference_mode():
        return worker.embeddings(model, tokenizer, {**request, "precision": precision})


def run_reference(
    case: dict[str, Any], checkout: Path, studio_output: Path | None
) -> Any:
    ref = load(checkout / "packaging/check_scientific_reference.py", "reference")
    torch.set_grad_enabled(False)
    torch.backends.cudnn.allow_tf32 = False
    torch.backends.cuda.matmul.allow_tf32 = False
    requests = (
        case["reference"]
        if isinstance(case["reference"], list)
        else [case["reference"]]
    )
    results = []
    for request in requests:
        payload = {k: v for k, v in request.items() if k != "example"}
        if payload["op"] in ("embed", "atlas"):
            payload["studio_path"] = str(studio_output)
        results.append(ref.OPERATIONS[payload["op"]](payload))
    return results if isinstance(case["reference"], list) else results[0]


def environment() -> dict[str, Any]:
    keys = ("OMP", "MKL", "KMP", "ONEDNN", "DNNL", "ATEN", "TORCH", "GOMP")
    return {
        "torch": torch.__version__,
        "threads": torch.get_num_threads(),
        "interop_threads": torch.get_num_interop_threads(),
        "cpu_capability": torch.backends.cpu.get_cpu_capability(),
        "mkldnn_enabled": torch.backends.mkldnn.enabled,
        "mkl_available": torch.backends.mkl.is_available(),
        "python": platform.python_version(),
        "env": {k: v for k, v in os.environ.items() if k.startswith(keys)},
        "pid": os.getpid(),
    }


def save(args: Any, case: dict[str, Any], value: Any) -> None:
    if not args.save:
        return
    saved = value
    if args.path == "studio":
        request = case["studio"]["stdin"]
        if case["studio"]["kind"] == "atlas_worker":
            # The fields inspect_job adds after the worker, which the reference reads.
            saved = {
                **value,
                "sequence": request["sequence"],
                "feature": request["feature"],
                "attention_layer": request["attention_layer"],
                "attention_head": request["attention_head"],
                "positions": list(range(1, len(request["sequence"]) + 1)),
            }
        else:
            saved = {"records": value}
    args.save.write_text(json.dumps(saved, allow_nan=False), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--requests", type=Path, required=True)
    parser.add_argument("--case", required=True)
    parser.add_argument(
        "--path",
        choices=("studio", "studio-real", "reference", "reference-real"),
        required=True,
    )
    parser.add_argument("--checkout", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--studio-output", type=Path)
    parser.add_argument(
        "--save", type=Path, help="write the (last) computed output here"
    )
    parser.add_argument("--config", action="store_true", help="add torch.__config__")
    parser.add_argument(
        "--no-mkldnn", action="store_true", help="control: torch.backends.mkldnn off"
    )
    parser.add_argument(
        "--warm-amx",
        action="store_true",
        help="control: a BF16 matmul across all threads first",
    )
    args = parser.parse_args()
    case = json.loads(args.requests.read_text())[args.case]
    if args.path == "reference-real":
        # The gate's reference exactly as the gate runs it: python -I <checkout>/packaging/
        # check_scientific_reference.py, request on stdin, a new process (its __main__ applies
        # whatever guard that checkout has).
        import subprocess

        request = dict(case["reference"])
        if request["op"] in ("embed", "atlas"):
            request["studio_path"] = str(args.studio_output)
        env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
        env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
        start = time.perf_counter()
        done = subprocess.run(
            [
                sys.executable,
                "-I",
                str(args.checkout / "packaging/check_scientific_reference.py"),
            ],
            input=json.dumps(request),
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )
        if done.returncode:
            raise SystemExit(done.stderr[-2000:])
        value = json.loads(done.stdout)
        report = {
            "case": args.case,
            "path": args.path,
            "checkout": str(args.checkout),
            "repeats": [
                {
                    "seconds": round(time.perf_counter() - start, 2),
                    "output": output_digest(value),
                    "stages": [],
                }
            ],
            "row": {k: value[k] for k in ("peak",) if k in value}
            | (
                {
                    "activations max_abs": value["activations"]["max_abs"],
                    "attention max_abs": value["attention"]["max_abs"],
                    "stages max_abs": value["stages"]["max_abs"],
                }
                if "attention" in value
                else {}
            ),
        }
        args.out.write_text(json.dumps(report) + "\n", encoding="utf-8")
        print(
            args.case, "reference-real", report["repeats"][0]["output"], file=sys.stderr
        )
        return
    if args.path == "studio-real":
        # Studio's worker exactly as Studio starts it: its own argv and stdin, a new process.
        import subprocess

        studio = case["studio"]
        env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
        env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
        start = time.perf_counter()
        done = subprocess.run(
            studio["argv"],
            input=json.dumps(studio["stdin"]),
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )
        if done.returncode:
            raise SystemExit(done.stderr[-2000:])
        value = json.loads(done.stdout)
        report = {
            "case": args.case,
            "path": args.path,
            "environment": environment(),
            "repeats": [
                {
                    "seconds": round(time.perf_counter() - start, 2),
                    "output": output_digest(value),
                    "stages": [],
                }
            ],
        }
        args.path = "studio"
        save(args, case, value)
        args.out.write_text(json.dumps(report) + "\n", encoding="utf-8")
        print(args.case, "studio-real", report["repeats"][0]["output"], file=sys.stderr)
        return
    if args.no_mkldnn:
        torch.backends.mkldnn.enabled = False
    if args.warm_amx:
        with torch.inference_mode():
            a = torch.randn(4096, 1024).bfloat16()
            _ = a @ a.T
    instrument()
    report: dict[str, Any] = {
        "case": args.case,
        "path": args.path,
        "environment": environment(),
    }
    if args.config:
        report["config_show"] = torch.__config__.show()
        report["parallel_info"] = torch.__config__.parallel_info()
    repeats = []
    value: Any = None
    for _ in range(args.repeats):
        LOG.clear()
        start = time.perf_counter()
        if args.path == "studio":
            value = run_studio(case, args.checkout)
        else:
            value = run_reference(case, args.checkout, args.studio_output)
        repeats.append(
            {
                "seconds": round(time.perf_counter() - start, 2),
                "output": output_digest(value),
                "stages": list(LOG),
            }
        )
    report["repeats"] = repeats
    report["threads_after"] = torch.get_num_threads()
    save(args, case, value)
    args.out.write_text(json.dumps(report) + "\n", encoding="utf-8")
    print(args.case, args.path, [r["output"] for r in repeats], file=sys.stderr)


if __name__ == "__main__":
    main()
