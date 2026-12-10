"""D3 fix: does a long similarity split keep the Studio runtime responsive?

Starts the runtime on a temporary data folder and imports 1,000 unrelated random RNAs of
20-1,022 nt (the default work limit's size, about 25 s of alignment on an M4 Max core).
Then, with requests polling ``GET /jobs/{id}`` and ``GET /workspace/projects`` ten
times a second, it measures:

1. latency while idle;
2. latency while ``POST /bench/splits`` computes a similarity split (a synchronous route,
   run by FastAPI on a worker thread);
3. latency while a ``models.train_probe`` job computes the same split, and how long the
   job takes to reach ``cancelled`` after cancellation is requested mid-split.

No model is needed: the job is cancelled before it would embed anything.

    uv run --no-sync python docs/development/validation/analysis/similarity_split_responsiveness.py \
        --output docs/development/validation/results/similarity_split_responsiveness.json

It runs in Studio's interpreter and computes with no model and no PyTorch, so the MKL
first-call guard (D13) does not apply.
"""

import argparse
import json
import os
import random
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from isd_studio.client import StudioClient


def latencies(
    sdk: StudioClient, project: int, job: int, stop: threading.Event
) -> list[float]:
    found = []
    while not stop.is_set():
        for call in (
            lambda: sdk.job(job),
            lambda: sdk._object("GET", f"/workspace/projects/{project}"),
        ):
            start = time.perf_counter()
            call()
            found.append(time.perf_counter() - start)
        time.sleep(0.1)
    return found


def summary(values: list[float]) -> dict[str, float]:
    ordered = sorted(values)
    return {
        "requests": len(ordered),
        "median_ms": round(1000 * statistics.median(ordered), 1),
        "p95_ms": round(1000 * ordered[int(0.95 * (len(ordered) - 1))], 1),
        "max_ms": round(1000 * ordered[-1], 1),
    }


def measure(url: str, work: Path) -> dict[str, Any]:
    sdk = StudioClient(url, timeout=600)
    rng = random.Random(1)
    rows = ["id,sequence,target"]
    rows += [
        f"r{i:04d},{''.join(rng.choice('ACGU') for _ in range(rng.randint(20, 1_022)))},{i % 2}"
        for i in range(1_000)
    ]
    data = work / "records.csv"
    data.write_text("\n".join(rows) + "\n")
    project = sdk.create_project("Responsiveness")["id"]
    dataset = sdk.import_dataset(project, data, target_column="target")["id"]
    marker = sdk.submit(
        "models.train_probe",
        {"dataset_id": -1, "task": "classification"},
        project_id=project,
    )
    sdk.wait(marker["id"])  # a finished job to poll
    report: dict[str, Any] = {}

    stop = threading.Event()
    box: list[list[float]] = []
    poller = threading.Thread(
        target=lambda: box.append(latencies(sdk, project, marker["id"], stop))
    )
    poller.start()
    time.sleep(3)
    stop.set()
    poller.join()
    report["idle"] = summary(box.pop())

    stop.clear()
    poller = threading.Thread(
        target=lambda: box.append(latencies(sdk, project, marker["id"], stop))
    )
    poller.start()
    start = time.perf_counter()
    preview = sdk._object(
        "POST",
        "/bench/splits",
        {"project_id": project, "dataset_id": dataset, "strategy": "similarity"},
    )
    report["preview_seconds"] = round(time.perf_counter() - start, 1)
    report["preview_components"] = preview["units"]["count"]
    stop.set()
    poller.join()
    report["during_preview"] = summary(box.pop())

    job = sdk.submit(
        "models.train_probe",
        {
            "dataset_id": dataset,
            "task": "classification",
            "split": {"strategy": "similarity"},
        },
        project_id=project,
    )
    stop.clear()
    poller = threading.Thread(
        target=lambda: box.append(latencies(sdk, project, job["id"], stop))
    )
    poller.start()
    time.sleep(10)
    progress = sdk.job(job["id"])
    requested = time.perf_counter()
    sdk.cancel(job["id"])
    while sdk.job(job["id"])["status"] not in {"cancelled", "failed", "succeeded"}:
        time.sleep(0.01)
    report["job_progress_before_cancel"] = {
        k: progress[k] for k in ("status", "progress", "message")
    }
    report["cancel_seconds"] = round(time.perf_counter() - requested, 2)
    report["job_status_after_cancel"] = sdk.job(job["id"])["status"]
    stop.set()
    poller.join()
    report["during_job"] = summary(box.pop())
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        env = {
            **os.environ,
            "ISD_STUDIO_DATA_DIR": str(work / "data"),
            "ISD_STUDIO_PORT": "0",
        }
        with subprocess.Popen(
            [sys.executable, "-m", "isd_studio.runtime"],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        ) as process:
            assert process.stdout is not None and process.stdin is not None
            try:
                port = int(process.stdout.readline())
                report = measure(f"http://127.0.0.1:{port}", work)
            finally:
                process.stdin.close()
                process.wait(timeout=30)
    text = json.dumps(report, indent=2) + "\n"
    if args.output:
        args.output.write_text(text)
    print(text)


if __name__ == "__main__":
    main()
