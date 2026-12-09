"""Intervals and paired tests for comparing probe heads on shared held-out records.

Everything is computed on *units*: single records, or groups of records that the split kept
together (``reports`` decides which). Each function takes per-record values and the unit of
every record, so the same code serves both. Only the standard library is used; every sum
goes through ``math.fsum`` so that results do not depend on the Python version.

Which interval Studio reports, and whether it may carry its nominal 95% label, is decided by
:func:`evidence` from coverage measured in simulation
(``docs/development/validation/analysis/comparison_methods.py``). The methods, the measured
coverage and the decision rule are documented in ``docs/development/bench-probes.md``.
"""

import bisect
import math
import random
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from statistics import NormalDist
from typing import Literal

LEVEL = 0.95
SIMULATED_UNITS = (5, 10, 20, 30, 50, 100)
Task = Literal["classification", "regression"]
Quantity = Literal["estimate", "difference"]
# Records as units (independent records) or groups of records: separate methods and evidence.
Kind = Literal["records", "groups"]
Status = Literal["labelled", "approximate", "withheld"]

# An interval keeps its nominal 95% label only where its lowest simulated coverage in the
# envelope is at least 0.925 beyond Monte Carlo error: the lower 95% bound of the measured
# coverage (SIMULATED_SETS test sets per condition) must reach the lower limit of Bradley's
# (1978) liberal criterion, a miss rate of at most 1.5 times the nominal 5%. Otherwise,
# where that bound reaches 0.90, the interval is reported as approximate, with the measured
# coverage and no level. Below that, with fewer effective units than were simulated, or
# with one unit holding most of the records, it is not reported.
LABEL_COVERAGE = 0.925
APPROXIMATE_COVERAGE = 0.90
# Bradley's upper limit: a labelled interval whose lowest coverage is above it is described
# as conservative (wider than a 95% interval needs to be).
CONSERVATIVE_COVERAGE = 0.975
SIMULATED_SETS = 2000
# No interval is reported when one unit holds more than this share of the held-out records.
DOMINANT_SHARE = 0.5

# Lowest and highest coverage of each shipped interval over the simulated conditions with
# at least this many effective units, for records and for groups as units:
# results/comparison_methods.json, "coverage" (tests/test_comparison_stats.py checks that the
# two agree). Filled from the committed simulation.
COVERAGE: dict[tuple[Task, Quantity, Kind], dict[int, tuple[float, float]]] = {
    ("classification", "estimate", "records"): {
        5: (0.952, 1.0),
        10: (0.952, 0.997),
        20: (0.952, 0.997),
        30: (0.952, 0.997),
        50: (0.967, 0.9845),
        100: (0.967, 0.9845),
    },
    ("classification", "estimate", "groups"): {
        5: (0.9645, 1.0),
        10: (0.9645, 1.0),
        20: (0.9645, 1.0),
        30: (0.9645, 1.0),
        50: (0.9645, 1.0),
        100: (0.9645, 1.0),
    },
    ("classification", "difference", "records"): {
        5: (0.948, 1.0),
        10: (0.948, 1.0),
        20: (0.948, 1.0),
        30: (0.948, 1.0),
        50: (0.948, 1.0),
        100: (0.948, 1.0),
    },
    ("classification", "difference", "groups"): {
        5: (0.997, 1.0),
        10: (0.997, 1.0),
        20: (0.997, 1.0),
        30: (0.997, 1.0),
        50: (0.997, 1.0),
        100: (0.997, 1.0),
    },
    ("regression", "estimate", "records"): {
        5: (0.8675, 0.949),
        10: (0.8675, 0.949),
        20: (0.8835, 0.949),
        30: (0.889, 0.949),
        50: (0.889, 0.949),
        100: (0.911, 0.9435),
    },
    ("regression", "estimate", "groups"): {
        5: (0.8295, 0.9775),
        10: (0.8295, 0.9775),
        20: (0.858, 0.9775),
        30: (0.865, 0.973),
        50: (0.872, 0.973),
        100: (0.872, 0.973),
    },
    ("regression", "difference", "records"): {
        5: (0.9215, 0.956),
        10: (0.9215, 0.956),
        20: (0.9215, 0.956),
        30: (0.9285, 0.956),
        50: (0.9355, 0.956),
        100: (0.948, 0.956),
    },
    ("regression", "difference", "groups"): {
        5: (0.8815, 0.972),
        10: (0.882, 0.9665),
        20: (0.885, 0.9665),
        30: (0.9, 0.9595),
        50: (0.928, 0.9595),
        100: (0.928, 0.9595),
    },
}

# Regression data check: the share of the total squared error (one head) or of the total
# absolute unit-level difference (a paired difference) that the largest unit contributes.
# Thresholds, by quantity, unit kind and effective-units band, are the 99th percentile of
# that share inside the simulated envelope (results/comparison_methods.json, "tail_check").
# Above the threshold the result warns. The interval would also be withheld only if the
# committed simulation showed that this raises coverage under t3 errors by at least 0.02 in
# every band; it lowered it slightly instead (by 0.005 to 0.017), so the check only warns
# (CHECK_WITHHOLDS, recorded in the same file).
TAIL_CHECK: dict[tuple[Quantity, Kind], dict[int, float]] = {
    ("estimate", "records"): {
        5: 0.967,
        10: 0.858,
        20: 0.754,
        30: 0.669,
        50: 0.581,
        100: 0.457,
    },
    ("estimate", "groups"): {
        5: 0.934,
        10: 0.837,
        20: 0.748,
        30: 0.672,
        50: 0.554,
        100: 0.451,
    },
    ("difference", "records"): {
        5: 0.937,
        10: 0.832,
        20: 0.72,
        30: 0.662,
        50: 0.569,
        100: 0.437,
    },
    ("difference", "groups"): {
        5: 0.932,
        10: 0.835,
        20: 0.722,
        30: 0.634,
        50: 0.553,
        100: 0.422,
    },
}
CHECK_WITHHOLDS = False

# Names of the shipped methods, as metrics.json and the job result state them.
METHODS: dict[tuple[Task, Quantity], tuple[str, str]] = {
    # (method with record units, method with group units)
    ("classification", "estimate"): (
        "Clopper-Pearson exact interval",
        "Clopper-Pearson interval on Kish's effective number of units",
    ),
    ("classification", "difference"): (
        "Newcombe hybrid score interval for paired proportions",
        "Newcombe hybrid score interval on counts scaled to Kish's effective number of units",
    ),
    ("regression", "estimate"): (
        "leave-one-unit-out jackknife t interval for the log mean squared error",
        "leave-one-unit-out jackknife t interval for the log mean squared error",
    ),
    ("regression", "difference"): (
        "leave-one-unit-out jackknife t interval",
        "leave-one-unit-out jackknife t interval",
    ),
}
TEST = "paired sign-flip test"
EXACT_LIMIT = 30  # nonzero real-valued units enumerated exactly (meet in the middle)
REPLICATES = 10_000  # random sign patterns beyond that

_NORMAL = NormalDist()


# --- Distributions ---------------------------------------------------------------------------


def _betacf(a: float, b: float, x: float) -> float:
    """Continued fraction of the incomplete beta function (modified Lentz)."""
    tiny = 1e-300
    c, d = 1.0, 1.0 - (a + b) * x / (a + 1.0)
    d = 1.0 / (d if abs(d) > tiny else tiny)
    h = d
    for m in range(1, 100_000):
        for numerator in (
            m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m)),
            -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1)),
        ):
            d = 1.0 + numerator * d
            d = 1.0 / (d if abs(d) > tiny else tiny)
            c = 1.0 + numerator / c
            c = c if abs(c) > tiny else tiny
            h *= c * d
        if abs(c * d - 1.0) < 1e-15:
            return h
    raise ArithmeticError("incomplete beta function did not converge")


def betainc(a: float, b: float, x: float) -> float:
    """Regularised incomplete beta function I_x(a, b)."""
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    log_front = (
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log1p(-x)
    )
    if x < (a + 1.0) / (a + b + 2.0):
        return math.exp(log_front) * _betacf(a, b, x) / a
    return 1.0 - math.exp(log_front) * _betacf(b, a, 1.0 - x) / b


def beta_quantile(q: float, a: float, b: float) -> float:
    """The x with I_x(a, b) = q, by bisection (deterministic, absolute error < 1e-15)."""
    low, high = 0.0, 1.0
    for _ in range(200):
        middle = (low + high) / 2.0
        if middle in (low, high):
            break
        if betainc(a, b, middle) < q:
            low = middle
        else:
            high = middle
    return (low + high) / 2.0


def t_quantile(p: float, df: float) -> float:
    """Quantile of Student's t distribution, for 0.5 < p < 1."""
    if not 0.5 < p < 1.0 or df <= 0:
        raise ValueError("t_quantile needs 0.5 < p < 1 and positive degrees of freedom")
    # P(|T| > t) = I_{df / (df + t^2)}(df / 2, 1 / 2)
    x = beta_quantile(2.0 * (1.0 - p), df / 2.0, 0.5)
    return math.sqrt(df * (1.0 - x) / x)


def normal_quantile(p: float) -> float:
    return _NORMAL.inv_cdf(p)


# --- Units ---------------------------------------------------------------------------------


@dataclass(frozen=True)
class Units:
    """The analysis unit of every record: ``index[i]`` is record i's unit, 0 .. count - 1."""

    index: tuple[int, ...]
    count: int

    @classmethod
    def of(cls, labels: Sequence[object]) -> "Units":
        """Number distinct labels in order of first appearance."""
        numbers: dict[object, int] = {}
        index = tuple(numbers.setdefault(label, len(numbers)) for label in labels)
        return cls(index, len(numbers))

    @property
    def sizes(self) -> list[int]:
        sizes = [0] * self.count
        for unit in self.index:
            sizes[unit] += 1
        return sizes

    @property
    def singletons(self) -> bool:
        return self.count == len(self.index)

    @property
    def effective(self) -> float:
        """Kish's effective number of units, (sum of sizes)^2 / sum of squared sizes.

        It equals the number of units when they are the same size, and falls towards 1 as
        one unit holds more of the records.
        """
        sizes = self.sizes
        return math.fsum(sizes) ** 2 / math.fsum(m * m for m in sizes)

    @property
    def largest_share(self) -> float:
        """The share of the records held by the largest unit."""
        return max(self.sizes) / len(self.index)

    def sums(self, values: Sequence[float]) -> list[float]:
        parts: list[list[float]] = [[] for _ in range(self.count)]
        for unit, value in zip(self.index, values, strict=True):
            parts[unit].append(value)
        return [math.fsum(part) for part in parts]


# --- Intervals -----------------------------------------------------------------------------


def clopper_pearson(
    successes: float, trials: float, level: float = LEVEL
) -> tuple[float, float]:
    """Exact binomial interval; non-integer counts use the beta-quantile form."""
    tail = (1.0 - level) / 2.0
    low = (
        0.0
        if successes <= 0
        else beta_quantile(tail, successes, trials - successes + 1.0)
    )
    high = (
        1.0
        if successes >= trials
        else beta_quantile(1.0 - tail, successes + 1.0, trials - successes)
    )
    return low, high


def newcombe(
    both: float,
    candidate_only: float,
    reference_only: float,
    neither: float,
    level: float = LEVEL,
) -> tuple[float, float]:
    """Newcombe (1998) method 10 for a difference of paired proportions (candidate - reference).

    Arguments are counts of records both heads got right, only the candidate, only the
    reference, and neither.
    """
    z = normal_quantile(1.0 - (1.0 - level) / 2.0)
    n = both + candidate_only + reference_only + neither

    def wilson(x: float) -> tuple[float, float, float]:
        p = x / n
        centre = (p + z * z / (2 * n)) / (1 + z * z / n)
        half = z * math.sqrt(max(0.0, p * (1 - p) / n + z * z / (4 * n * n)))
        return p, centre - half / (1 + z * z / n), centre + half / (1 + z * z / n)

    p1, l1, u1 = wilson(both + candidate_only)
    p2, l2, u2 = wilson(both + reference_only)
    product = (
        (both + candidate_only)
        * (reference_only + neither)
        * (both + reference_only)
        * (candidate_only + neither)
    )
    cross = both * neither - candidate_only * reference_only
    if product == 0:
        phi = 0.0
    elif cross > n / 2:
        phi = (cross - n / 2) / math.sqrt(product)
    elif cross < 0:
        phi = cross / math.sqrt(product)
    else:
        phi = 0.0
    below = math.sqrt(
        max(0.0, (p1 - l1) ** 2 - 2 * phi * (p1 - l1) * (u2 - p2) + (u2 - p2) ** 2)
    )
    above = math.sqrt(
        max(0.0, (u1 - p1) ** 2 - 2 * phi * (u1 - p1) * (p2 - l2) + (p2 - l2) ** 2)
    )
    return p1 - p2 - below, p1 - p2 + above


# Degrees of freedom of the t quantiles: "units" (G - 1) or "effective" (Kish's G_eff - 1).
DEGREES = "effective"


def degrees_of_freedom(units: Units) -> float:
    """G - 1, or Kish's effective number of units minus 1 (at least 1)."""
    if DEGREES == "units":
        return float(units.count - 1)
    return max(1.0, units.effective - 1.0)


def accuracy_interval(
    correct: Sequence[float], units: Units, level: float = LEVEL
) -> tuple[float, float]:
    """Clopper-Pearson; with groups, on Kish's effective number of units.

    With groups, each unit's accuracy lies in [0, 1], so by the Bhatia-Davis inequality its
    variance is at most p(1 - p) whatever the correlation within the unit, and the variance
    of the record-weighted accuracy is at most p(1 - p) / G_eff. The interval treats the
    records as G_eff Bernoulli trials: the worst case, so it stays valid for any
    within-unit correlation and is conservative when the correlation is low.
    """
    n = len(correct)
    successes = math.fsum(correct)
    if units.singletons:
        return clopper_pearson(successes, n, level)
    effective = units.effective
    return clopper_pearson(successes / n * effective, effective, level)


def accuracy_difference_interval(
    reference: Sequence[float],
    candidate: Sequence[float],
    units: Units,
    level: float = LEVEL,
) -> tuple[float, float]:
    """Newcombe's interval; with groups, on counts scaled to Kish's effective number of units
    (each unit counted as one pair at most, the worst case for any within-unit correlation).
    """
    counts = Counter(zip(candidate, reference, strict=True))
    cells = [
        counts[(1.0, 1.0)],
        counts[(1.0, 0.0)],
        counts[(0.0, 1.0)],
        counts[(0.0, 0.0)],
    ]
    if units.singletons:
        return newcombe(cells[0], cells[1], cells[2], cells[3], level)
    scale = units.effective / len(reference)
    return newcombe(
        cells[0] * scale, cells[1] * scale, cells[2] * scale, cells[3] * scale, level
    )


def rmse_interval(
    squared_errors: Sequence[float], units: Units, level: float = LEVEL
) -> tuple[float, float] | None:
    """exp(log MSE +- t_df SE) ** 0.5, SE the leave-one-unit-out jackknife SE of log MSE.

    The same unit-level jackknife as the difference interval, on the log scale so that the
    interval stays positive. None when some unit holds every error (a log of zero).
    """
    sizes = units.sizes
    total = math.fsum(sizes)
    sums = units.sums(squared_errors)
    grand = math.fsum(sums)
    leave_out = [(grand - s) / (total - m) for s, m in zip(sums, sizes, strict=True)]
    if grand <= 0 or min(leave_out) <= 0:
        return None
    logs = [math.log(v) for v in leave_out]
    mean = math.fsum(logs) / units.count
    se = math.sqrt(
        (units.count - 1) / units.count * math.fsum((v - mean) ** 2 for v in logs)
    )
    half = t_quantile(1.0 - (1.0 - level) / 2.0, degrees_of_freedom(units)) * se
    centre = math.log(grand / total)
    return math.exp((centre - half) / 2), math.exp((centre + half) / 2)


def rmse_difference_interval(
    reference: Sequence[float],
    candidate: Sequence[float],
    units: Units,
    level: float = LEVEL,
) -> tuple[float, float]:
    """RMSE(candidate) - RMSE(reference) +- t_{G-1} times the leave-one-unit-out jackknife SE.

    Arguments are squared errors per record. This is the cluster jackknife ("CR3") standard
    error; with records as units it is the ordinary delete-one jackknife.
    """
    sizes = units.sizes
    total = math.fsum(sizes)
    ref, cand = units.sums(reference), units.sums(candidate)
    ref_total, cand_total = math.fsum(ref), math.fsum(cand)
    theta = math.sqrt(cand_total / total) - math.sqrt(ref_total / total)
    leave_out = [
        math.sqrt(max(0.0, (cand_total - c) / (total - m)))
        - math.sqrt(max(0.0, (ref_total - r) / (total - m)))
        for r, c, m in zip(ref, cand, sizes, strict=True)
    ]
    mean = math.fsum(leave_out) / units.count
    se = math.sqrt(
        (units.count - 1) / units.count * math.fsum((v - mean) ** 2 for v in leave_out)
    )
    half = t_quantile(1.0 - (1.0 - level) / 2.0, degrees_of_freedom(units)) * se
    return theta - half, theta + half


# --- Paired sign-flip test -------------------------------------------------------------------


@dataclass(frozen=True)
class SignFlip:
    """Two-sided paired sign-flip test of the sum of per-unit differences.

    Under the null hypothesis the two heads are exchangeable within each unit, so every
    unit's difference is equally likely to have either sign. ``exact`` p-values count all
    2^k sign patterns of the k units whose difference is not zero; otherwise
    ``replicates`` random patterns give p = (1 + b) / (1 + replicates). ``smallest_p`` is
    the smallest p-value the test could give for these units: 2 / 2^k when exact.
    """

    p_value: float
    exact: bool
    nonzero_units: int
    smallest_p: float
    replicates: int | None


def _subset_sums(values: Sequence[float]) -> list[float]:
    sums = [0.0]
    for v in values:
        sums = [s + v for s in sums] + [s - v for s in sums]
    return sums


def _binomial_upper(k: int, j: int) -> float:
    """P(X >= j) for X ~ Binomial(k, 1/2)."""
    if j <= 0:
        return 1.0
    if j > k:
        return 0.0
    if k <= 5000:
        # Exact integers; int / int division is correctly rounded.
        return sum(math.comb(k, x) for x in range(j, k + 1)) / (1 << k)
    return betainc(j, k - j + 1, 0.5)


def _integer_sign_flip(values: list[int]) -> float | None:
    """Exact p-value for integer differences, or None when the convolution would be too large."""
    observed = abs(sum(values))
    if observed == 0:
        return 1.0
    magnitudes = Counter(abs(v) for v in values)
    if len(magnitudes) == 1:
        # McNemar's exact test when every unit is one record: |sum| = v * |2X - k|.
        ((magnitude, k),) = magnitudes.items()
        return min(
            1.0, 2 * _binomial_upper(k, math.ceil((k + observed / magnitude) / 2))
        )
    work, support = 0, 1
    for magnitude, m in magnitudes.items():
        work += support * (m + 1)
        support += 2 * magnitude * m
    if work > 2_000_000:
        return None
    # The distribution of sum(+-v): each magnitude v occurring m times adds v * (2X - m),
    # X ~ Binomial(m, 1/2), convolved in exact integer counts.
    counts = {0: 1}
    for magnitude, m in sorted(magnitudes.items()):
        step = {magnitude * (2 * x - m): math.comb(m, x) for x in range(m + 1)}
        merged: dict[int, int] = {}
        for s, c in counts.items():
            for t, w in step.items():
                merged[s + t] = merged.get(s + t, 0) + c * w
        counts = merged
    extreme = sum(c for s, c in counts.items() if abs(s) >= observed)
    return extreme / (1 << len(values))


def sign_flip_test(
    differences: Sequence[float],
    seed: int,
    replicates: int = REPLICATES,
    checkpoint: Callable[[], None] | None = None,
) -> SignFlip:
    """Exact up to EXACT_LIMIT units, and for integer differences while that stays small."""
    values = [d for d in differences if d != 0]
    k = len(values)
    if k == 0:
        return SignFlip(1.0, True, 0, 1.0, None)
    smallest = math.ldexp(1.0, 1 - k)
    if all(float(v).is_integer() for v in values):
        p = _integer_sign_flip([round(v) for v in values])
        if p is not None:
            return SignFlip(p, True, k, smallest, None)
    magnitude = math.fsum(abs(v) for v in values)
    tolerance = 1e-9 * magnitude
    observed = abs(math.fsum(values)) - tolerance
    if observed <= 0:
        return SignFlip(1.0, True, k, smallest, None)
    if k <= EXACT_LIMIT:
        # Meet in the middle: for each sign pattern of the first half, count the patterns of
        # the second half that make the total at least as extreme as observed.
        left = _subset_sums(values[: k // 2])
        right = sorted(_subset_sums(values[k // 2 :]))
        extreme = 0
        for a in left:
            extreme += len(right) - bisect.bisect_left(right, observed - a)
            extreme += bisect.bisect_right(right, -observed - a)
        return SignFlip(extreme / (1 << k), True, k, smallest, None)
    # Monte Carlo: one table of signed partial sums per block of 8 units.
    tables = []
    for start in range(0, k, 8):
        block = values[start : start + 8]
        tables.append(
            [
                math.fsum(v if mask >> i & 1 else -v for i, v in enumerate(block))
                for mask in range(2 ** len(block))
            ]
        )
    rng = random.Random(seed)
    extreme = 0
    for r in range(replicates):
        if checkpoint is not None and r % 500 == 0:
            checkpoint()
        bits = rng.getrandbits(k)
        total = math.fsum(
            table[bits >> (8 * j) & 0xFF] for j, table in enumerate(tables)
        )
        extreme += abs(total) >= observed
    return SignFlip(
        (1 + extreme) / (1 + replicates), False, k, 1 / (1 + replicates), replicates
    )


# --- Which intervals may be reported -------------------------------------------------------


@dataclass(frozen=True)
class Evidence:
    """What the simulation supports for an interval on these units."""

    status: Status
    # The simulated band that applies: the largest effective number of units in the table
    # at or below the comparison's, or None.
    simulated_units: int | None
    # Lowest and highest simulated coverage over the conditions in that band, or None.
    coverage: tuple[float, float] | None

    @property
    def level(self) -> float | None:
        return LEVEL if self.status == "labelled" else None

    @property
    def conservative(self) -> bool:
        """Labelled, and even the lowest simulated coverage is above Bradley's upper limit:
        the interval is wider than a 95% interval needs to be."""
        return (
            self.status == "labelled"
            and self.coverage is not None
            and self.coverage[0] >= CONSERVATIVE_COVERAGE
        )


def supported(coverage: float, threshold: float) -> bool:
    """Whether a simulated coverage reaches threshold beyond Monte Carlo error: its lower
    95% bound over SIMULATED_SETS test sets."""
    error = normal_quantile(0.975) * math.sqrt(
        coverage * (1 - coverage) / SIMULATED_SETS
    )
    return coverage - error >= threshold


def label_supported(coverage: float) -> bool:
    return supported(coverage, LABEL_COVERAGE)


def decide(
    table: dict[int, tuple[float, float]], effective_units: float, largest_share: float
) -> Evidence:
    """The status an interval earns from a coverage table, the units' effective number and
    the share of the records in the largest unit.

    ``table[e]`` holds the lowest and highest coverage over every simulated condition with
    at least e effective units, so more effective units never earn a weaker status. When
    one unit holds more than DOMINANT_SHARE of the records, or there are fewer effective
    units than were simulated, the interval is not reported. Both thresholds allow for
    Monte Carlo error.
    """
    sizes = [s for s in sorted(table) if s <= effective_units]
    if largest_share > DOMINANT_SHARE or not sizes:
        return Evidence("withheld", None, None)
    low, high = table[sizes[-1]]
    if supported(low, LABEL_COVERAGE):
        status: Status = "labelled"
    elif supported(low, APPROXIMATE_COVERAGE):
        status = "approximate"
    else:
        status = "withheld"
    return Evidence(status, sizes[-1], (low, high))


def kind(units: Units) -> Kind:
    return "records" if units.singletons else "groups"


def largest_contribution(contributions: Sequence[float]) -> float:
    """The share of sum(|c|) contributed by the largest |c| (0 when everything is 0)."""
    total = math.fsum(abs(c) for c in contributions)
    return max(abs(c) for c in contributions) / total if total > 0 else 0.0


def tail_threshold(quantity: Quantity, units: Units) -> float | None:
    """The data check's threshold for these units, or None below the simulated sizes."""
    table = TAIL_CHECK.get((quantity, kind(units)), {})
    sizes = [s for s in sorted(table) if s <= units.effective]
    return table[sizes[-1]] if sizes else None


def evidence(task: Task, quantity: Quantity, units: Units) -> Evidence:
    """The status of Studio's interval for this task and quantity on these units."""
    table = COVERAGE[(task, quantity, kind(units))]
    return decide(table, units.effective, units.largest_share)
