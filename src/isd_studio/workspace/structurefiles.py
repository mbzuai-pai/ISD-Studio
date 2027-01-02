"""Secondary-structure files: dot-bracket (``.dbn``), CT and BPSEQ, read and checked
(``docs/design/workspace-protocol-details.md``, "Structures").

:func:`read` gives every entry of a file in file order; a reference addresses the first.
:func:`from_dot_bracket` reads the value of a dataset column. Anything that cannot be read
is refused with a :class:`StructureError`, one sentence that says what is wrong and where.
A sentence quotes no name or path from the file: at most one character of it, and numbers of
up to nine digits.

**Signs.** ``()``, ``[]``, ``{}``, ``<>`` and the letter pairs ``Aa`` to ``Zz`` (the upper
case opens) are pairs, and ``.`` is unpaired. ``-`` and ``,`` are unpaired too, as in WUSS,
the notation that Infernal and Rfam write. Every other character is refused, the ``_`` and
``:`` of WUSS included. In a sequence, which is letters and ``-``, ``-`` is a gap: a
position like any other. Two neighbouring positions may pair, as the interface allows. The
``&`` that joins two strands, as RNAcofold writes it, is refused: a structure has one.

**Dot-bracket files.** An entry is an optional ``>name`` line, an optional sequence and a
structure. An energy in round brackets, such as ``(-1.20)``, may follow the structure on its
line, and ends the entry; no other text may, so RNAsubopt's bare numbers and the ensemble
lines of ``RNAfold -p`` are refused. ``#`` lines are comments; a ``#Name:`` line names an
entry that has no ``>`` line. A sequence is made of letters and ``-``, with at least one
letter. With a sequence, both may be wrapped over several lines; without one, the structure
is one line, since two lines could be one structure or two. A further structure after an energy
is an entry without a name and a sequence. A wrapped structure whose next line begins with
``>`` is refused, since that line is taken for a name. A line of a structure with letter pairs
can look like a sequence: the two are told apart by the sequence and the structure having the
same length.

**CT files.** A title line, which begins with the number of bases, and that many rows of
six columns: index, base, previous, next, partner, natural number. mfold and UNAFold write
eight, with the 5' and 3' stacking neighbours at the end; the rows of one structure all
have as many as its first. The previous, next and stacking columns are not read, so
circular and broken strands are no matter. Several structures may follow each other.

**BPSEQ files.** Rows of index, base and partner, after any header lines. A file holds one
structure, named by the first ``#Name:`` line before its rows.

In CT and BPSEQ a base is a letter or ``-``.
"""

import codecs
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from itertools import takewhile
from typing import Final

__all__ = [
    "MAX_BYTES",
    "MAX_ENTRIES",
    "MAX_LENGTH",
    "MAX_TOTAL_LENGTH",
    "SUFFIXES",
    "StructureEntry",
    "StructureError",
    "from_dot_bracket",
    "read",
]

MAX_BYTES: Final = 8 * 1024 * 1024
"""A file is held whole in memory. A CT file of :data:`MAX_LENGTH` rows has about 4 MiB,
so this leaves room for the longest structure and for many of the usual length."""
MAX_LENGTH: Final = 100_000
"""Positions in one structure. It is above the longest viral genomes and nearly all
transcripts, and a longer one could not be drawn."""
MAX_TOTAL_LENGTH: Final = 1_000_000
"""Positions in all entries of a file together. Each pair takes memory many times its size
in the file, and this keeps what a file can make within about a hundred megabytes."""
MAX_ENTRIES: Final = 10_000
"""Entries in one file: enough for a batch of folded sequences or the suboptimal
structures of one, while a file of millions of empty ones makes no list of them."""
SUFFIXES: Final = (".dbn", ".ct", ".bpseq")

_LONGEST_NAME: Final = 200  # a name is shown, and a longer one is cut

_OPENING: Final = "([{<ABCDEFGHIJKLMNOPQRSTUVWXYZ"
_CLOSING: Final = ")]}>abcdefghijklmnopqrstuvwxyz"
_UNPAIRED: Final = ".-,"
_OPENER_OF: Final = dict(zip(_CLOSING, _OPENING, strict=True))
_TWO_STRANDS: Final = '"&" joins two strands, and a structure here has one.'

_SEQUENCE: Final = re.compile(r"[A-Za-z-]+")
# What a line of a dot-bracket entry can hold; a sequence has nothing else either.
_SIGNS: Final = frozenset(_OPENING + _CLOSING + _UNPAIRED)
_ENERGY: Final = re.compile(r"[-+]?[0-9]+(\.[0-9]*)?")
# No number that is read has more digits, and ``int`` refuses very long ones in its own words.
_NUMBER: Final = re.compile(r"-?[0-9]{1,9}")
_CT_ENERGY: Final = re.compile(
    r"(?:ENERGY|Energy|dG)\s*=\s*\S+\s*(?:\[initially[^\]]*\]\s*)?"
)


class StructureError(ValueError):
    """A structure that cannot be read; its message is a sentence for a person."""


@dataclass(frozen=True)
class StructureEntry:
    """One structure. Positions are 1-based."""

    name: str
    sequence: str
    """As written; empty where a dot-bracket string comes without one."""
    length: int
    pairs: tuple[tuple[int, int], ...]
    """``(i, j)`` with ``1 <= i < j <= length``, sorted."""
    numbering: tuple[int, ...] | None = None
    """A CT file's natural numbers, one for each position, where any differs from the
    position itself."""


def read(data: bytes, suffix: str) -> list[StructureEntry]:
    """Every entry of a ``.dbn``, ``.ct`` or ``.bpseq`` file, at least one."""
    readers = {".dbn": _read_dbn, ".ct": _read_ct, ".bpseq": _read_bpseq}
    reader = readers.get(suffix.lower())
    if reader is None:
        raise StructureError("A structure file ends in .dbn, .ct or .bpseq.")
    if len(data) > MAX_BYTES:
        raise StructureError(
            f"The file is larger than {MAX_BYTES // (1024 * 1024)} MiB, "
            "the most that is read as a structure."
        )
    data = data.removeprefix(codecs.BOM_UTF8)  # so that an error is counted from here
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as error:
        before = data[: error.start].replace(b"\r\n", b"\n").replace(b"\r", b"\n")
        line = before.count(b"\n") + 1
        raise StructureError(f"Line {line} of the file is not UTF-8 text.") from None
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    entries: list[StructureEntry] = []
    total = 0
    for entry in reader(text):
        total += entry.length
        if len(entries) == MAX_ENTRIES:
            raise StructureError(f"The file has more than {MAX_ENTRIES:,} entries.")
        if total > MAX_TOTAL_LENGTH:
            raise StructureError(
                f"The structures in the file have more than {MAX_TOTAL_LENGTH:,} "
                "positions together."
            )
        entries.append(entry)
    if not entries:
        raise StructureError("The file has no structure.")
    return entries


def from_dot_bracket(text: str, sequence: str | None = None) -> StructureEntry:
    """A dot-bracket string as it is, with no spaces, energy or line ends, and the sequence
    that it must be as long as."""
    if len(text) > MAX_LENGTH:
        raise StructureError(_too_long("The structure"))
    if sequence is not None and len(sequence) != len(text):
        raise StructureError(
            f"The structure has {len(text)} positions "
            f"and the sequence has {len(sequence)}."
        )
    return StructureEntry(
        "", sequence or "", len(text), _pairs(text, lambda position: "")
    )


def _too_long(subject: str) -> str:
    return f"{subject} has more than {MAX_LENGTH:,} positions."


def _sign(character: str) -> str:
    """A character of the file as a sentence can hold it."""
    if character.isprintable() and not character.isspace():
        return f'"{character}"'
    return f"the character U+{ord(character):04X}"


def _sentence(where: str, what: str) -> str:
    if where:
        return f"{where}: {what}"
    return what[0].upper() + what[1:]


def _pairs(text: str, where: Callable[[int], str]) -> tuple[tuple[int, int], ...]:
    """The pairs of a dot-bracket string; ``where`` names the place of a position."""

    def refusal(position: int, what: str) -> StructureError:
        sign = _sign(text[position - 1])
        return StructureError(
            _sentence(where(position), f"{sign} at position {position} {what}.")
        )

    stacks: dict[str, list[int]] = {opening: [] for opening in _OPENING}
    pairs: list[tuple[int, int]] = []
    for position, character in enumerate(text, 1):
        if character in _UNPAIRED:
            continue
        if character in stacks:
            stacks[character].append(position)
            continue
        if character == "&":
            raise StructureError(_sentence(where(position), _TWO_STRANDS))
        opening = _OPENER_OF.get(character)
        if opening is None:
            raise refusal(position, "is not a sign of dot-bracket notation")
        if not stacks[opening]:
            raise refusal(position, "closes a pair that was never opened")
        pairs.append((stacks[opening].pop(), position))
    for stack in stacks.values():
        if stack:
            raise refusal(stack[0], "is never closed")
    return tuple(sorted(pairs))


def _lines(text: str) -> Iterator[tuple[int, str]]:
    """The lines that are not blank, stripped, each with its number. One at a time, so that
    a file of very many short lines makes no list of them."""
    start, number = 0, 1
    while start < len(text):
        end = text.find("\n", start)
        if end < 0:
            end = len(text)
        line = text[start:end].strip()
        if line:
            yield number, line
        start, number = end + 1, number + 1


def _name_in_comment(line: str) -> str | None:
    comment = line.lstrip("#").lstrip()
    if comment[:5].lower() != "name:":
        return None
    return comment[5:].strip()[:_LONGEST_NAME]


def _without_energy(line: str) -> str | None:
    """A structure line without the energy at its end, or None where it has none."""
    if line[-1] != ")":
        return None
    start = line.rfind("(")
    if start < 1 or not line[start - 1].isspace():
        return None
    if not _ENERGY.fullmatch(line[start + 1 : -1].strip()):
        return None
    return line[:start].rstrip()


def _read_dbn(text: str) -> Iterator[StructureEntry]:
    name: str | None = None
    comment_name = ""
    body: list[tuple[int, str]] = []
    size = 0
    number_of_entry = 1
    first_line = 0

    def finish() -> StructureEntry:
        nonlocal name, comment_name, size, number_of_entry
        entry = _dbn_entry(
            number_of_entry,
            first_line,
            name if name is not None else comment_name,
            body,
        )
        name, comment_name, size = None, "", 0
        body.clear()
        number_of_entry += 1
        return entry

    for number, line in _lines(text):
        if line.startswith(">"):
            if body or name is not None:
                yield finish()
            name, first_line = line[1:].strip()[:_LONGEST_NAME], number
        elif line.startswith("#"):
            found = _name_in_comment(line)
            if found is not None:
                if body:
                    yield finish()
                comment_name = found
        else:
            shorter = _without_energy(line)
            if not body and name is None:
                first_line = number
            body.append((number, line if shorter is None else shorter))
            size += len(body[-1][1])
            # A sequence and a structure, each as long as the longest.
            if size > 2 * MAX_LENGTH:
                raise StructureError(
                    _too_long(f"Entry {number_of_entry}, line {number}: the entry")
                )
            if shorter is not None:
                yield finish()
    if body or name is not None:
        yield finish()


def _check_signs(entry: int, body: list[tuple[int, str]]) -> None:
    """Refuse the first character that neither a sequence nor a structure can have, before
    any brackets are matched: what follows it would say nothing true."""
    for number, line in body:
        for place, character in enumerate(line, 1):
            if character in _SIGNS:
                continue
            here = f"Entry {entry}, line {number}"
            if character.isspace():
                raise StructureError(
                    f"{here}: there is a space with more text after it, where a line "
                    "holds only a sequence, or a structure and its energy in round "
                    "brackets."
                )
            if character == "&":
                raise StructureError(f"{here}: {_TWO_STRANDS}")
            raise StructureError(
                f"{here}: {_sign(character)} at place {place} of the line is neither "
                "a sign of dot-bracket notation nor part of a sequence."
            )


def _sequence_lines(entry: int, first_line: int, body: list[tuple[int, str]]) -> int:
    """How many of the first lines are the sequence: those that hold half of the entry, if
    there is a letter in them. None where the entry is a structure alone."""
    leading = list(takewhile(lambda item: _SEQUENCE.fullmatch(item[1]), body))
    if not any(line.strip("-") for _, line in leading):
        return 0
    total = sum(len(line) for _, line in body)
    taken = 0
    for count, (_, line) in enumerate(leading, 1):
        taken += len(line)
        if 2 * taken == total:
            return count if any(text.strip("-") for _, text in body[:count]) else 0
    if len(leading) < len(body):
        raise StructureError(
            f"Entry {entry}, line {body[len(leading)][0]}: the sequence has {taken} "
            f"positions and the structure after it has {total - taken}."
        )
    raise StructureError(
        f"Entry {entry}, line {first_line}: the entry has a sequence and no structure."
    )


def _dbn_entry(
    entry: int, first_line: int, name: str, body: list[tuple[int, str]]
) -> StructureEntry:
    here = f"Entry {entry}, line {first_line}"
    if not body:
        raise StructureError(f"{here}: the entry has no structure.")
    _check_signs(entry, body)
    split = _sequence_lines(entry, first_line, body)
    if not split and len(body) > 1:
        raise StructureError(
            f"Entry {entry}, line {body[1][0]}: a second line of structure and no "
            "sequence, so it cannot be told whether this is one structure or two."
        )
    chunks = body[split:]
    structure = "".join(line for _, line in chunks)
    if len(structure) > MAX_LENGTH:
        raise StructureError(_too_long(f"{here}: the structure"))

    def where(position: int) -> str:
        end = 0
        for number, line in chunks:
            end += len(line)
            if position <= end:
                break
        return f"Entry {entry}, line {number}"

    return StructureEntry(
        name,
        "".join(line for _, line in body[:split]),
        len(structure),
        _pairs(structure, where),
    )


def _number(token: str, where: str, column: str) -> int:
    if not _NUMBER.fullmatch(token):
        raise StructureError(f"{where}: the {column} is not a number that can be read.")
    return int(token)


def _base(token: str, where: str) -> str:
    if len(token) != 1 or not _SEQUENCE.fullmatch(token):
        raise StructureError(f'{where}: the base is not a letter or "-".')
    return token


def _mutual_pairs(
    partners: list[int], lines: list[int], entry: str
) -> tuple[tuple[int, int], ...]:
    """The pairs of a partner column, in which 0 is unpaired."""
    pairs: list[tuple[int, int]] = []
    for position, partner in enumerate(partners, 1):
        if not partner:
            continue
        here = f"{entry}, line {lines[position - 1]}: position {position}"
        if not 0 < partner <= len(partners):
            raise StructureError(
                f"{here} is paired with position {partner}, "
                f"and there are only positions 1 to {len(partners)}."
            )
        if partner == position:
            raise StructureError(f"{here} is paired with itself.")
        back = partners[partner - 1]
        if back != position:
            state = f"is paired with position {back}" if back else "is unpaired"
            raise StructureError(
                f"{here} is paired with position {partner}, "
                f"but position {partner} {state}."
            )
        if position < partner:
            pairs.append((position, partner))
    return tuple(pairs)


class _Ct:
    """The rows of one structure of a CT file, as they come."""

    def __init__(self, entry: int, line: int, title: str) -> None:
        self.entry = f"Structure {entry}"
        here = f"{self.entry}, line {line}"
        fields = title.split(maxsplit=1)
        if not re.fullmatch(r"[0-9]+", fields[0]):
            raise StructureError(
                f"{here}: a title line begins with the number of bases."
            )
        digits = fields[0].lstrip("0")
        if len(digits) > 9 or int(digits or "0") > MAX_LENGTH:
            raise StructureError(_too_long(f"{here}: the structure"))
        if not digits:
            raise StructureError(f"{here}: the title says that there are no bases.")
        self.size = int(digits)
        self.columns = 0  # as the first row has them
        self.line = line
        rest = fields[1] if len(fields) > 1 else ""
        energy = _CT_ENERGY.match(rest)
        self.name = rest[energy.end() if energy else 0 :][:_LONGEST_NAME]
        self.bases: list[str] = []
        self.partners: list[int] = []
        self.natural: list[int] = []
        self.lines: list[int] = []

    def add(self, number: int, line: str) -> None:
        fields = line.split(maxsplit=8)
        try:
            self._add_row(number, fields)
        except StructureError:
            # The title of the next structure, come before all the rows of this one.
            if _is_title(fields):
                raise self._short() from None
            raise

    def _short(self) -> StructureError:
        return StructureError(
            f"{self.entry}, line {self.line}: the title says {self.size} bases "
            f"and {len(self.bases)} rows follow it."
        )

    def _add_row(self, number: int, fields: list[str]) -> None:
        here = f"{self.entry}, line {number}"
        count = "more than 8" if len(fields) > 8 else str(len(fields))
        if len(fields) not in (6, 8):
            raise StructureError(
                f"{here}: the row has {count} columns where a CT row has 6 or 8."
            )
        if self.columns and len(fields) != self.columns:
            raise StructureError(
                f"{here}: the row has {count} columns "
                f"where the rows before it have {self.columns}."
            )
        self.columns = len(fields)
        index = _number(fields[0], here, "index")
        expected = len(self.bases) + 1
        if index != expected:
            raise StructureError(
                f"{here}: the row has index {index} where {expected} comes next."
            )
        self.bases.append(_base(fields[1], here))
        self.partners.append(_number(fields[4], here, "partner"))
        self.natural.append(_number(fields[5], here, "natural number"))
        self.lines.append(number)

    def finish(self) -> StructureEntry:
        if len(self.bases) < self.size:
            raise self._short()
        differs = any(n != i for i, n in enumerate(self.natural, 1))
        return StructureEntry(
            self.name,
            "".join(self.bases),
            self.size,
            _mutual_pairs(self.partners, self.lines, self.entry),
            tuple(self.natural) if differs else None,
        )


def _is_title(fields: list[str]) -> bool:
    """Whether a line that is no row begins as a title does: with a number, and not going on
    with a base and a number as a row does, nor with a row's four numbers."""
    if not re.fullmatch(r"[0-9]+", fields[0]):
        return False
    if len(fields) >= 3 and len(fields[1]) == 1 and _NUMBER.fullmatch(fields[2]):
        return False
    return len(fields) not in (6, 8) or not all(
        _NUMBER.fullmatch(field) for field in fields[2:6]
    )


def _is_next_row(line: str, after: int) -> bool:
    fields = line.split(maxsplit=8)
    return (
        len(fields) in (6, 8)
        and fields[0] == str(after + 1)
        and all(_NUMBER.fullmatch(field) for field in fields[2:6])
    )


def _read_ct(text: str) -> Iterator[StructureEntry]:
    current: _Ct | None = None
    last_size = 0
    entry = 0
    for number, line in _lines(text):
        if line.startswith("#"):
            continue
        if current is None:
            if last_size and _is_next_row(line, last_size):
                raise StructureError(
                    f"Structure {entry}, line {number}: there are more rows than "
                    f"the {last_size} bases that the title says."
                )
            entry += 1
            current = _Ct(entry, number, line)
        else:
            current.add(number, line)
            if len(current.bases) == current.size:
                yield current.finish()
                last_size, current = current.size, None
    if current is not None:
        yield current.finish()


def _read_bpseq(text: str) -> Iterator[StructureEntry]:
    name = ""
    bases: list[str] = []
    partners: list[int] = []
    lines: list[int] = []
    for number, line in _lines(text):
        if line.startswith("#"):
            found = _name_in_comment(line)
            if found is not None and not bases and not name:
                name = found
            continue
        fields = line.split(maxsplit=3)
        if not bases and not (
            len(fields) == 3
            and _NUMBER.fullmatch(fields[0])
            and len(fields[1]) == 1
            and _NUMBER.fullmatch(fields[2])
        ):
            continue  # a header line
        here = f"Entry 1, line {number}"
        if len(fields) != 3:
            count = "more than 3" if len(fields) > 3 else str(len(fields))
            raise StructureError(
                f"{here}: the row has {count} columns where a BPSEQ row has 3."
            )
        index = _number(fields[0], here, "index")
        if index != len(bases) + 1:
            raise StructureError(
                f"{here}: the row has index {index} where {len(bases) + 1} comes next."
            )
        if len(bases) == MAX_LENGTH:
            raise StructureError(_too_long(f"{here}: the structure"))
        bases.append(_base(fields[1], here))
        partners.append(_number(fields[2], here, "partner"))
        lines.append(number)
    if bases:
        yield StructureEntry(
            name, "".join(bases), len(bases), _mutual_pairs(partners, lines, "Entry 1")
        )
