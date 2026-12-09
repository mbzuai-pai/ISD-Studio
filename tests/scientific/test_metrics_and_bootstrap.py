"""Held-out metrics and the paired bootstrap against independent implementations."""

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


def independent_bootstrap(
    task: str,
    truth: list[float],
    predictions: list[list[float]],
    units: list[str],
    seed: int,
) -> list[tuple[float, list[float]]]:
    """Paired percentile bootstrap re-derived from the documented method and seeded draws."""
    groups: dict[str, list[int]] = {}
    for i, u in enumerate(units):
        groups.setdefault(u, []).append(i)
    blocks = list(groups.values())
    rng = random.Random(seed)
    draws = [rng.choices(range(len(blocks)), k=len(blocks)) for _ in range(1000)]

    def score(rows: list[int], values: list[float]) -> float:
        errors = [(truth[i] - values[i]) ** 2 for i in rows]
        return math.sqrt(sum(errors) / len(errors))

    samples = [
        [score([i for b in draw for i in blocks[b]], values) for draw in draws]
        for values in predictions
    ]

    def interval(values: list[float]) -> list[float]:
        ordered = sorted(values)
        out = []
        for q in (0.025, 0.975):
            pos = q * (len(ordered) - 1)
            lo = math.floor(pos)
            out.append(
                ordered[lo] + (pos - lo) * (ordered[math.ceil(pos)] - ordered[lo])
            )
        return out

    return [
        (
            score(list(range(len(truth))), values),
            interval([a - b for a, b in zip(sample, samples[0], strict=True)]),
        )
        for values, sample in zip(predictions, samples, strict=True)
    ]


@pytest.mark.parametrize("unit", ["record", "group"])
def test_paired_bootstrap_matches_an_independent_derivation(unit: str) -> None:
    rng = random.Random(4)
    truth = [rng.gauss(0, 1) for _ in range(24)]
    predictions = [[t + rng.gauss(0, s) for t in truth] for s in (0.5, 0.8, 1.1)]
    units = [str(i) if unit == "record" else str(i // 4) for i in range(24)]
    ctx = JobContext("cpu", None, lambda *_: None)
    got = reports._bootstrap(
        "regression", list(truth), [list(p) for p in predictions], units, 9, ctx
    )
    want = independent_bootstrap("regression", truth, predictions, units, 9)
    for g, (estimate, difference) in zip(got, want, strict=True):
        assert g["estimate"] == pytest.approx(estimate, abs=1e-12)
        assert g["difference_interval"] == pytest.approx(difference, abs=1e-12)


def coverage(units: int, sets: int, seed: int) -> float:
    """Share of simulated test sets whose Studio 95% interval contains the true RMSE difference."""
    rng = random.Random(seed)
    ctx = JobContext("cpu", None, lambda *_: None)
    hits = 0
    for s in range(sets):
        z1 = [rng.gauss(0, 1) for _ in range(units)]
        z2 = [rng.gauss(0, 1) for _ in range(units)]
        truth = [0.0] * units
        a = [-e for e in z1]
        b = [
            -1.2 * (0.7 * x + math.sqrt(1 - 0.49) * y)
            for x, y in zip(z1, z2, strict=True)
        ]
        out = reports._bootstrap(
            "regression",
            list(truth),
            [list(a), list(b)],
            [str(i) for i in range(units)],
            s,
            ctx,
        )
        low, high = out[1]["difference_interval"]
        hits += low <= 0.2 <= high
    return hits / sets


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="D2: Studio's 95% paired percentile interval covers the true RMSE difference ~82% of the time at 5 units",
)
def test_report_interval_has_nominal_coverage_at_five_units() -> None:
    # 300 simulated sets; nominal 95% coverage would give about 0.95 (binomial s.e. 0.013).
    assert coverage(5, 300, 1) >= 0.90


def test_report_interval_is_close_to_nominal_at_one_hundred_units() -> None:
    assert coverage(100, 150, 2) >= 0.88


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="D2: comparison defaults to record resampling even when the split kept groups together",
)
def test_comparison_resamples_the_split_unit_by_default() -> None:
    assert (
        reports.CompareRequest.model_validate({"job_ids": [1, 2]}).bootstrap_unit
        == "group"
    )
