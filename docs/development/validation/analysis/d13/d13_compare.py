"""D13: summarise repeated probe runs per row: values, deviations, first differing stage.

Run with Studio's interpreter: python d13_compare.py --repo CHECKOUT RUNDIR [RUNDIR ...] --out summary.json

Each RUNDIR holds run folders ``t<threads>-r<i>/<case>/`` written by the d13 job, with
``studio-real.json``/``studio-real-out.json`` (Studio's worker as Studio starts it),
``studio.json`` (the same code in an instrumented process) and ``reference.json``/
``reference-out.json`` (the gate's reference operation, against the real Studio output).

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
from typing import Any

LIMITS = {
    "nucleotide rows": 2e-4,
    "sequence mean": 2e-4,
    "pooling consistency": 1e-5,
    "attention": 1e-5,
    "stage RMS": 1e-5,
}


def load(path: Path, name: str) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def rows_for(case: str, studio: Any, ref: Any, gate: Any) -> dict[str, Any]:
    if case.startswith("embed"):
        return {
            "nucleotide rows": ref["nucleotide"]["max_abs"],
            "sequence mean": ref["sequence"]["max_abs"],
            "pooling consistency": ref["pooling_consistency"]["max_abs"],
        }
    if case.startswith("atlas"):
        rule = gate.helper_agreement(
            studio["activations"],
            ref["helper_track"],
            ref["helper_bound"],
            ref["helper_flip"],
        )
        return {
            "activations ok": rule["ok"],
            "activations max_abs": rule["max_abs"],
            "activations gap/bound": rule["ratio"],
            "reference peak": ref["peak"],
            "attention": ref["attention"]["max_abs"],
            "stage RMS": ref["stages"]["max_abs"],
        }
    if case.startswith("published"):
        up = ref["rows"][0]
        rule = gate.helper_agreement(
            studio["activations"], up["track"], up["bound"], up["flip"]
        )
        return {
            "helper ok": rule["ok"],
            "helper max_abs": rule["max_abs"],
            "helper gap/bound": rule["ratio"],
            "positions over": rule["violations"],
            "Studio peak": round(max(studio["activations"]), 4),
            "helper peak": round(up["peak"], 4),
        }
    if case.startswith("lead1"):
        text = json.dumps([r["comparisons"] for r in ref], sort_keys=True)
        cpu = [r["comparisons"].get("cpu/bfloat16 vs cpu/float32", {}) for r in ref]
        return {
            "comparisons digest": hashlib.sha256(text.encode()).hexdigest()[:16],
            "threshold flips": sum(c.get("threshold_flips", 0) for c in cpu),
            "threshold calls": sum(c.get("threshold_calls", 0) for c in cpu),
            "topk jaccard min": min(c.get("topk_jaccard_min", 1.0) for c in cpu),
        }
    return {}


def first_difference(stages: list[dict[str, Any]], modal: list[dict[str, Any]]) -> Any:
    for i, (a, b) in enumerate(zip(stages, modal, strict=False)):
        if a["sha"] != b["sha"]:
            return {
                "index": i,
                "stage": a["stage"],
                "module": a["module"],
                "shape": a["shape"],
                "dtype": a["dtype"],
                "this": [a["min"], a["max"], a["mean"]],
                "usual": [b["min"], b["max"], b["mean"]],
            }
    if len(stages) != len(modal):
        return {"index": min(len(stages), len(modal)), "stage": "length differs"}
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("rundirs", type=Path, nargs="+")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    gate = load(args.repo / "packaging/check_scientific_validation.py", "gate")
    runs: list[dict[str, Any]] = []
    for rundir in args.rundirs:
        for run in sorted(p for p in rundir.glob("t*-r*") if p.is_dir()):
            for case_dir in sorted(p for p in run.iterdir() if p.is_dir()):
                case = case_dir.name
                entry: dict[str, Any] = {
                    "machine": rundir.name,
                    "run": run.name,
                    "case": case,
                }
                try:
                    reports = {
                        p: json.loads((case_dir / f"{p}.json").read_text())
                        for p in ("studio-real", "studio", "reference")
                        if (case_dir / f"{p}.json").exists()
                    }
                    for p, rep in reports.items():
                        entry[f"{p} output"] = rep["repeats"][0]["output"]
                        entry[f"{p} stages"] = rep["repeats"][0]["stages"]
                        entry[f"{p} threads"] = rep["environment"]["threads"]
                    studio_out = (
                        json.loads((case_dir / "studio-real-out.json").read_text())
                        if (case_dir / "studio-real-out.json").exists()
                        else None
                    )
                    ref_out = json.loads((case_dir / "reference-out.json").read_text())
                    entry["rows"] = rows_for(case, studio_out, ref_out, gate)
                except Exception as error:  # noqa: BLE001 - a broken run is reported
                    entry["error"] = repr(error)[:300]
                runs.append(entry)
    summary: dict[str, Any] = {}
    for case in sorted({r["case"] for r in runs}):
        mine = [r for r in runs if r["case"] == case]
        out: dict[str, Any] = {
            "runs": len(mine),
            "errors": sum("error" in r for r in mine),
        }
        for p in ("studio-real", "studio", "reference"):
            outputs = [r.get(f"{p} output") for r in mine if f"{p} output" in r]
            if not outputs:
                continue
            modal, count = collections.Counter(outputs).most_common(1)[0]
            modal_stages = next(
                r[f"{p} stages"] for r in mine if r.get(f"{p} output") == modal
            )
            deviating = [
                {
                    "machine": r["machine"],
                    "run": r["run"],
                    "first differing stage": first_difference(
                        r[f"{p} stages"], modal_stages
                    )
                    if r[f"{p} stages"]
                    else "not instrumented",
                }
                for r in mine
                if f"{p} output" in r and r[f"{p} output"] != modal
            ]
            out[p] = {
                "distinct outputs": len(set(outputs)),
                "modal count": count,
                "deviating": deviating,
            }
        values: dict[str, collections.Counter[str]] = collections.defaultdict(
            collections.Counter
        )
        for r in mine:
            for k, v in r.get("rows", {}).items():
                values[k][json.dumps(v)] += 1
        out["row values"] = {k: dict(v) for k, v in values.items()}
        out["per run"] = [
            {
                "machine": r["machine"],
                "run": r["run"],
                **r.get("rows", {}),
                **({"error": r["error"]} if "error" in r else {}),
            }
            for r in mine
        ]
        summary[case] = out
    args.out.write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
    for case, out in summary.items():
        print(f"== {case}: {out['runs']} runs, {out['errors']} errors")
        for p in ("studio-real", "studio", "reference"):
            if p in out:
                print(
                    f"  {p}: {out[p]['distinct outputs']} distinct outputs; "
                    f"{len(out[p]['deviating'])} deviating"
                )
                for d in out[p]["deviating"]:
                    print(
                        "    ",
                        d["machine"],
                        d["run"],
                        json.dumps(d["first differing stage"])[:300],
                    )
        for k, v in out["row values"].items():
            print(f"  {k}: {v}")


if __name__ == "__main__":
    main()
