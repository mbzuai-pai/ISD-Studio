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
identity, which makes it one exact and symmetric number. Sequences shorter
than ``SHORT_SEQUENCE`` nucleotides can align to a stretch of an unrelated
long RNA by chance at the default threshold; the split reports them.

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
SHORT_SEQUENCE = 30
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


_SUM, _LOW = _walk_table()
_ONES = bytes(byte.bit_count() for byte in range(256))


def normalize(sequence: str) -> str:
    """Upper-case ASCII letters and read T as U; other characters are kept as they are."""
    return sequence.translate(_UPPER)


def _threshold(value: float) -> Fraction:
    if not (isinstance(value, int | float) and 0 < value <= 1):
        raise ValueError("Use an identity threshold above 0 and at most 1")
    return Fraction(repr(float(value)))


def allowed_edits(length: int, threshold: float) -> int:
    """Largest number of edits that keeps identity at or above the threshold."""
    return math.floor(length * (1 - _threshold(threshold)))


class _Packed:
    """Sequences sorted longest first, each in its own byte-aligned field of one integer."""

    def __init__(self, sequences: Sequence[str]) -> None:
        self.order = sorted(range(len(sequences)), key=lambda i: -len(sequences[i]))
        self.lengths = [len(sequences[i]) for i in self.order]
        # At least one zero guard bit after each field stops carries and shifts.
        self.widths = [(n + 8) // 8 * 8 for n in self.lengths]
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


def _infix_distance(pattern: str, text: str) -> int:
    packed = _Packed([text])
    plus, minus = _final_column(pattern, packed.equal, packed.full, packed.low)
    size = packed.offsets[-1] // 8
    return _lowest(
        len(pattern),
        plus.to_bytes(size, "little"),
        minus.to_bytes(size, "little"),
        0,
        size,
        -1,
    )


def edit_distance(a: str, b: str) -> int:
    """Edits that turn the shorter sequence into a stretch of the longer (rule step 2)."""
    a, b = normalize(a), normalize(b)
    if not a or not b:
        raise ValueError("Identity needs two nonempty sequences")
    if a == b:
        return 0
    if len(a) > len(b):
        a, b = b, a
    distance = _infix_distance(a, b)
    if len(a) == len(b):
        distance = min(distance, _infix_distance(b, a))
    return distance


def identity(a: str, b: str) -> float:
    """Aligned identity over the shorter sequence (rule step 3)."""
    shorter = min(len(a), len(b))
    return (shorter - edit_distance(a, b)) / max(1, shorter)


def alignment_work(lengths: Sequence[int]) -> int:
    """Work the component search does for sequences of these lengths, in DP cells.

    Each distinct sequence is aligned against every distinct sequence at least as
    long, itself included: m x n cells per pair, plus ``PAIR_WORK`` for reading the
    pair's result. Pass the lengths of distinct sequences.
    """
    work = longer = count = 0
    ordered = sorted(lengths, reverse=True)
    i = 0
    while i < len(ordered):
        j = i
        while j < len(ordered) and ordered[j] == ordered[i]:
            longer += ordered[j]
            j += 1
        count = j
        work += (j - i) * (ordered[i] * longer + PAIR_WORK * count)
        i = j
    return work


def _refusal(distinct: int, work: int, limit: int) -> str:
    return (
        f"Aligning the {distinct:,} distinct sequences of this dataset for the "
        f"similarity split is about {work / limit:,.1f} times the work limit "
        f"({work:.2e} of {limit:.2e} alignment cells; the default limit takes about a "
        "minute and covers about 1,400 RNAs of mixed length up to 1,022 nt). Use the "
        "group split with family or Rfam labels, or with cluster IDs from CD-HIT-EST "
        "or MMseqs2 run at the same identity threshold and imported as the group "
        "column, or raise similarity_work_limit to accept a longer run."
    )


def components(
    sequences: Sequence[str],
    threshold: float,
    *,
    work_limit: int | None = None,
    checkpoint: Callable[[float], None] | None = None,
) -> list[list[int]]:
    """Connected components of pairs at or above the identity threshold.

    Returns lists of input positions; each list is in input order and lists are
    ordered by their first position. Raises ValueError before aligning anything
    when ``alignment_work`` exceeds ``work_limit`` (default ``MAX_ALIGNMENT_WORK``).
    ``checkpoint`` is called with the fraction of work done between sequences, so
    a caller can report progress or stop the search by raising.
    """
    _threshold(threshold)
    limit = MAX_ALIGNMENT_WORK if work_limit is None else work_limit
    if limit < 1:
        raise ValueError("The similarity work limit must be a positive number of cells")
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
        raise ValueError(_refusal(len(distinct), total, limit))
    packed = _Packed(distinct)
    starts = [offset // 8 for offset in packed.offsets]
    stops = [start + (n + 7) // 8 for start, n in zip(starts, packed.lengths)]
    longer = [0]
    for n in packed.lengths:
        longer.append(longer[-1] + n)
    done = end = 0
    for k, index in enumerate(packed.order):
        m = packed.lengths[k]
        while end < len(packed.lengths) and packed.lengths[end] >= m:
            end += 1
        if checkpoint is not None:
            checkpoint(min(1.0, done / total))
        done += m * longer[end] + PAIR_WORK * end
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
