"""The statistics behind comparison reports: hand-computed cases, invariants and the policy."""

import itertools
import json
import math
import random
from pathlib import Path

import pytest

from isd_studio import comparison_stats as cs

RESULTS = (
    Path(__file__).resolve().parents[1]
    / "docs/development/validation/results/comparison_methods.json"
)


# Student t quantiles at 0.975, from published tables (to 9 significant digits).
@pytest.mark.parametrize(
    ("df", "quantile"),
    [
        (1, 12.7062047),
        (2, 4.30265273),
        (4, 2.77644511),
        (9, 2.26215716),
        (29, 2.04522964),
        (99, 1.98421695),
    ],
)
def test_t_quantiles_match_tables(df: int, quantile: float) -> None:
    assert cs.t_quantile(0.975, df) == pytest.approx(quantile, rel=1e-8)


def test_clopper_pearson_hand_cases() -> None:
    # 0 of 5 and 5 of 5 have closed forms: 1 - 0.025^(1/5) and 0.025^(1/5).
    root = 0.025 ** (1 / 5)
    assert cs.clopper_pearson(0, 5) == pytest.approx((0.0, 1 - root), abs=1e-12)
    assert cs.clopper_pearson(5, 5) == pytest.approx((root, 1.0), abs=1e-12)
    # 1 of 2: the limits solve (1 - p)^2 = 0.025 and p^2 = 0.025.
    assert cs.clopper_pearson(1, 2) == pytest.approx(
        (1 - math.sqrt(0.975), math.sqrt(0.975)), abs=1e-12
    )


def test_clopper_pearson_limits_have_the_defining_tail_probabilities() -> None:
    rng = random.Random(3)
    for _ in range(40):
        n = rng.randint(1, 60)
        x = rng.randint(1, n - 1) if n > 1 else 1
        low, high = cs.clopper_pearson(x, n)

        def tail(p: float, ks: range) -> float:
            return math.fsum(math.comb(n, k) * p**k * (1 - p) ** (n - k) for k in ks)  # noqa: B023

        assert tail(low, range(x, n + 1)) == pytest.approx(0.025, abs=1e-10)
        if x < n:
            assert tail(high, range(x + 1)) == pytest.approx(0.025, abs=1e-10)


def _wilson(x: float, n: float, z: float) -> tuple[float, float]:
    centre = (x + z * z / 2) / (n + z * z)
    half = z * math.sqrt(x * (n - x) / n + z * z / 4) / (n + z * z)
    return centre - half, centre + half


def test_newcombe_reduces_to_wilson_limits_when_phi_is_zero() -> None:
    # 10 both right, 5 candidate only, 3 reference only, 2 neither: AD - BC = 20 - 15 = 5 <= n/2,
    # so Newcombe's corrected phi is 0 and the limits combine the two Wilson intervals.
    z = cs.normal_quantile(0.975)
    l1, u1 = _wilson(15, 20, z)
    l2, u2 = _wilson(13, 20, z)
    theta = (15 - 13) / 20
    want = (
        theta - math.sqrt((15 / 20 - l1) ** 2 + (u2 - 13 / 20) ** 2),
        theta + math.sqrt((u1 - 15 / 20) ** 2 + (13 / 20 - l2) ** 2),
    )
    assert cs.newcombe(10, 5, 3, 2) == pytest.approx(want, abs=1e-12)
    # Swapping the heads negates the interval.
    low, high = cs.newcombe(10, 3, 5, 2)
    assert (low, high) == pytest.approx((-want[1], -want[0]), abs=1e-12)


def test_newcombe_does_not_collapse_when_the_heads_agree() -> None:
    low, high = cs.newcombe(8, 0, 0, 2)
    assert low < 0 < high and high - low > 0.3


@pytest.mark.parametrize(
    ("differences", "p_value"),
    [
        # 8 sign patterns of 1, 2, 3; |sum| >= 6 only for all-plus and all-minus.
        ([1.0, 2.0, 3.0], 2 / 8),
        # Integer group totals 2, -1, 3: |sum| >= 4 for 6, 4, -4, -6.
        ([2.0, -1.0, 3.0], 4 / 8),
        # Real values: totals 5 and 4 on each side reach |4|; 4 of 16 patterns.
        ([1.5, -0.5, 2.0, 1.0], 4 / 16),
        # McNemar's exact test: 7 records only the candidate got right, 1 only the reference;
        # p = 2 P(X >= 7), X ~ Binomial(8, 1/2) = 2 * 9 / 256. Ties (0) do not count.
        ([1.0] * 7 + [-1.0] + [0.0] * 4, 18 / 256),
        # 3 + 0 discordant records: the smallest p with 3 units, 2 / 8.
        ([1.0, 1.0, 1.0, 0.0], 0.25),
        ([0.0, 0.0], 1.0),
    ],
)
def test_sign_flip_test_matches_hand_computed_p_values(
    differences: list[float], p_value: float
) -> None:
    result = cs.sign_flip_test(differences, seed=1)
    assert result.exact and result.p_value == pytest.approx(p_value, abs=1e-15)
    k = sum(d != 0 for d in differences)
    assert result.nonzero_units == k
    assert result.smallest_p == (2.0 / 2**k if k else 1.0)


def test_sign_flip_test_cannot_reach_005_with_five_units() -> None:
    result = cs.sign_flip_test([0.3, 0.1, 0.4, 0.15, 0.9], seed=1)
    assert result.exact and result.p_value == result.smallest_p == 2 / 32 > 0.05


def _brute_force(values: list[float]) -> float:
    total = abs(math.fsum(values))
    hits = sum(
        abs(math.fsum(s * v for s, v in zip(signs, values, strict=True)))
        >= total - 1e-9 * math.fsum(abs(v) for v in values)
        for signs in itertools.product((1, -1), repeat=len(values))
    )
    return hits / (1 << len(values))


def test_exact_sign_flip_matches_brute_force_enumeration() -> None:
    rng = random.Random(7)
    for k in range(1, 15):
        values = [rng.gauss(0.2, 1) for _ in range(k)]
        assert cs.sign_flip_test(values, 1).p_value == pytest.approx(
            _brute_force(values), abs=1e-15
        )
        integers = [float(rng.randint(-4, 4)) for _ in range(k)]
        assert cs.sign_flip_test(integers, 1).p_value == pytest.approx(
            _brute_force(integers), abs=1e-15
        )


def test_monte_carlo_sign_flip_is_deterministic_and_close_to_exact(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rng = random.Random(11)
    values = [rng.gauss(0.15, 1) for _ in range(31)]
    first = cs.sign_flip_test(values, seed=5)
    assert not first.exact and first.replicates == cs.REPLICATES
    assert cs.sign_flip_test(values, seed=5) == first
    assert first.smallest_p == 1 / (cs.REPLICATES + 1)
    monkeypatch.setattr(cs, "EXACT_LIMIT", 31)
    exact = cs.sign_flip_test(values, seed=5)
    assert exact.exact
    # Within 4 binomial standard errors of the exact value.
    se = math.sqrt(exact.p_value * (1 - exact.p_value) / cs.REPLICATES)
    assert abs(first.p_value - exact.p_value) <= 4 * se + 1 / cs.REPLICATES


def test_units_number_labels_in_order_of_first_appearance() -> None:
    units = cs.Units.of(["b", "a", "b", "c"])
    assert units.index == (0, 1, 0, 2) and units.count == 3
    assert units.sizes == [2, 1, 1] and not units.singletons
    assert units.sums([1.0, 2.0, 3.0, 4.0]) == [4.0, 2.0, 4.0]


def test_group_units_do_not_narrow_the_accuracy_interval() -> None:
    rng = random.Random(5)
    correct = [float(rng.random() < 0.8) for _ in range(40)]
    records = cs.Units.of([str(i) for i in range(40)])
    groups = cs.Units.of([str(i // 4) for i in range(40)])
    assert cs.accuracy_interval(correct, records) == cs.clopper_pearson(
        math.fsum(correct), 40
    )
    low_r, high_r = cs.accuracy_interval(correct, records)
    low_g, high_g = cs.accuracy_interval(correct, groups)
    # Fewer degrees of freedom never narrow the interval.
    assert high_g - low_g >= high_r - low_r - 1e-12


def test_rmse_difference_interval_is_the_jackknife_t_interval() -> None:
    rng = random.Random(9)
    a = [rng.gauss(0, 1) ** 2 for _ in range(12)]
    b = [rng.gauss(0, 1.3) ** 2 for _ in range(12)]
    units = cs.Units.of([str(i // 2) for i in range(12)])

    def rmse(values: list[float]) -> float:
        return math.sqrt(sum(values) / len(values))

    theta = rmse(b) - rmse(a)
    leave = [
        rmse([v for i, v in enumerate(b) if i // 2 != g])
        - rmse([v for i, v in enumerate(a) if i // 2 != g])
        for g in range(6)
    ]
    mean = sum(leave) / 6
    se = math.sqrt(5 / 6 * sum((v - mean) ** 2 for v in leave))
    t = 2.57058184  # t_{0.975, 5}
    assert cs.rmse_difference_interval(a, b, units) == pytest.approx(
        (theta - t * se, theta + t * se), abs=1e-7
    )


def test_rmse_interval_is_none_without_error() -> None:
    assert cs.rmse_interval([0.0] * 6, cs.Units.of(list("abcdef"))) is None


def test_coverage_table_is_the_committed_simulation() -> None:
    results = json.loads(RESULTS.read_text(encoding="utf-8"))
    assert results["label_coverage"] == cs.LABEL_COVERAGE
    assert results["approximate_coverage"] == cs.APPROXIMATE_COVERAGE
    assert results["sets"] == cs.SIMULATED_SETS
    assert tuple(results["sizes"]) == cs.SIMULATED_UNITS
    for (task, quantity), table in cs.COVERAGE.items():
        stored = results["coverage"][task][quantity]
        assert {int(k): tuple(v) for k, v in stored.items()} == table
        statuses = results["status"][task][quantity]
        assert statuses == {
            str(n): cs.evidence(task, quantity, n).status for n in cs.SIMULATED_UNITS
        }


def test_label_needs_coverage_beyond_monte_carlo_error() -> None:
    # 0.9265 over 4,000 sets has a lower 95% bound of 0.918: not enough for the label.
    assert not cs.label_supported(0.9265)
    assert cs.label_supported(0.938)
    assert not cs.label_supported(cs.LABEL_COVERAGE)


@pytest.mark.parametrize("task", ["classification", "regression"])
@pytest.mark.parametrize("quantity", ["estimate", "difference"])
def test_no_nominal_label_below_the_threshold(
    task: cs.Task, quantity: cs.Quantity
) -> None:
    order = {"withheld": 0, "approximate": 1, "labelled": 2}
    previous = 0
    for units in range(1, 160):
        e = cs.evidence(task, quantity, units)
        if units < min(cs.SIMULATED_UNITS):
            assert e.status == "withheld" and e.coverage is None
            continue
        assert e.coverage is not None and e.simulated_units is not None
        low = e.coverage[0]
        # The label is claimed exactly where the measured coverage earns it.
        assert (e.level == cs.LEVEL) == cs.label_supported(low)
        assert (e.level == cs.LEVEL) <= (low >= cs.LABEL_COVERAGE)
        assert (e.status == "withheld") == (low < cs.APPROXIMATE_COVERAGE)
        # The lowest coverage covers every simulated size at or above the applicable one.
        table = cs.COVERAGE[(task, quantity)]
        assert low == min(v[0] for s, v in table.items() if s >= e.simulated_units)
        # More units never give a weaker status.
        assert order[e.status] >= previous
        previous = order[e.status]


def test_shipped_policy_by_task_and_size() -> None:
    """The decision rule's outcome, as documented in bench-probes.md."""
    status = {
        (task, quantity): [
            cs.evidence(task, quantity, n).status for n in (4, 5, 29, 30)
        ]
        for task, quantity in cs.COVERAGE
    }
    assert status == {
        ("classification", "estimate"): [
            "withheld",
            "labelled",
            "labelled",
            "labelled",
        ],
        ("classification", "difference"): [
            "withheld",
            "labelled",
            "labelled",
            "labelled",
        ],
        ("regression", "estimate"): [
            "withheld",
            "approximate",
            "approximate",
            "approximate",
        ],
        ("regression", "difference"): [
            "withheld",
            "approximate",
            "approximate",
            "labelled",
        ],
    }


def test_evidence_follows_the_thresholds(monkeypatch: pytest.MonkeyPatch) -> None:
    table = {5: (0.80, 0.99), 10: (0.91, 0.97), 20: (0.945, 0.96), 30: (0.95, 0.97)}
    monkeypatch.setitem(cs.COVERAGE, ("regression", "difference"), table)
    status = {
        n: cs.evidence("regression", "difference", n).status
        for n in (4, 5, 9, 10, 25, 99)
    }
    assert status == {
        4: "withheld",
        5: "withheld",
        9: "withheld",
        10: "approximate",
        25: "labelled",
        99: "labelled",
    }
    assert cs.evidence("regression", "difference", 12).coverage == (0.91, 0.97)
    # Just above 0.925, but within Monte Carlo error: approximate.
    assert cs.decide({5: (0.928, 0.95)}, 8).status == "approximate"
