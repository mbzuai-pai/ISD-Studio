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
from itertools import chain, compress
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
    "places",
    "shown",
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
_MOTIF: Final = re.compile(r"[acgtun]{3,}")
"""A word of so many letters of a sequence takes T and U for the same in text."""
_NUMERAL: Final = re.compile(r"[0-9.e+-]+")
"""A word of what a number is made of, which a shortened number can show."""
_DECIMAL: Final = re.compile(rb"[-+]?([0-9]*)\.([0-9]+)(?:[eE][-+]?[0-9]+)?")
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

    @property
    def decimal(self) -> str:
        """What the file may write before a number's fraction: a comma where its cells
        are parted by semicolons, and then a point as well."""
        return "," if self.delimiter == b";" else "."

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
    comma = table.decimal == ","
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


def places(chosen: Sequence[int], rows: Sequence[int]) -> list[int | None]:
    """Where each of ``rows``, from 0, stands among the ``chosen`` rows, if it does:
    one pass over them, however many are asked for."""
    if isinstance(chosen, range):  # every row, in the order of the file
        return [row if row in chosen else None for row in rows]
    wanted = set(rows)
    stands: dict[int, int] = {}
    for at in range(0, len(chosen), _PART):
        part = chosen[at : at + _PART]
        if wanted.isdisjoint(part):  # most parts, where few rows are asked for
            continue
        for n in compress(range(len(part)), map(wanted.__contains__, part)):
            stands[part[n]] = at + n
        if len(stands) == len(wanted):
            break
    return [stands.get(row) for row in rows]


def _found(table: Index, data: bytes, find: str) -> Iterator[int]:
    """The rows, from 0, that ``find`` is found in (:func:`_matcher`)."""
    matches = _matcher(table, find)
    for n, (start, end) in enumerate(zip(table.starts, table.ends, strict=True)):
        if matches(data[start:end]):
            yield n


def _half_way(value: float, digits: int) -> bool:
    """Whether ``value`` lies half-way between two numbers of so many digits."""
    longer = b"%.*e" % (digits, value)  # one digit more
    five = longer.partition(b"e")[0].endswith(b"5")
    return five and Decimal(value) == Decimal(longer.decode())


def shown(cell: bytes) -> bytes:
    """What the window shows of a cell in a column of numbers, as its ``shortened``
    (``viewers/table/table.ts``) has it: a decimal of more than six digits is rounded
    as by JavaScript's ``toPrecision``, and all else stands as it is written."""
    match = _DECIMAL.fullmatch(cell)
    if match is None:
        return cell
    whole, part = match.groups()
    if len((whole + part).lstrip(b"0")) <= 6:
        return cell
    value = float(cell)
    if value == 0 or not math.isfinite(value) or len(whole) > 15:
        return cell
    small = abs(value) < 1e-4  # from here on down it is shown with an exponent
    # what stands before the point is never rounded
    digits = 6 if small else max(6, len(whole.lstrip(b"0")) + 1)
    # JavaScript takes a half away from zero, and Python to the even digit. Only a
    # number with few binary places can lie half-way.
    if (value * 2**24).is_integer() and _half_way(value, digits):
        context = Context(prec=digits, rounding=ROUND_HALF_UP)
        rounded = context.create_decimal_from_float(value)
        exponential = small or rounded.adjusted() >= digits
        return format(rounded, ".5e" if exponential else "f").encode()
    made = b"%.5e" % value if small else b"%#.*g" % (digits, value)
    mantissa, e, exponent = made.partition(b"e")
    mantissa = mantissa.removesuffix(b".")
    return b"%se%+d" % (mantissa, int(exponent)) if e else mantissa


@dataclass(frozen=True)
class _Value:
    """A word that is a number, against the numbers of cells: a cell's number that is
    rounded to as many digits as were typed is that number."""

    typed: Decimal
    digits: int
    low: float
    high: float
    """Only numbers between these are near enough to be rounded one by one."""

    def finds(self, cell: bytes) -> bool:
        try:
            number = float(cell)
        except ValueError:
            return False
        if not self.low <= number <= self.high:
            return False
        # float() reads more than a table's numbers are, such as 1_000
        text = cell.decode().strip()
        if not _NUMBER.fullmatch(text):
            return False
        # a half goes away from zero, as in the window
        context = Context(prec=self.digits, rounding=ROUND_HALF_UP)
        # a number of more digits than a computer holds is also the one it is written as
        rounded = context.create_decimal_from_float(number)
        return rounded == self.typed or Decimal(text) == self.typed


def _value(word: str, comma: bool) -> _Value | None:
    """``word`` as such a number: where it has a point or an exponent, or three
    digits. A zero has no digits to round to."""
    if comma:
        word = word.replace(",", ".", 1)
    value = _number(word, False)
    if value is None or not math.isfinite(value):
        return None
    mantissa, e, _ = word.lstrip("+-").partition("e")
    digits = len(mantissa.replace(".", "").lstrip("0"))
    if not ("." in mantissa or e or digits >= 3):
        return None
    # nor one too small to be a number here, such as 1e-999999999
    if not 0 < digits <= 100 or value == 0:  # 100 is the most the window rounds to
        return None
    typed = Decimal(word)
    half = float(Decimal(5).scaleb(typed.adjusted() - digits))
    reach = max(half * 1.001, abs(value) * 1e-15)
    return _Value(typed, digits, value - reach, value + reach)


def _before_rounding(text: str) -> list[str]:
    """For ``text`` of a number that was rounded: what stands at the same place in the
    number as it was, where it was rounded up. That has the last digit of ``text`` that
    is not 0 one less, and nines for the zeros behind it."""
    match = re.fullmatch(r"(.*?)([1-9])([^1-9]*)", text)
    if match is None:
        return [text.replace("0", "9")] if "0" in text else []
    before, last, behind = match.groups()
    behind = behind.replace("0", "9")
    less = [before + str(int(last) - 1) + behind]
    if last == "1" and before in ("", "-"):
        # A 1 that stands first can be new: 9.99999999 is shown as 10.0000.
        less.append(before + (behind if "9" in behind else "9" + behind))
    return less


def _starting(value: _Value, delimiter: bytes, comma: bool) -> str:
    """A pattern for a cell, with the delimiter before it, whose number can be ``value``
    written without an exponent: told by how its digits begin, and where its point then
    stands."""
    point = "[.,]" if comma else "[.]"
    # a cell can have spaces before its number; a tab that parts cells is none of them
    spaces = re.escape(" \t\r\n\f\v".replace(delimiter.decode(), ""))
    start = f"{re.escape(delimiter.decode())}[{spaces}]*+[-+]?+"
    digits = "".join(map(str, value.typed.as_tuple().digits))
    place = value.typed.adjusted()  # of the first of them: 10 to this power

    def written(digits: str, place: int) -> str:
        if place < 0:
            return point + "0" * (-place - 1) + digits
        before = place + 1
        if len(digits) <= before:
            return f"{digits}[0-9]{{{before - len(digits)}}}(?![0-9])"
        return digits[:before] + point + digits[before:]

    # Rounded to as many digits as were typed, a number has these digits first, or one
    # less in the last of them and then nines, which of a 1 with zeros stand one place
    # lower. One of fewer digits is the number itself.
    head = digits.rstrip("0")
    if len(head) > place + 1:  # it has digits behind its point
        itself = written(head, place) + "0*+(?![1-9])"
    else:
        itself = written(head.ljust(place + 1, "0"), place) + f"(?!{point}0*+[1-9])"
    ways = [itself, written(digits, place)]
    for less in _before_rounding(digits):
        if not less.startswith("0"):
            ways.append(written(less, place - 1 if head == "1" else place))
    return f"{start}0*+(?:{'|'.join(ways)})"


def _where(
    word: str, value: _Value | None, delimiter: bytes
) -> tuple[re.Pattern[bytes], re.Pattern[bytes]]:
    """Where, in a row with a delimiter before it, a cell may be shown with ``word`` or
    have its value: a pattern for a row without an "e", and one for a row with. Most
    cells match neither, and so are not rounded to be looked at."""
    cell = re.escape(delimiter.decode())
    comma = delimiter == b";"
    mantissa, e, exponent = word.partition("e")
    # Shortened without an exponent, a number differs from its text only where it was
    # rounded up: then a half or more of the last digit followed, or, in a number of
    # more digits than a computer holds, what it takes for one.
    ways = [re.escape(word)]
    if not e:
        follows = "[.]?+(?:[5-9]|4(?:[.]?9){6})"
        ways += [re.escape(piece) + follows for piece in _before_rounding(mantissa)]
    # It is shown with a 0 before its point, and without the zeros behind its sign.
    ways.append(cell + "[-+]?+[.]")
    if word.startswith("-"):
        ways.append(cell + "-0")
    # With nine digits or more before its point, it is rounded where what a computer
    # holds of it is no longer what is written.
    ways.append(cell + "[-+]?+0*+[1-9][0-9]{8}[0-9]*+[.]")
    if value is not None:
        ways.append(_starting(value, delimiter, comma))

    # A number written with one digit before its point is shown with the same exponent,
    # unless it was rounded up to the next one, or without any, from -4 to 5. Others are
    # looked at in any case, as are those too small for a computer to hold them well.
    point = "[.,]" if comma else "[.]"
    spaces = re.escape(" \t\r\n\f\v".replace(delimiter.decode(), ""))
    one = f"[1-9](?:{point}[0-9]*+)?+e"
    figures = "[0-9.,]" if comma else "[0-9.]"  # never the delimiter: it ends a cell
    scaled = [
        f"{cell}[{spaces}]*+[-+]?+(?!{one}){figures}*+e",
        f"9{point}?+99999",
        "e-3[0-9]{2}",
    ]

    # Shown without an exponent, such a number has its point elsewhere and its digits
    # as written, or rounded up: after zeros, where the word has no others.
    if not e:
        unscaled = "(?:-0*+[0-4]|[+]?+0*+[0-5])(?![0-9])"
        digits = re.sub("[^0-9]", "", mantissa).lstrip("0")
        if digits:
            ahead = f"(?=[0-9.]*+e{unscaled})"
            for piece in [digits, *_before_rounding(digits)]:
                scaled.append("[.]?+".join(piece) + ahead)
        else:
            scaled.append("e" + unscaled)

    def power(sign: str, digits: str) -> str:
        return ("e-0*+" if sign == "-" else "e[+]?+0*+") + digits

    if value is not None:
        place = value.typed.adjusted()
        below = [place - 1] if abs(value.typed) == Decimal(1).scaleb(place) else []
        for at in [place, *below]:
            scaled.append(power("-" if at < 0 else "+", str(abs(at))) + "(?![0-9])")
    # A number that is shown with an exponent has one digit before its point, not a 0.
    before, dot, _ = mantissa.lstrip("+-").partition(".")
    if e or not dot or (len(before) < 2 and before != "0"):
        ways.append("[.]0000")  # written without one, and shown with one
        if e:
            sign = exponent[:1] if exponent[:1] in ("+", "-") else ""
            digits = exponent[len(sign) :]
            if sign and digits:
                scaled.append(power(sign, re.escape(digits)))
            elif not digits:
                scaled.append("e")
        elif word == "+":  # "e12" is shown as "e+12", and "e-12" has none
            scaled.append("e[+0-9]")
        elif re.fullmatch("[+-]?[0-9]{1,3}", word):  # the 7 of "e-7", say
            digits = word.lstrip("+-")
            if word == digits:
                scaled.append("e[+-]?+[0-9]*?" + digits)
            else:
                scaled.append(power(word[0], digits))
    return (
        re.compile("|".join(ways).encode()),
        re.compile("|".join(ways + scaled).encode()),
    )


def _matcher(table: Index, find: str) -> Callable[[bytes], bool]:
    """Whether a row has ``find`` in a cell, capitals or not. A column of numbers is
    searched by what the window shows of it (:func:`shown`), by how the file writes it
    from its beginning, and by the value where ``find`` is a number: never by digits in
    its middle that are not shown. In a column of text a motif takes T and U for the
    same."""
    word = find.casefold()
    motif = _MOTIF.fullmatch(word) is not None
    in_text = word.replace("t", "u") if motif else word
    delimiter = table.delimiter
    comma = table.decimal == ","
    value = _value(word.strip(), comma)
    where = None  # stays so where no shortened number is shown with the word
    if value is not None or _NUMERAL.fullmatch(word):
        where = _where(word, value, delimiter)
    parted = delimiter.decode() in word
    numbers = [kind == "number" for kind in table.kinds]
    every = range(len(numbers))
    sought = word.encode()

    def found(column: int, cell: bytes) -> bool:
        # a cell too long to be anybody's number is searched as it is written
        if not numbers[column] or len(cell) > LONGEST_CELL:
            return _contains(table.text(cell), in_text, motif)
        if value is not None and value.finds(
            cell.replace(b",", b".", 1) if comma else cell
        ):
            return True
        if where is None:
            return word in table.text(cell).casefold()
        # what stands in the file counts from its beginning, its sign or not
        low = cell.lower()
        if low.startswith(sought) or (low[:1] in b"+-" and low.startswith(sought, 1)):
            return True
        return word in table.text(shown(cell)).casefold()

    def matches(row: bytes) -> bool:
        # with quotes, or very long, the row says nothing until it is parted
        quoted = b'"' in row
        if len(row) > _PIECE or (quoted and where is None):
            return any(map(found, every, _fields(row, delimiter)))
        if where is None:
            if parted or in_text not in _folded(table.text(row), motif):
                return False
            if not motif:
                return True  # it stands as it is written, in every kind of column
            return any(map(found, every, row.split(delimiter)))
        cells = None
        if quoted:
            cells = _fields(row, delimiter)
            row = delimiter.join(cells)
            if row.count(delimiter) >= len(cells):  # a cell has the delimiter in it
                row = delimiter.join(c.replace(delimiter, b" ") for c in cells)
        # only the cells that can have the word are looked at
        low = delimiter + row.lower()
        pattern = where[b"e" in low]
        column, counted, at = -1, 0, 0
        while match := pattern.search(low, at):
            column += low.count(delimiter, counted, match.start() + 1)
            counted = match.start() + 1
            cells = cells or row.split(delimiter)
            if found(column, cells[column]):
                return True
            at = low.find(delimiter, counted)  # each cell once
            if at < 0:
                break
        return False

    return matches


def _folded(text: str, motif: bool) -> str:
    """``text`` as it is searched: in small letters, and for a motif with U for T."""
    text = text.casefold()
    return text.replace("t", "u") if motif else text


def _contains(text: str, word: str, motif: bool) -> bool:
    """Whether ``text``, as it is searched, contains ``word``. A long one is taken in
    pieces."""
    if len(text) <= _PIECE:
        return word in _folded(text, motif)
    # what is found spans no more characters of the text than the word has
    return any(
        word in _folded(text[at : at + _PIECE + len(word)], motif)
        for at in range(0, len(text), _PIECE)
    )
