"""D3 fix: wall time and memory of the similarity split's exact identity search.

Unrelated random RNAs are the worst case: no pair is linked, so every pair is aligned in
full. Each case runs in a fresh interpreter, so peak resident memory belongs to that case
alone (it includes the interpreter, about 15 MB). Cases above Studio's default work limit
are timed until Studio refuses them; cases marked to run anyway then repeat with the
limit raised (``similarity_work_limit`` in a request), to check the projection from the
throughput measured at 1,000 records.

    uv run --no-sync python docs/development/validation/analysis/similarity_split_cost.py \
        --output docs/development/validation/results/similarity_split_cost.json

It runs in Studio's interpreter and computes with no model and no PyTorch, so the MKL
first-call guard (D13) does not apply.
"""

import argparse
import json
import platform
import random
import subprocess
import sys
import time
from pathlib import Path

from isd_studio import similarity

# (records, shortest, longest, also run past the default limit)
CASES = [
    (1_000, 20, 1_022, False),
    (5_000, 20, 1_022, True),
    (20_000, 20, 1_022, False),
    (2_000, 20, 500, False),
    (5_000, 20, 150, False),
    (20_000, 20, 40, True),
]


def sequences(count: int, shortest: int, longest: int) -> list[str]:
    rng = random.Random(count * 7919 + longest)
    return [
        "".join(rng.choice("ACGU") for _ in range(rng.randint(shortest, longest)))
        for _ in range(count)
    ]


def peak_mb() -> float | None:
    try:
        import resource  # not available on Windows
    except ImportError:
        return None
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return round(peak / 1e6 if sys.platform == "darwin" else peak / 1e3, 1)


def case(count: int, shortest: int, longest: int, force: bool) -> dict[str, object]:
    rows = sequences(count, shortest, longest)
    work = similarity.alignment_work([len(s) for s in set(rows)])
    start = time.perf_counter()
    try:
        found = similarity.components(rows, 0.8)
        outcome = {"status": "completed", "components": len(found)}
    except ValueError as exc:
        outcome = {"status": "refused", "message": str(exc)}
    result: dict[str, object] = {
        "records": count,
        "lengths": [shortest, longest],
        "alignment_work": work,
        "seconds": round(time.perf_counter() - start, 3),
        "peak_rss_mb": peak_mb(),
        **outcome,
    }
    if force and outcome["status"] == "refused":
        start = time.perf_counter()
        found = similarity.components(rows, 0.8, work_limit=work)
        result["forced"] = {
            "seconds": round(time.perf_counter() - start, 1),
            "components": len(found),
            "peak_rss_mb": peak_mb(),
        }
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--case", type=int, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.case is not None:
        print(json.dumps(case(*CASES[args.case])))
        return
    results = []
    for index in range(len(CASES)):
        line = subprocess.run(
            [sys.executable, __file__, "--case", str(index)],
            check=True,
            capture_output=True,
            text=True,
        ).stdout
        results.append(json.loads(line))
        print(line.strip(), flush=True)
    throughput = next(
        r["alignment_work"] / r["seconds"]
        for r in results
        if r["status"] == "completed" and r["records"] == 1_000
    )
    for r in results:
        r["projected_seconds"] = round(r["alignment_work"] / throughput, 1)
    report = {
        "machine": f"{platform.machine()} {platform.system()} {platform.release()}",
        "processor": platform.processor(),
        "python": platform.python_version(),
        "threshold": 0.8,
        "default_work_limit": similarity.MAX_ALIGNMENT_WORK,
        "pair_work": similarity.PAIR_WORK,
        "throughput_work_per_second": round(throughput),
        "cases": results,
    }
    text = json.dumps(report, indent=2) + "\n"
    if args.output:
        args.output.write_text(text)
    else:
        print(text)


if __name__ == "__main__":
    main()
