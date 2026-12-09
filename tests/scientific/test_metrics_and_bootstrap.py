"""Held-out metrics against independent formulas; comparison statistics against re-implementations."""

import itertools
import math
import random

import pytest

from isd_studio import reports
from isd_studio.jobs import JobContext
from isd_studio.probe_worker import metrics


def ranks(values: list[float]) -> list[float]:
    """Average ranks of ties, written independently of Studio's implementation."""
    order = sorted(range(len(values)), key=lambda i: values[i])
    out = [0.0] * len(values)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        for k in range(i, j + 1):
            out[order[k]] = (i + j) / 2 + 1
        i = j + 1
    return out


def pearson(x: list[float], y: list[float]) -> float:
    mx, my = sum(x) / len(x), sum(y) / len(y)
    sxy = sum((a - mx) * (b - my) for a, b in zip(x, y, strict=True))
    sxx = sum((a - mx) ** 2 for a in x)
    syy = sum((b - my) ** 2 for b in y)
    return sxy / math.sqrt(sxx * syy)


def reference_regression(y: list[float], p: list[float]) -> dict[str, float | None]:
    n = len(y)
    mse = sum((a - b) ** 2 for a, b in zip(y, p, strict=True)) / n
    mean = sum(y) / n
    tss = sum((a - mean) ** 2 for a in y)
    return {
        "mae": sum(abs(a - b) for a, b in zip(y, p, strict=True)) / n,
        "rmse": math.sqrt(mse),
        "r2": 1 - mse * n / tss if tss else None,
        "spearman": pearson(ranks(y), ranks(p))
        if len(set(y)) > 1 and len(set(p)) > 1
        else None,
    }


def reference_classification(y: list[str], p: list[str]) -> dict[str, float]:
    labels = sorted(set(y) | set(p))
    f1 = []
    for label in labels:
        tp = sum(a == b == label for a, b in zip(y, p, strict=True))
        fp = sum(b == label and a != label for a, b in zip(y, p, strict=True))
        fn = sum(a == label and b != label for a, b in zip(y, p, strict=True))
        f1.append(0.0 if tp == 0 else 2 * tp / (2 * tp + fp + fn))
    return {
        "accuracy": sum(a == b for a, b in zip(y, p, strict=True)) / len(y),
        "macro_f1": sum(f1) / len(f1),
    }


@pytest.mark.parametrize("seed", range(60))
def test_metrics_match_independent_formulas(seed: int) -> None:
    rng = random.Random(seed)
    n = rng.randint(1, 40)
    y = [
        float(rng.randint(0, 4)) if seed % 3 == 0 else rng.gauss(0, 1) for _ in range(n)
    ]
    p = [
        float(rng.randint(0, 4)) if seed % 2 == 0 else rng.gauss(0, 1) for _ in range(n)
    ]
    got, want = metrics("regression", list(y), list(p)), reference_regression(y, p)
    for key, value in want.items():
        if value is None:
            assert got[key] is None
        else:
            assert got[key] == pytest.approx(value, abs=1e-12)
    labels = "ABC"[: rng.randint(1, 3)]
    ty = [rng.choice(labels) for _ in range(n)]
    tp = [rng.choice("ABCD") for _ in range(n)]
    got_c = metrics("classification", list(ty), list(tp))
    for key, value in reference_classification(ty, tp).items():
        assert got_c[key] == pytest.approx(value, abs=1e-12)


def test_metrics_match_scikit_learn_when_available() -> None:
    sk = pytest.importorskip("sklearn.metrics")
    stats = pytest.importorskip("scipy.stats")
    rng = random.Random(1)
    for _ in range(200):
        n = rng.randint(3, 30)
        y = [round(rng.gauss(0, 1), 1) for _ in range(n)]
        p = [round(rng.gauss(0, 1), 1) for _ in range(n)]
        got = metrics("regression", list(y), list(p))
        assert got["mae"] == pytest.approx(sk.mean_absolute_error(y, p), abs=1e-12)
        assert got["rmse"] == pytest.approx(
            math.sqrt(sk.mean_squared_error(y, p)), abs=1e-12
        )
        assert got["r2"] == pytest.approx(sk.r2_score(y, p), abs=1e-12)
        assert got["spearman"] == pytest.approx(
            stats.spearmanr(y, p).statistic, abs=1e-12
        )
        ty = [rng.choice("AB") for _ in range(n)]
        tp = [rng.choice("ABC") for _ in range(n)]
        labels = sorted(set(ty) | set(tp))
        got_c = metrics("classification", list(ty), list(tp))
        assert got_c["macro_f1"] == pytest.approx(
            sk.f1_score(ty, tp, labels=labels, average="macro", zero_division=0),
            abs=1e-12,
        )


def reimplemented_rmse_difference(
    truth: list[float], reference: list[float], candidate: list[float], units: list[str]
) -> tuple[float, list[float], float]:
    """RMSE difference, its leave-one-unit-out jackknife t interval and the sign-flip p-value.

    Written from the definitions in bench-probes.md, independently of Studio's implementation:
    plain loops, a tabulated t quantile and brute-force enumeration of the sign patterns.
    """
    blocks: dict[str, list[int]] = {}
    for i, u in enumerate(units):
        blocks.setdefault(u, []).append(i)

    def rmse(values: list[float], rows: list[int]) -> float:
        return math.sqrt(sum((truth[i] - values[i]) ** 2 for i in rows) / len(rows))

    every = list(range(len(truth)))
    theta = rmse(candidate, every) - rmse(reference, every)
    names = list(blocks)
    leave = []
    for name in names:
        rows = [i for i in every if units[i] != name]
        leave.append(rmse(candidate, rows) - rmse(reference, rows))
    g = len(names)
    mean = sum(leave) / g
    se = math.sqrt((g - 1) / g * sum((v - mean) ** 2 for v in leave))
    t = {5: 2.7764451051977987, 7: 2.4469118511449692}[g]  # t_{0.975, g - 1}
    diffs = [
        sum(
            (truth[i] - candidate[i]) ** 2 - (truth[i] - reference[i]) ** 2
            for i in blocks[n]
        )
        for n in names
    ]
    observed = abs(sum(diffs))
    extreme = sum(
        abs(sum(s * d for s, d in zip(signs, diffs, strict=True)))
        >= observed - 1e-9 * sum(abs(d) for d in diffs)
        for signs in itertools.product((1, -1), repeat=g)
    )
    return theta, [theta - t * se, theta + t * se], extreme / 2**g


@pytest.mark.parametrize("unit", ["record", "group"])
def test_comparison_statistics_match_a_reimplementation(unit: str) -> None:
    rng = random.Random(4)
    n = 7 if unit == "record" else 20
    truth = [rng.gauss(0, 1) for _ in range(n)]
    predictions = [[t + rng.gauss(0, s) for t in truth] for s in (0.5, 0.8)]
    labels = [str(i) if unit == "record" else str(i // 4) for i in range(n)]
    analysis = reports.AnalysisUnit(
        "record" if unit == "record" else "group", labels, None, "requested", []
    )
    ctx = JobContext("cpu", None, lambda *_: None)
    primaries, _ = reports._analyse(
        "regression", list(truth), [list(p) for p in predictions], analysis, 9, ctx
    )
    theta, interval, p = reimplemented_rmse_difference(
        truth, predictions[0], predictions[1], labels
    )
    got = primaries[1]
    assert got["difference"] == pytest.approx(theta, abs=1e-12)
    assert got["p_value"] == pytest.approx(p, abs=1e-12) and got["p_value_exact"]
    if got["difference_interval"] is not None:
        assert got["difference_interval"] == pytest.approx(interval, abs=1e-9)


def coverage(units: int, sets: int, seed: int) -> tuple[str, float | None]:
    """How Studio reports the RMSE difference at this many units, and how often it covers.

    Returns the interval's status and the share of simulated test sets whose reported
    interval contains the true RMSE difference (None when no interval is reported).
    """
    rng = random.Random(seed)
    ctx = JobContext("cpu", None, lambda *_: None)
    hits = reported = 0
    status = ""
    labels = [str(i) for i in range(units)]
    analysis = reports.AnalysisUnit("record", labels, None, "split", [])
    for s in range(sets):
        z1 = [rng.gauss(0, 1) for _ in range(units)]
        z2 = [rng.gauss(0, 1) for _ in range(units)]
        truth = [0.0] * units
        a = [-e for e in z1]
        b = [
            -1.2 * (0.7 * x + math.sqrt(1 - 0.49) * y)
            for x, y in zip(z1, z2, strict=True)
        ]
        primaries, u = reports._analyse(
            "regression", list(truth), [list(a), list(b)], analysis, s, ctx
        )
        status = u["difference"]["status"]
        interval = primaries[1]["difference_interval"]
        if interval is not None:
            reported += 1
            hits += interval[0] <= 0.2 <= interval[1]
    return status, hits / reported if reported else None


def test_report_interval_has_nominal_coverage_at_five_units() -> None:
    # D2: Studio 0.5 labelled its percentile interval 95% here and it covered about 0.82.
    # Whatever interval Studio reports now must cover; 300 sets, binomial s.e. about 0.013.
    status, covered = coverage(5, 300, 1)
    if status == "withheld":
        assert covered is None
    else:
        assert covered is not None and covered >= 0.90


def test_report_interval_is_close_to_nominal_at_one_hundred_units() -> None:
    status, covered = coverage(100, 150, 2)
    assert status != "withheld" and covered is not None and covered >= 0.88
