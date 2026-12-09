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
Status = Literal["labelled", "approximate", "withheld"]

# An interval keeps its nominal 95% label only where its simulated coverage is at least
# 0.925 in every simulated condition, beyond Monte Carlo error: the lower 95% bound of the
# measured coverage (SIMULATED_SETS test sets per condition) must reach Bradley's (1978)
# liberal criterion, a miss rate of at most 1.5 times the nominal 5%. Otherwise, where the
# measured coverage is at least 0.90, the interval is reported as approximate, with that
# coverage and no level. Below 0.90, or with fewer units than were simulated, it is not
# reported.
LABEL_COVERAGE = 0.925
APPROXIMATE_COVERAGE = 0.90
SIMULATED_SETS = 4000

# Lowest and highest coverage of each shipped interval over the simulated conditions, by
# number of units: results/comparison_methods.json, "policy" (tests/test_comparison_stats.py
# checks that the two agree).
COVERAGE: dict[tuple[Task, Quantity], dict[int, tuple[float, float]]] = {
    ("classification", "estimate"): {
        5: (0.9762, 0.9988),
        10: (0.9647, 0.997),
        20: (0.9607, 0.9832),
        30: (0.9595, 0.9828),
        50: (0.9545, 0.9898),
        100: (0.9525, 0.984),
    },
    ("classification", "difference"): {
        5: (1.0, 1.0),
        10: (0.997, 0.9998),
        20: (0.9818, 1.0),
        30: (0.97, 1.0),
        50: (0.958, 0.999),
        100: (0.959, 0.9968),
    },
    ("regression", "estimate"): {
        5: (0.964, 0.982),
        10: (0.9343, 0.957),
        20: (0.9143, 0.9507),
        30: (0.9085, 0.9473),
        50: (0.903, 0.9455),
        100: (0.912, 0.9515),
    },
    ("regression", "difference"): {
        5: (0.9267, 0.9377),
        10: (0.9285, 0.9403),
        20: (0.9265, 0.9445),
        30: (0.9383, 0.9515),
        50: (0.938, 0.9473),
        100: (0.9387, 0.9493),
    },
}

# Names of the shipped methods, as metrics.json and the job result state them.
METHODS: dict[tuple[Task, Quantity], tuple[str, str]] = {
    # (method with record units, method with group units)
    ("classification", "estimate"): (
        "Clopper-Pearson exact interval",
        "Clopper-Pearson interval on the Korn-Graubard effective sample size",
    ),
    ("classification", "difference"): (
        "Newcombe hybrid score interval for paired proportions",
        "Newcombe hybrid score interval on design-effect-adjusted counts",
    ),
    ("regression", "estimate"): (
        "Bonett-type log interval for the mean squared error",
        "Bonett-type log interval for the mean squared error, cluster-robust",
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

    def sums(self, values: Sequence[float]) -> list[float]:
        parts: list[list[float]] = [[] for _ in range(self.count)]
        for unit, value in zip(self.index, values, strict=True):
            parts[unit].append(value)
        return [math.fsum(part) for part in parts]


def _ratio_variance(sums: Sequence[float], sizes: Sequence[int]) -> float:
    """Cluster-robust variance of sum(sums) / sum(sizes): linearised, with G / (G - 1)."""
    groups, total = len(sizes), math.fsum(sizes)
    ratio = math.fsum(sums) / total
    mean_size = total / groups
    z = [(s - ratio * m) / mean_size for s, m in zip(sums, sizes, strict=True)]
    return math.fsum(v * v for v in z) / (groups * (groups - 1))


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


def _df_factor(units: Units, level: float) -> float:
    """Korn and Graubard's (1998) degrees-of-freedom adjustment, (z / t_{G-1})^2."""
    p = 1.0 - (1.0 - level) / 2.0
    return (normal_quantile(p) / t_quantile(p, units.count - 1)) ** 2


def accuracy_interval(
    correct: Sequence[float], units: Units, level: float = LEVEL
) -> tuple[float, float]:
    """Clopper-Pearson; with groups, on the Korn-Graubard effective sample size."""
    n = len(correct)
    successes = math.fsum(correct)
    if units.singletons:
        return clopper_pearson(successes, n, level)
    p = successes / n
    variance = _ratio_variance(units.sums(correct), units.sizes)
    effective = min(n, p * (1 - p) / variance) if 0 < p < 1 and variance > 0 else n
    effective *= _df_factor(units, level)
    return clopper_pearson(p * effective, effective, level)


def accuracy_difference_interval(
    reference: Sequence[float],
    candidate: Sequence[float],
    units: Units,
    level: float = LEVEL,
) -> tuple[float, float]:
    """Newcombe's interval; with groups, on counts divided by the design effect (Korn-Graubard df)."""
    counts = Counter(zip(candidate, reference, strict=True))
    cells = [
        counts[(1.0, 1.0)],
        counts[(1.0, 0.0)],
        counts[(0.0, 1.0)],
        counts[(0.0, 0.0)],
    ]
    if units.singletons:
        return newcombe(cells[0], cells[1], cells[2], cells[3], level)
    n = len(reference)
    differences = [c - r for c, r in zip(candidate, reference, strict=True)]
    theta = math.fsum(differences) / n
    naive = math.fsum((d - theta) ** 2 for d in differences) / (n * (n - 1))
    clustered = _ratio_variance(units.sums(differences), units.sizes)
    design_effect = max(1.0, clustered / naive) if naive > 0 else 1.0
    scale = _df_factor(units, level) / design_effect
    return newcombe(
        cells[0] * scale, cells[1] * scale, cells[2] * scale, cells[3] * scale, level
    )


def rmse_interval(
    squared_errors: Sequence[float], units: Units, level: float = LEVEL
) -> tuple[float, float] | None:
    """Bonett-type interval: log(c * MSE) +- t c SE(MSE) / MSE, with c = G / (G - z).

    Bonett (2006) proposed this form for a standard deviation; here it is applied to the
    mean squared error about zero with a cluster-robust standard error and t_{G-1}. None when
    every prediction is exact (MSE 0).
    """
    n = len(squared_errors)
    mse = math.fsum(squared_errors) / n
    if mse <= 0:
        return None
    p = 1.0 - (1.0 - level) / 2.0
    c = units.count / (units.count - normal_quantile(p))
    spread = t_quantile(p, units.count - 1) * c
    se = math.sqrt(_ratio_variance(units.sums(squared_errors), units.sizes)) / mse
    return (
        math.sqrt(c * mse * math.exp(-spread * se)),
        math.sqrt(c * mse * math.exp(spread * se)),
    )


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
    half = t_quantile(1.0 - (1.0 - level) / 2.0, units.count - 1) * se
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
    """What the simulation supports for an interval at this many units."""

    status: Status
    # The simulated size whose evidence applies (the largest at or below the units), or None.
    simulated_units: int | None
    # Lowest and highest simulated coverage at that size and every larger one, or None.
    coverage: tuple[float, float] | None

    @property
    def level(self) -> float | None:
        return LEVEL if self.status == "labelled" else None


def label_supported(coverage: float) -> bool:
    """Whether coverage reaches LABEL_COVERAGE beyond Monte Carlo error (lower 95% bound)."""
    error = normal_quantile(0.975) * math.sqrt(
        coverage * (1 - coverage) / SIMULATED_SETS
    )
    return coverage - error >= LABEL_COVERAGE


def decide(table: dict[int, tuple[float, float]], units: int) -> Evidence:
    """The status an interval earns at this many units from a coverage table.

    The evidence for n units is the lowest coverage at the largest simulated size at or
    below n and at every larger simulated size, so that more units never earn a weaker
    status than fewer.
    """
    sizes = [s for s in sorted(table) if s <= units]
    if not sizes:
        return Evidence("withheld", None, None)
    tail = [table[s] for s in sorted(table) if s >= sizes[-1]]
    low, high = min(c[0] for c in tail), max(c[1] for c in tail)
    if label_supported(low):
        status: Status = "labelled"
    elif low >= APPROXIMATE_COVERAGE:
        status = "approximate"
    else:
        status = "withheld"
    return Evidence(status, sizes[-1], (low, high))


def evidence(task: Task, quantity: Quantity, units: int) -> Evidence:
    """The status of Studio's interval for this task and quantity at this many units."""
    return decide(COVERAGE[(task, quantity)], units)
