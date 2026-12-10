"""Measure ISD Studio latency, throughput and memory on this machine, for every device present.

Run from a checkout with the RiboLoop provider and resources installed in the Studio data
directory (the same set as the scientific release gate):

    ISD_STUDIO_DATA_DIR=/path/to/data uv run --no-sync python packaging/benchmark.py --output bench.json

Two layers are measured, and both are written to one JSON file (schema ``isd-studio-benchmark/1``):

* ``job``: a Studio operation as a user runs it (embed, predict, Atlas inspect, probe training),
  through Studio's own handler and provider worker process, in a fresh Python process per run.
  The first run is reported as cold; Studio starts a new provider process and loads the
  checkpoint for every job, so warm runs also include model loading (from the OS file cache).
* ``forward``: the provider-side compute alone, with the model loaded once: one forward pass
  per input length and batch size, after a warm-up pass.

Devices default to CPU plus every accelerator the provider's PyTorch reports (``mps`` on Apple
silicon, ``cuda`` on NVIDIA). A device that is not present is listed under ``not_measured``.
Timings taken while other work runs on the machine are marked provisional, with the load average.
"""

import argparse
import json
import os
import platform
import resource
import statistics
import subprocess
import sys
import time
from functools import partial
from importlib import import_module
from pathlib import Path
from runpy import run_path
from typing import Any

# Studio's MKL first-call guard (validation finding D13). The worker runs in the provider's
# interpreter, which cannot import Studio, so it loads the one definition by its path.
GUARD = (
    Path(__file__).resolve().parents[1] / "src/isd_studio/providers/mkl_first_call.py"
)
SCHEMA = "isd-studio-benchmark/1"
MODELS = ["10M-Alpha", "100M-Alpha", "33M-Beta", "160M-Beta"]
SAES = {
    "10M-Alpha": "RiboLoop-SAE-10M16X-Final",
    "100M-Alpha": "RiboLoop-SAE-100M16X-Final",
    "33M-Beta": "RiboLoop-SAE-33M16X-T5",
    "160M-Beta": "RiboLoop-SAE-160M16X-T3",
}
LENGTHS = [64, 256, 1022]
BATCHES = [1, 4]


def rna(length: int, seed: int) -> str:
    import random

    rng = random.Random(seed)
    return "".join(rng.choice("ACGU") for _ in range(length))


# --- Provider side (runs with the RiboLoop interpreter; never imports isd_studio) ----------


def _sync(torch: Any, device: str) -> None:
    if device == "mps":
        torch.mps.synchronize()
    elif device == "cuda":
        torch.cuda.synchronize()


def _memory(torch: Any, device: str) -> tuple[int, str]:
    if device == "cuda":
        return int(torch.cuda.max_memory_allocated()), "CUDA max allocated"
    if device == "mps":
        return int(torch.mps.driver_allocated_memory()), "MPS driver allocated"
    scale = 1 if sys.platform == "darwin" else 1024
    return (
        int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss) * scale,
        "process peak RSS so far (inputs run in increasing size)",
    )


def _timed(torch: Any, device: str, call: Any, repeats: int) -> dict[str, Any]:
    _sync(torch, device)
    start = time.perf_counter()
    call()
    _sync(torch, device)
    first = time.perf_counter() - start
    times = []
    for _ in range(repeats):
        start = time.perf_counter()
        call()
        _sync(torch, device)
        times.append(time.perf_counter() - start)
    return {
        "first_s": first,
        "warm_s": {
            "median": statistics.median(times),
            "min": min(times),
            "max": max(times),
            "n": len(times),
        },
    }


def forward_worker(request: dict[str, Any]) -> list[dict[str, Any]]:
    torch, rb = import_module("torch"), import_module("riboloop")
    torch.set_grad_enabled(False)
    device, handle = request["device"], request["model"]
    rows: list[dict[str, Any]] = []
    cls = (
        rb.RiboLoopForMaskedLM
        if handle.endswith("Alpha")
        else rb.FixedSandwichForMaskedLM
    )
    for dtype_name in request["dtypes"]:
        dtype = getattr(torch, dtype_name)
        start = time.perf_counter()
        model = (
            cls.from_pretrained(
                request["checkpoint"], local_files_only=True, dtype=dtype
            )
            .to(device)
            .eval()
        )
        tokenizer = rb.RiboLoopTokenizer.from_pretrained(
            request["checkpoint"], local_files_only=True
        )
        _sync(torch, device)
        load = time.perf_counter() - start
        kwargs = {"k": 12} if handle.endswith("Alpha") else {}
        for length in request["lengths"]:
            for batch in request["batches"]:
                sequences = [rna(length, i) for i in range(batch)]
                encoded = tokenizer(sequences, padding=True, return_tensors="pt").to(
                    device
                )

                call = partial(
                    model.riboloop,
                    input_ids=encoded["input_ids"],
                    attention_mask=encoded["attention_mask"],
                    **kwargs,
                )
                if device == "cuda":
                    torch.cuda.reset_peak_memory_stats()
                result = _timed(torch, device, call, request["repeats"])
                memory, kind = _memory(torch, device)
                median = result["warm_s"]["median"]
                rows.append(
                    {
                        "layer": "forward",
                        "operation": "backbone forward",
                        "model": handle,
                        "device": device,
                        "dtype": dtype_name,
                        "depth": 12 if handle.endswith("Alpha") else "T=5",
                        "length": length,
                        "batch": batch,
                        "model_load_s": load,
                        **result,
                        "throughput": {
                            "sequences_per_s": batch / median,
                            "nucleotides_per_s": batch * length / median,
                        },
                        "peak_memory_bytes": memory,
                        "memory_kind": kind,
                    }
                )
        del model
        if device == "mps":
            torch.mps.empty_cache()
        elif device == "cuda":
            torch.cuda.empty_cache()
    return rows


def environment_worker() -> dict[str, Any]:
    torch = import_module("torch")
    info: dict[str, Any] = {
        "torch": torch.__version__,
        "transformers": import_module("transformers").__version__,
        "python": platform.python_version(),
        "mps": bool(torch.backends.mps.is_available()),
        "cuda": bool(torch.cuda.is_available()),
        "threads": torch.get_num_threads(),
    }
    if info["cuda"]:
        info["cuda_device"] = torch.cuda.get_device_name(0)
        info["cuda_version"] = torch.version.cuda
    return info


# --- Studio side ------------------------------------------------------------------------


def scrub(text: str) -> str:
    """Keep local directories and the user name out of the shared result file."""
    data = os.environ.get("ISD_STUDIO_DATA_DIR")
    if data:
        text = text.replace(str(Path(data).expanduser()), "$ISD_STUDIO_DATA_DIR")
    return text.replace(str(Path.home()), "~")


def os_label() -> str:
    """macOS reports its product version through mac_ver(); release() is the Darwin kernel."""
    if sys.platform == "darwin":
        return f"macOS {platform.mac_ver()[0]}"
    return f"{platform.system()} {platform.release()}"


def hardware() -> dict[str, Any]:
    def sysctl(name: str) -> str:
        return subprocess.run(
            ["sysctl", "-n", name], capture_output=True, text=True, check=False
        ).stdout.strip()

    info: dict[str, Any] = {
        "machine": platform.machine(),
        "os": os_label(),
        "logical_cpus": os.cpu_count(),
    }
    if sys.platform == "darwin":
        info["chip"] = sysctl("machdep.cpu.brand_string")
        info["memory_gb"] = round(int(sysctl("hw.memsize") or 0) / 2**30, 1)
        info["performance_cores"] = sysctl("hw.perflevel0.physicalcpu")
        info["efficiency_cores"] = sysctl("hw.perflevel1.physicalcpu")
    else:
        info["chip"] = platform.processor()
        try:
            pages = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
            info["memory_gb"] = round(pages / 2**30, 1)
        except (ValueError, OSError):
            info["memory_gb"] = None
    return info


def provider(request: dict[str, Any], timeout: float = 7200) -> Any:
    from isd_studio.providers import riboloop

    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"}
    env.pop("PYTHONPATH", None)
    result = subprocess.run(
        [str(riboloop.python_path(riboloop.data_root())), "-I", __file__, "--worker"],
        input=json.dumps(request),
        capture_output=True,
        text=True,
        env=env,
        timeout=timeout,
        check=False,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip()[-500:])
    return json.loads(result.stdout)


def gc_records(count: int) -> list[dict[str, str]]:
    import random

    rng = random.Random(2026)
    rows = []
    for i in range(count):
        length = rng.randint(20, 40)
        p = rng.uniform(0.1, 0.9)
        seq = "".join(
            rng.choice("GC") if rng.random() < p else rng.choice("AU")
            for _ in range(length)
        )
        rows.append({"id": f"syn-{i:03d}", "sequence": seq})
    return rows


def job_child(spec: dict[str, Any]) -> dict[str, Any]:
    """One Studio operation in this fresh process; returns wall time and the worker's peak RSS."""
    from isd_studio.jobs import JobContext

    context = JobContext(spec["device"], None, lambda _f, _m: None)
    start = time.perf_counter()
    if spec["operation"] == "embed":
        from isd_studio.providers import models

        models.embed_batch(
            spec["model"], spec["records"], device=spec["device"], level="both"
        )
    elif spec["operation"] == "predict":
        from isd_studio.providers import predictions

        predictions.predict_batch(
            spec["workflow"], spec["model"], spec["records"], device=spec["device"]
        )
    elif spec["operation"] == "atlas":
        from isd_studio.atlas import api

        api.inspect_job(
            {
                "sae": spec["sae"],
                "feature": 0,
                "sequence": spec["records"][0]["sequence"],
            },
            context,
        )
    elif spec["operation"] == "train":
        from isd_studio import bench_api
        from isd_studio.providers import models

        data = models.embed_batch(
            spec["model"], spec["records"], device=spec["device"], level="sequence"
        )
        embedded = time.perf_counter()
        count = len(spec["records"])
        partitions = ["train"] * (count * 2 // 3) + ["validation"] * (count // 6)
        partitions += ["test"] * (count - len(partitions))
        bench_api._run_worker(
            "train",
            {
                "vectors": [r["sequence_embedding"] for r in data["records"]],
                "ids": [r["id"] for r in spec["records"]],
                "targets": [str(len(r["sequence"])) for r in spec["records"]],
                "partitions": partitions,
                "seed": 42,
                "device": spec["device"],
                "task": "regression",
                "architecture": spec.get("architecture", "mlp"),
                "epochs": 50,
                "hidden_size": 32,
                "learning_rate": 0.01,
            },
            context,
        )
        spec["embedding_s"] = embedded - start
    else:
        raise ValueError(spec["operation"])
    elapsed = time.perf_counter() - start
    scale = 1 if sys.platform == "darwin" else 1024
    return {
        "seconds": elapsed,
        "embedding_s": spec.get("embedding_s"),
        "worker_peak_rss_bytes": resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
        * scale,
    }


def run_job(spec: dict[str, Any], repeats: int) -> dict[str, Any]:
    runs = []
    for _ in range(1 + repeats):
        result = subprocess.run(
            [sys.executable, __file__, "--job"],
            input=json.dumps(spec),
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode:
            raise RuntimeError(result.stderr.strip()[-500:])
        runs.append(json.loads(result.stdout))
    warm = [r["seconds"] for r in runs[1:]]
    lengths = [len(r["sequence"]) for r in spec["records"]]
    median = statistics.median(warm) if warm else runs[0]["seconds"]
    row: dict[str, Any] = {
        "layer": "job",
        "operation": spec["operation"]
        + (f" {spec['workflow']}" if spec.get("workflow") else "")
        + (f" {spec['sae']}" if spec.get("sae") else ""),
        "model": spec["model"],
        "device": spec["device"],
        "dtype": "bfloat16" if spec["operation"] == "atlas" else "float32",
        "length": max(lengths),
        "batch": len(lengths),
        "cold_s": runs[0]["seconds"],
        "warm_s": {
            "median": median,
            "min": min(warm, default=median),
            "max": max(warm, default=median),
            "n": len(warm),
        },
        "throughput": {
            "sequences_per_s": len(lengths) / median,
            "nucleotides_per_s": sum(lengths) / median,
        },
        "peak_memory_bytes": max(r["worker_peak_rss_bytes"] for r in runs),
        "note": "RSS excludes Metal (MPS) allocations"
        if spec["device"] == "mps"
        else "",
        "memory_kind": "peak RSS of the provider worker process",
    }
    if spec["operation"] == "train":
        row["embedding_s_median"] = statistics.median(
            r["embedding_s"] for r in runs[1:] or runs
        )
    return row


def render(result: dict[str, Any]) -> str:
    """Markdown tables from a benchmark JSON file."""
    hw, sw, cond = result["hardware"], result["software"], result["conditions"]
    lines = [
        f"Hardware: {hw.get('chip')}, {hw.get('logical_cpus')} logical CPUs"
        + (
            f" ({hw.get('performance_cores')} performance + {hw.get('efficiency_cores')} efficiency)"
            if hw.get("performance_cores")
            else ""
        )
        + f", {hw.get('memory_gb')} GB, {hw.get('os')}.",
        f"Software: PyTorch {sw['provider']['torch']}, transformers {sw['provider']['transformers']}, provider Python {sw['provider']['python']}, RiboLoop runtime {sw['riboloop_runtime_revision'][:8]}, ISD Studio {sw['isd_studio']}.",
        f"Load average at start {cond['load_average_start'][0]:.1f}, at end {cond['load_average_end'][0]:.1f}. {cond['note']}",
        "Not measured: "
        + (
            ", ".join(f"{n['device']} ({n['reason']})" for n in result["not_measured"])
            or "none"
        )
        + ".",
        "",
        "### Studio jobs (fresh provider process per job, includes model loading)",
        "",
        "| Model | Device | Operation | Input | Cold (s) | Warm median (s) | Throughput (nt/s) | Peak worker RSS (MiB) |",
        "| --- | --- | --- | --- | ---: | ---: | ---: | ---: |",
    ]
    for r in result["results"]:
        if r["layer"] != "job":
            continue
        shape = (
            f"{r['batch']} × {r['length']} nt"
            if not r["operation"].startswith("train")
            else f"{r['batch']} records ≤ {r['length']} nt, 50 epochs"
        )
        lines.append(
            f"| {r['model']} | {r['device']} | {r['operation'].replace('RiboLoop-SAE-', 'SAE ')} | {shape} | {r['cold_s']:.2f} | {r['warm_s']['median']:.2f} | {r['throughput']['nucleotides_per_s']:,.0f} | {r['peak_memory_bytes'] / 2**20:,.0f} |"
        )
    lines += [
        "",
        "### Backbone forward pass (model loaded once; median of warm repeats)",
        "",
        "| Model | Device | dtype | Length (nt) | Batch | Load (s) | First (s) | Warm median (s) | Throughput (nt/s) | Memory (MiB) |",
        "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in result["results"]:
        if r["layer"] != "forward":
            continue
        lines.append(
            f"| {r['model']} | {r['device']} | {r['dtype']} | {r['length']} | {r['batch']} | {r['model_load_s']:.2f} | {r['first_s']:.3f} | {r['warm_s']['median']:.3f} | {r['throughput']['nucleotides_per_s']:,.0f} | {r['peak_memory_bytes'] / 2**20:,.0f} ({r['memory_kind']}) |"
        )
    if result["errors"]:
        lines += ["", "Errors: " + "; ".join(json.dumps(e) for e in result["errors"])]
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--output", type=Path, required=False)
    parser.add_argument("--models", nargs="+", choices=MODELS, default=MODELS)
    parser.add_argument(
        "--devices", nargs="+", help="default: cpu + detected accelerators"
    )
    parser.add_argument("--lengths", nargs="+", type=int, default=LENGTHS)
    parser.add_argument("--batches", nargs="+", type=int, default=BATCHES)
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--job-repeats", type=int, default=2)
    parser.add_argument("--skip-jobs", action="store_true")
    parser.add_argument("--skip-forward", action="store_true")
    parser.add_argument(
        "--render", type=Path, help="print Markdown tables for a result file"
    )
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--job", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.worker:
        request = json.load(sys.stdin)
        # One single-threaded MKL call before any model code (D13).
        run_path(str(GUARD))["mkl_first_call"](import_module("torch"))
        output = (
            environment_worker()
            if request["op"] == "environment"
            else forward_worker(request)
        )
        print(json.dumps(output))
        return
    if args.job:
        print(json.dumps(job_child(json.load(sys.stdin))))
        return
    if args.render:
        print(render(json.loads(args.render.read_text(encoding="utf-8"))), end="")
        return
    if args.output is None:
        parser.error("--output is required")
    from isd_studio.providers import resources, riboloop

    root = riboloop.data_root()
    software = provider({"op": "environment"})
    present = ["cpu"] + [d for d in ("mps", "cuda") if software[d]]
    devices = args.devices or present
    load_start = os.getloadavg()
    started = time.time()
    rows: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    for model in args.models:
        checkpoint = resources.checkpoint_path(
            root, model, resources.active_revision(root, model)
        )
        for device in [d for d in devices if d in present]:
            # One provider process per dtype, so a process peak belongs to one precision.
            for dtype in [] if args.skip_forward else ["float32", "bfloat16"]:
                try:
                    rows += provider(
                        {
                            "op": "forward",
                            "model": model,
                            "checkpoint": str(checkpoint),
                            "device": device,
                            "dtypes": [dtype],
                            "lengths": sorted(args.lengths),
                            "batches": sorted(args.batches),
                            "repeats": args.repeats,
                        }
                    )
                except (RuntimeError, subprocess.TimeoutExpired) as error:
                    errors.append(
                        {
                            "model": model,
                            "device": device,
                            "dtype": dtype,
                            "error": scrub(str(error)),
                        }
                    )
            if args.skip_jobs:
                continue
            specs: list[dict[str, Any]] = [
                {
                    "operation": "embed",
                    "records": [
                        {"id": f"r{i}", "sequence": rna(256, i)} for i in range(4)
                    ],
                },
                {
                    "operation": "embed",
                    "records": [{"id": "r", "sequence": rna(1022, 0)}],
                },
                {
                    "operation": "predict",
                    "workflow": "rna_classification",
                    "records": [
                        {"id": f"r{i}", "sequence": rna(256, i)} for i in range(4)
                    ],
                },
                {
                    "operation": "predict",
                    "workflow": "secondary_structure",
                    "records": [{"id": "r", "sequence": rna(499, 0)}],
                },
                {
                    "operation": "predict",
                    "workflow": "molecular_interface",
                    "records": [{"id": "r", "sequence": rna(1022, 0)}],
                },
                {
                    "operation": "atlas",
                    "sae": SAES[model],
                    "records": [{"id": "r", "sequence": rna(256, 0)}],
                },
                {
                    "operation": "atlas",
                    "sae": SAES[model],
                    "records": [{"id": "r", "sequence": rna(1022, 0)}],
                },
                {"operation": "train", "records": gc_records(60)},
            ]
            for spec in specs:
                spec.update(model=model, device=device)
                try:
                    rows.append(run_job(spec, args.job_repeats))
                except (RuntimeError, subprocess.TimeoutExpired) as error:
                    errors.append(
                        {
                            "model": model,
                            "device": device,
                            "operation": spec["operation"],
                            "error": scrub(str(error))[-300:],
                        }
                    )
            print(
                f"{model} on {device}: {len(rows)} rows so far",
                file=sys.stderr,
                flush=True,
            )
    load_end = os.getloadavg()
    busy = max(load_start[0], load_end[0]) > (os.cpu_count() or 1) / 2
    from importlib import metadata

    try:
        version: str | None = metadata.version("isd-studio")
    except metadata.PackageNotFoundError:
        version = None
    result = {
        "schema": SCHEMA,
        "created": time.strftime("%Y-%m-%d"),
        "duration_s": time.time() - started,
        "hardware": hardware(),
        "software": {
            "isd_studio": version,
            "studio_python": platform.python_version(),
            "riboloop_runtime_revision": riboloop.RUNTIME_REVISION,
            "provider": software,
        },
        "conditions": {
            "load_average_start": list(load_start),
            "load_average_end": list(load_end),
            "provisional": busy,
            "note": "Other processes were running; treat timings as provisional."
            if busy
            else "Machine otherwise idle at start and end.",
        },
        "devices_measured": [d for d in devices if d in present],
        "not_measured": [
            {
                "device": d,
                "reason": "not available to the provider's PyTorch on this machine",
            }
            for d in ("cpu", "mps", "cuda")
            if d not in present
        ],
        "errors": errors,
        "results": rows,
    }
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(f"{len(rows)} measurements written to {args.output}")


if __name__ == "__main__":
    main()
