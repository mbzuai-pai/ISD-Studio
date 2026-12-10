"""Throughput of BF16 predictions at one record per forward pass, against batched FP32.

D10's fix runs records one per forward pass at reduced precision; FP32 still batches up to
four records per pass. This times Studio's own ``predict_batch`` (fresh provider process per
call, model load included) for the 160M-Beta heads whose cards declare BF16, on one device:

    ISD_STUDIO_DATA_DIR=... python throughput_single_pass.py --device cuda --output out.json

Each configuration runs ``--repeats`` times; a one-record call measures the fixed cost
(process start, imports, model load), so the per-record cost is (n-record time - one-record
time) / (n - 1).

The models run only in Studio's prediction worker, which makes the MKL first-call guard
(D13) its first PyTorch calculation; this script times it and computes nothing itself.
"""

import argparse
import json
import random
import statistics
import time
from pathlib import Path
from typing import Any

from isd_studio.providers import predictions

MODEL = "160M-Beta"
WORKLOADS = {
    # PUM2 takes 100-nt windows only.
    "rna_protein_binding": [100],
    "rna_classification": [64, 128, 256, 512],
}


def rna(length: int, seed: int) -> str:
    rng = random.Random(seed)
    return "".join(rng.choice("ACGU") for _ in range(length))


def records(workflow: str, count: int) -> list[dict[str, Any]]:
    lengths = WORKLOADS[workflow]
    return [
        {"id": f"r{i}", "sequence": rna(lengths[i % len(lengths)], i)}
        for i in range(count)
    ]


def timed(
    workflow: str, batch: list[dict[str, Any]], device: str, precision: str | None
) -> tuple[float, dict[str, Any]]:
    start = time.perf_counter()
    result = predictions.predict_batch(
        workflow, MODEL, [dict(r) for r in batch], device=device, precision=precision
    )
    return time.perf_counter() - start, result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--records", type=int, default=300)
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report: dict[str, Any] = {
        "model": MODEL,
        "device": args.device,
        "records": args.records,
        "repeats": args.repeats,
        "workloads": {},
    }
    for workflow in WORKLOADS:
        batch = records(workflow, args.records)
        rows: dict[str, Any] = {}
        # None: Studio's default, the card's BF16 on an accelerator (one record per pass).
        for label, precision in (("default", None), ("float32", "float32")):
            one = [
                timed(workflow, batch[:1], args.device, precision)[0]
                for _ in range(args.repeats)
            ]
            full = []
            ran = {}
            for _ in range(args.repeats):
                seconds, result = timed(workflow, batch, args.device, precision)
                full.append(seconds)
                ran = {
                    "precision": result.get("precision"),
                    "precision_source": result.get("precision_source"),
                }
            fixed, total = statistics.median(one), statistics.median(full)
            per_record = (total - fixed) / (len(batch) - 1)
            rows[label] = {
                **ran,
                "one_record_s": one,
                "all_records_s": full,
                "median_one_record_s": fixed,
                "median_all_records_s": total,
                "per_record_s": per_record,
                "records_per_s_excluding_fixed_cost": 1 / per_record
                if per_record > 0
                else None,
                "records_per_s_end_to_end": len(batch) / total,
            }
            print(
                workflow,
                label,
                json.dumps(
                    {
                        k: v
                        for k, v in rows[label].items()
                        if "median" in k or "per" in k or "precision" in k
                    }
                ),
                flush=True,
            )
        rows["per_record_cost_ratio_default_to_float32"] = (
            rows["default"]["per_record_s"] / rows["float32"]["per_record_s"]
        )
        rows["lengths"] = sorted({len(r["sequence"]) for r in batch})
        report["workloads"][workflow] = rows
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
