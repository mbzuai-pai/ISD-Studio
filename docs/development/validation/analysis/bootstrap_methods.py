"""Coverage and error rates of paired-comparison uncertainty methods at small held-out sizes.

Studio's comparison report (`isd_studio.reports._bootstrap`) labels paired percentile
bootstrap intervals "95%". This script measures how often several alternatives contain
the true paired difference, using the same data-generating process as
`examples/bench/bootstrap_coverage.py`, and how often the corresponding tests reject a
true null. It also checks resampling records versus whole groups when held-out records
come from shared families.

    uv run --no-project --with numpy --with scipy python \
        docs/development/validation/analysis/bootstrap_methods.py [--sets 2000] [--json out.json]

Data-generating processes (true values in brackets):

* regression: per-record errors of heads A and B are correlated Gaussians, sigma 1.0 and
  1.2 with correlation 0.7 [RMSE difference B - A = 0.2]; null: both sigma 1.0 [0].
* classification: correct/incorrect indicators with accuracies 0.80 and 0.85; B copies A's
  latent draw except for 20% redraws [accuracy difference 0.05]; null: both 0.80 [0].
* heavy-tailed regression: the same errors multiplied by a per-record scale
  sqrt(5 / V), V ~ chi-squared(5), shared by both heads (Student t errors with 5 degrees of
  freedom, as when some records are hard for every head) [RMSE difference
  0.2 * sqrt(5/3) = 0.258]; null: both sigma 1.0 [0].
* clustered: G held-out groups of m = 4 records. Each head's error has a family effect
  (intra-class correlation 0.5) and the two heads' family effects correlate 0.3 while
  their record-level errors correlate 0.7 [RMSE difference 0.2].

It runs in Studio's interpreter and computes with no model and no PyTorch, so the MKL
first-call guard (D13) does not apply.
"""

import argparse
import json
from collections.abc import Callable

import numpy as np
from scipy import stats

REPLICATES = 1000
Z = stats.norm.ppf(0.975)


def percentile(
    boot: np.ndarray, _theta: float, _jack: np.ndarray
) -> tuple[float, float]:
    low, high = np.percentile(boot, [2.5, 97.5])
    return float(low), float(high)


def bca(boot: np.ndarray, theta: float, jack: np.ndarray) -> tuple[float, float]:
    """Efron's bias-corrected and accelerated interval; ties count half."""
    below = (np.sum(boot < theta) + 0.5 * np.sum(boot == theta)) / boot.size
    if below <= 0 or below >= 1:
        return percentile(boot, theta, jack)
    z0 = stats.norm.ppf(below)
    u = jack.mean() - jack
    denominator = 6 * np.sum(u**2) ** 1.5
    a = np.sum(u**3) / denominator if denominator > 0 else 0.0
    levels = []
    for z in (-Z, Z):
        levels.append(stats.norm.cdf(z0 + (z0 + z) / (1 - a * (z0 + z))))
    low, high = np.percentile(boot, [100 * levels[0], 100 * levels[1]])
    return float(low), float(high)


def rmse_difference(err_a: np.ndarray, err_b: np.ndarray) -> np.ndarray:
    return np.sqrt((err_b**2).mean(-1)) - np.sqrt((err_a**2).mean(-1))


def rmse_influence(err_a: np.ndarray, err_b: np.ndarray) -> np.ndarray:
    """Per-record linearisation of the RMSE difference (delta method)."""
    mse_a, mse_b = (
        (err_a**2).mean(-1, keepdims=True),
        (err_b**2).mean(-1, keepdims=True),
    )
    return (err_b**2 - mse_b) / (2 * np.sqrt(mse_b)) - (err_a**2 - mse_a) / (
        2 * np.sqrt(mse_a)
    )


def bootstrap_t(
    theta: float, se: float, boot: np.ndarray, boot_se: np.ndarray
) -> tuple[float, float]:
    keep = boot_se > 0
    if se <= 0 or keep.sum() < 20:
        return theta, theta
    t = (boot[keep] - theta) / boot_se[keep]
    q_low, q_high = np.percentile(t, [2.5, 97.5])
    return float(theta - q_high * se), float(theta - q_low * se)


def newcombe(correct_a: np.ndarray, correct_b: np.ndarray) -> tuple[float, float]:
    """Newcombe (1998) method 10 for a difference of paired proportions (B - A)."""
    n = correct_a.size
    e = float(np.sum((correct_b == 1) & (correct_a == 1)))
    f = float(np.sum((correct_b == 1) & (correct_a == 0)))
    g = float(np.sum((correct_b == 0) & (correct_a == 1)))
    h = float(np.sum((correct_b == 0) & (correct_a == 0)))

    def wilson(x: float) -> tuple[float, float, float]:
        p = x / n
        centre = (p + Z**2 / (2 * n)) / (1 + Z**2 / n)
        half = Z * np.sqrt(p * (1 - p) / n + Z**2 / (4 * n * n)) / (1 + Z**2 / n)
        return p, centre - half, centre + half

    p1, l1, u1 = wilson(e + f)
    p2, l2, u2 = wilson(e + g)
    product = (e + f) * (g + h) * (e + g) * (f + h)
    b = e * h - f * g
    if product == 0:
        phi = 0.0
    elif b > n / 2:
        phi = (b - n / 2) / np.sqrt(product)
    elif b < 0:
        phi = b / np.sqrt(product)
    else:
        phi = 0.0
    theta = p1 - p2
    delta = np.sqrt(
        max(0.0, (p1 - l1) ** 2 - 2 * phi * (p1 - l1) * (u2 - p2) + (u2 - p2) ** 2)
    )
    eps = np.sqrt(
        max(0.0, (u1 - p1) ** 2 - 2 * phi * (u1 - p1) * (p2 - l2) + (p2 - l2) ** 2)
    )
    return theta - delta, theta + eps


def bonett_price(correct_a: np.ndarray, correct_b: np.ndarray) -> tuple[float, float]:
    """Bonett and Price (2012) adjusted Wald interval for paired proportions (B - A)."""
    n = correct_a.size
    f = np.sum((correct_b == 1) & (correct_a == 0))
    g = np.sum((correct_b == 0) & (correct_a == 1))
    p12, p21 = (f + 1) / (n + 2), (g + 1) / (n + 2)
    diff = p12 - p21
    se = np.sqrt(max(0.0, p12 + p21 - diff**2) / (n + 2))
    return float(diff - Z * se), float(diff + Z * se)


def sign_flip_p(d: np.ndarray, rng: np.random.Generator) -> float:
    """Two-sided paired sign-flip permutation test of a zero mean difference.

    Exact enumeration up to 16 records, otherwise 20,000 random sign vectors.
    """
    d = d[d != 0]
    n = d.size
    if n == 0:
        return 1.0
    observed = abs(d.sum())
    if n <= 16:
        signs = 1 - 2 * ((np.arange(2**n)[:, None] >> np.arange(n)) & 1)
    else:
        signs = rng.choice([-1, 1], size=(20000, n))
    sums = np.abs(signs @ d)
    return float(np.mean(sums >= observed - 1e-12))


def mcnemar_exact_p(correct_a: np.ndarray, correct_b: np.ndarray) -> float:
    f = int(np.sum((correct_b == 1) & (correct_a == 0)))
    g = int(np.sum((correct_b == 0) & (correct_a == 1)))
    if f + g == 0:
        return 1.0
    return float(stats.binomtest(f, f + g, 0.5).pvalue)


HEAVY_DF = 5


def regression_draw(
    rng: np.random.Generator, n: int, sigma_b: float, heavy: bool = False
) -> tuple[np.ndarray, np.ndarray]:
    z1, z2 = rng.standard_normal(n), rng.standard_normal(n)
    scale = np.sqrt(HEAVY_DF / rng.chisquare(HEAVY_DF, n)) if heavy else 1.0
    return z1 * scale, sigma_b * (0.7 * z1 + np.sqrt(1 - 0.49) * z2) * scale


def classification_draw(
    rng: np.random.Generator, n: int, accuracy_b: float
) -> tuple[np.ndarray, np.ndarray]:
    u = rng.random(n)
    correct_a = (u < 0.80).astype(float)
    correct_b = (u < accuracy_b).astype(float)
    redraw = rng.random(n) < 0.2
    correct_b[redraw] = rng.random(redraw.sum()) < accuracy_b
    return correct_a, correct_b


def run_regression(
    sets: int, sizes: list[int], seed: int, heavy: bool = False
) -> dict[str, dict[str, float]]:
    rng = np.random.default_rng(seed)
    out: dict[str, dict[str, float]] = {}
    for n in sizes:
        hits = dict.fromkeys(["percentile", "bca", "bootstrap_t", "delta_t"], 0)
        widths = dict.fromkeys(hits, 0.0)
        null_reject = dict.fromkeys(
            ["percentile", "bca", "bootstrap_t", "delta_t", "sign_flip"], 0
        )
        for null in (False, True):
            truth = (
                0.0
                if null
                else 0.2 * (np.sqrt(HEAVY_DF / (HEAVY_DF - 2)) if heavy else 1.0)
            )
            for _ in range(sets):
                err_a, err_b = regression_draw(rng, n, 1.0 if null else 1.2, heavy)
                theta = float(rmse_difference(err_a, err_b))
                idx = rng.integers(0, n, size=(REPLICATES, n))
                boot = rmse_difference(err_a[idx], err_b[idx])
                jack_idx = np.array([np.delete(np.arange(n), i) for i in range(n)])
                jack = rmse_difference(err_a[jack_idx], err_b[jack_idx])
                infl = rmse_influence(err_a, err_b)
                se = float(infl.std(ddof=1) / np.sqrt(n))
                boot_se = rmse_influence(err_a[idx], err_b[idx]).std(
                    -1, ddof=1
                ) / np.sqrt(n)
                t_q = stats.t.ppf(0.975, n - 1)
                intervals = {
                    "percentile": percentile(boot, theta, jack),
                    "bca": bca(boot, theta, jack),
                    "bootstrap_t": bootstrap_t(theta, se, boot, boot_se),
                    "delta_t": (theta - t_q * se, theta + t_q * se),
                }
                for name, (low, high) in intervals.items():
                    if null:
                        null_reject[name] += not (low <= 0 <= high)
                    else:
                        hits[name] += low <= truth <= high
                        widths[name] += high - low
                if null:
                    p = sign_flip_p(err_b**2 - err_a**2, rng)
                    null_reject["sign_flip"] += p <= 0.05
        row = {f"coverage_{k}": v / sets for k, v in hits.items()}
        row.update({f"width_{k}": v / sets for k, v in widths.items()})
        row.update({f"type1_{k}": v / sets for k, v in null_reject.items()})
        out[str(n)] = row
    return out


def run_classification(
    sets: int, sizes: list[int], seed: int
) -> dict[str, dict[str, float]]:
    rng = np.random.default_rng(seed)
    out: dict[str, dict[str, float]] = {}
    for n in sizes:
        names = ["percentile", "bca", "newcombe", "bonett_price"]
        hits = dict.fromkeys(names, 0)
        widths = dict.fromkeys(names, 0.0)
        null_reject = dict.fromkeys(names + ["mcnemar_exact"], 0)
        for null in (False, True):
            truth = 0.0 if null else 0.05
            for _ in range(sets):
                correct_a, correct_b = classification_draw(
                    rng, n, 0.80 if null else 0.85
                )
                d = correct_b - correct_a
                theta = float(d.mean())
                idx = rng.integers(0, n, size=(REPLICATES, n))
                boot = d[idx].mean(1)
                jack = np.array([np.delete(d, i).mean() for i in range(n)])
                intervals: dict[str, tuple[float, float]] = {
                    "percentile": percentile(boot, theta, jack),
                    "bca": bca(boot, theta, jack),
                    "newcombe": newcombe(correct_a, correct_b),
                    "bonett_price": bonett_price(correct_a, correct_b),
                }
                for name, (low, high) in intervals.items():
                    if null:
                        null_reject[name] += not (low <= 0 <= high)
                    else:
                        hits[name] += low <= truth <= high
                        widths[name] += high - low
                if null:
                    null_reject["mcnemar_exact"] += (
                        mcnemar_exact_p(correct_a, correct_b) <= 0.05
                    )
        row = {f"coverage_{k}": v / sets for k, v in hits.items()}
        row.update({f"width_{k}": v / sets for k, v in widths.items()})
        row.update({f"type1_{k}": v / sets for k, v in null_reject.items()})
        out[str(n)] = row
    return out


def run_clustered(
    sets: int, groups: list[int], seed: int, m: int = 4
) -> dict[str, dict[str, float]]:
    """Record-level versus group-level paired percentile bootstrap with family effects."""
    rng = np.random.default_rng(seed)
    icc, family_corr, record_corr = 0.5, 0.3, 0.7
    out: dict[str, dict[str, float]] = {}
    for g in groups:
        hits = {"record": 0, "group": 0}
        for _ in range(sets):
            fam_a = rng.standard_normal(g)
            fam_b = family_corr * fam_a + np.sqrt(
                1 - family_corr**2
            ) * rng.standard_normal(g)
            z1 = rng.standard_normal((g, m))
            z2 = record_corr * z1 + np.sqrt(1 - record_corr**2) * rng.standard_normal(
                (g, m)
            )
            err_a = np.sqrt(icc) * fam_a[:, None] + np.sqrt(1 - icc) * z1
            err_b = 1.2 * (np.sqrt(icc) * fam_b[:, None] + np.sqrt(1 - icc) * z2)
            flat_a, flat_b = err_a.ravel(), err_b.ravel()
            n = flat_a.size
            idx = rng.integers(0, n, size=(REPLICATES, n))
            low, high = np.percentile(
                rmse_difference(flat_a[idx], flat_b[idx]), [2.5, 97.5]
            )
            hits["record"] += low <= 0.2 <= high
            gidx = rng.integers(0, g, size=(REPLICATES, g))
            boot = rmse_difference(
                err_a[gidx].reshape(REPLICATES, -1), err_b[gidx].reshape(REPLICATES, -1)
            )
            low, high = np.percentile(boot, [2.5, 97.5])
            hits["group"] += low <= 0.2 <= high
        out[str(g)] = {
            "records": g * m,
            "coverage_record_bootstrap": hits["record"] / sets,
            "coverage_group_bootstrap": hits["group"] / sets,
        }
    return out


def table(title: str, rows: dict[str, dict[str, float]], keys: list[str]) -> str:
    lines = [
        title,
        "| units | " + " | ".join(keys) + " |",
        "|---:|" + "---:|" * len(keys),
    ]
    for n, row in rows.items():
        lines.append(f"| {n} | " + " | ".join(f"{row[k]:.3f}" for k in keys) + " |")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sets", type=int, default=2000)
    parser.add_argument("--json")
    args = parser.parse_args()
    sizes = [5, 10, 30, 100]
    runs: dict[str, Callable[[], dict[str, dict[str, float]]]] = {
        "regression": lambda: run_regression(args.sets, sizes, 1),
        "regression_heavy_tailed": lambda: run_regression(
            args.sets, sizes, 4, heavy=True
        ),
        "classification": lambda: run_classification(args.sets, sizes, 2),
        "clustered": lambda: run_clustered(args.sets, [5, 10, 30], 3),
    }
    results = {name: run() for name, run in runs.items()}
    reg, cls = results["regression"], results["classification"]
    print(
        table(
            "RMSE difference: coverage of nominal 95% intervals",
            reg,
            [
                "coverage_percentile",
                "coverage_bca",
                "coverage_bootstrap_t",
                "coverage_delta_t",
            ],
        )
    )
    print(
        table(
            "RMSE difference: mean interval width",
            reg,
            ["width_percentile", "width_bca", "width_bootstrap_t", "width_delta_t"],
        )
    )
    print(
        table(
            "RMSE: rejection rate of a true null at the 5% level",
            reg,
            [
                "type1_percentile",
                "type1_bca",
                "type1_bootstrap_t",
                "type1_delta_t",
                "type1_sign_flip",
            ],
        )
    )
    heavy = results["regression_heavy_tailed"]
    print(
        table(
            f"Heavy-tailed (t, {HEAVY_DF} df) RMSE difference: coverage of nominal 95% intervals",
            heavy,
            [
                "coverage_percentile",
                "coverage_bca",
                "coverage_bootstrap_t",
                "coverage_delta_t",
            ],
        )
    )
    print(
        table(
            f"Heavy-tailed (t, {HEAVY_DF} df) RMSE: rejection rate of a true null at the 5% level",
            heavy,
            [
                "type1_percentile",
                "type1_bca",
                "type1_bootstrap_t",
                "type1_delta_t",
                "type1_sign_flip",
            ],
        )
    )
    print(
        table(
            "Accuracy difference: coverage of nominal 95% intervals",
            cls,
            [
                "coverage_percentile",
                "coverage_bca",
                "coverage_newcombe",
                "coverage_bonett_price",
            ],
        )
    )
    print(
        table(
            "Accuracy difference: mean interval width",
            cls,
            ["width_percentile", "width_bca", "width_newcombe", "width_bonett_price"],
        )
    )
    print(
        table(
            "Accuracy: rejection rate of a true null at the 5% level",
            cls,
            [
                "type1_percentile",
                "type1_bca",
                "type1_newcombe",
                "type1_bonett_price",
                "type1_mcnemar_exact",
            ],
        )
    )
    print(
        table(
            "Clustered held-out records (m = 4 per group): percentile coverage",
            results["clustered"],
            ["records", "coverage_record_bootstrap", "coverage_group_bootstrap"],
        )
    )
    if args.json:
        with open(args.json, "w", encoding="utf-8") as stream:
            json.dump(
                {"sets": args.sets, "replicates": REPLICATES, **results},
                stream,
                indent=2,
            )


if __name__ == "__main__":
    main()
