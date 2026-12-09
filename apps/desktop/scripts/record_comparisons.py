"""Record the Compare page's development fixture from the runtime's own comparison code.

The desktop fixture (apps/desktop/src/fixture/runtime.ts) answers ``bench.compare`` for its "Probe benchmark"
project with results recorded here, so every number and sentence the page shows in development and in the
Playwright specs is the runtime's. This script defines the project's datasets (record IDs, targets, groups and
predefined splits; the fixture adds the sequences) and its finished training jobs (split, held-out predictions),
runs ``isd_studio.reports`` on every comparison the fixture can be asked for (each ordering of each set of
comparable heads, with each analysis unit), and writes all of it as JSON between the markers in runtime.ts.

Run it from the repository root after any change to the comparison statistics or wording, and commit the result:

    uv run --no-sync python apps/desktop/scripts/record_comparisons.py

``--check`` writes nothing and fails when runtime.ts differs from what the runtime records now.
"""

from __future__ import annotations

import argparse
import json
import random
import sys
from itertools import permutations
from pathlib import Path
from typing import Any

from isd_studio import reports
from isd_studio.jobs import JobContext

FIXTURE = Path(__file__).resolve().parents[1] / "src" / "fixture" / "runtime.ts"
BEGIN = "\t// <recorded-comparisons>\n"
END = "\t// </recorded-comparisons>\n"
CONTEXT = JobContext("cpu", None, lambda *_: None)
# Every recorded comparison is computed with this seed. The fixture returns the requested seed in its place,
# which changes nothing because every recorded p-value is exact (checked below), so no random sign pattern is drawn.
SEED = 42
UNITS: tuple[reports.UnitChoice, ...] = ("split", "record", "group")
IDENTITY = "aligned identity over the shorter sequence"
FRACTIONS = "target fractions train=0.7, validation=0.15, remainder test."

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

    One component of 7 records, two of 3, two of 2 and 23 single records.
    """
    rng = random.Random(6)
    ids = [f"apt-{i + 1:03d}" for i in range(40)]
    rows = [
        [i, rng.randint(60, 110), None, f"{rng.uniform(5, 9):.2f}", None, None]
        for i in ids
    ]
    shuffled = ids[:]
    rng.shuffle(shuffled)
    sizes = [7, 3, 3, 2, 2] + [1] * 23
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
    # two components of 3 and six other single records.
    held = {
        7: components[0] + [r for c in singles[:5] for r in c],
        5: components[1] + components[2] + [r for c in singles[5:11] for r in c],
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
    assert all(p["p_value_exact"] in (None, True) for p in primaries), (
        "a recorded p-value depends on the seed"
    )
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


def record() -> dict[str, Any]:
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
                    key = f"{unit}:{','.join(map(str, ordered))}"
                    if "error" in out:
                        comparisons[key] = {"error": out["error"]}
                        continue
                    comparisons[key] = {
                        "uncertainty": put("uncertainty", out["uncertainty"]),
                        "primary": [put("primary", p) for p in out["primaries"]],
                        "warnings": [put("sentence", w) for w in out["warnings"]],
                    }
    return {
        "datasets": datasets,
        "heads": heads,
        "comparisons": comparisons,
        "uncertainty": tables["uncertainty"],
        "primary": tables["primary"],
        "sentences": tables["sentence"],
    }


def _dataset(dataset: dict[str, Any]) -> str:
    """A dataset with one record per line."""
    fields = json.dumps({k: v for k, v in dataset.items() if k != "records"})[:-1]
    rows = ",\n".join(f"\t\t\t\t{json.dumps(r)}" for r in dataset["records"])
    return f'{fields}, "records": [\n{rows}\n\t\t\t]}}'


def render(recorded: dict[str, Any]) -> str:
    """The block between the markers: one JSON value per line, ASCII only (other characters as \\u escapes)."""
    lines = [
        BEGIN,
        "\t// Written by apps/desktop/scripts/record_comparisons.py from isd_studio.reports. Do not edit by hand;\n",
        "\t// run the script again after any change to the comparison statistics or wording.\n",
        "\t// biome-ignore format: generated\n",
        "\tconst RECORDED: Recorded = {\n",
    ]
    for key, value in recorded.items():
        if isinstance(value, dict):
            show = _dataset if key == "datasets" else json.dumps
            items = [f"\t\t\t{json.dumps(k)}: {show(v)}" for k, v in value.items()]
            body = "{\n" + ",\n".join(items) + "\n\t\t}"
        else:
            body = (
                "[\n" + ",\n".join(f"\t\t\t{json.dumps(v)}" for v in value) + "\n\t\t]"
            )
        lines.append(f"\t\t{json.dumps(key)}: {body},\n")
    lines += ["\t};\n", END]
    return "".join(lines)


def block(text: str) -> tuple[int, int]:
    start, end = text.index(BEGIN), text.index(END)
    return start, end + len(END)


def main() -> int:
    parser = argparse.ArgumentParser(description="Record the Compare fixture.")
    parser.add_argument(
        "--check", action="store_true", help="fail if runtime.ts is out of date"
    )
    args = parser.parse_args()
    text = FIXTURE.read_text(encoding="utf-8")
    start, end = block(text)
    fresh = render(record())
    if args.check:
        if text[start:end] != fresh:
            print(
                f"{FIXTURE} is out of date: run {Path(__file__).name} again",
                file=sys.stderr,
            )
            return 1
        return 0
    FIXTURE.write_text(text[:start] + fresh + text[end:], encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
