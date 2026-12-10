"""Coverage and error rates of the intervals and tests Studio's comparison report ships.

Validation finding D2 showed that the paired percentile bootstrap of Studio 0.5 covers far
less than its 95% label with few held-out units (bootstrap_methods.py). This script measures
what replaced it, by calling Studio's own implementation (``isd_studio.comparison_stats``)
on every simulated test set, next to the percentile bootstrap. It writes the coverage table
from which Studio decides, for each task, quantity and effective number of units, whether an
interval keeps its 95% label, is reported as approximate, or is not reported
(``comparison_stats.COVERAGE``; a CI test checks that the two agree).

    uv run --no-sync --with numpy python \\
        docs/development/validation/analysis/comparison_methods.py [--sets 2000] [--json out.json]

Two heads, the reference A and the candidate B, are scored on the same held-out records,
which fall into G units (G = 5, 10, 20, 30, 50 and 100). Unit sizes ("shapes"):

* records: one record per unit;
* small: 1, 2, ..., 7 records, repeating (mean 4);
* equal20, equal100: 20 or 100 records per unit (equal100 only up to 30 units);
* skewed: quantiles of a log-normal distribution with median 3 and log-scale SD 1.5 (a few
  large units and many small ones, as similarity components tend to be);
* giant: one unit of 100 records, the others 1, 2, ..., 7 (the largest unit holds 74% of the
  records at 10 units and 20% at 100).

Beyond 5 to 100 units, mixed shapes put a few medium or large units among many single
records, from 8 to 223 effective units ("mixed:k*m+s" is k units of m records and s
singletons): 3*60+120, 5*20+50, 5*40+200, 1*100+400, 10*10+100, 20*15+400, 10*10+300,
20*20+800 and 1*100+1500; and the skewed shape is also simulated with 300 and 1,000 units.
In cells with more than 100 units the exact test, whose Monte Carlo cost grows with the
units, is run on the first 200 test sets of each kind; every interval is run on all of them.

Records in a unit are related: intra-class correlation 0.05, 0.5 or 0.9 on the error (or the
latent) scale. Kish's effective number of units, (sum of sizes)^2 / sum of squared sizes, is
recorded for every cell.

Regression (primary metric RMSE): A's and B's errors have correlated unit effects
(correlation 0.3) and record effects (0.7), with SDs 1.0 and 1.2 [true RMSE difference 0.2
times the scale's root mean square]; null: both 1.0. Error distributions: gaussian; t5 and
t3, a Student t scale per record shared by both heads (some records are hard for every
head); t3_group, one t3 scale per unit. A further null, unequal_shape (records only): A's
errors N(0, 1), B's 0.6 + 0.8 N(0, 1), equal mean squared error but not exchangeable heads.

Classification (primary metric accuracy): correctness follows a latent Gaussian with the
unit effect; B makes the same call as A's latent draw except for 20% of records, drawn
afresh. Accuracies (A, B): (0.50, 0.55), (0.80, 0.85), (0.95, 0.97), (0.99, 0.995); null:
B as accurate as A.

Every cell is analysed with its own units, as Studio does by default. A contrast section
analyses grouped records as independent records. Coverage is measured on the non-null sets;
the rate at which a difference interval excludes 0 and the test rejects at the 5% level on
the null sets.

It runs in Studio's interpreter and computes with no model and no PyTorch, so the MKL
first-call guard (D13) does not apply.
"""

import argparse
import json
import math
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from statistics import NormalDist
from typing import Any

import numpy as np

from isd_studio import comparison_stats as cs

SIZES = list(cs.SIMULATED_UNITS)
BOOTSTRAP = 1000
SHAPES = ["records", "small", "equal20", "equal100", "skewed", "giant"]
ICCS = [0.05, 0.5, 0.9]
ERRORS = ["gaussian", "t5", "t5_group", "t3", "t3_group"]
# The regression label envelope: errors whose squared values have finite variance. The t3
# conditions (infinite fourth moment) are simulated and tabulated outside it.
ENVELOPE = {"gaussian", "t5", "t5_group", "unequal_shape"}
ACCURACIES = [(0.50, 0.55), (0.80, 0.85), (0.95, 0.97), (0.99, 0.995)]


MIXED = [
    "mixed:3*60+120",
    "mixed:5*20+50",
    "mixed:5*40+200",
    "mixed:1*100+400",
    "mixed:10*10+100",
    "mixed:20*15+400",
    "mixed:10*10+300",
    "mixed:20*20+800",
    "mixed:1*100+1500",
]
TEST_SETS = 200  # sets on which the test runs in cells with more than 100 units


def mixed_sizes(shape: str) -> np.ndarray:
    large, singles = shape[6:].split("+")
    count, size = large.split("*")
    return np.array([int(size)] * int(count) + [1] * int(singles))


def unit_sizes(shape: str, units: int) -> np.ndarray:
    if shape.startswith("mixed:"):
        return mixed_sizes(shape)
    if shape == "records":
        return np.ones(units, dtype=int)
    if shape == "small":
        return np.arange(units) % 7 + 1
    if shape.startswith("equal"):
        return np.full(units, int(shape[5:]))
    if shape == "skewed":
        z = [NormalDist().inv_cdf((i + 0.5) / units) for i in range(units)]
        return np.maximum(1, np.round(np.exp(math.log(3) + 1.5 * np.array(z)))).astype(
            int
        )
    if shape == "giant":
        return np.concatenate([[100], np.arange(units - 1) % 7 + 1])
    raise ValueError(shape)


def kish(sizes: np.ndarray) -> float:
    return float(sizes.sum() ** 2 / (sizes**2).sum())


@dataclass
class TestSet:
    a: (
        np.ndarray
    )  # per-record squared error (regression) or correctness (classification)
    b: np.ndarray
    truth_a: float
    truth_difference: float


def _scale(rng: np.random.Generator, df: int, n: int) -> np.ndarray:
    return np.sqrt(df / rng.chisquare(df, n))


def regression(
    rng: np.random.Generator, group: np.ndarray, icc: float, errors: str, null: bool
) -> TestSet:
    units, n = int(group.max()) + 1, group.size
    if errors == "unequal_shape":
        z1 = rng.standard_normal(n)
        z2 = 0.7 * z1 + math.sqrt(0.51) * rng.standard_normal(n)
        return TestSet(z1**2, (0.6 + 0.8 * z2) ** 2, 1.0, 0.0)
    sigma_b = 1.0 if null else 1.2
    family_a = rng.standard_normal(units)
    family_b = 0.3 * family_a + math.sqrt(0.91) * rng.standard_normal(units)
    z1 = rng.standard_normal(n)
    z2 = 0.7 * z1 + math.sqrt(0.51) * rng.standard_normal(n)
    err_a = math.sqrt(icc) * family_a[group] + math.sqrt(1 - icc) * z1
    err_b = sigma_b * (math.sqrt(icc) * family_b[group] + math.sqrt(1 - icc) * z2)
    k = 1.0
    if errors != "gaussian":
        df = int(errors[1])
        scale = (
            _scale(rng, df, units)[group]
            if errors.endswith("group")
            else _scale(rng, df, n)
        )
        err_a, err_b, k = err_a * scale, err_b * scale, math.sqrt(df / (df - 2))
    return TestSet(err_a**2, err_b**2, k, (sigma_b - 1.0) * k)


def classification(
    rng: np.random.Generator,
    group: np.ndarray,
    icc: float,
    accuracy: tuple[float, float],
    null: bool,
) -> TestSet:
    units, n = int(group.max()) + 1, group.size
    acc_a, acc_b = accuracy
    if null:
        acc_b = acc_a
    cut_a, cut_b = cs.normal_quantile(acc_a), cs.normal_quantile(acc_b)
    family = rng.standard_normal(units)
    other = 0.3 * family + math.sqrt(0.91) * rng.standard_normal(units)
    latent = math.sqrt(icc) * family[group] + math.sqrt(1 - icc) * rng.standard_normal(
        n
    )
    fresh = math.sqrt(icc) * other[group] + math.sqrt(1 - icc) * rng.standard_normal(n)
    a = (latent < cut_a).astype(float)
    b = (latent < cut_b).astype(float)
    redraw = rng.random(n) < 0.2
    b[redraw] = (fresh[redraw] < cut_b).astype(float)
    return TestSet(a, b, acc_a, acc_b - acc_a)


def _score(task: str, totals: np.ndarray, counts: np.ndarray) -> np.ndarray:
    ratio = totals / counts
    return np.sqrt(ratio) if task == "regression" else ratio


def percentile(
    task: str, s: TestSet, units: np.ndarray, rng: np.random.Generator
) -> dict[str, tuple[float, float]]:
    """Studio 0.5's paired percentile bootstrap over units (numpy), for comparison."""
    g = int(units.max()) + 1
    m = np.bincount(units, minlength=g).astype(float)
    sa = np.bincount(units, weights=s.a, minlength=g)
    sb = np.bincount(units, weights=s.b, minlength=g)
    idx = rng.integers(0, g, size=(BOOTSTRAP, g))
    count = m[idx].sum(1)
    boot_a = _score(task, sa[idx].sum(1), count)
    boot_b = _score(task, sb[idx].sum(1), count)
    out = {
        "estimate_percentile": np.percentile(boot_a, [2.5, 97.5]),
        "difference_percentile": np.percentile(boot_b - boot_a, [2.5, 97.5]),
    }
    return {k: (float(v[0]), float(v[1])) for k, v in out.items()}


def shipped(
    task: str, s: TestSet, units: np.ndarray, seed: int, tested: bool = True
) -> tuple[tuple[float, float] | None, tuple[float, float], cs.SignFlip | None]:
    """Studio's own intervals and test, on Python floats."""
    a, b = s.a.tolist(), s.b.tolist()
    u = cs.Units(tuple(int(x) for x in units), int(units.max()) + 1)
    if task == "regression":
        estimate = cs.rmse_interval(a, u)
        difference = cs.rmse_difference_interval(a, b, u)
    else:
        estimate = cs.accuracy_interval(a, u)
        difference = cs.accuracy_difference_interval(a, b, u)
    test = (
        cs.sign_flip_test(
            [y - x for x, y in zip(u.sums(a), u.sums(b), strict=True)], seed
        )
        if tested
        else None
    )
    return estimate, difference, test


Cell = tuple[
    str, str, float, str, int, str
]  # task, shape, icc, condition, units, analysis


def cell(job: tuple[Cell, int, int]) -> tuple[Cell, dict[str, Any]]:
    (task, shape, icc, condition, units, analysis), sets, seed = job
    rng = np.random.default_rng(seed)
    sizes = unit_sizes(shape, units)
    group = np.repeat(np.arange(units), sizes)
    accuracy = {f"{a:g}/{b:g}": (a, b) for a, b in ACCURACIES}
    hits: dict[str, int] = {}
    widths: dict[str, float] = {}
    excludes: dict[str, int] = {}
    unreported = 0
    # Per test set, for the regression data check: the largest unit's share of head A's
    # squared error and of the absolute unit-level difference, and what each interval did.
    raw: dict[str, list[float]] = {
        k: []
        for k in (
            "share_estimate",
            "share_difference",
            "covers_estimate",
            "covers_difference",
            "null",
        )
    }
    rejected = powered = unreachable = 0
    tested_null = tested_alternative = 0
    nulls = (True,) if condition == "unequal_shape" else (False, True)
    for null in nulls:
        for i in range(sets):
            if task == "regression":
                s = regression(rng, group, icc, condition, null)
            else:
                s = classification(rng, group, icc, accuracy[condition], null)
            analysed = group if analysis == "units" else np.arange(group.size)
            tested = units <= 100 or i < TEST_SETS
            estimate, difference, test = shipped(
                task, s, analysed, seed * 100_003 + i, tested
            )
            intervals = percentile(task, s, analysed, rng)
            intervals["estimate_shipped"] = estimate or (math.nan, math.nan)
            intervals["difference_shipped"] = difference
            unreported += estimate is None
            scored = not null or condition == "unequal_shape"
            if task == "regression":
                g = int(analysed.max()) + 1
                sa = np.bincount(analysed, weights=s.a, minlength=g)
                sb = np.bincount(analysed, weights=s.b, minlength=g)
                raw["share_estimate"].append(cs.largest_contribution(sa.tolist()))
                raw["share_difference"].append(
                    cs.largest_contribution((sb - sa).tolist())
                )
                low, high = intervals["estimate_shipped"]
                raw["covers_estimate"].append(float(low <= s.truth_a <= high))
                low, high = difference
                truth = s.truth_difference
                raw["covers_difference"].append(
                    float(low <= truth <= high)
                    if scored
                    else float(not low <= 0 <= high)
                )
                raw["null"].append(float(null and condition != "unequal_shape"))
            for name, (low, high) in intervals.items():
                truth = s.truth_a if name.startswith("estimate") else s.truth_difference
                if scored:
                    hits[name] = hits.get(name, 0) + (low <= truth <= high)
                    if not math.isnan(high):
                        widths[name] = widths.get(name, 0.0) + (high - low)
                if null and name.startswith("difference"):
                    excludes[name] = excludes.get(name, 0) + (not low <= 0 <= high)
            if test is not None:
                if null:
                    rejected += test.p_value <= 0.05
                    tested_null += 1
                else:
                    powered += test.p_value <= 0.05
                    tested_alternative += 1
                unreachable += test.smallest_p > 0.05
    row: dict[str, Any] = {
        "records": int(sizes.sum()),
        "effective_units": round(kish(sizes), 3),
        "largest_share": round(float(sizes.max() / sizes.sum()), 3),
    }
    if analysis == "records":
        row["effective_units"] = float(sizes.sum())
        row["largest_share"] = round(1 / float(sizes.sum()), 3)
    row.update({f"coverage_{k}": v / sets for k, v in hits.items()})
    row.update({f"width_{k}": v / sets for k, v in widths.items()})
    row.update({f"excludes_zero_under_null_{k}": v / sets for k, v in excludes.items()})
    row["estimate_not_estimable"] = unreported / (sets * len(nulls))
    row["test_sets"] = tested_null
    row["test_rejects_null"] = rejected / tested_null
    row["test_power"] = (
        None if condition == "unequal_shape" else powered / tested_alternative
    )
    row["test_cannot_reach_005"] = unreachable / (tested_null + tested_alternative)
    if task == "regression":
        row["_raw"] = {k: np.array(v) for k, v in raw.items()}
    return (task, shape, icc, condition, units, analysis), row


def cells() -> list[Cell]:
    out: list[Cell] = []
    for units in SIZES:
        for shape in SHAPES:
            if shape == "equal100" and units > 30:
                continue
            for icc in [0.0] if shape == "records" else ICCS:
                errors = (
                    ["gaussian", "t5", "t3", "unequal_shape"]
                    if shape == "records"
                    else ERRORS
                )
                for condition in errors:
                    out.append(("regression", shape, icc, condition, units, "units"))
                for a, b in ACCURACIES:
                    out.append(
                        ("classification", shape, icc, f"{a:g}/{b:g}", units, "units")
                    )
        # Contrast: grouped records analysed as independent records.
        for shape in ("small", "equal20"):
            out.append(("regression", shape, 0.5, "gaussian", units, "records"))
            out.append(("classification", shape, 0.5, "0.8/0.85", units, "records"))
    # Very unequal sizes up to many effective units, added after the grid above so that
    # its cells keep their seeds.
    extra = [(shape, int(mixed_sizes(shape).size)) for shape in MIXED]
    extra += [("skewed", 300), ("skewed", 1000)]
    for shape, units in extra:
        for icc in ICCS:
            for condition in ERRORS:
                out.append(("regression", shape, icc, condition, units, "units"))
            for a, b in ACCURACIES:
                out.append(
                    ("classification", shape, icc, f"{a:g}/{b:g}", units, "units")
                )
    return out


def inside(key: Cell) -> bool:
    """Whether a cell is in the label envelope (every classification cell is)."""
    return key[0] == "classification" or key[3] in ENVELOPE


def band(effective: float) -> int:
    below = [e for e in SIZES if e <= effective]
    return below[-1] if below else SIZES[0]


def tail_check(results: dict[Cell, dict[str, Any]]) -> dict[str, Any]:
    """Thresholds of the regression data check, how often it fires and what it changes.

    A threshold is the 99th percentile of the largest unit's share inside the envelope,
    the highest over the cells at or above the effective-units band, so that inside the
    envelope the check fires in at most about 1% of test sets. Rows gain the firing rate
    and the coverage among the test sets where it does not fire. The check withholds
    intervals only if, under t3 errors, it raises the lowest coverage among the reported
    intervals by at least 0.02 in every band, for both quantities and both unit kinds;
    otherwise it only warns. This criterion was fixed before the simulation was run.
    """
    thresholds: dict[str, Any] = {}
    improvement: dict[str, Any] = {}
    regression = {
        k: r
        for k, r in results.items()
        if k[0] == "regression"
        and k[5] == "units"
        and r["largest_share"] <= cs.DOMINANT_SHARE
        and r["effective_units"] >= SIZES[0]
    }
    for quantity in ("estimate", "difference"):
        thresholds[quantity], improvement[quantity] = {}, {}
        for kind in ("records", "groups"):
            own = {
                k: r
                for k, r in regression.items()
                if (k[1] == "records") == (kind == "records")
            }
            table = {}
            for edge in SIZES:
                shares = [
                    float(np.quantile(r["_raw"][f"share_{quantity}"], 0.99))
                    for k, r in own.items()
                    if inside(k) and r["effective_units"] >= edge
                ]
                table[edge] = math.ceil(max(shares) * 1000) / 1000
            thresholds[quantity][kind] = {str(e): t for e, t in table.items()}
            for r in own.values():
                raw = r["_raw"]
                fires = raw[f"share_{quantity}"] > table[band(r["effective_units"])]
                kept = (raw["null"] == 0) & ~fires
                r[f"check_fires_{quantity}"] = round(float(fires.mean()), 4)
                r[f"coverage_{quantity}_reported"] = (
                    float(raw[f"covers_{quantity}"][kept].mean())
                    if kept.any()
                    else None
                )
            gains = {}
            for edge in SIZES:
                t3 = [
                    r
                    for k, r in own.items()
                    if not inside(k) and r["effective_units"] >= edge
                ]
                kept = [
                    r[f"coverage_{quantity}_reported"]
                    for r in t3
                    if r[f"coverage_{quantity}_reported"] is not None
                ]
                if t3 and kept:
                    before = min(r[f"coverage_{quantity}_shipped"] for r in t3)
                    gains[str(edge)] = round(min(kept) - before, 4)
            improvement[quantity][kind] = gains
    withholds = all(
        g >= 0.02 for q in improvement.values() for k in q.values() for g in k.values()
    )
    return {
        "thresholds": thresholds,
        "improvement_under_t3": improvement,
        "withholds": withholds,
    }


def policy(results: dict[Cell, dict[str, Any]], withholds: bool) -> dict[str, Any]:
    """Lowest and highest coverage inside the envelope over every cell with at least this
    many effective units, separately for records and groups as units, the status each band
    earns, and the same minima outside the envelope (t3 errors) for the tables."""
    coverage: dict[str, Any] = {}
    status: dict[str, Any] = {}
    outside: dict[str, Any] = {}
    for task in ("classification", "regression"):
        coverage[task], status[task], outside[task] = {}, {}, {}
        for quantity in ("estimate", "difference"):
            coverage[task][quantity], status[task][quantity] = {}, {}
            outside[task][quantity] = {}
            measure = (
                f"coverage_{quantity}_reported"
                if task == "regression" and withholds
                else f"coverage_{quantity}_shipped"
            )
            for kind in ("records", "groups"):
                own = {
                    k: r
                    for k, r in results.items()
                    if k[0] == task
                    and k[5] == "units"
                    and (k[1] == "records") == (kind == "records")
                    and r["largest_share"] <= cs.DOMINANT_SHARE
                }
                table: dict[int, tuple[float, float]] = {}
                beyond: dict[str, Any] = {}
                for edge in SIZES:
                    values = [
                        r[measure]
                        for k, r in own.items()
                        if inside(k) and r["effective_units"] >= edge
                    ]
                    table[edge] = (round(min(values), 4), round(max(values), 4))
                    heavy = [
                        r[f"coverage_{quantity}_shipped"]
                        for k, r in own.items()
                        if not inside(k) and r["effective_units"] >= edge
                    ]
                    if heavy:
                        beyond[str(edge)] = [round(min(heavy), 4), round(max(heavy), 4)]
                coverage[task][quantity][kind] = {
                    str(k): list(v) for k, v in table.items()
                }
                status[task][quantity][kind] = {
                    str(e): cs.decide(table, e, 0.0).status for e in SIZES
                }
                if beyond:
                    outside[task][quantity][kind] = beyond
    return {"coverage": coverage, "status": status, "outside_envelope": outside}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sets", type=int, default=cs.SIMULATED_SETS)
    parser.add_argument("--json")
    parser.add_argument("--workers", type=int, default=None)
    parser.add_argument("--only", help="run only one task's cells, for a quick look")
    args = parser.parse_args()
    grid = [c for c in cells() if not args.only or c[0] == args.only]
    jobs = [(c, args.sets, 2026_12_10 + i) for i, c in enumerate(grid)]
    # Largest cells first, so that the pool stays busy.
    jobs.sort(key=lambda j: -int(unit_sizes(j[0][1], j[0][4]).sum()))
    with ProcessPoolExecutor(args.workers) as pool:
        results = dict(pool.map(cell, jobs, chunksize=1))
    summary: dict[str, Any] = {}
    if not args.only:
        check = tail_check(results)
        summary = {"tail_check": check, **policy(results, check["withholds"])}
        shown = ("coverage", "status", "tail_check")
        print(json.dumps({k: summary[k] for k in shown}, indent=1))
    for row in results.values():
        row.pop("_raw", None)
    out: dict[str, Any] = {
        "sets": args.sets,
        "bootstrap_replicates": BOOTSTRAP,
        "sign_flip_replicates": cs.REPLICATES,
        "exact_limit": cs.EXACT_LIMIT,
        "sizes": SIZES,
        "shapes": SHAPES + MIXED,
        "iccs": ICCS,
        "errors": ERRORS,
        "accuracies": [list(a) for a in ACCURACIES],
        "degrees_of_freedom": cs.DEGREES,
        "label_coverage": cs.LABEL_COVERAGE,
        "approximate_coverage": cs.APPROXIMATE_COVERAGE,
        "dominant_share": cs.DOMINANT_SHARE,
        "envelope": {
            "regression": sorted(ENVELOPE),
            "classification": "every simulated condition",
        },
        **summary,
        "cells": [
            {
                "task": k[0],
                "shape": k[1],
                "icc": k[2],
                "condition": k[3],
                "units": k[4],
                "analysis": k[5],
                "inside_envelope": inside(k),
                **v,
            }
            for k, v in sorted(results.items())
        ],
    }
    if args.json:
        with open(args.json, "w", encoding="utf-8") as stream:
            json.dump(out, stream, indent=1)
            stream.write("\n")


if __name__ == "__main__":
    main()
