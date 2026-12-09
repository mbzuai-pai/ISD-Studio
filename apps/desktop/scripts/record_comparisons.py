"""Record the Compare page's development fixture from the runtime's own comparison code.

The desktop fixture (apps/desktop/src/fixture/runtime.ts) answers ``bench.compare`` for its "Probe benchmark"
project from comparisons.json, which this script writes, so every number and sentence the page shows in development
and in the Playwright specs is the runtime's. The script defines the project's synthetic inputs: its datasets (record
IDs, targets, groups and predefined splits; the fixture adds the sequences), its finished training jobs (split, units,
held-out predictions) and the comparison jobs of its demo. It runs ``isd_studio.reports`` on every comparison the
fixture can be asked for (each ordering of each set of comparable heads, with each analysis unit) and writes the
inputs and results to comparisons.json. Nothing comes from a model: it needs no network, models or desktop build.

Run it from the repository root after any change to the comparison statistics or wording, and commit the result:

    uv run --no-sync python apps/desktop/scripts/record_comparisons.py

``--check`` writes nothing and fails when comparisons.json differs from what the runtime records now, or when the
demo stops covering a state the page shows. tests/test_reports.py runs the same check.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import sys
from collections.abc import Iterator
from itertools import permutations
from pathlib import Path
from typing import Any

from isd_studio import reports
from isd_studio.jobs import JobContext

OUTPUT = Path(__file__).resolve().parents[1] / "src" / "fixture" / "comparisons.json"
COMMAND = "uv run --no-sync python apps/desktop/scripts/record_comparisons.py"
CONTEXT = JobContext("cpu", None, lambda *_: None)
# Every recorded comparison is computed with this seed. Where every p-value is exact, no random sign pattern is
# drawn and the seed changes only the result's `seed`, so the fixture answers any seed with the recording. Where one is
# estimated from random sign patterns, the comparison is recorded under its key with "@42" and answers only that seed.
SEED = 42
UNITS: tuple[reports.UnitChoice, ...] = ("split", "record", "group")
IDENTITY = "aligned identity over the shorter sequence"
FRACTIONS = "target fractions train=0.7, validation=0.15, remainder test."
# The comparison jobs of the demo, newest first: job, training jobs (reference first), name, unit, status. A failed
# one is refused before anything is computed (here: different held-out records). The demo's oldest comparison, #31,
# was stored by Studio 0.5, which the runtime no longer is: runtime.ts writes it by hand.
DEMO: list[tuple[int, list[int], str, reports.UnitChoice, str]] = [
    (40, [21, 22, 23], "Rfam families · three heads", "split", "succeeded"),
    (39, [21, 22, 23], "Rfam families · by family", "group", "succeeded"),
    (38, [29, 30], "Aptamer heads · 0.5 splits", "split", "succeeded"),
    (37, [27, 28], "Aptamer heads · records", "record", "succeeded"),
    (36, [27, 28], "Aptamer heads", "split", "succeeded"),
    (35, [24, 25], "GC fraction · by cluster", "group", "succeeded"),
    (34, [24, 25], "GC fraction heads", "split", "succeeded"),
    (33, [24, 25], "GC fraction rerun", "split", "running"),
    (32, [21, 26], "Split check", "split", "failed"),
]

# Dataset 4: Rfam-style classes, six families, a predefined split.
CLASSES = [
    ("tRNA", 72, 78),
    ("5S rRNA", 110, 120),
    ("snoRNA", 64, 98),
    ("miRNA precursor", 60, 86),
    ("riboswitch", 88, 118),
]


def _families() -> list[list[Any]]:
    rng = random.Random(4)
    rows = []
    for i in range(120):
        name, low, high = CLASSES[i % len(CLASSES)]
        split = "train" if i < 72 else "validation" if i < 88 else "test"
        rows.append(
            [
                f"fam-{i + 1:03d}",
                rng.randint(low, high),
                None,
                name,
                f"family-{1 + i % 6}",
                split,
            ]
        )
    return rows


def _gc() -> list[list[Any]]:
    """Dataset 5: the GC fraction of each sequence; the fixture writes a sequence with exactly ``gc`` G or C."""
    rng = random.Random(5)
    rows = []
    for i in range(30):
        length = rng.randint(48, 87)
        gc = rng.randint(round(0.3 * length), round(0.7 * length))
        split = "train" if i < 20 else "validation" if i < 24 else "test"
        rows.append(
            [
                f"gc-{i + 1:03d}",
                length,
                gc,
                f"{gc / length:.4f}",
                f"cluster-{1 + i % 3}",
                split,
            ]
        )
    return rows


def _aptamers() -> tuple[list[list[Any]], list[list[str]]]:
    """Dataset 6: binding affinities without group labels, and its components at aligned identity >= 0.8.

    One component of 7 records, two of 3, two of 2 and 63 single records.
    """
    rng = random.Random(6)
    ids = [f"apt-{i + 1:03d}" for i in range(80)]
    rows = [
        [i, rng.randint(60, 110), None, f"{rng.uniform(5, 9):.2f}", None, None]
        for i in ids
    ]
    shuffled = ids[:]
    rng.shuffle(shuffled)
    sizes = [7, 3, 3, 2, 2] + [1] * 63
    components, start = [], 0
    for size in sizes:
        components.append(sorted(shuffled[start : start + size]))
        start += size
    return rows, components


def _units(components: list[list[str]], threshold: float) -> dict[str, Any]:
    """bench._units for a similarity split: units numbered in the order of their first record by ID."""
    ordered = sorted(components, key=min)
    sizes: dict[int, int] = {}
    for c in ordered:
        sizes[len(c)] = sizes.get(len(c), 0) + 1
    return {
        "rule": IDENTITY,
        "rule_version": 1,
        "threshold": threshold,
        "count": len(ordered),
        "largest": max(sizes),
        "sizes": {str(k): sizes[k] for k in sorted(sizes, reverse=True)},
        "record_unit": dict(sorted((r, n) for n, c in enumerate(ordered) for r in c)),
    }


def _project() -> tuple[dict[str, Any], dict[str, Any]]:
    """The datasets and the finished training jobs of the fixture's "Probe benchmark" project."""
    families, gc = _families(), _gc()
    aptamers, components = _aptamers()
    datasets = {
        "4": {
            "name": "rfam-families.csv",
            "task": "classification",
            "records": families,
        },
        "5": {"name": "gc-fraction.csv", "task": "regression", "records": gc},
        "6": {
            "name": "aptamer-affinity.csv",
            "task": "regression",
            "records": aptamers,
        },
    }
    singles = [c for c in components if len(c) == 1]
    # The similarity split with seed 7 holds out the component of 7 and five single records; seed 5 holds out the
    # two components of 3 and 30 other single records: 36 records, enough for a Monte Carlo p-value (more than 30
    # units with real-valued differences).
    held = {
        7: components[0] + [r for c in singles[:5] for r in c],
        5: components[1] + components[2] + [r for c in singles[5:35] for r in c],
    }
    rng = random.Random(46)
    shuffled = [r[0] for r in families]
    rng.shuffle(shuffled)
    held_random = sorted(shuffled[:32])
    # job, dataset, name, architecture, depth, strategy, seed, skill, units recorded by the split
    specs: list[tuple[int, int, str, str, int, str, int, float, bool]] = [
        (21, 4, "Linear probe", "linear", 12, "predefined", 42, 0.78, False),
        (22, 4, "MLP probe", "mlp", 12, "predefined", 42, 0.84, False),
        (23, 4, "Linear probe · layer 6", "linear", 6, "predefined", 42, 0.72, False),
        (24, 5, "GC linear", "linear", 12, "predefined", 42, 0.03, False),
        (25, 5, "GC MLP", "mlp", 12, "predefined", 42, 0.06, False),
        (26, 4, "Linear probe · random split", "linear", 12, "random", 7, 0.8, False),
        (27, 6, "Aptamer linear", "linear", 12, "similarity", 7, 0.45, True),
        (28, 6, "Aptamer MLP", "mlp", 12, "similarity", 7, 0.3, True),
        (
            29,
            6,
            "Aptamer linear · 0.5 split",
            "linear",
            12,
            "similarity",
            5,
            0.45,
            False,
        ),
        (30, 6, "Aptamer MLP · 0.5 split", "mlp", 12, "similarity", 5, 0.3, False),
    ]
    heads: dict[str, Any] = {}
    for (
        job,
        dataset,
        name,
        architecture,
        depth,
        strategy,
        seed,
        skill,
        recorded,
    ) in specs:
        rows = datasets[str(dataset)]["records"]
        if strategy == "predefined":
            test = sorted(r[0] for r in rows if r[5] == "test")
            validation = sum(1 for r in rows if r[5] == "validation")
            protocol = "held-out test split, fixed before training"
        elif strategy == "random":
            test, validation = held_random, round(len(rows) * 0.15)
            protocol = f"Seeded record split; {FRACTIONS}"
        else:
            test, validation = sorted(held[seed]), round(len(rows) * 0.15)
            protocol = (
                f"Connected components of {IDENTITY} >= 0.8 (semi-global edit distance, rule version 1): "
                f"{len(components)} components, largest 7 of {len(rows)} records; {FRACTIONS}"
            )
        split: dict[str, Any] = {
            "strategy": strategy,
            "seed": seed,
            "counts": {
                "train": len(rows) - len(test) - validation,
                "validation": validation,
                "test": len(test),
            },
            "protocol": protocol,
        }
        if recorded:
            split["units"] = _units(components, 0.8)
        target = {r[0]: r[3] for r in rows}
        draw = random.Random(f"{job}:{name}")
        if datasets[str(dataset)]["task"] == "classification":
            names = [c[0] for c in CLASSES]
            predictions: list[Any] = []
            for i in test:
                wrong = [n for n in names if n != target[i]]
                predictions.append(
                    target[i] if draw.random() < skill else draw.choice(wrong)
                )
        else:
            predictions = [
                round(float(target[i]) + draw.gauss(0, skill), 4) for i in test
            ]
        heads[str(job)] = {
            "dataset": dataset,
            "name": name,
            "architecture": architecture,
            "depth": depth,
            "split": split,
            "held_out": test,
            "predictions": predictions,
        }
    return datasets, heads


def _compare(
    datasets: dict[str, Any],
    heads: dict[str, Any],
    job_ids: list[int],
    unit: reports.UnitChoice,
) -> dict[str, Any]:
    """reports.compare_job without the job queue or files: the result's uncertainty, primaries and warnings."""
    first = heads[str(job_ids[0])]
    dataset = datasets[str(first["dataset"])]
    task = dataset["task"]
    ids = first["held_out"]
    target = {r[0]: r[3] for r in dataset["records"]}
    truth: list[str | float] = [
        target[i] if task == "classification" else float(target[i]) for i in ids
    ]
    candidates = [
        {
            "job_id": job,
            "name": heads[str(job)]["name"],
            "task": task,
            "split": {
                **heads[str(job)]["split"],
                "dataset_fingerprint": f"fixture-{first['dataset']}",
            },
        }
        for job in job_ids
    ]
    predictions = [heads[str(job)]["predictions"] for job in job_ids]
    data: Any = {r[0]: {"group": r[4] or ""} for r in dataset["records"]}
    request = reports.CompareRequest(
        job_ids=job_ids, name="Recorded", unit=unit, seed=SEED
    )
    try:
        chosen = reports._analysis_unit(request.analysis_unit, candidates, ids, data)
    except ValueError as exc:
        return {"error": str(exc)}
    summary = reports._summary(
        request, 4, candidates, ids, truth, predictions, chosen, CONTEXT
    )
    primaries = [c["primary"] for c in summary["candidates"]]
    return {
        "uncertainty": summary["uncertainty"],
        "primaries": primaries,
        "warnings": summary["warnings"],
    }


def _groups(heads: dict[str, Any]) -> list[list[int]]:
    """Training jobs that can be compared: the same dataset and the same held-out records."""
    groups: dict[tuple[int, tuple[str, ...]], list[int]] = {}
    for job, head in heads.items():
        groups.setdefault((head["dataset"], tuple(head["held_out"])), []).append(
            int(job)
        )
    return [sorted(g) for g in groups.values() if len(g) > 1]


def _key(unit: str, job_ids: list[int], seed: int | None = None) -> str:
    """The fixture's key: unit and training jobs, and the seed when the result depends on it."""
    key = f"{unit}:{','.join(map(str, job_ids))}"
    return key if seed is None else f"{key}@{seed}"


def _seeded(out: dict[str, Any]) -> bool:
    """Whether a p-value was estimated from random sign patterns, so the result depends on the seed."""
    return any(p["p_value_exact"] is False for p in out.get("primaries", []))


def record() -> dict[str, Any]:
    """Everything comparisons.json holds: the demo's inputs, then every comparison's result."""
    datasets, heads = _project()
    tables: dict[str, list[Any]] = {"uncertainty": [], "primary": [], "sentence": []}
    index: dict[str, dict[str, int]] = {k: {} for k in tables}

    def put(table: str, value: Any) -> int:
        key = json.dumps(value, sort_keys=True)
        if key not in index[table]:
            index[table][key] = len(tables[table])
            tables[table].append(value)
        return index[table][key]

    comparisons: dict[str, Any] = {}
    for group in _groups(heads):
        for size in range(2, len(group) + 1):
            for ordered in permutations(group, size):
                for unit in UNITS:
                    out = _compare(datasets, heads, list(ordered), unit)
                    key = _key(unit, list(ordered), SEED if _seeded(out) else None)
                    if "error" in out:
                        comparisons[key] = {"error": out["error"]}
                        continue
                    comparisons[key] = {
                        "uncertainty": put("uncertainty", out["uncertainty"]),
                        "primary": [put("primary", p) for p in out["primaries"]],
                        "warnings": [put("sentence", w) for w in out["warnings"]],
                    }
    demo = [
        {"job": job, "job_ids": ids, "name": name, "unit": unit, "status": status}
        for job, ids, name, unit, status in DEMO
    ]
    return {
        "_generated": (
            "Written by apps/desktop/scripts/record_comparisons.py from isd_studio.reports; do not edit. "
            f"Regenerate from the repository root with: {COMMAND}"
        ),
        "datasets": datasets,
        "heads": heads,
        "demo": demo,
        "comparisons": comparisons,
        "uncertainty": tables["uncertainty"],
        "primary": tables["primary"],
        "sentences": tables["sentence"],
    }


def uncovered(recorded: dict[str, Any]) -> list[str]:
    """Comparison states the page shows that no finished demo comparison has, and demo comparisons not recorded."""
    seen: set[str] = set()
    out = []
    for d in recorded["demo"]:
        if d["status"] != "succeeded":
            continue
        found = recorded["comparisons"]
        result = found.get(_key(d["unit"], d["job_ids"])) or found.get(
            _key(d["unit"], d["job_ids"], SEED)
        )
        if result is None:
            out.append(f"demo comparison #{d['job']} is not recorded")
            continue
        if "error" in result:
            out.append(f"demo comparison #{d['job']} is refused: {result['error']}")
            continue
        u = recorded["uncertainty"][result["uncertainty"]]
        heads = [recorded["heads"][str(j)] for j in d["job_ids"]]
        seen.add(f"task {recorded['datasets'][str(heads[0]['dataset'])]['task']}")
        for quantity in ("estimate", "difference"):
            status = u[quantity]["status"]
            if u[quantity]["conservative"]:
                status = "labelled and conservative"
            seen.add(f"{quantity} {status}")
            if u[quantity]["withheld_because"]:
                seen.add(f"withheld because {u[quantity]['withheld_because']}")
        seen.add(f"unit from {u['unit_source']}")
        if (u["unit"], u["unit_source"]) == ("record", "requested") and any(
            "units" in h["split"] for h in heads
        ):
            seen.add("record unit requested on a grouped split")
        if len(d["job_ids"]) > 2:
            seen.add("several candidates")
        for k in result["primary"][1:]:
            exact = recorded["primary"][k]["p_value_exact"]
            seen.add("exact p-value" if exact else "estimated p-value")
    wanted = [
        "task classification",
        "task regression",
        *(
            f"{q} {s}"
            for q in ("estimate", "difference")
            for s in (
                "labelled",
                "labelled and conservative",
                "approximate",
                "withheld",
            )
        ),
        "withheld because dominant unit",
        "withheld because few effective units",
        "withheld because low simulated coverage",
        "unit from split",
        "unit from requested",
        "unit from fallback",
        "record unit requested on a grouped split",
        "several candidates",
        "exact p-value",
        "estimated p-value",
    ]
    # The simulation gives no score interval either state: one head's RMSE is never reported, and no accuracy
    # interval's lowest coverage reaches the conservative limit. The differences show both, with the same headers
    # and cells.
    optional = {"estimate approximate", "estimate labelled and conservative"}
    return out + [
        f"no finished demo comparison shows: {s}"
        for s in wanted
        if s not in seen and s not in optional
    ]


# Numbers are compared within floating-point rounding, everything else exactly. The intervals go through lgamma,
# log, log1p and exp (beta and t quantiles, the jackknife on log MSE), which C libraries round differently in the last
# bits: macOS and Linux differ there. Arithmetic, sqrt and fsum are correctly rounded everywhere, so p-values, shares,
# effective units and every number inside a sentence are identical across platforms, and sentences are compared
# exactly. With those four functions off by up to 5 ulps (deterministic in their inputs, as a C library is), no
# recorded number moved by more than 2.3e-14 relative, and nothing else moved. REL_TOL is about 40 times that and
# still six orders of magnitude below the six significant digits report.md shows, so a real change fails the check;
# ABS_TOL covers numbers at or near zero.
REL_TOL = 1e-12
ABS_TOL = 1e-14


def _results(recorded: dict[str, Any]) -> dict[str, Any]:
    """Every comparison's result with its table entries filled in, so that results are compared, not table layout."""
    out: dict[str, Any] = {}
    for key, c in recorded["comparisons"].items():
        out[key] = (
            c
            if "error" in c
            else {
                "uncertainty": recorded["uncertainty"][c["uncertainty"]],
                "primary": [recorded["primary"][k] for k in c["primary"]],
                "warnings": [recorded["sentences"][k] for k in c["warnings"]],
            }
        )
    return out


def _differences(a: Any, b: Any, path: str = "") -> Iterator[str]:
    """Where two JSON values differ: numbers beyond rounding, anything else at all."""
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(a.keys() | b.keys()):
            if k not in a or k not in b:
                yield f"{path}.{k} (only in one)"
            else:
                yield from _differences(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            yield f"{path} (length {len(a)} vs {len(b)})"
        for i, (x, y) in enumerate(zip(a, b, strict=False)):
            yield from _differences(x, y, f"{path}[{i}]")
    elif isinstance(a, float) and isinstance(b, float):
        if not math.isclose(a, b, rel_tol=REL_TOL, abs_tol=ABS_TOL):
            yield f"{path} ({a!r} vs {b!r})"
    elif type(a) is not type(b) or a != b:
        yield f"{path} ({a!r} vs {b!r})"


def problems() -> list[str]:
    """Why comparisons.json is out of date, or why the demo misses a state; empty when it is current."""
    fresh = record()
    out = uncovered(fresh)
    try:
        stored = json.loads(OUTPUT.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return [*out, f"{OUTPUT.name} is missing: run {COMMAND}"]
    inputs = ("_generated", "datasets", "heads", "demo")
    found = [
        *_differences(
            {k: stored.get(k) for k in inputs}, {k: fresh[k] for k in inputs}
        ),
        *_differences(_results(stored), _results(fresh), ".comparisons"),
    ]
    if found:
        shown = "; ".join(found[:5]) + (
            f"; and {len(found) - 5} more" if len(found) > 5 else ""
        )
        out.append(
            f"{OUTPUT.name} differs from what the runtime records now ({shown}): run {COMMAND}"
        )
    return out


def render(recorded: dict[str, Any]) -> str:
    """comparisons.json: one JSON value per line (a dataset's records one per line), ASCII only."""

    def dataset(d: dict[str, Any]) -> str:
        fields = json.dumps({k: v for k, v in d.items() if k != "records"})[:-1]
        rows = ",\n".join(f"\t\t\t{json.dumps(r)}" for r in d["records"])
        return f'{fields}, "records": [\n{rows}\n\t\t]}}'

    parts = []
    for key, value in recorded.items():
        if isinstance(value, dict):
            show = dataset if key == "datasets" else json.dumps
            items = [f"\t\t{json.dumps(k)}: {show(v)}" for k, v in value.items()]
            body = "{\n" + ",\n".join(items) + "\n\t}"
        elif isinstance(value, list):
            body = "[\n" + ",\n".join(f"\t\t{json.dumps(v)}" for v in value) + "\n\t]"
        else:
            body = json.dumps(value)
        parts.append(f"\t{json.dumps(key)}: {body}")
    return "{\n" + ",\n".join(parts) + "\n}\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Record the Compare fixture.")
    parser.add_argument(
        "--check", action="store_true", help=f"fail if {OUTPUT.name} is out of date"
    )
    args = parser.parse_args()
    if args.check:
        found = problems()
        for p in found:
            print(p, file=sys.stderr)
        return 1 if found else 0
    recorded = record()
    missing = uncovered(recorded)
    if missing:
        for p in missing:
            print(p, file=sys.stderr)
        return 1
    OUTPUT.write_text(render(recorded), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
