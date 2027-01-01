"""CSV and TSV files of results (``docs/design/workspace-protocol-details.md``,
"Tables"). :func:`index` reads a file once and keeps where each row stands, and none of
the rows' text; :meth:`Index.cells` reads one row from its bytes, and :func:`order` says
which rows come in which order.

A file that is not read is refused with a :class:`TableError`, whose sentences say what
to do about it.

The work here is done in a thread, and other requests are answered between its steps. A
single step over millions of rows or bytes holds Python's lock all that time, so sorting,
looking up and folding are done in parts.
"""

import codecs
import hashlib
import heapq
import math
import re
import sys
import zlib
from array import array
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Context, Decimal
from itertools import chain
from typing import Final, TypeVar

__all__ = [
    "LONGEST_CELL",
    "MAX_BYTES",
    "MAX_COLUMNS",
    "MAX_ROWS",
    "SUFFIXES",
    "Index",
    "TableError",
    "content_of",
    "index",
    "order",
    "place",
    "too_large",
]

MAX_BYTES: Final = 128 * 1024 * 1024
"""The largest file that is read as a table. It is held whole while it is read for the
first time, and again for each new order or search."""

MAX_ROWS: Final = 5_000_000
MAX_COLUMNS: Final = 5_000
TYPED_ROWS: Final = 10_000
"""So many rows say whether a column holds numbers."""
LONGEST_CELL: Final = 2_000
"""Characters of a cell, or of a column's name, in an answer."""
SUFFIXES: Final = (".csv", ".tsv")

_NOTHING: Final = frozenset({"", "NA", "NaN", "nan", "null", "None", "-", "."})
_NUMBER: Final = re.compile(
    r"[+-]?(?:(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|(?i:inf(?:inity)?))"
)
_DIGITS: Final = re.compile(r"[0-9]+")
_SNIFFED: Final = 1 << 16
"""So many bytes of the first line say what parts the cells of a ``.csv``."""
_PART: Final = 50_000
"""Rows that are sorted, or looked through, in one step."""
_PIECE: Final = 1 << 20
"""Characters of a cell that are folded to small letters in one step."""
_Key = TypeVar("_Key", float, str)
_BOM: Final = b"\xef\xbb\xbf"
# One line and its end, where quotes count for nothing: of a comment.
_LINE: Final = re.compile(rb"([^\r\n]*+)(?:\r\n|\r|\n|\Z)")
# A quoted field: what is inside, its closing quote, and what stands behind that.
_QUOTED: Final = re.compile(rb'"((?:[^"]++|"")*+)("?)(.*+)', re.DOTALL)


def _patterns(delimiter: bytes) -> tuple[re.Pattern[bytes], re.Pattern[bytes]]:
    """What finds the rows of a file, and what parts one row. A quote counts only at the
    start of a field (RFC 4180), and what is quoted may hold the ends of lines.

    A row is taken to one field past :data:`MAX_COLUMNS` and no further, which is
    enough to refuse it: one line of a file can hold a hundred million."""
    d = re.escape(delimiter)
    # what follows a closing quote belongs to the field too
    field = rb'(?:"(?:[^"]++|"")*+"?[^%s\r\n]*+|(?!")[^%s\r\n]*+)' % (d, d)
    row = rb"(%s(?:%s%s){0,%d}+)" % (field, d, field, MAX_COLUMNS)
    row += rb"(?:\r\n|\r|\n|\Z|(?=%s))" % d
    part = rb'("(?:[^"]++|"")*+"?[^%s]*+|(?!")[^%s]*+)(%s|\Z)' % (d, d, d)
    return re.compile(row), re.compile(part)


_PATTERNS: Final = {d: _patterns(d) for d in (b",", b";", b"\t")}


class TableError(ValueError):
    """A file that is not read; its message is a sentence for a person."""


def too_large(size: int) -> str:
    return (
        f"The file has {size:,} bytes, more than the {MAX_BYTES:,} "
        f"({MAX_BYTES >> 20} MiB) that are read as a table. Ask your agent for a "
        "smaller one: with only the rows or columns that you need, or in parts."
    )


def _too_wide() -> TableError:
    return TableError(
        f"The file has more than {MAX_COLUMNS:,} columns, the most that is read as a "
        "table. Ask your agent for a file with fewer columns, or with its rows and "
        "columns swapped."
    )


def content_of(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _split(row: bytes, delimiter: bytes) -> list[bytes]:
    """The fields of a row as they are written, quotes and all."""
    if b'"' not in row:
        return row.split(delimiter)
    found = _PATTERNS[delimiter][1].findall(row)
    if len(found) > 1 and not found[-2][1]:
        found.pop()  # the end is found a second time, as an empty field
    return [field for field, _ in found]


def _unquoted(field: bytes) -> bytes:
    match = _QUOTED.fullmatch(field)
    if match is None:
        return field
    inside, _, behind = match.groups()
    # looked for first: replacing takes long over a long cell, quotes in it or not
    if b'"' in inside:
        inside = inside.replace(b'""', b'"')
    return inside + behind


def _fields(row: bytes, delimiter: bytes) -> list[bytes]:
    """The cells of a row, without the quotes of the format."""
    if b'"' not in row:
        return row.split(delimiter)
    return [_unquoted(field) for field in _split(row, delimiter)]


def _number(text: str, comma: bool) -> float | None:
    """What a cell says as a number, or None. ``comma``: the file may write ``1,5``, as
    those do whose cells are parted by semicolons."""
    if comma:
        text = text.replace(",", ".", 1)
    return float(text) if _NUMBER.fullmatch(text) else None


def _natural(text: str) -> str:
    """A key that sorts as a person does: RNA-2 before RNA-10, capitals beside small
    letters."""
    return _DIGITS.sub(_shorter_first, text.casefold())


def _shorter_first(digits: re.Match[str]) -> str:
    # still begins as a digit among other characters, then the shorter number first
    bare = digits[0].lstrip("0")
    return "0" + chr(min(len(bare), sys.maxunicode)) + bare


@dataclass(frozen=True)
class Index:
    """Where the rows of one content of a file stand, and what its columns are."""

    content: str
    """The hash of the bytes that were read."""
    encoding: str
    delimiter: bytes
    names: list[str]
    """One for each column; empty where the file names none."""
    kinds: list[str]
    longest: list[int]
    """Of each column, the characters of its longest cell as an answer has it."""
    starts: "array[int]"
    """Of each data row, where it begins in the file."""
    ends: "array[int]"
    """And where it ends, the end of its line aside."""
    checks: "array[int]"
    """The CRC-32 of its bytes, which tells that the file still has them there."""
    notes: list[str]

    def text(self, cell: bytes) -> str:
        return cell.decode(self.encoding, "replace")

    def cells(self, row: bytes) -> list[str]:
        """Those of a row's bytes, filled up to the number of columns."""
        cells = [self.text(cell) for cell in _fields(row, self.delimiter)]
        cells += [""] * (len(self.names) - len(cells))
        return cells


def _encoding(data: bytes) -> tuple[str, list[str]]:
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        raise TableError(
            "The file is UTF-16 text, which is not read. Save it as UTF-8 (in Excel, "
            "“CSV UTF-8”) and open it again."
        )
    if b"\0" in data:
        raise TableError(
            "The file is not a text table: it holds zero bytes, as the files of other "
            "programs do. Save the table as UTF-8 CSV or TSV and open that."
        )
    if data.isascii():
        return "utf-8", []
    decoder = codecs.getincrementaldecoder("utf-8")()
    try:
        # in pieces, so that no second copy of the whole file is made
        for at in range(0, len(data), 1 << 20):
            decoder.decode(data[at : at + (1 << 20)])
        decoder.decode(b"", True)
    except UnicodeDecodeError:
        note = (
            "The file is not UTF-8, so it is read as Windows-1252: check that accented "
            "letters and signs such as µ are right."
        )
        return "cp1252", [note]
    return "utf-8", []


def _after_comments(data: bytes) -> tuple[int, bytes | None]:
    """Where the table begins, behind a byte order mark, empty lines and the comment
    lines, and the last of those lines."""
    at = len(_BOM) if data.startswith(_BOM) else 0
    comment = None
    while line := _LINE.match(data, at):
        if line[1].startswith(b"#"):
            comment = line[1]
        elif line[1]:
            break
        if line.end() == at:  # the end of the file
            break
        at = line.end()
    return at, comment


def _delimiter(line: bytes) -> bytes:
    """A ``.csv``'s: a semicolon or a tab where the first line has more of them than
    commas, quoted text aside."""
    bare = re.sub(rb'"[^"]*+"?', b"", line)
    return max((b",", b";", b"\t"), key=bare.count)


def index(data: bytes, suffix: str) -> Index:
    """Read the file ``data``, whose name ends in ``suffix``, one of :data:`SUFFIXES`."""
    encoding, notes = _encoding(data)
    at, comment = _after_comments(data)
    line = _LINE.match(data[at : at + _SNIFFED])
    delimiter = b"\t" if suffix == ".tsv" else _delimiter(line[1] if line else b"")
    comma = delimiter == b";"

    def texts(row: bytes) -> list[str]:
        return [c.decode(encoding, "replace") for c in _fields(row, delimiter)]

    found = (match.span(1) for match in _PATTERNS[delimiter][0].finditer(data, at))
    spans = ((start, end) for start, end in found if start != end)  # no empty lines
    first = next(spans, None)
    row = b"" if first is None else data[first[0] : first[1]]  # the last one read
    head = [] if first is None else texts(row)
    rows: Iterable[tuple[int, int]] = spans
    names, titled = head, True
    if first is not None:
        named = None
        # one of more cells than a table has cannot be the names, and stays a comment
        if comment is not None and comment.count(delimiter) < MAX_COLUMNS:
            named = texts(comment.lstrip(b"#").lstrip(b" "))
        if named is not None and len(named) == len(head) > 1:
            names, rows = named, chain([first], spans)
        elif all(_number(cell.strip(), comma) is not None for cell in head):
            # no names: the first row says how many columns there should be
            names, rows, titled = [""] * len(head), chain([first], spans), False
    if len(names) > MAX_COLUMNS:
        raise _too_wide()

    starts, ends, checks = array("I"), array("I"), array("I")
    numeric = [True] * len(names)
    longest = [0] * len(names)
    # where a character can take more than one byte, which cp1252's never does
    wide = encoding == "utf-8" and not data.isascii()
    longer: tuple[int, int] | None = None
    for start, end in rows:
        if len(starts) == MAX_ROWS:
            raise TableError(
                f"The file has more than {MAX_ROWS:,} rows, the most that is read as "
                "a table. Ask your agent to split it, or to keep only the rows that "
                "you need."
            )
        row = data[start:end]
        starts.append(start)
        ends.append(end)
        checks.append(zlib.crc32(row))
        cells = _fields(row, delimiter)
        count = len(cells)
        if count > len(numeric):
            if count > MAX_COLUMNS:
                raise _too_wide()
            longer = longer or (len(starts), count)
            numeric += [True] * (count - len(numeric))
            longest += [0] * (count - len(longest))
        # characters are counted, not bytes
        sizes = map(
            len,
            [c.decode() for c in cells] if wide and not row.isascii() else cells,
        )
        for column, size in enumerate(sizes):
            if size > longest[column]:  # noqa: PLR1730 - max() takes twice as long
                longest[column] = size
        if len(starts) <= TYPED_ROWS:
            for column, cell in enumerate(cells):
                if numeric[column]:
                    text = cell.decode(encoding, "replace").strip()
                    numeric[column] = (
                        text in _NOTHING or _number(text, comma) is not None
                    )
    if longer:
        row_number, count = longer
        what = "there are names" if titled else "the first row has"
        notes.append(
            f"Row {row_number:,} is the first with more cells than {what}, so the "
            "table has columns with no name."
        )
    # the bytes in hand, not cut out again: a last row can be most of the file
    if b'"' in row:
        match = _QUOTED.fullmatch(_split(row, delimiter)[-1])
        if match is not None and not match[2]:
            where = f"row {len(starts):,}" if starts else "the line of names"
            notes.append(
                f"A quote that opens in {where} is never closed, so the rest of the "
                "file is in that cell."
            )
    names += [""] * (len(numeric) - len(names))
    return Index(
        content=content_of(data),
        encoding=encoding,
        delimiter=delimiter,
        names=[name[:LONGEST_CELL] for name in names],
        kinds=["number" if n else "text" for n in numeric],
        longest=[min(n, LONGEST_CELL) for n in longest],
        starts=starts,
        ends=ends,
        checks=checks,
        notes=notes,
    )


def order(
    table: Index, data: bytes, sort: int | None, down: bool, find: str
) -> "array[int]":
    """The rows, from 0, that hold ``find``, by column ``sort`` or in the order of the
    file. ``data`` is the file that ``table`` is of."""
    delimiter = table.delimiter
    rows: Iterable[int] = range(len(table.starts))
    if find:
        rows = _found(table, data, find)
    if sort is None:
        return array("I", rows)
    numeric = table.kinds[sort] == "number"
    comma = delimiter == b";"
    # numbers, then text, then cells with nothing, in both directions
    numbered, worded, nothing = array("I"), array("I"), array("I")
    values: list[float] = []
    words: list[str] = []
    for n in rows:
        cells = _fields(data[table.starts[n] : table.ends[n]], delimiter)
        text = table.text(cells[sort]).strip() if sort < len(cells) else ""
        if text in _NOTHING:
            nothing.append(n)
        elif numeric and (value := _number(text, comma)) is not None:
            numbered.append(n)
            values.append(value)
        else:
            worded.append(n)
            # by as much as an answer shows of it, which also bounds the key
            words.append(_natural(text[:LONGEST_CELL]))
    found = array(
        "I",
        chain(
            (numbered[i] for i in _sorted(values, down)),
            (worded[i] for i in _sorted(words, down)),
        ),
    )
    found.extend(nothing)
    return found


def _sorted(keys: list[_Key], down: bool) -> Iterator[int]:
    """The places of ``keys`` in their order, equal ones kept as they are, reversed or
    not. Sorted in parts and merged: one ``sorted`` of millions takes seconds, and
    nothing else of the service runs meanwhile."""
    key = keys.__getitem__
    parts = [
        sorted(range(at, min(at + _PART, len(keys))), key=key, reverse=down)
        for at in range(0, len(keys), _PART)
    ]
    return heapq.merge(*parts, key=key, reverse=down)


def place(chosen: Sequence[int], row: int) -> int | None:
    """Where ``row``, from 0, stands among the ``chosen`` rows, if it does."""
    if isinstance(chosen, range):  # every row, in the order of the file
        return row if row in chosen else None
    for at in range(0, len(chosen), _PART):
        part = chosen[at : at + _PART]
        if row in part:
            return at + part.index(row)
    return None


def _found(table: Index, data: bytes, find: str) -> Iterator[int]:
    """The rows, from 0, that hold the text ``find``, or a number that it says
    rounded."""
    needle = find.casefold()
    rounded = _rounded(table, needle.strip())
    for n, (start, end) in enumerate(zip(table.starts, table.ends, strict=True)):
        row = data[start:end]
        if _holds(table, row, needle) or (rounded is not None and rounded(row)):
            yield n


def _rounded(table: Index, find: str) -> Callable[[bytes], bool] | None:
    """A person types a number as they see it, and they see it rounded. Where ``find``
    is a number with a point or an exponent and at least three significant digits, this
    tells whether a row has it in a column of numbers, rounded to as many digits."""
    comma = table.delimiter == b";"
    if comma:
        find = find.replace(",", ".", 1)
    value = _number(find, False)
    if value is None or not math.isfinite(value):
        return None
    mantissa, _, exponent = find.lstrip("+-").partition("e")
    digits = len(mantissa.replace(".", "").lstrip("0"))
    if digits < 3 or not ("." in mantissa or exponent):
        return None
    shown = Decimal(find)
    # a half goes away from zero, as in the window's toPrecision
    context = Context(prec=digits, rounding=ROUND_HALF_UP)
    step = float(Decimal(1).scaleb(shown.adjusted() - digits + 1))
    low, high = value - step, value + step  # few numbers are near enough to be rounded
    columns = [n for n, kind in enumerate(table.kinds) if kind == "number"]

    def matches(row: bytes) -> bool:
        cells = _fields(row, table.delimiter)
        for column in columns:
            if column >= len(cells):
                break
            cell = cells[column].replace(b",", b".", 1) if comma else cells[column]
            try:
                number = float(cell)
            except ValueError:
                continue
            if (
                low <= number <= high
                and context.create_decimal_from_float(number) == shown
                # float() reads more than a table's numbers are, such as 1_000
                and _NUMBER.fullmatch(cell.decode().strip())
            ):
                return True
        return False

    return matches


def _holds(table: Index, row: bytes, needle: str) -> bool:
    """Whether a cell of the row contains ``needle``, which is casefolded."""
    # without quotes the cells are what the delimiter parts
    if b'"' not in row and len(row) <= _PIECE:
        return (
            table.delimiter.decode() not in needle
            and needle in table.text(row).casefold()
        )
    return any(
        _contains(table.text(cell), needle) for cell in _fields(row, table.delimiter)
    )


def _contains(text: str, needle: str) -> bool:
    """Whether ``text`` contains the casefolded ``needle``, a long one taken in
    pieces."""
    # what is found spans no more characters of the text than the needle has
    return any(
        needle in text[at : at + _PIECE + len(needle)].casefold()
        for at in range(0, max(len(text), 1), _PIECE)
    )
