"""When a name that nothing has was meant for one that something has (the details, "What was
meant").

Names are compared in their compatibility forms, without capitals and accents and with
every digit as its ASCII one. Numbers that differ only in leading zeros are one number,
the most frequent slip of all, and separators cost nothing. Beyond that a few slips are
forgiven, but only where they are unlikely to make one thing of a series into another: a
wrong offer looks right and would be taken for what was meant, so none is better.
"""

import re
import unicodedata
from functools import cache, lru_cache
from itertools import groupby, pairwise
from typing import Final, NamedTuple

__all__ = [
    "LONGEST",
    "allowed",
    "bare",
    "distance",
    "joined",
    "numbers",
    "pieces",
    "readings",
    "unusual_digits",
]

LONGEST: Final = 100
"""A longer mention is not looked for under other names: comparing takes time with the
square of the length."""

# A number with the zeros that lead it. Behind a decimal point or comma they count: 1.05
# is not 1.5.
_LED: Final = re.compile(r"(?<![0-9])(?<![0-9][.,])0+(?=[0-9])")
_NUMBER: Final = re.compile(r"[0-9]+")
# Signs that are written in more than one way.
_ALIKE: Final = str.maketrans(
    dict.fromkeys("‐‑‒–—―−", "-") | dict.fromkeys("‘’ʹʼ′", "'")
)
# What may stand between the parts of a name or not: a space, "_", ".", and a "-" with a
# letter or number on both sides or a space on both. Any other "-" is a sign, as in
# "CD4- cells", "-Dox", "at -80", "1e-5" and "siRNA-".
_SEPARATOR: Final = re.compile(
    r"[ _.]|(?<=[^\W_])(?!(?<=[0-9][eE])-[0-9])-(?=[^\W_])|(?<= )-(?= )"
)
# Where capitals begin another part of a word: "plate|B", "Pol|II", "sg|RNA",
# "PCR|Product", and "CRISPR|i".
_CASES: Final = re.compile(
    r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z]{3})"
    r"|(?<=[A-Z]{2})(?=[a-z]{1,2}(?![a-z]))"
)
_ROMAN: Final = re.compile(r"(?=[ivx])x{0,3}(ix|iv|v?i{0,3})")
# The ten that Chinese names count with, as "甲" and "乙".
_STEMS: Final = frozenset("甲乙丙丁戊己庚辛壬癸")
# The bases, and N for any of them: a part spelled with these is a sequence or a codon.
_NUCLEIC: Final = frozenset("acgtun")
# An "O" typed for a zero, or an "l" or "I" for a one: beside a digit and in no word. An
# "O" with one digit behind it and none before it is a letter, as in "O2" or the well "O1".
_LOOKALIKE: Final = re.compile(
    r"(?<=[0-9])[OolI]+(?![^\W\d_])"
    r"|(?<![^\W\d_])(?![Oo][0-9](?![0-9]))[OolI]+(?=[0-9])"
)
_DIGITS: Final = str.maketrans("OolI", "0011")


def _written(name: str) -> str:
    """``name`` in its compatibility form, without accents, every digit as its ASCII one
    and every dash and prime alike. Capitals stay."""
    if name.isascii():
        return name
    apart = unicodedata.normalize("NFKD", name).translate(_ALIKE)
    unmarked = "".join(
        str(unicodedata.decimal(c)) if c.isdecimal() else c
        for c in apart
        if not unicodedata.combining(c)
    )
    return unicodedata.normalize("NFC", unmarked)


def bare(name: str) -> str:
    """``name`` as it is compared: as :func:`_written`, without capitals and without zeros
    that lead a number."""
    return _LED.sub("", _written(name)).casefold()


@lru_cache(maxsize=16)  # one mention is read against many names
def readings(name: str) -> tuple[tuple[str, int], ...]:
    """What may have been meant by the typed ``name``, spelled with its capitals, and the
    slips that reading it so takes: as it is, and where it has a letter for the digit that
    it looks like, with the digit."""
    written = _written(name)
    found = ((_LED.sub("", written), 0),)
    taken = sum(map(len, _LOOKALIKE.findall(written)))
    if not taken:
        return found
    read = _LOOKALIKE.sub(lambda letters: letters[0].translate(_DIGITS), written)
    return (*found, (_LED.sub("", read), taken))


def joined(name: str) -> str:
    """A bare name without its separators, as its slips are counted."""
    return _SEPARATOR.sub("", name)


def numbers(name: str) -> list[str]:
    """The numbers of a bare name, in their order."""
    return _NUMBER.findall(name)


def allowed(name: str) -> int:
    """How many slips a joined name is forgiven, which is more for a longer one."""
    return 0 if len(name) <= 3 else 1 if len(name) <= 8 else 2


def pieces(name: str, count: int) -> list[str]:
    """``name`` cut into ``count`` pieces of nearly one length. A slip touches two of them
    at most, as two letters swapped across a cut do, so of ``2 * slips + 1`` pieces one is
    left whole. SQLite can look for that."""
    size, longer = divmod(len(name), count)
    cuts = [size * each + min(each, longer) for each in range(count + 1)]
    return [name[start:end] for start, end in pairwise(cuts)]


def distance(typed: str, name: str) -> int | None:
    """The slips between ``typed`` and ``name``, both as written: 0 where only capitals,
    accents, leading zeros or separators differ. None where they are two names."""
    spelled = _LED.sub("", _written(name))
    most = allowed(joined(bare(typed)))
    found = [
        taken + slips
        for reading, taken in readings(typed)
        if taken <= most
        and (slips := _apart(reading, spelled, most - taken)) is not None
    ]
    return min(found, default=None)


def _apart(typed: str, name: str, most: int) -> int | None:
    """The slips between two spelled names, where they are at most ``most`` and every one
    of them may be forgiven."""
    if numbers(name.casefold()) != numbers(typed.casefold()):
        return None
    one, two = joined(typed.casefold()), joined(name.casefold())
    if one == two:
        return 0
    if _slips(one, two, most) > most:  # quick, and rules out most
        return None
    slips = _forgiven(_places(typed), _places(name), most)
    return slips if slips <= most else None


class _Place(NamedTuple):
    """A letter or sign of a joined name, and the slips that it may take."""

    letter: str
    drop: bool  # left out or added, where the part of the other name is long too
    change: bool  # changed for another
    swap: bool  # changing places with its neighbour
    long: bool  # of a part that a letter may be left out of, or added to


def _kind(c: str) -> str | None:
    """What sort of word ``c`` is a letter of. None for a digit, a sign, and a letter that
    tells the things of a series apart, none of which takes a slip."""
    if not c.isalpha() or c.isnumeric() or "α" <= c.casefold() <= "ω" or c in _STEMS:
        return None
    return "cased" if c.lower() != c.upper() else "uncased"


def _places(name: str) -> list[_Place]:
    """A spelled name without its separators, part by part, and what each place of it may
    take. A part is what stands between separators, digits and signs, or what capitals
    begin."""
    between = {found.start() for found in _SEPARATOR.finditer(name)}
    places: list[_Place] = []
    at = 0
    for kind, run in groupby(name, key=_kind):
        word = "".join(run)
        for part in _CASES.split(word) if kind else word:
            end = at + len(part)
            letters = part.casefold()
            if kind is None:
                if at not in between:
                    places.append(_Place(letters, False, False, False, False))
            else:
                whole = set(letters) <= _NUCLEIC or _ROMAN.fullmatch(letters)
                long = not whole and len(letters) >= 5
                for n in range(len(letters)):
                    free = not whole and n > 0  # never the first letter
                    # the letter that touches a number tells apart
                    numbered = n == len(letters) - 1 and name[end : end + 1].isdigit()
                    change = free and not numbered and len(letters) > 5
                    drop = free and not numbered and long
                    places.append(_Place(letters[n], drop, change, free, long))
            at = end
    # which of two like letters was left out nobody can say
    alike = [list(run) for _, run in groupby(places, key=lambda place: place.letter)]
    return [
        place._replace(drop=all(other.drop for other in run))
        for run in alike
        for place in run
    ]


def _forgiven(one: list[_Place], other: list[_Place], most: int) -> int:
    """The fewest slips that make ``other`` of ``one``, of those that may be forgiven, or
    ``most + 1`` where ``most`` of them do not.

    No two slips stand side by side: that is a whole chunk, as the "un" of "untreated",
    or a change that may not be made, or another word, as "ribosome" is for "ribozyme"."""
    more = most + 1
    # by how much of ``other``: the slips where the last step took two like letters, which
    # alone a slip may follow, and by any step
    before: list[int] = []  # the last but one of ``matched``
    matched = [0] + [more] * len(other)
    last = list(matched)
    for i, here in enumerate(one, 1):
        row, row_matched = [more] * len(last), [more] * len(last)
        for j in range(max(1, i - most), min(len(other), i + most) + 1):
            there = other[j - 1]
            if here.letter == there.letter:
                row_matched[j] = last[j - 1]
            best = row_matched[j]
            if here.change and there.change:
                best = min(best, matched[j - 1] + 1)
            if i > 1 and j > 1:
                first, second = one[i - 2], other[j - 2]
                if (
                    (first.letter, here.letter) == (there.letter, second.letter)
                    and first.swap
                    and here.swap
                    and second.swap
                    and there.swap
                ):
                    best = min(best, before[j - 2] + 1)
            # the letter before the gap tells which part of the other name it is in
            if here.drop and there.long:
                best = min(best, matched[j] + 1)
            if there.drop and here.long:
                best = min(best, row_matched[j - 1] + 1)
            row[j] = min(best, more)
        before, matched, last = matched, row_matched, row
    return last[-1]


@cache
def unusual_digits() -> tuple[str, str]:
    """Two GLOBs that a text fits where SQLite cannot read its numbers: with a digit that
    is not ASCII, as written or in its compatibility form ("１", "١" or "²"), or with an
    accent, which may stand inside a number. The second says which characters those are.
    The first is coarse and quick, and no Chinese, Japanese or Korean text fits it."""
    found = [
        code
        for code in range(0x80, 0x30000)
        if chr(code).isdecimal()
        or unicodedata.combining(chr(code))
        or any(c.isdecimal() for c in unicodedata.normalize("NFKD", chr(code)))
    ]
    return _any_of(found, gap=0x1000), _any_of(found, gap=1)


def _any_of(codes: list[int], *, gap: int) -> str:
    """A GLOB for a text with one of these characters, ``codes`` in rising order; ranges
    less than ``gap`` apart are taken as one."""
    ranges = [[codes[0], codes[0]]]
    for code in codes[1:]:
        if code - ranges[-1][1] <= gap:
            ranges[-1][1] = code
        else:
            ranges.append([code, code])
    return "*[" + "".join(f"{chr(low)}-{chr(high)}" for low, high in ranges) + "]*"


def _slips(one: str, other: str, most: int) -> int:
    """How many letters left out, added, changed or swapped with the next one make
    ``other`` of ``one``; ``most + 1`` where it takes more than ``most``.

    Thousands of long names that are alike may be compared, so only what can matter is
    worked out: not what both begin and end with, which takes no slip, and of the table
    only the places that ``most`` slips reach."""
    more = most + 1
    if abs(len(one) - len(other)) > most:
        return more
    shorter = min(len(one), len(other))
    start = end = 0
    while start < shorter and one[start] == other[start]:
        start += 1
    while end < shorter - start and one[-1 - end] == other[-1 - end]:
        end += 1
    one, other = one[start : len(one) - end], other[start : len(other) - end]
    width = len(other) + 1
    before: list[int] = []
    last = [min(j, more) for j in range(width)]
    for i, letter in enumerate(one, 1):
        row = [more] * width
        row[0] = least = min(i, more)
        for j in range(max(1, i - most), min(width, i + more)):
            against = other[j - 1]
            best = last[j - 1] + (letter != against)
            if last[j] < best:
                best = last[j] + 1
            if row[j - 1] < best:
                best = row[j - 1] + 1
            if i > 1 and j > 1 and letter == other[j - 2] and one[i - 2] == against:
                best = min(best, before[j - 2] + 1)
            row[j] = best
            least = min(least, best)
        # no later row is less, not even by a swap, which reaches back over one row
        if least > most:
            return more
        before, last = last, row
    return min(last[-1], more)
