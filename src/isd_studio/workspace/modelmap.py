"""The map between the residues of a 3D structure and the positions of an RNA record
(``docs/design/workspace-protocol-details.md``, "Structures"): pure functions on what
:func:`~isd_studio.workspace.modelfiles.read` gives.

:func:`propose` aligns a chain to a record, :func:`check` refuses a map that breaks a rule,
and :func:`to_positions` and :func:`to_residues` translate with a map. A refusal is a
:class:`~isd_studio.workspace.modelfiles.ModelFileError`.
"""

import bisect
import math
import string
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from itertools import pairwise
from typing import Final, NamedTuple, TypedDict

from isd_studio.workspace.modelfiles import (
    Chain,
    Model,
    ModelFileError,
    Residue,
    quoted,
)

__all__ = [
    "MAX_ALIGNMENT",
    "MAX_MAPPED_CHAINS",
    "MAX_RUNS",
    "Piece",
    "Proposal",
    "Run",
    "Translation",
    "cells",
    "check",
    "folded",
    "propose",
    "to_positions",
    "to_residues",
]

MAX_MAPPED_CHAINS: Final = 1000  # of one map; see MAX_CHAINS for a model
MAX_RUNS: Final = 10_000
MAX_ALIGNMENT: Final = 100_000_000
"""The residues of a chain times the positions of a record that are aligned. The alignment
keeps two bits for each pair, so this is 25 MB: a chain of 5,000 against 20,000 bases."""
_CHANCE_MARGIN: Final = 4.0

Run = TypedDict("Run", {"chain": str, "from": str, "to": str, "start": int})
"""Consecutive residues of a chain, ``from`` to ``to`` in its order (missing ones
counted), at consecutive record positions from ``start``."""


@dataclass(frozen=True, slots=True)
class Proposal:
    """A map that :func:`propose` suggests for one chain. It is stored only when a person
    sends it back."""

    runs: tuple[Run, ...]
    matched: int
    """Residues in the runs whose base is that of their position."""
    differing: int
    unread: int
    """Residues in the runs where the chain or the record has no known base."""
    left_out: tuple[str, ...]
    """Nucleotides with coordinates that are in no run."""
    missing: tuple[tuple[str, int], ...]
    """Missing residues and the positions they align to. They are in no run."""
    ambiguous: tuple[str, ...]
    """Residues that equally good alignments put in different places, or leave out."""
    note: str
    """Why nothing or only part is proposed, as sentences; often empty."""


@dataclass(frozen=True, slots=True)
class Piece:
    """Consecutive residues with coordinates and their consecutive positions."""

    chain: str
    first: str
    last: str
    start: int
    end: int


@dataclass(frozen=True, slots=True)
class Translation:
    """What a selection is on the other side of a map. Residues are (chain, residue)."""

    pieces: tuple[Piece, ...]
    absent: tuple[tuple[str, str, int | None], ...]
    """Residues without coordinates, each with its position or None."""
    unmapped_residues: tuple[tuple[str, str], ...]
    unmapped_positions: tuple[tuple[int, int], ...]
    """Ranges of positions that no chain covers."""
    unmapped_by_chain: tuple[tuple[str, tuple[tuple[int, int], ...]], ...]
    """Where the map has more than one chain: for each that does not cover all the asked
    positions, the ranges that it does not, those in ``unmapped_positions`` among
    them."""
    modified: tuple[tuple[str, str], ...]
    """The modified residues in ``pieces``."""


_MAX_RECORD: Final = 200_000
_WILD: Final = "*"  # a place that the author numbers leave, free to stand on any base
_MAX_POSITION: Final = 10**9
_NUCLEOTIDE: Final = frozenset({"rna", "dna"})
_BASES: Final = frozenset("ACGU")
_FOLDED: Final = {
    **str.maketrans(string.ascii_lowercase, string.ascii_uppercase),
    **str.maketrans("tT", "UU"),
}
_MIN_RUN: Final = 4  # matches that a stretch needs; fewer are found by chance anywhere


def _columns(pattern: str, text: str) -> tuple[list[int], list[int], list[int]]:
    """The edit distances of ``pattern`` against ``text`` with free ends in the text, by
    the bit-parallel method of Myers (1999) in Hyyro's form: for each column of the table,
    the bits where the distance rises and falls going down it, and the distance at its
    foot."""
    size = len(pattern)
    full = (1 << size) - 1
    top = 1 << (size - 1)
    wild = 0
    equal = dict.fromkeys(_BASES, 0)
    for index, base in enumerate(pattern):
        if base == _WILD:
            wild |= 1 << index
        elif base in _BASES:
            equal[base] |= 1 << index
    plus, minus, score = full, 0, size
    rises, falls, foot = [plus], [minus], [score]
    for base in text:
        match = full if base == _WILD else equal.get(base, 0) | wild
        down = match | minus
        same = (((match & plus) + plus) ^ plus) | match | minus
        right_plus = minus | (full & ~(same | plus))
        right_minus = plus & same
        if right_plus & top:
            score += 1
        elif right_minus & top:
            score -= 1
        right_plus = (right_plus << 1) & full
        right_minus = (right_minus << 1) & full
        plus = right_minus | (full & ~(down | right_plus))
        minus = right_plus & down
        rises.append(plus)
        falls.append(minus)
        foot.append(score)
    return rises, falls, foot


def _path(
    pattern: str,
    text: str,
    rises: list[int],
    falls: list[int],
    end: int,
    rightmost: bool,
) -> list[tuple[int, int]]:
    """The leftmost or rightmost of the best alignments that end at column ``end``, as
    the (pattern, text) indexes of its paired letters."""

    def distance(i: int, j: int) -> int:
        mask = (1 << i) - 1
        return (rises[j] & mask).bit_count() - (falls[j] & mask).bit_count()

    pairs: list[tuple[int, int]] = []
    i, j = len(pattern), end
    while i and j:
        here = distance(i, j)
        a, b = pattern[i - 1], text[j - 1]
        cost = 0 if _WILD in (a, b) or a == b and a in _BASES else 1
        left = distance(i, j - 1) + 1 == here
        up = distance(i - 1, j) + 1 == here
        diagonal = distance(i - 1, j - 1) + cost == here
        if rightmost and up or not rightmost and left:
            move = (1, 0) if rightmost else (0, 1)
        elif diagonal:
            pairs.append((i - 1, j - 1))
            move = (1, 1)
        else:
            move = (0, 1) if rightmost else (1, 0)
        i, j = i - move[0], j - move[1]
    return pairs


def _align(chain: str, record: str) -> tuple[dict[int, int], dict[int, int]]:
    """Two extreme best alignments, as maps from chain index to record index. Every other
    best alignment lies between them, so a pair that both have is in all of them."""
    swapped = len(chain) > len(record)
    pattern, text = (record, chain) if swapped else (chain, record)
    rises, falls, foot = _columns(pattern, text)
    best = min(foot)
    first = foot.index(best)
    last = len(foot) - 1 - foot[::-1].index(best)
    found = []
    for end, rightmost in ((first, False), (last, True)):
        pairs = _path(pattern, text, rises, falls, end, rightmost)
        found.append({j: i for i, j in pairs} if swapped else dict(pairs))
    return found[0], found[1]


def _stretches(pairs: dict[int, int]) -> Iterator[list[tuple[int, int]]]:
    """The pairs with no gap on either side."""
    stretch: list[tuple[int, int]] = []
    for i, j in sorted(pairs.items()):
        if stretch and (i, j) != (stretch[-1][0] + 1, stretch[-1][1] + 1):
            yield stretch
            stretch = []
        stretch.append((i, j))
    if stretch:
        yield stretch


def _trusted(pairs: dict[int, int], chain: str, record: str) -> dict[int, int]:
    """The pairs that the matches around them support. A match counts 1 and a difference
    -2; the best-scoring part of each stretch is kept, then the best of what is on each
    side of it. So a differing base between good matches stays, and an end where the
    matches do not outweigh the differences is cut."""
    floor = min(_MIN_RUN, len(record))
    kept: dict[int, int] = {}
    for stretch in _stretches(pairs):
        scores = []
        for i, j in stretch:
            known = chain[i] in _BASES and record[j] in _BASES
            scores.append((1 if chain[i] == record[j] else -2) if known else 0)
        parts = [(0, len(stretch))]
        while parts:
            low, high = parts.pop()
            best = total = begin = 0
            found: tuple[int, int] | None = None
            for index in range(low, high):
                if total <= 0:
                    begin, total = index, 0
                total += scores[index]
                if total > best:  # a tail that adds nothing is cut
                    best, found = total, (begin, index + 1)
            if found is None:
                continue
            if scores[found[0] : found[1]].count(1) >= floor:
                kept.update(stretch[found[0] : found[1]])
            parts += [(low, found[0]), (found[1], high)]
    return kept


def _matches(pairs: dict[int, int], chain: str, record: str) -> int:
    return sum(chain[i] == record[j] and chain[i] in _BASES for i, j in pairs.items())


def _jumps(chain: Chain, indexes: list[int]) -> list[tuple[int, int]]:
    """Where the author numbers do not simply go on: after which of the chain's residues
    in ``indexes``, and by how much. Missing residues that the file lists stand in the
    chain, so no jump is left where they are."""
    found = []
    residues = [chain.residues[n] for n in indexes]
    for k, (one, two) in enumerate(pairwise(residues)):
        step = two.number - one.number
        if step != 1 and not (step == 0 and two.insertion != one.insertion):
            found.append((k, step))
    return found


def _places(jumps: list[tuple[int, int]], most: int) -> dict[int, int]:
    """The free places after each letter that a jump follows: one for each number that the
    jump leaves out, at most ``most`` of them together."""
    after = {}
    for k, step in jumps:
        if 1 < step <= most + 1:
            after[k] = step - 1
            most -= step - 1
    return after


def _by_numbers(letters: str, after: dict[int, int]) -> tuple[str, list[int]]:
    """The chain with its free places, and for each letter its index without them, or
    -1."""
    padded: list[str] = []
    origin: list[int] = []
    for k, letter in enumerate(letters):
        padded.append(letter + _WILD * after.get(k, 0))
        origin += [k] + [-1] * after.get(k, 0)
    return "".join(padded), origin


def _contradicted(
    chain: Chain,
    indexes: list[int],
    jumps: list[tuple[int, int]],
    pairs: dict[int, int],
) -> bool:
    """Whether the pairs on the two sides of a jump are not as far apart in the record
    as their numbers are."""
    mapped = sorted(pairs)
    for k, _ in jumps:
        slot = bisect.bisect_right(mapped, k)
        if 0 < slot < len(mapped):
            one, two = mapped[slot - 1], mapped[slot]
            apart = (
                chain.residues[indexes[two]].number
                - chain.residues[indexes[one]].number
            )
            if pairs[two] - pairs[one] != apart:
                return True
    return False


def _by_chance(pairs: dict[int, int], chain: str, record: str) -> bool:
    """Whether no single stretch is long enough to rule out chance. Separate short
    stretches are not added up: a long record has them for any chain."""
    known = sum(base in _BASES for base in chain)
    if _matches(pairs, chain, record) == known == len(record):
        return False
    best = max(
        sum(
            1 if chain[i] == record[j] else -2
            for i, j in stretch
            if chain[i] in _BASES and record[j] in _BASES
        )
        for stretch in _stretches(pairs)
    )
    return best < _CHANCE_MARGIN + math.log(known * len(record), 4)


def _by_sequence_alone(
    chain: Chain,
    indexes: list[int],
    pairs: dict[int, int],
    letters: str,
    record: str,
) -> tuple[list[tuple[int, int]], list[int], list[int]]:
    """Where the map stops or breaks and the numbers do not show why: the ranges of record
    positions that it steps over, the positions at which it starts or ends with residues
    of the chain left over, and the indexes of residues left out between mapped ones. The
    numbers show a range if the two residues beside it are as far apart as their
    positions. Renumbering can do that by itself where residues are left over, so each of
    those also has to match the record where its number puts it, counted from the residue
    beside it."""

    def number(i: int) -> int:
        return chain.residues[indexes[i]].number

    def supported(edge: int, over: list[int]) -> bool:
        shift = number(edge) - pairs[edge]
        return all(
            0 <= number(i) - shift < len(record)
            and record[number(i) - shift] == letters[i]
            for i in over
        )

    def left_over(start: int, stop: int) -> list[int]:
        return [i for i in range(start, stop) if not chain.residues[indexes[i]].missing]

    gaps: list[tuple[int, int]] = []
    ends: list[int] = []
    inside: list[int] = []
    if not pairs:
        return gaps, ends, inside
    mapped = sorted(pairs)
    for i, k in pairwise(mapped):
        j, m = pairs[i], pairs[k]
        over = left_over(i + 1, k)
        if m - j == 1:
            inside += over  # between positions that are next to each other
        elif number(k) - number(i) != m - j:
            gaps.append((j + 2, m))
        elif not supported(i, over):
            inside += over
    first, last = mapped[0], mapped[-1]
    for edge, over, room in (
        (first, left_over(0, first), pairs[first] > 0),
        (last, left_over(last + 1, len(indexes)), pairs[last] + 1 < len(record)),
    ):
        if over and room and not supported(edge, over):
            ends.append(pairs[edge] + 1)
    return gaps, ends, inside


def _listed(ranges: list[tuple[int, int]]) -> str:
    """``17-19``, or ``4, 17-19 and others``."""
    named = [str(a) if a == b else f"{a}-{b}" for a, b in ranges[:3]]
    if len(ranges) > 3:
        named.append("others")
    return _joined(named)


def _joined(named: list[str]) -> str:
    """``a``, ``a and b``, or ``a, b and c``."""
    return " and ".join(filter(None, [", ".join(named[:-1]), named[-1]]))


def folded(sequence: str) -> str:
    """ASCII letters in upper case and T as U, one for one: ``str.upper`` makes some
    letters into two, which would move every position after them."""
    return sequence.translate(_FOLDED)


class _Given(NamedTuple):
    """What :func:`propose` aligns of a chain and a record."""

    nucleotides: list[int]
    unknown: set[int]
    indexes: list[int]
    """The residues of the chain that are aligned."""
    letters: str
    jumps: list[tuple[int, int]]
    after: dict[int, int]
    """The free places that are aligned too; see :func:`_places`."""


def _given(chain: Chain, length: int) -> _Given:
    """For a record of ``length`` bases, whose bases are not looked at: what this takes
    does not grow with the record, so it can be asked for every chain of a file."""
    residues = chain.residues
    nucleotides = [n for n, r in enumerate(residues) if r.kind in _NUCLEOTIDE]
    # Residues of the polymer whose chemistry is not known.
    unknown = {n for n, r in enumerate(residues) if r.kind == "other" and r.polymer}
    # What is aligned runs from the first to the last nucleotide whose base is known. In
    # between, the others hold their places as ``N``. Outside, none could be proposed, and
    # in a file without ``TER`` they may well be ions and ligands.
    based = [n for n in nucleotides if residues[n].letter.replace("T", "U") in _BASES]
    indexes = [
        n
        for n in sorted({*nucleotides, *unknown})
        if based and based[0] <= n <= based[-1]
    ]
    letters = "".join(residues[n].letter or "N" for n in indexes).replace("T", "U")
    jumps = _jumps(chain, indexes)
    after = _places(jumps, length)
    if (len(letters) + sum(after.values())) * length > MAX_ALIGNMENT:
        after = {}  # the free places alone would make it too long
    return _Given(nucleotides, unknown, indexes, letters, jumps, after)


def cells(chain: Chain, sequence: str) -> int:
    """How much :func:`propose` aligns for this chain: residues and free places times
    positions, of each of its alignments together. What takes its time."""
    given = _given(chain, len(sequence))
    letters = len(given.letters)
    padded = letters + sum(given.after.values()) if given.after else 0
    return (letters + padded) * len(sequence)


def propose(chain: Chain, sequence: str) -> Proposal:
    """A map for one chain onto a record, by aligning their bases. T and U are the same.
    Where the numbers of the chain jump and nothing is listed as missing, the gap goes
    where the numbers say if as many bases match so. Nothing is proposed where the best
    alignments disagree.

    A proposal is no proof that the chain is of the record. Of unrelated random chains of
    12 to 30 bases against records of 400 to 10,000, up to 15 in 100 get one; fewer than
    1 in 200 get one without a note. A gap that neither the numbers of the chain nor a
    list of missing residues shows can be put wrongly near its edges. A note says where
    the map stops or breaks and the numbers do not show why. No note can show a gap where
    the chain fits the record without a break: fewer than 1 in 100 renumbered chains with
    such a gap get wrong pairs that way. The other way round, about 15 in 100 correctly
    numbered chains with one differing base get the mild note that the map "starts or
    stops" somewhere, mostly where that base is near an end."""
    residues = chain.residues
    if len(sequence) > _MAX_RECORD:
        raise ModelFileError(
            f"The record has more than {_MAX_RECORD:,} bases, too many to align."
        )
    nucleotides, unknown, indexes, letters, jumps, after = _given(chain, len(sequence))
    record = folded(sequence).replace(_WILD, "N")
    padded, origin = _by_numbers(letters, after)
    if len(letters) * len(record) > MAX_ALIGNMENT:
        raise ModelFileError(
            f"A chain of {len(letters):,} residues and a record of {len(sequence):,} "
            "bases are too long to align."
        )
    notes: list[str] = []
    pairs: dict[int, int] = {}
    ambiguous: list[int] = []
    if not letters:
        notes.append(
            "The chain has no nucleotide whose base is known."
            if nucleotides
            else "The chain has no nucleotides."
        )
    elif not record:
        notes.append("The record has no bases.")
    else:
        left, right = _align(letters, record)
        if padded != letters:
            numbered = [
                {origin[i]: j for i, j in side.items() if origin[i] >= 0}
                for side in _align(padded, record)
            ]
            if _matches(numbered[0], letters, record) >= _matches(
                left, letters, record
            ):
                left, right = numbered
        sure = {i: j for i, j in left.items() if right.get(i) == j}
        first = _trusted(left, letters, record)
        # Chance gives shorter matches the longer the record is.
        need = min(len(record), _MIN_RUN + math.ceil(math.log(len(record), 4)))
        known = sum(base in _BASES for base in letters)
        matches = _matches(first, letters, record)
        if matches < need or 2 * matches < min(known, len(record)):
            notes.append("The chain does not match the record.")
        else:
            second = _trusted(right, letters, record)
            ambiguous = sorted(
                i for i in first.keys() | second.keys() if left.get(i) != right.get(i)
            )
            pairs = _trusted(sure, letters, record)
            if _matches(pairs, letters, record) < need:
                pairs = {}
            if ambiguous:
                notes.append(
                    "Part of the chain fits the record in more than one way, "
                    "so that part is left without positions."
                )
        if _contradicted(chain, indexes, jumps, pairs):
            notes.append(
                "The residue numbers and the bases disagree on where the chain has "
                "a gap, so check the positions near it."
            )
        gaps, ends, inside = _by_sequence_alone(chain, indexes, pairs, letters, record)
        if gaps:
            one = len(gaps) == 1 and gaps[0][0] == gaps[0][1]
            notes.append(
                f"The map of chain {chain.id} leaves out "
                f"{'position' if one else 'positions'} {_listed(gaps)} of the record "
                "by the sequence alone: the residue numbers on either side do not "
                "fit it."
            )
        if ends:
            notes.append(
                f"The map of chain {chain.id} starts or stops at "
                f"{'position' if len(ends) == 1 else 'positions'} "
                f"{_listed([(n, n) for n in ends])} by the sequence alone and leaves "
                "residues out there, so check the positions near it."
            )
        if inside:
            named = [residues[indexes[i]].id for i in inside[:3]]
            if len(inside) > 3:
                named.append("others")
            notes.append(
                f"The map of chain {chain.id} leaves out "
                f"{'residue' if len(inside) == 1 else 'residues'} {_joined(named)} "
                "between mapped ones, so check the positions near "
                f"{'it' if len(inside) == 1 else 'them'}."
            )
        if pairs and _by_chance(pairs, letters, record):
            notes.append(
                "The match may be chance: no single stretch of it is long enough "
                "to rule that out."
            )
    if chain.unplaced:
        notes.append(
            "The file does not say where some missing residues are in the chain, "
            "so they were not aligned."
        )

    runs: list[Run] = []
    matched = differing = unread = 0
    mapped: set[int] = set()
    missing: list[tuple[str, int]] = []
    previous = (-2, -2)
    for i, j in sorted(pairs.items()):
        index, position = indexes[i], j + 1
        residue = residues[index]
        if residue.missing:
            missing.append((residue.id, position))
            continue
        if residue.kind not in _NUCLEOTIDE:
            continue
        if (index - 1, position - 1) == previous:
            runs[-1]["to"] = residue.id
        else:
            run: Run = {
                "chain": chain.id,
                "from": residue.id,
                "to": residue.id,
                "start": position,
            }
            runs.append(run)
        previous = (index, position)
        mapped.add(index)
        if letters[i] not in _BASES or record[j] not in _BASES:
            unread += 1
        elif letters[i] == record[j]:
            matched += 1
        else:
            differing += 1
    return Proposal(
        tuple(runs),
        matched,
        differing,
        unread,
        tuple(
            residues[n].id
            for n in sorted({*nucleotides, *unknown} if nucleotides else ())
            if n not in mapped and not residues[n].missing
        ),
        tuple(missing),
        tuple(residues[indexes[i]].id for i in ambiguous),
        " ".join(notes),
    )


@dataclass(slots=True)
class _Mapped:
    """A chain with the runs on it, sorted: (first index, last index, start)."""

    chain: Chain
    index: dict[str, int]
    runs: list[tuple[int, int, int]]

    def position(self, index: int) -> int | None:
        slot = bisect.bisect_right(self.runs, index, key=lambda run: run[0]) - 1
        if slot < 0:
            return None
        first, last, start = self.runs[slot]
        return start + index - first if index <= last else None

    def positions(self) -> Iterator[tuple[int, int]]:
        """The first and last position of each run."""
        for first, last, start in self.runs:
            yield start, start + last - first

    def end(self, residue: str, subject: str) -> int:
        """The index of a residue that a range or a run ends at."""
        index = self.index.get(residue)
        if index is None or self.chain.residues[index].missing:
            raise ModelFileError(
                f"{subject}: the chain has no residue {quoted(residue)} with coordinates."
            )
        return index


def _mapped(chain: Chain) -> _Mapped:
    return _Mapped(chain, {r.id: n for n, r in enumerate(chain.residues)}, [])


def _resolve(
    runs: Sequence[Run], model: Model, length: int | None
) -> dict[str, _Mapped]:
    """The runs by chain, after every rule of a map. Two chains may be of the same
    positions, as two copies of one molecule are."""
    if len(runs) > MAX_RUNS:
        raise ModelFileError(f"The map has more than {MAX_RUNS:,} runs.")
    chains = {c.id: c for c in model.chains}
    mapped: dict[str, _Mapped] = {}
    others: dict[str, list[int]] = {}
    for number, run in enumerate(runs, 1):
        subject = f"Run {number}"
        if not isinstance(run, dict) or run.keys() != {"chain", "from", "to", "start"}:
            raise ModelFileError(f"{subject} must have chain, from, to and start only.")
        chain_id, first_id, last_id, start = (
            run["chain"],
            run["from"],
            run["to"],
            run["start"],
        )
        if not (
            isinstance(chain_id, str)
            and isinstance(first_id, str)
            and isinstance(last_id, str)
            and type(start) is int
        ):
            raise ModelFileError(
                f"{subject}: chain, from and to are text and start is a whole number."
            )
        if chain_id not in chains:
            raise ModelFileError(
                f"{subject}: the model has no chain {quoted(chain_id)}."
            )
        target = mapped.get(chain_id)
        if target is None:
            # Each chain is told what it lacks, so their number bounds an answer.
            if len(mapped) == MAX_MAPPED_CHAINS:
                raise ModelFileError(
                    f"The map has more than {MAX_MAPPED_CHAINS:,} chains."
                )
            target = mapped[chain_id] = _mapped(chains[chain_id])
            others[chain_id] = [
                n
                for n, r in enumerate(target.chain.residues)
                if r.kind not in _NUCLEOTIDE
            ]
        first = target.end(first_id, subject)
        last = target.end(last_id, subject)
        if first > last:
            raise ModelFileError(
                f"{subject}: its from comes after its to in the chain."
            )
        other = others[chain_id]
        slot = bisect.bisect_left(other, first)
        if slot < len(other) and other[slot] <= last:
            residue = target.chain.residues[other[slot]]
            raise ModelFileError(
                f"{subject}: residue {residue.id} is not a nucleotide."
            )
        end = start + last - first
        if start < 1 or end > (_MAX_POSITION if length is None else length):
            of = "" if length is None else f" of 1 to {length}"
            raise ModelFileError(f"{subject}: its positions leave the record{of}.")
        target.runs.append((first, last, start))
    for target in mapped.values():
        target.runs.sort()
        for one, two in pairwise(target.runs):
            if two[0] <= one[1]:
                residue = target.chain.residues[two[0]]
                raise ModelFileError(f"Residue {residue.id} is mapped twice.")
        for low, high in pairwise(sorted(target.positions())):
            if high[0] <= low[1]:
                raise ModelFileError(
                    f"Position {high[0]} is mapped twice in one chain."
                )
    return mapped


def check(runs: Sequence[Run], model: Model, length: int) -> None:
    """Refuse a map of a record of ``length`` bases that breaks a rule, in a sentence
    that says which."""
    _resolve(runs, model, length)


class _Answer:
    def __init__(self) -> None:
        self.pieces: list[Piece] = []
        self.absent: list[tuple[str, str, int | None]] = []
        self.unmapped: list[tuple[str, str]] = []
        self.modified: list[tuple[str, str]] = []
        self.previous: tuple[str, int, int] | None = None  # the end of the last piece

    def add(
        self, chain: str, index: int, residue: Residue, position: int | None
    ) -> None:
        if residue.missing:
            self.absent.append((chain, residue.id, position))
        elif position is None:
            self.unmapped.append((chain, residue.id))
        else:
            if self.previous == (chain, index - 1, position - 1):
                before = self.pieces[-1]
                self.pieces[-1] = Piece(
                    chain, before.first, residue.id, before.start, position
                )
            else:
                self.pieces.append(
                    Piece(chain, residue.id, residue.id, position, position)
                )
            self.previous = (chain, index, position)
            if residue.modified:
                self.modified.append((chain, residue.id))

    def done(
        self, mapped: dict[str, _Mapped], start: int, end: int, chains: list[str]
    ) -> Translation:
        """With what is not covered from ``start`` to ``end``: by any chain, and by each
        of ``chains``."""
        nowhere = _uncovered(mapped.values(), start, end)
        lacking = []
        # What a single chain lacks is what no chain covers, which is told already.
        for chain in chains if len(mapped) > 1 else []:
            if own := _uncovered([mapped[chain]], start, end):
                lacking.append((chain, tuple(own)))
        return Translation(
            tuple(self.pieces),
            tuple(self.absent),
            tuple(self.unmapped),
            tuple(nowhere),
            tuple(lacking),
            tuple(self.modified),
        )


def _uncovered(
    targets: Iterable[_Mapped], start: int, end: int
) -> list[tuple[int, int]]:
    """The ranges of positions from ``start`` to ``end`` that no run of the chains
    covers."""
    covered = sorted(span for target in targets for span in target.positions())
    gaps: list[tuple[int, int]] = []
    for low, high in covered:
        if high < start or low > end:
            continue
        if low > start:
            gaps.append((start, low - 1))
        start = high + 1
    if start <= end:
        gaps.append((start, end))
    return gaps


def to_positions(
    runs: Sequence[Run], model: Model, chain: str, first: str, last: str
) -> Translation:
    """The record positions of the residues ``first`` to ``last`` of a chain, a range in
    the order of the file."""
    mapped = _resolve(runs, model, None)
    found = model.chain(chain)
    if found is None:
        raise ModelFileError(f"The model has no chain {quoted(chain)}.")
    target = mapped.get(chain) or _mapped(found)
    low = target.end(first, "The range")
    high = target.end(last, "The range")
    if low > high:
        raise ModelFileError("The range ends before it starts in the chain.")
    answer = _Answer()
    positions: list[int] = []
    for index in range(low, high + 1):
        residue = found.residues[index]
        position = target.position(index)
        # Water and ligands within the range have no position to miss.
        if position is None and not residue.polymer and low != high:
            continue
        if position is not None:
            positions.append(position)
        answer.add(chain, index, residue, position)
    # Positions that the range steps over, such as a base that the model has not.
    start, end = (min(positions), max(positions)) if positions else (1, 0)
    order = {c.id: n for n, c in enumerate(model.chains)}
    return answer.done(mapped, start, end, sorted(mapped, key=order.__getitem__))


def to_residues(runs: Sequence[Run], model: Model, start: int, end: int) -> Translation:
    """The residues at the record positions ``start`` to ``end``, of every chain that
    has them, chain by chain."""
    if not 1 <= start <= end:
        raise ModelFileError("A region starts at 1 or later and ends at or after that.")
    mapped = _resolve(runs, model, None)
    overlaps: list[tuple[int, int, str, int, int]] = []  # chain, position, indexes
    order = {c.id: n for n, c in enumerate(model.chains)}
    for chain, target in mapped.items():
        for first, last, run_start in target.runs:
            low = max(start, run_start)
            high = min(end, run_start + last - first)
            if low <= high:
                ends = (first + low - run_start, first + high - run_start)
                overlaps.append((order[chain], low, chain, *ends))
    answer = _Answer()
    reach: dict[str, tuple[int, int]] = {}
    for _, position, chain, low, high in sorted(overlaps):
        for offset, index in enumerate(range(low, high + 1)):
            residue = mapped[chain].chain.residues[index]
            answer.add(chain, index, residue, position + offset)
        before = reach.get(chain, (low, high))
        reach[chain] = (min(low, before[0]), max(high, before[1]))
    # Residues that no run covers between those that were found, such as an extra base.
    for chain, (low, high) in reach.items():
        target = mapped[chain]
        for index in range(low, high + 1):
            residue = target.chain.residues[index]
            if residue.polymer and target.position(index) is None:
                answer.add(chain, index, residue, None)
    return answer.done(mapped, start, end, sorted(mapped, key=order.__getitem__))
