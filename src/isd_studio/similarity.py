"""Aligned sequence identity, and the connected components it induces between records.

Rule: aligned identity over the shorter sequence (``RULE``, version ``RULE_VERSION``).

1. ASCII letters are upper-cased and T is read as U. Two records whose
   sequences are then the same string have identity 1. Otherwise only A, C, G
   and U can be identical: any other character (N, other IUPAC codes, gaps)
   never matches, not even itself, but it counts towards the sequence length.
2. Let ``s`` be the shorter sequence, of length m, and ``t`` the longer one.
   ``d`` is the smallest number of single-nucleotide substitutions, insertions
   and deletions that turn ``s`` into some contiguous stretch of ``t``. This is
   a semi-global alignment: ``s`` is aligned from end to end, and end gaps in
   ``t`` are free. For two sequences of equal length both directions are
   tried and the smaller ``d`` is used, so the rule is symmetric.
3. identity = (m - d) / m. Two records are linked when identity >= threshold,
   that is when d <= floor((1 - threshold) * m), with the threshold read as the
   decimal number it is written as (0.8, not its binary approximation).
4. Groups are the connected components of the links (single linkage), so no
   linked pair is ever split across partitions.

The denominator is the shorter length, as in CD-HIT-EST's default global
identity: a sequence contained in a longer one has identity 1, because a
fragment of a training RNA in the test set is leakage. CD-HIT-EST counts
identical aligned bases; here every edit, an insertion too, counts against
identity, which makes it one exact and symmetric number. Unrelated RNAs reach
some identity by chance, more so when they are short and their partner is long
(``chance_identity``); the split warns when its threshold is that low for the
lengths in the dataset.

All pairs are compared exactly. At 80% identity no lossless prefilter is
effective: the q-gram lemma only holds for q <= 4, and long RNAs contain
nearly every 4-mer; containment rules out a length filter. The comparison is
the bit-parallel algorithm of Myers (1999) in Hyyrö's formulation, run on many
sequences at once by packing them into one Python integer. Its cost is
bounded in advance by ``alignment_work``; ``MAX_ALIGNMENT_WORK`` sets the
default supported range.
"""

import math
import re
import string
import sys
from collections.abc import Callable, Sequence
from fractions import Fraction

RULE = "aligned identity over the shorter sequence"
RULE_VERSION = 1
# Work is counted in dynamic-programming cells (see alignment_work). The default
# limit is about 50 s on one Apple M4 Max core; see bench-probes.md.
MAX_ALIGNMENT_WORK = 300_000_000_000
PAIR_WORK = 1_000

_UPPER = {ord(c.lower()): c for c in string.ascii_uppercase} | {
    ord("t"): "U",
    ord("T"): "U",
}
_UNKNOWN = re.compile("[^ACGU]")
_BASES = "ACGU"
_BITS = {
    base: str.maketrans({b: "1" if b == base else "0" for b in "ACGUN"})
    for base in _BASES
}


def _walk_table() -> tuple[list[int], list[int]]:
    """Sum and lowest prefix sum of eight vertical differences, per (+1 byte, -1 byte)."""
    sums, lows = [], []
    for index in range(1 << 16):
        plus, minus = index >> 8, index & 0xFF
        total, low = 0, 0
        for bit in range(8):
            total += ((plus >> bit) & 1) - ((minus >> bit) & 1)
            low = min(low, total)
        sums.append(total)
        lows.append(low)
    return sums, lows


# Identity that unrelated random RNAs reach by chance in at least 1 pair in 1,000,
# by shorter length m (outer key) and longer length n (inner key), made monotone in
# both. Measured by docs/development/validation/analysis/similarity_chance.py; its
# results/similarity_chance.json "envelope" must equal this table.
CHANCE_IDENTITY: dict[int, dict[int, float]] = {
    10: {
        10: 0.8,
        12: 0.8,
        15: 0.8,
        20: 0.8333,
        25: 0.8333,
        30: 0.9,
        40: 0.9,
        50: 0.9,
        60: 0.9,
        80: 0.9,
        100: 0.9,
        150: 0.9,
        200: 0.9,
        300: 0.9167,
        500: 0.9167,
        1022: 1.0,
    },
    12: {
        12: 0.75,
        15: 0.75,
        20: 0.8333,
        25: 0.8333,
        30: 0.8333,
        40: 0.8333,
        50: 0.8333,
        60: 0.8333,
        80: 0.8333,
        100: 0.8333,
        150: 0.8333,
        200: 0.8333,
        300: 0.9167,
        500: 0.9167,
        1022: 0.9167,
    },
    15: {
        15: 0.7333,
        20: 0.7333,
        25: 0.8,
        30: 0.8,
        40: 0.8,
        50: 0.8,
        60: 0.8,
        80: 0.8,
        100: 0.8,
        150: 0.8,
        200: 0.8,
        300: 0.8,
        500: 0.8667,
        1022: 0.8667,
    },
    20: {
        20: 0.7,
        25: 0.7,
        30: 0.7,
        40: 0.75,
        50: 0.75,
        60: 0.75,
        80: 0.75,
        100: 0.75,
        150: 0.75,
        200: 0.75,
        300: 0.76,
        500: 0.8,
        1022: 0.8,
    },
    25: {
        25: 0.68,
        30: 0.68,
        40: 0.68,
        50: 0.72,
        60: 0.72,
        80: 0.72,
        100: 0.72,
        150: 0.72,
        200: 0.72,
        300: 0.76,
        500: 0.76,
        1022: 0.76,
    },
    30: {
        30: 0.6667,
        40: 0.6667,
        50: 0.6667,
        60: 0.7,
        80: 0.7,
        100: 0.7,
        150: 0.7,
        200: 0.7,
        300: 0.7,
        500: 0.7333,
        1022: 0.7333,
    },
    40: {
        40: 0.65,
        50: 0.65,
        60: 0.65,
        80: 0.65,
        100: 0.65,
        150: 0.675,
        200: 0.675,
        300: 0.675,
        500: 0.675,
        1022: 0.7,
    },
    50: {
        50: 0.62,
        60: 0.62,
        80: 0.64,
        100: 0.64,
        150: 0.64,
        200: 0.66,
        300: 0.66,
        500: 0.66,
        1022: 0.68,
    },
    60: {
        60: 0.6167,
        80: 0.6167,
        100: 0.6167,
        150: 0.6333,
        200: 0.6333,
        300: 0.6333,
        500: 0.65,
        1022: 0.65,
    },
    80: {
        80: 0.6,
        100: 0.6,
        150: 0.6125,
        200: 0.6125,
        300: 0.6125,
        500: 0.6125,
        1022: 0.625,
    },
    100: {100: 0.59, 150: 0.59, 200: 0.59, 300: 0.6, 500: 0.6, 1022: 0.61},
    150: {150: 0.5667, 200: 0.5667, 300: 0.5733, 500: 0.58, 1022: 0.5867},
    200: {200: 0.56, 300: 0.56, 500: 0.565, 1022: 0.575},
    300: {300: 0.55, 500: 0.5533, 1022: 0.5533},
    500: {500: 0.538, 1022: 0.54},
    1022: {1022: 0.5274},
}

_SUM, _LOW = _walk_table()
_ONES = bytes(byte.bit_count() for byte in range(256))


def normalize(sequence: str) -> str:
    """Upper-case ASCII letters and read T as U; other characters are kept as they are."""
    return sequence.translate(_UPPER)


def _threshold(value: float) -> Fraction:
    if not (isinstance(value, int | float) and 0 < value <= 1):
        raise ValueError("Use an identity threshold above 0 and at most 1")
    return Fraction(repr(float(value)))


def chance_identity(shorter: int, longer: int) -> float:
    """Identity that unrelated RNAs of these lengths reach in at least 1 pair in 1,000.

    Read from ``CHANCE_IDENTITY`` with the shorter length rounded down and the
    longer rounded up to the measured grid, which can only raise the value.
    Lengths beyond 1,022 nt use the 1,022-nt column; below 10 nt the value is 1.
    """
    shorter, longer = sorted((shorter, longer))
    rows = [m for m in CHANCE_IDENTITY if m <= shorter]
    if not rows:
        return 1.0
    row = CHANCE_IDENTITY[rows[-1]]
    column = next((n for n in row if n >= longer), max(row))
    return row[column]


def allowed_edits(length: int, threshold: float) -> int:
    """Largest number of edits that keeps identity at or above the threshold."""
    return math.floor(length * (1 - _threshold(threshold)))


def _width(length: int) -> int:
    """Bits a sequence occupies when packed: its length, a zero guard bit, whole bytes."""
    return (length + 8) // 8 * 8


class _Packed:
    """Sequences sorted longest first, each in its own byte-aligned field of one integer."""

    def __init__(self, sequences: Sequence[str]) -> None:
        self.order = sorted(range(len(sequences)), key=lambda i: -len(sequences[i]))
        self.lengths = [len(sequences[i]) for i in self.order]
        # At least one zero guard bit after each field stops carries and shifts.
        self.widths = [_width(n) for n in self.lengths]
        self.offsets = [0]
        for width in self.widths:
            self.offsets.append(self.offsets[-1] + width)

        def pack(field: Callable[[int], str]) -> int:
            # Binary text is written most significant field (the last one) first.
            parts = [
                "0" * (self.widths[k] - self.lengths[k]) + field(k)
                for k in reversed(range(len(self.order)))
            ]
            return int("".join(parts) or "0", 2)

        # Characters other than A, C, G and U set no bit, so they never match.
        known = [_UNKNOWN.sub("N", sequences[i])[::-1] for i in self.order]

        def ones(base: str) -> Callable[[int], str]:
            return lambda k: known[k].translate(_BITS[base])

        self.equal = {base: pack(ones(base)) for base in _BASES}
        self.full = pack(lambda k: "1" * self.lengths[k])
        self.low = pack(lambda k: "0" * (self.lengths[k] - 1) + "1")


def _final_column(
    pattern: str, equal: dict[str, int], full: int, low: int
) -> tuple[int, int]:
    """Vertical +1 and -1 bits of the last DP column for every packed text.

    Rows index the packed text, columns the pattern. Row 0 of every field starts
    at 0 (the alignment may start anywhere in the text) and the top row grows by
    one per pattern character (the whole pattern must be used).
    """
    plus = minus = 0
    for eq in [equal.get(c, 0) for c in pattern]:
        xv = eq | minus
        # A carry can leave a field only into its first guard bit. That bit reaches
        # ph below, and the shift moves it to a position that is masked or reset.
        xh = (((eq & plus) + plus) ^ plus) | eq
        ph = minus | (full ^ (xh | plus))
        mh = plus & xh
        ph = ((ph << 1) & full) | low
        mh = (mh << 1) & full
        plus = mh | (full ^ (xv | ph))
        minus = ph & xv
    return plus, minus


def _lowest(
    start: int, plus: bytes, minus: bytes, first: int, last: int, limit: int
) -> int:
    """Lowest value of start + running sum over the field's rows, stopping at limit."""
    best = running = start
    for p, q in zip(plus[first:last], minus[first:last], strict=True):
        index = p << 8 | q
        if running + _LOW[index] < best:
            best = running + _LOW[index]
            if best <= limit:
                return best
        running += _SUM[index]
    return best


def infix_distances(pattern: str, texts: Sequence[str]) -> list[int]:
    """Fewest edits turning ``pattern`` into a stretch of each text (rule step 2).

    The whole pattern is aligned and end gaps in the text are free, whatever the
    lengths; ``edit_distance`` adds the rule's choice of direction. Sequences are
    normalised first.
    """
    pattern = normalize(pattern)
    packed = _Packed([normalize(t) for t in texts])
    plus, minus = _final_column(pattern, packed.equal, packed.full, packed.low)
    size = packed.offsets[-1] // 8
    plus_bytes, minus_bytes = (
        plus.to_bytes(size, "little"),
        minus.to_bytes(size, "little"),
    )
    found = [0] * len(texts)
    for k, index in enumerate(packed.order):
        first = packed.offsets[k] // 8
        last = first + (packed.lengths[k] + 7) // 8
        found[index] = _lowest(len(pattern), plus_bytes, minus_bytes, first, last, -1)
    return found


def edit_distance(a: str, b: str) -> int:
    """Edits that turn the shorter sequence into a stretch of the longer (rule step 2)."""
    a, b = normalize(a), normalize(b)
    if not a or not b:
        raise ValueError("Identity needs two nonempty sequences")
    if a == b:
        return 0
    if len(a) > len(b):
        a, b = b, a
    distance = infix_distances(a, [b])[0]
    if len(a) == len(b):
        distance = min(distance, infix_distances(b, [a])[0])
    return distance


def identity(a: str, b: str) -> float:
    """Aligned identity over the shorter sequence (rule step 3)."""
    shorter = min(len(a), len(b))
    return (shorter - edit_distance(a, b)) / max(1, shorter)


def alignment_work(lengths: Sequence[int]) -> int:
    """Work the component search does for sequences of these lengths, in DP cells.

    Each distinct sequence of length m is aligned against every distinct sequence
    at least as long, itself included, packed side by side: m x (the packed width
    of each, its length plus a guard bit rounded up to whole bytes) cells. That is
    exactly the number of cells ``components`` updates, not an estimate. Reading
    each pair's result is counted as ``PAIR_WORK`` more. Pass the lengths of
    distinct sequences. Wall time is proportional to this work only approximately.
    """
    work = wider = pairs = 0
    ordered = sorted(lengths, reverse=True)
    i = 0
    while i < len(ordered):
        j = i
        while j < len(ordered) and ordered[j] == ordered[i]:
            wider += _width(ordered[j])
            j += 1
        pairs = j
        work += (j - i) * (ordered[i] * wider + PAIR_WORK * pairs)
        i = j
    return work


def refusal(distinct: int, work: int, limit: int, *, preview: bool = False) -> str:
    """Why a similarity split was refused, and what to do instead."""
    raise_it = (
        "The split preview always uses the default limit; a models.train_probe job "
        "accepts a higher similarity_work_limit, reports its progress and can be "
        "cancelled."
        if preview
        else "Or raise similarity_work_limit to accept a longer run."
    )
    return (
        f"Aligning the {distinct:,} distinct sequences of this dataset for the "
        f"similarity split is about {work / limit:,.1f} times the work limit "
        f"({work:.2e} of {limit:.2e} alignment cells; the default limit takes about a "
        "minute and covers about 1,400 RNAs of mixed length up to 1,022 nt). Use the "
        "group split with family or Rfam labels, or with cluster IDs from CD-HIT-EST "
        "or MMseqs2 run at the same identity threshold and imported as the group "
        f"column. {raise_it}"
    )


class WorkLimitExceeded(ValueError):
    """A similarity split refused before it started, because of its alignment work."""

    def __init__(self, distinct: int, work: int, limit: int) -> None:
        super().__init__(refusal(distinct, work, limit))
        self.distinct, self.work, self.limit = distinct, work, limit


def _work_limit(value: object) -> int:
    if value is None:
        return MAX_ALIGNMENT_WORK
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(
            "The similarity work limit must be a positive whole number of cells"
        )
    return value


def components(
    sequences: Sequence[str],
    threshold: float,
    *,
    work_limit: int | None = None,
    checkpoint: Callable[[float], None] | None = None,
) -> list[list[int]]:
    """Connected components of pairs at or above the identity threshold.

    Returns lists of input positions; each list is in input order and lists are
    ordered by their first position. Raises ``WorkLimitExceeded`` before aligning
    anything when ``alignment_work`` exceeds ``work_limit`` (a positive integer;
    default ``MAX_ALIGNMENT_WORK``). ``checkpoint`` is called with the fraction of
    work done between sequences, so a caller can report progress or stop the
    search by raising.
    """
    _threshold(threshold)
    limit = _work_limit(work_limit)
    parents = list(range(len(sequences)))

    def root(i: int) -> int:
        while parents[i] != i:
            parents[i] = parents[parents[i]]
            i = parents[i]
        return i

    def join(i: int, j: int) -> None:
        a, b = root(i), root(j)
        if a != b:
            parents[max(a, b)] = min(a, b)

    first: dict[str, int] = {}
    distinct: list[str] = []
    members: list[int] = []
    for i, raw in enumerate(sequences):
        sequence = normalize(raw)
        if not sequence:
            raise ValueError("Every record needs a nonempty sequence")
        if sequence in first:
            join(i, first[sequence])
        else:
            first[sequence] = i
            distinct.append(sequence)
            members.append(i)
    total = alignment_work([len(s) for s in distinct])
    if total > limit:
        raise WorkLimitExceeded(len(distinct), total, limit)
    packed = _Packed(distinct)
    starts = [offset // 8 for offset in packed.offsets]
    stops = [start + (n + 7) // 8 for start, n in zip(starts, packed.lengths)]
    done = end = 0
    for k, index in enumerate(packed.order):
        m = packed.lengths[k]
        while end < len(packed.lengths) and packed.lengths[end] >= m:
            end += 1
        if checkpoint is not None:
            checkpoint(min(1.0, done / total))
        done += m * packed.offsets[end] + PAIR_WORK * end
        size = packed.offsets[end] // 8
        mask = (1 << packed.offsets[end]) - 1
        plus, minus = _final_column(
            distinct[index],
            {base: value & mask for base, value in packed.equal.items()},
            packed.full & mask,
            packed.low & mask,
        )
        minus_bytes = minus.to_bytes(size, "little")
        # One 16-bit table index per eight rows: (+1 bits) << 8 | (-1 bits).
        pairs = bytearray(2 * size)
        high, low = (1, 0) if sys.byteorder == "little" else (0, 1)
        pairs[high::2] = plus.to_bytes(size, "little")
        pairs[low::2] = minus_bytes
        codes = memoryview(pairs).cast("H")
        falls = minus_bytes.translate(_ONES)
        limit_edits = allowed_edits(m, threshold)
        # The walk down the last column starts at m and must reach limit_edits.
        drop = m - limit_edits
        own = members[index]
        for other in range(end):
            first_byte, last_byte = starts[other], stops[other]
            if other == k or sum(falls[first_byte:last_byte]) < drop:
                continue
            best = running = m
            for code in codes[first_byte:last_byte]:
                if running + _LOW[code] < best:
                    best = running + _LOW[code]
                    if best <= limit_edits:
                        join(own, members[packed.order[other]])
                        break
                running += _SUM[code]
    if checkpoint is not None:
        checkpoint(1.0)
    grouped: dict[int, list[int]] = {}
    for i in range(len(sequences)):
        grouped.setdefault(root(i), []).append(i)
    return list(grouped.values())
