"""Coverage and error rates of the intervals and tests Studio's comparison report ships.

Validation finding D2 showed that the paired percentile bootstrap of Studio 0.5 covers far
less than its 95% label with few held-out units (bootstrap_methods.py). This script measures
what replaced it, by calling Studio's own implementation (``isd_studio.comparison_stats``)
on every simulated test set, next to the percentile bootstrap and the main alternatives that
were considered. It writes the "policy" table from which Studio decides, for each task,
quantity and number of units, whether an interval keeps its 95% label, is reported as
approximate, or is not reported (``comparison_stats.COVERAGE``; a CI test checks that the two
agree).

    uv run --no-sync --with numpy python \\
        docs/development/validation/analysis/comparison_methods.py [--sets 4000] [--json out.json]

Conditions (each at 5, 10, 20, 30, 50 and 100 units, "true" values in brackets). Two heads,
the reference A and the candidate B, are scored on the same held-out records.

Regression (primary metric RMSE):
* gaussian: independent records; errors of A and B are correlated Gaussians, sigma 1.0 and
  1.2, correlation 0.7 [RMSE 1.0 and 1.2, difference 0.2]; null: both sigma 1.0.
* heavy: the same errors multiplied by a per-record scale sqrt(5 / V), V ~ chi-squared(5),
  shared by both heads (Student t errors with 5 degrees of freedom: some records are hard
  for every head) [RMSE sqrt(5/3) and 1.2 sqrt(5/3)].
* grouped_gaussian: units are groups of 1 to 7 records (uniform, mean 4). Each head's error
  has a group effect (intra-class correlation 0.5); the heads' group effects correlate 0.3
  and their record-level errors 0.7 [as gaussian].
* grouped_heavy: grouped_gaussian with one t(5) scale per group, shared by both heads
  [as heavy].
* unequal_shape: a null case only. A's errors are N(0, 1); B's are 0.6 + 0.8 N(0, 1),
  correlated 0.7 with A's: equal mean squared error [difference 0] but not exchangeable heads,
  so the sign-flip test's exchangeability assumption does not hold.

Classification (primary metric accuracy):
* moderate: independent records; A is right with probability 0.80; B makes the same call as
  A's latent draw except for 20% of records, drawn afresh, with accuracy 0.85
  [accuracies 0.80 and 0.85, difference 0.05]; null: both 0.80.
* high: as moderate with accuracies 0.95 and 0.97 [difference 0.02]; null: both 0.95.
* grouped_moderate, grouped_high: units are groups of 1 to 7 records; correctness follows a
  latent Gaussian with a group effect (intra-class correlation 0.5 on the latent scale).

Grouped conditions are analysed with groups as units (Studio's default when the split kept
groups together) and, for contrast, with records as units. "Estimate" is head A's score;
"difference" is B minus A. Coverage is measured on the non-null sets; the rate at which an
interval excludes 0 and the test rejects at the 5% level are measured on the null sets.
"""

import argparse
import json
import math
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from typing import Any

import numpy as np

from isd_studio import comparison_stats as cs

SIZES = [5, 10, 20, 30, 50, 100]
BOOTSTRAP = 1000
HEAVY_DF = 5
ICC = 0.5
REGRESSION = ["gaussian", "heavy", "grouped_gaussian", "grouped_heavy", "unequal_shape"]
CLASSIFICATION = ["moderate", "high", "grouped_moderate", "grouped_high"]


@dataclass
class TestSet:
    a: (
        np.ndarray
    )  # per-record squared error (regression) or correctness (classification)
    b: np.ndarray
    groups: np.ndarray  # group number of every record
    truth_a: float  # true RMSE or accuracy of head A
    truth_difference: float


def _sizes(rng: np.random.Generator, units: int, grouped: bool) -> np.ndarray:
    return rng.integers(1, 8, size=units) if grouped else np.ones(units, dtype=int)


def regression(
    rng: np.random.Generator, units: int, condition: str, null: bool
) -> TestSet:
    grouped = condition.startswith("grouped")
    m = _sizes(rng, units, grouped)
    n = int(m.sum())
    group = np.repeat(np.arange(units), m)
    if condition == "unequal_shape":
        z1 = rng.standard_normal(n)
        z2 = 0.7 * z1 + math.sqrt(0.51) * rng.standard_normal(n)
        return TestSet(z1**2, (0.6 + 0.8 * z2) ** 2, group, 1.0, 0.0)
    sigma_b = 1.0 if null else 1.2
    if grouped:
        family_a = rng.standard_normal(units)
        family_b = 0.3 * family_a + math.sqrt(0.91) * rng.standard_normal(units)
        z1 = rng.standard_normal(n)
        z2 = 0.7 * z1 + math.sqrt(0.51) * rng.standard_normal(n)
        err_a = math.sqrt(ICC) * family_a[group] + math.sqrt(1 - ICC) * z1
        err_b = sigma_b * (math.sqrt(ICC) * family_b[group] + math.sqrt(1 - ICC) * z2)
        scale = np.sqrt(HEAVY_DF / rng.chisquare(HEAVY_DF, units))[group]
    else:
        z1, z2 = rng.standard_normal(n), rng.standard_normal(n)
        err_a, err_b = z1, sigma_b * (0.7 * z1 + math.sqrt(0.51) * z2)
        scale = np.sqrt(HEAVY_DF / rng.chisquare(HEAVY_DF, n))
    k = 1.0
    if condition.endswith("heavy"):
        err_a, err_b, k = (
            err_a * scale,
            err_b * scale,
            math.sqrt(HEAVY_DF / (HEAVY_DF - 2)),
        )
    return TestSet(err_a**2, err_b**2, group, k, (sigma_b - 1.0) * k)


def classification(
    rng: np.random.Generator, units: int, condition: str, null: bool
) -> TestSet:
    grouped = condition.startswith("grouped")
    m = _sizes(rng, units, grouped)
    n = int(m.sum())
    group = np.repeat(np.arange(units), m)
    acc_a, acc_b = (0.95, 0.97) if condition.endswith("high") else (0.80, 0.85)
    if null:
        acc_b = acc_a
    cut_a, cut_b = (cs.normal_quantile(acc_a), cs.normal_quantile(acc_b))
    if grouped:
        family = rng.standard_normal(units)
        other = 0.3 * family + math.sqrt(0.91) * rng.standard_normal(units)
        latent = math.sqrt(ICC) * family[group] + math.sqrt(
            1 - ICC
        ) * rng.standard_normal(n)
        fresh = math.sqrt(ICC) * other[group] + math.sqrt(
            1 - ICC
        ) * rng.standard_normal(n)
    else:
        latent, fresh = rng.standard_normal(n), rng.standard_normal(n)
    a = (latent < cut_a).astype(float)
    b = (latent < cut_b).astype(float)
    redraw = rng.random(n) < 0.2
    b[redraw] = (fresh[redraw] < cut_b).astype(float)
    return TestSet(a, b, group, acc_a, acc_b - acc_a)


def _score(task: str, totals: np.ndarray, counts: np.ndarray) -> np.ndarray:
    ratio = totals / counts
    return np.sqrt(ratio) if task == "regression" else ratio


def alternatives(
    task: str, s: TestSet, units: np.ndarray, rng: np.random.Generator
) -> dict[str, tuple[float, float]]:
    """Intervals that were not shipped, for comparison (numpy)."""
    g = int(units.max()) + 1
    m = np.bincount(units, minlength=g).astype(float)
    sa = np.bincount(units, weights=s.a, minlength=g)
    sb = np.bincount(units, weights=s.b, minlength=g)
    n = m.sum()
    # Studio 0.5: paired percentile bootstrap over units.
    idx = rng.integers(0, g, size=(BOOTSTRAP, g))
    count = m[idx].sum(1)
    boot_a = _score(task, sa[idx].sum(1), count)
    boot_b = _score(task, sb[idx].sum(1), count)
    out = {
        "estimate_percentile": tuple(np.percentile(boot_a, [2.5, 97.5])),
        "difference_percentile": tuple(np.percentile(boot_b - boot_a, [2.5, 97.5])),
    }
    t = cs.t_quantile(0.975, g - 1)
    ra, rb = sa.sum() / n, sb.sum() / n
    if task == "regression":
        # Delta-method t interval with the linearised (CR1) cluster-robust SE: the validation's
        # candidate, before the jackknife.
        z = (
            (sb - rb * m) / (2 * math.sqrt(rb)) - (sa - ra * m) / (2 * math.sqrt(ra))
        ) / m.mean()
        se = math.sqrt((z**2).sum() / (g * (g - 1)))
        theta = math.sqrt(rb) - math.sqrt(ra)
        out["difference_delta_t"] = (theta - t * se, theta + t * se)
        # Log-scale delta t interval for one RMSE, without Bonett's adjustment.
        z = (sa - ra * m) / m.mean()
        half = t * math.sqrt((z**2).sum() / (g * (g - 1))) / ra / 2
        out["estimate_log_t"] = (
            math.sqrt(ra) * math.exp(-half),
            math.sqrt(ra) * math.exp(half),
        )
    else:
        zq = cs.normal_quantile(0.975)
        centre = (ra + zq * zq / (2 * n)) / (1 + zq * zq / n)
        half = (
            zq
            * math.sqrt(ra * (1 - ra) / n + zq * zq / (4 * n * n))
            / (1 + zq * zq / n)
        )
        out["estimate_wilson"] = (centre - half, centre + half)
    return {k: (float(v[0]), float(v[1])) for k, v in out.items()}


def shipped(
    task: str, s: TestSet, units: np.ndarray, seed: int
) -> tuple[tuple[float, float] | None, tuple[float, float], cs.SignFlip]:
    """Studio's own intervals and test, on Python floats."""
    a, b = s.a.tolist(), s.b.tolist()
    u = cs.Units(tuple(int(x) for x in units), int(units.max()) + 1)
    if task == "regression":
        estimate = cs.rmse_interval(a, u)
        difference = cs.rmse_difference_interval(a, b, u)
    else:
        estimate = cs.accuracy_interval(a, u)
        difference = cs.accuracy_difference_interval(a, b, u)
    test = cs.sign_flip_test(
        [y - x for x, y in zip(u.sums(a), u.sums(b), strict=True)], seed
    )
    return estimate, difference, test


def cell(
    job: tuple[str, str, str, int, int, int],
) -> tuple[tuple[str, str, str, int], dict[str, Any]]:
    task, condition, unit, units, sets, seed = job
    rng = np.random.default_rng(seed)
    draw = regression if task == "regression" else classification
    hits: dict[str, int] = {}
    widths: dict[str, float] = {}
    excludes: dict[str, int] = {}
    rejected = powered = unreachable = 0
    nulls = (True,) if condition == "unequal_shape" else (False, True)
    for null in nulls:
        for i in range(sets):
            s = draw(rng, units, condition, null)
            analysis = s.groups if unit == "group" else np.arange(s.a.size)
            estimate, difference, test = shipped(task, s, analysis, seed * 100_003 + i)
            intervals = alternatives(task, s, analysis, rng)
            intervals["estimate_shipped"] = (
                estimate if estimate else (math.nan, math.nan)
            )
            intervals["difference_shipped"] = difference
            for name, (low, high) in intervals.items():
                if name.startswith("estimate"):
                    if not null or condition == "unequal_shape":
                        hits[name] = hits.get(name, 0) + (low <= s.truth_a <= high)
                        widths[name] = widths.get(name, 0.0) + (high - low)
                    continue
                if not null or condition == "unequal_shape":
                    hits[name] = hits.get(name, 0) + (low <= s.truth_difference <= high)
                    widths[name] = widths.get(name, 0.0) + (high - low)
                if null:
                    excludes[name] = excludes.get(name, 0) + (not low <= 0 <= high)
            if null:
                rejected += test.p_value <= 0.05
            else:
                powered += test.p_value <= 0.05
            unreachable += test.smallest_p > 0.05
    row: dict[str, Any] = {f"coverage_{k}": v / sets for k, v in hits.items()}
    row.update({f"width_{k}": v / sets for k, v in widths.items()})
    row.update({f"excludes_zero_under_null_{k}": v / sets for k, v in excludes.items()})
    row["test_rejects_null"] = rejected / sets
    row["test_power"] = None if condition == "unequal_shape" else powered / sets
    row["test_cannot_reach_005"] = unreachable / (sets * len(nulls))
    return (task, condition, unit, units), row


# Conditions in which the analysis unit matches how the records are related: the ones that
# decide Studio's policy. Analysing grouped records as independent is shown for contrast only.
POLICY_CONDITIONS = {
    "regression": [
        "gaussian",
        "heavy",
        "grouped_gaussian",
        "grouped_heavy",
        "unequal_shape",
    ],
    "classification": ["moderate", "high", "grouped_moderate", "grouped_high"],
}


def policy(cells: dict[tuple[str, str, str, int], dict[str, Any]]) -> dict[str, Any]:
    """Lowest and highest coverage over the policy conditions, and the status it earns."""
    out: dict[str, Any] = {}
    statuses: dict[str, Any] = {}
    for task, conditions in POLICY_CONDITIONS.items():
        out[task], statuses[task] = {}, {}
        for quantity in ("estimate", "difference"):
            table = {}
            for units in SIZES:
                values = [
                    cells[
                        (
                            task,
                            c,
                            "group" if c.startswith("grouped") else "record",
                            units,
                        )
                    ][f"coverage_{quantity}_shipped"]
                    for c in conditions
                ]
                table[units] = (round(min(values), 4), round(max(values), 4))
            out[task][quantity] = {str(k): list(v) for k, v in table.items()}
            statuses[task][quantity] = {
                str(units): cs.decide(table, units).status for units in SIZES
            }
    return {"coverage": out, "status": statuses}


def table(title: str, rows: list[tuple[str, dict[str, Any]]], keys: list[str]) -> str:
    lines = [
        title,
        "| condition / units | " + " | ".join(keys) + " |",
        "|---|" + "---:|" * len(keys),
    ]
    for name, row in rows:
        values = [
            "—"
            if row.get(k) is None
            or (isinstance(row.get(k), float) and math.isnan(row[k]))
            else f"{row[k]:.3f}"
            for k in keys
        ]
        lines.append(f"| {name} | " + " | ".join(values) + " |")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sets", type=int, default=cs.SIMULATED_SETS)
    parser.add_argument("--json")
    parser.add_argument("--workers", type=int, default=None)
    args = parser.parse_args()
    jobs = []
    seed = 2026_12_09
    for task, conditions in (
        ("regression", REGRESSION),
        ("classification", CLASSIFICATION),
    ):
        for condition in conditions:
            for unit in (
                ["group", "record"] if condition.startswith("grouped") else ["record"]
            ):
                for units in SIZES:
                    seed += 1
                    jobs.append((task, condition, unit, units, args.sets, seed))
    # Longest cells first, so that the pool stays busy.
    jobs.sort(key=lambda j: (j[0] != "regression", -j[3]))
    with ProcessPoolExecutor(args.workers) as pool:
        cells = dict(pool.map(cell, jobs))
    results: dict[str, Any] = {
        "sets": args.sets,
        "bootstrap_replicates": BOOTSTRAP,
        "sign_flip_replicates": cs.REPLICATES,
        "exact_limit": cs.EXACT_LIMIT,
        "sizes": SIZES,
        "label_coverage": cs.LABEL_COVERAGE,
        "approximate_coverage": cs.APPROXIMATE_COVERAGE,
        "policy_conditions": POLICY_CONDITIONS,
        **policy(cells),
        "cells": {},
    }
    for (task, condition, unit, units), row in sorted(cells.items()):
        results["cells"].setdefault(task, {}).setdefault(condition, {}).setdefault(
            unit, {}
        )[str(units)] = row
    for task, conditions in (
        ("regression", REGRESSION),
        ("classification", CLASSIFICATION),
    ):
        rows = [
            (f"{c} ({u}) / {n}", cells[(task, c, u, n)])
            for c in conditions
            for u in (["group", "record"] if c.startswith("grouped") else ["record"])
            for n in SIZES
        ]
        alt = ["estimate_log_t"] if task == "regression" else ["estimate_wilson"]
        print(
            table(
                f"{task}: coverage of each head's interval",
                rows,
                [
                    f"coverage_estimate_{k}"
                    for k in ["shipped", "percentile", *[a[9:] for a in alt]]
                ],
            )
        )
        diff = ["shipped", "percentile"] + (["delta_t"] if task == "regression" else [])
        print(
            table(
                f"{task}: coverage of the difference interval",
                rows,
                [f"coverage_difference_{k}" for k in diff],
            )
        )
        print(
            table(
                f"{task}: null case",
                rows,
                [f"excludes_zero_under_null_difference_{k}" for k in diff]
                + ["test_rejects_null", "test_power", "test_cannot_reach_005"],
            )
        )
    print(
        json.dumps(
            {"coverage": results["coverage"], "status": results["status"]}, indent=1
        )
    )
    if args.json:
        with open(args.json, "w", encoding="utf-8") as stream:
            json.dump(results, stream, indent=1)
            stream.write("\n")


if __name__ == "__main__":
    main()
