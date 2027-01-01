"""Any text file of a project: a script, the log of a run, a Markdown report
(``docs/design/workspace-protocol-details.md``, "Text").

A file is taken in pieces of whole lines, of :data:`_PIECE` bytes at most; a longer line
is a piece by itself. :func:`index` reads a file once and keeps, of each piece, where it
begins, the number of its first line and its checksum: some thousands of numbers for the
largest file, however many lines it has. :func:`page` and :func:`search` read pieces
again, and :func:`shown_lines` says what a piece shows.

A search keeps how many lines of each piece have the word and how often they have it, and
of the numbers of the lines no more than a few answers name: :func:`around` and
:func:`page_found` find others by the counts, and read only pieces that have some.

A file that is not read is refused with a :class:`TextError`, whose sentence says what to
do about it. As for a table, the work is done in a thread, and nothing here holds Python's
lock over the whole of a large file for long.
"""

import codecs
import re
from array import array
from bisect import bisect_left, bisect_right
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from itertools import pairwise
from typing import Final, TypeAlias

from isd_studio.workspace import remembered
from isd_studio.workspace.tablefiles import check_of, content_of, encoding_of, folded

__all__ = [
    "LONGEST_LINE",
    "MAX_BYTES",
    "Found",
    "Index",
    "Named",
    "TextError",
    "along",
    "around",
    "check_end",
    "index",
    "page",
    "page_found",
    "read_as",
    "search",
    "shown_lines",
    "too_large",
]

MAX_BYTES: Final = 128 * 1024 * 1024
LONGEST_LINE: Final = 2_000
"""Letters of a line in an answer."""
MOST_TEXT: Final = 8 * 1024 * 1024
"""Bytes of text that end a page before its ``limit``, and one line by itself."""
MOST_FOUND: Final = 10_000
"""Lines that an answer names of those that have a word; around a line, where more do."""
_PIECE: Final = 1 << 16
_PART: Final = 1 << 16
"""Bytes of a long line that are dealt with in one step, where one step over all of it
would hold Python's lock for long."""
_BOM: Final = b"\xef\xbb\xbf"
# What a program writes to a terminal beside its text: colours and the like (ESC [), a
# title or a link (ESC ]), and the short ones, such as ``ESC ( B``. None goes over the end
# of a line, each has a longest length, and no part of the pattern gives back what it has
# taken but for one byte: a run of ESC, each of which is nothing by itself, goes at once
# and leaves its last for what follows.
_SEQUENCE: Final = re.compile(
    rb"\x1b(?:\[[0-?]{0,256}+[ -/]{0,16}+[@-~]?"
    rb"|\][^\x07\x1b\r\n]{0,4096}+(?:\x07|\x1b\\)"
    rb"|\x1b*(?=\x1b)"
    rb"|[ -/]{0,4}+[0-~]?)"
)
_LONGEST_SEQUENCE: Final = 4_100
"""No sequence is longer; only a run of ESC is a longer match of :data:`_SEQUENCE`, and
a part can end anywhere in it."""
_TO_THE_START: Final = (b"\x1b[G", b"\x1b[0G", b"\x1b[1G")
"""The sequences that go to the beginning of the line, which a spinner writes as others
write a CR."""
_VISIBLE: Final = re.compile(rb"[^ \t\r]")
_UNMARKED: Final = "\u0130"
"""İ is two letters when it is small, so the window can mark no place in a line that has
it (``hitsIn``). Such a line with the word counts as one place."""
_Data: TypeAlias = "bytes | bytearray"


class TextError(ValueError):
    """A file that is not read; its message is a sentence for a person."""


def too_large(size: int) -> str:
    return (
        f"The file has {size:,} bytes, more than the {MAX_BYTES:,} "
        f"({MAX_BYTES >> 20} MiB) that are read as text. Ask your agent for a smaller "
        "one: only its end, say, or the file in parts."
    )


# What is shown of a file -------------------------------------------------------------


def shown_lines(piece: _Data, end: bytes) -> tuple[list[_Data], bool, bool]:
    """The lines of ``piece``, whole lines that ``end`` ends, as they are shown; whether
    terminal sequences were left out of them; and whether states were, that a CR had
    the line written over."""
    # all at once: line by line, as lines with CRs, they would take far longer. A piece
    # of more than _PIECE is one line, which only its end is taken from: a pass over
    # millions of CRs would hold Python's lock for long.
    if len(piece) <= _PIECE:
        piece = piece.replace(b"\r\n", b"\n")
    elif piece.endswith(b"\r\n"):
        piece = piece[:-2] + b"\n"
    ended = piece.endswith(end)  # asked before: a last line can be a sequence alone
    sequences = b"\x1b" in piece
    if sequences:
        # where a CR ends a line, none of these is made one
        piece = _plain(piece, as_cr=end == b"\n")
    written_over = False
    # a line that is still being written has no end, and is not copied
    lines: list[_Data] = [*piece.split(end)] if end in piece else [piece]
    if ended:
        del lines[-1]  # behind the last end, no line begins
    if end == b"\n" and b"\r" in piece:
        for at, line in enumerate(lines):
            if b"\r" in line:
                lines[at], dropped = _last_state(line)
                written_over = written_over or dropped
    return lines, sequences, written_over


def _plain(data: _Data, as_cr: bool) -> _Data:
    """``data`` without its terminal sequences, those of :data:`_TO_THE_START` made CRs
    with ``as_cr``. A long line is taken in parts: over millions of sequences one pass
    would hold every other request up for seconds."""
    parts: list[bytes] = []
    at = 0
    while at < len(data):
        end = at + _PART
        if end < len(data):  # a sequence that the end would cut goes with this part
            near = max(at, end - _LONGEST_SEQUENCE)
            for found in _SEQUENCE.finditer(data, near, end + _LONGEST_SEQUENCE):
                if found.start() >= end:
                    break
                end = max(end, found.end())
        part = data[at:end]
        if as_cr:
            for sequence in _TO_THE_START:
                part = part.replace(sequence, b"\r")
        parts.append(_SEQUENCE.sub(b"", part))
        at = end
    if len(parts) == 1:
        return parts[0]
    return remembered.roomy(parts, sum(map(len, parts)))


def _copy(data: _Data, at: int, stop: int) -> _Data:
    """``data[at:stop]``: of more than a piece, in a block that the next read of a file
    that grows can have (:func:`remembered.roomy`)."""
    if at == 0 and stop == len(data):
        return data
    if stop - at <= _PIECE:
        return data[at:stop]
    return remembered.roomy([memoryview(data)[at:stop]], stop - at)


def _last_state(line: _Data) -> tuple[_Data, bool]:
    """What a terminal is left showing of a line with CRs, as a progress bar writes one:
    its last state that is not empty, blanks alone counting as empty. And whether
    anything was written before it."""
    # in steps, for a line can be a hundred million blanks
    seen = len(line)  # what comes behind it is blanks and CRs
    while seen:
        at = max(seen - _PART, 0)
        seen = at + len(line[at:seen].rstrip(b" \t\r"))
        if seen > at:
            break
    start = line.rfind(b"\r", 0, seen) + 1
    end = line.find(b"\r", seen)
    state = _copy(line, start, len(line) if end < 0 else end)
    return state, any(
        _VISIBLE.search(line, at, min(at + _PART, start))
        for at in range(0, start, _PART)
    )


# Where the lines stand ---------------------------------------------------------------


@dataclass(frozen=True)
class Index:
    """Where the pieces of one content of a file stand, and what is said of it."""

    content: str
    """The hash of the bytes that were read."""
    encoding: str
    notes: list[str]
    end: bytes
    """What ends a line: LF, or CR in a file that has no LF."""
    lines: int
    longest: int
    """Letters of the longest line as it is shown, :data:`LONGEST_LINE` at most."""
    starts: "array[int]"
    """Where each piece begins in the file, and the file's size behind the last."""
    firsts: "array[int]"
    """The number of the first line of each piece, and ``lines`` behind the last."""
    checks: "array[int]"
    size: int
    """The bytes of the text of all lines in UTF-8, as they are shown, without the ends
    of the lines."""


def index(data: _Data) -> Index:
    """Read the file ``data``."""
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        raise TextError(
            "The file is UTF-16 text, which is not read. Save it as UTF-8 and open it "
            "again."
        )
    if b"\0" in data:
        raise TextError("This file is not text.")
    at = len(_BOM) if data.startswith(_BOM) else 0
    encoding, notes = encoding_of(data)
    halves = encoding != "utf-8" and _cut_utf_8(data, at)
    if halves:
        encoding, notes = "utf-8", []
    # the lines are the text then: nothing of them is shown as other bytes
    as_written = encoding == "utf-8" and not halves
    end = b"\n" if b"\n" in data else b"\r"
    starts, firsts, checks = array("I"), array("I"), array("I")
    lines = longest = size = 0
    sequences = written_over = False
    while at < len(data):
        stop = _end_of_piece(data, at, end)
        piece = _copy(data, at, stop)
        shown, coloured, dropped = shown_lines(piece, end)
        starts.append(at)
        firsts.append(lines)
        checks.append(check_of(piece))
        lines += len(shown)
        longest = _longest(longest, shown, encoding)
        size += sum(map(len, shown)) if as_written else _text_bytes(shown, encoding)
        sequences = sequences or coloured
        written_over = written_over or dropped
        at = stop
    starts.append(len(data))
    firsts.append(lines)
    if sequences:
        notes = [*notes, "Colour codes and other terminal sequences are left out."]
    if written_over:
        notes = [
            *notes,
            "Where a line was written over (CR), only its last state is shown.",
        ]
    return Index(
        content_of(data),
        encoding,
        notes,
        end,
        lines,
        longest,
        starts,
        firsts,
        checks,
        size,
    )


def _text_bytes(lines: list[_Data], encoding: str) -> int:
    """The bytes of ``lines`` of a piece as text in UTF-8, where they are not that
    already: of Windows-1252, and of half a letter, which is shown as another sign."""
    # more than one line are no more than a piece together, and one can be the file
    text = lines[0] if len(lines) == 1 else b"".join(lines)
    decoder = codecs.getincrementaldecoder(encoding)("replace")
    return sum(
        len(decoder.decode(text[at : at + _PART], at + _PART >= len(text)).encode())
        for at in range(0, len(text), _PART)
    )


def _cut_utf_8(data: _Data, at: int) -> bool:
    """Whether ``data`` is UTF-8 from ``at`` on but for a letter cut in two at its
    beginning or its end, as in a log that was cut by its bytes, or whose writer was
    stopped. A whole letter that is not ASCII has to say that it is UTF-8:
    ``caf\\xe9`` is Windows-1252."""
    first = at
    for byte in data[at : at + 3]:  # what can be left of a letter: its later bytes
        if byte & 0xC0 != 0x80:
            break
        first += 1
    decoder = codecs.getincrementaldecoder("utf-8")()  # which waits for a last one
    told = False
    try:
        for begin in range(first, len(data), _PART):
            told = not decoder.decode(data[begin : begin + _PART]).isascii() or told
    except UnicodeDecodeError:
        return False
    return told


def _end_of_piece(data: _Data, at: int, end: bytes) -> int:
    """Behind the last end of a line within :data:`_PIECE` from ``at``; where the line
    at ``at`` is longer than that, behind its own."""
    if len(data) - at <= _PIECE:
        return len(data)
    stop = data.rfind(end, at, at + _PIECE) + 1
    return stop or data.find(end, at + _PIECE) + 1 or len(data)


def _longest(longest: int, lines: list[_Data], encoding: str) -> int:
    """``longest``, or the letters of the longest of ``lines`` where that is more."""
    if longest == LONGEST_LINE:
        return longest
    widest = max(map(len, lines), default=0)  # bytes, which are no fewer than letters
    if widest > longest and encoding == "utf-8":
        widest = max(
            len(line[: 4 * LONGEST_LINE].decode(encoding, "replace"))
            for line in lines
            if len(line) > longest
        )
    return min(max(longest, widest), LONGEST_LINE)


# Reading it again --------------------------------------------------------------------

Read = Callable[[int, int], _Data]
"""So many bytes of the file from a place in it."""


def _pieces(index: Index, read: Read, number: int) -> Iterator[tuple[int, list[_Data]]]:
    """The pieces from the one that holds line ``number`` on: of each, the number of its
    first line and the lines it shows."""
    if number >= index.lines:
        return
    first = bisect_right(index.firsts, number) - 1
    for piece in range(first, len(index.checks)):
        data = _checked(index, read, piece)
        yield index.firsts[piece], shown_lines(data, index.end)[0]


def _checked(index: Index, read: Read, piece: int) -> _Data:
    """The bytes of a piece, unless the file has others there by now."""
    data = read(index.starts[piece], index.starts[piece + 1] - index.starts[piece])
    # times can be too coarse to tell of a change: the bytes themselves do
    if check_of(data) != index.checks[piece]:
        raise remembered.Changed
    return data


def read_as(index: Index) -> str:
    """How the bytes of the file were taken for lines: their letters, and what ends one.
    A file that has grown can have to be taken in another way, all of it. One without an
    end of a line has nothing yet that a CR has parted."""
    end = "cr" if index.end == b"\r" and index.lines > 1 else "lf"
    return f"{index.encoding} {end}"


def check_end(index: Index, read: Read) -> None:
    """:class:`~isd_studio.workspace.remembered.Changed` where the file no longer has the
    last piece of what ``index`` is of."""
    if index.checks:
        _checked(index, read, len(index.checks) - 1)


def page(
    index: Index, read: Read, first: int, limit: int, whole: bool
) -> list[dict[str, object]]:
    """The lines from ``first`` on, ``limit`` of them or as many as a page holds."""
    lines = (
        (None, line)
        for number, shown in _pieces(index, read, first)
        for line in shown[max(first - number, 0) :]
    )
    return _answered(lines, index.encoding, limit, whole)


def page_found(
    index: Index,
    read: Read,
    found: "Found",
    word: str,
    first: int,
    limit: int,
    whole: bool,
) -> list[dict[str, object]]:
    """As :func:`page`, of the lines that have ``word`` alone, from the ``first`` of them
    on, each with its number in the file, ``at``."""
    lines = _with_word(index, read, found, word, first)
    return _answered(lines, index.encoding, limit, whole)


def _answered(
    lines: Iterable[tuple[int | None, _Data]], encoding: str, limit: int, whole: bool
) -> list[dict[str, object]]:
    """As many of ``lines`` as a page holds, each behind its number where it has one to
    say."""
    answered: list[dict[str, object]] = []
    left = MOST_TEXT
    for number, line in lines:
        text, cut = _cut(line, encoding, whole)
        left -= len(text.encode())
        if answered and left < 0:  # never none, however long it is
            break
        one: dict[str, object] = {"text": text}
        if cut:
            one["cut"] = True
        if number is not None:
            one["at"] = number
        answered.append(one)
        if len(answered) == limit:
            break  # before another piece is read for nothing
    return answered


def _cut(line: _Data, encoding: str, whole: bool) -> tuple[str, bool]:
    """The text of a line in an answer, and whether it is longer than that."""
    if not whole:
        # four bytes are the most that one letter takes
        text = line[: 4 * LONGEST_LINE + 4].decode(encoding, "replace")
        return text[:LONGEST_LINE], len(text) > LONGEST_LINE
    encoded = line[: MOST_TEXT + 1].decode(encoding, "replace").encode()
    # cut by bytes, without half a letter at the end
    text = encoded[:MOST_TEXT].decode(errors="ignore")
    return text, len(encoded) > MOST_TEXT


# What has a word -------------------------------------------------------------------


@dataclass(frozen=True)
class Named:
    """The lines that an answer names of those that have a word."""

    lines: "array[int]"
    """Their numbers in the file."""
    times: "array[int] | None"
    """How often each of them has it; None where each has it once."""
    earlier: int
    """How often the lines before the first of them have it."""


@dataclass
class Found:
    """What is kept of a search: some tens of thousands of numbers at most, however many
    lines have the word."""

    before: "array[int]"
    """Of each piece, how many lines before it have the word, and all behind the last."""
    times: "array[int]"
    """The same of how often the lines have it."""
    every: Named | None
    """All the lines that have it, where an answer can name them all."""
    named: dict[int, Named] = field(default_factory=dict)
    """Where it cannot, what the last few answers named, by how many lines with the word
    stand before: the one asked longest ago first."""

    @property
    def total(self) -> int:
        return self.before[-1]


def search(index: Index, read: Read, word: str) -> Found:
    """The lines that have ``word``, which is :func:`folded`."""
    before, times = array("I", [0]), array("I", [0])
    numbers, each = array("I"), array("I")
    for number, lines in _pieces(index, read, 0):
        # the first that an answer can name, which the pass has anyway
        room = MOST_FOUND - len(numbers)
        having, counts, together = _counted(lines, index.encoding, word, room)
        before.append(before[-1] + len(having))
        times.append(times[-1] + together)
        numbers.extend(number + at for at in having[:room])
        each.extend(counts)
    first = _named_of(numbers, each, 0)
    if before[-1] <= MOST_FOUND:
        return Found(before, times, first)
    return Found(before, times, None, {0: first})


def _named_of(numbers: "array[int]", each: "array[int]", earlier: int) -> Named:
    # none of them has it less than once
    return Named(numbers, each if sum(each) > len(each) else None, earlier)


def around(
    index: Index, read: Read, found: Found, word: str, near: int
) -> tuple[Named, int]:
    """The lines with ``word`` that an answer names, and how many lines with it stand
    before the first of them. Where not all can be named: as many before line ``near`` as
    from it on, and more on one side where the other has fewer."""
    if found.every is not None:
        return found.every, 0
    first = _before(index, read, found, word, near) - MOST_FOUND // 2
    first = max(min(first, found.total - MOST_FOUND), 0)
    named = found.named.pop(first, None)
    if named is None:
        named = _window(index, read, found, word, first)
    found.named[first] = named  # the last asked now
    if len(found.named) > remembered.KEPT:
        del found.named[next(iter(found.named))]
    return named, first


def _window(index: Index, read: Read, found: Found, word: str, first: int) -> Named:
    """The lines with ``word`` from the ``first`` of them on, as many as can be named."""
    numbers, each = array("I"), array("I")
    earlier = 0
    for piece, lines, skipped in _pieces_with(index, read, found, first):
        room = MOST_FOUND - len(numbers)
        having, counts, _ = _counted(lines, index.encoding, word, skipped + room)
        if not numbers:  # the first piece
            earlier = found.times[piece] + sum(counts[:skipped])
        numbers.extend(index.firsts[piece] + at for at in having[skipped:][:room])
        each.extend(counts[skipped:])
        if len(numbers) == MOST_FOUND:
            break
    return _named_of(numbers, each, earlier)


def _before(index: Index, read: Read, found: Found, word: str, near: int) -> int:
    """How many lines before line ``near`` have ``word``."""
    if near >= index.lines:
        return found.total
    piece = bisect_right(index.firsts, near) - 1
    before = found.before[piece]
    at = near - index.firsts[piece]
    if at and before < found.before[piece + 1]:  # some of this piece do: which?
        lines = shown_lines(_checked(index, read, piece), index.end)[0]
        before += bisect_left(_having(lines, index.encoding, word), at)
    return before


def _pieces_with(
    index: Index, read: Read, found: Found, first: int
) -> Iterator[tuple[int, list[_Data], int]]:
    """The pieces that have lines with the word, from the one that holds the ``first``
    such line on: of each its number, its lines, and how many lines with the word stand
    in it before the ``first``."""
    if first >= found.total:
        return
    # the piece that holds it is the last with no more than `first` before it
    for piece in range(bisect_right(found.before, first) - 1, len(index.checks)):
        if found.before[piece] == found.before[piece + 1]:
            continue
        lines = shown_lines(_checked(index, read, piece), index.end)[0]
        yield piece, lines, max(first - found.before[piece], 0)


def _with_word(
    index: Index, read: Read, found: Found, word: str, first: int
) -> Iterator[tuple[int, _Data]]:
    """The lines that have ``word``, from the ``first`` of them on, each behind its
    number in the file. No piece is read that has none."""
    for piece, lines, skipped in _pieces_with(index, read, found, first):
        for at in _having(lines, index.encoding, word)[skipped:]:
            yield index.firsts[piece] + at, lines[at]


def along(index: Index, found: Found) -> list[tuple[int, int]] | None:
    """Where in the file lines have the word, as far as the pieces tell: stretches of
    line numbers ``[from, to)``, those that touch joined. None where an answer names
    every such line."""
    if found.every is not None:
        return None
    stretches: list[tuple[int, int]] = []
    for piece, (first, behind) in enumerate(pairwise(index.firsts)):
        if found.before[piece] == found.before[piece + 1]:
            continue
        if stretches and stretches[-1][1] == first:
            stretches[-1] = stretches[-1][0], behind
        else:
            stretches.append((first, behind))
    return stretches


def _having(lines: list[_Data], encoding: str, word: str) -> list[int]:
    """Which of the lines of a piece have ``word``, by their places from 0."""
    if len(lines) == 1:  # which can be the whole file
        return [0] if _has(lines[0], encoding, word) else []
    # all at once first: most pieces have no line with it
    text = folded(b"\n".join(lines).decode(encoding, "replace"))
    if word not in text:
        return []
    return [at for at, line in enumerate(text.split("\n")) if word in line]


def _counted(
    lines: list[_Data], encoding: str, word: str, each: int
) -> tuple[list[int], list[int], int]:
    """As :func:`_having`, with how often each of the first ``each`` of those lines has
    the word, and how often the lines have it together. A place is one as the window marks
    it: from the left, none over the one before."""
    if len(lines) == 1:  # which can be the whole file
        times = _times(lines[0], encoding, word)
        return ([0], [times][:each], times) if times else ([], [], 0)
    shown = b"\n".join(lines).decode(encoding, "replace")
    text = folded(shown)
    if word not in text:
        return [], [], 0
    apart = text.split("\n")
    having = [at for at, line in enumerate(apart) if word in line]
    if _UNMARKED in shown:
        marked = shown.split("\n")
        counts = [
            1 if _UNMARKED in marked[at] else apart[at].count(word) for at in having
        ]
        return having, counts[:each], sum(counts)
    # counted over all at once, which is far less work than line by line; a word with an
    # end of a line in it is in no line
    together = text.count(word) if having else 0
    if together == len(having):
        return having, [1] * min(each, together), together
    return having, [apart[at].count(word) for at in having[:each]], together


def _times(line: _Data, encoding: str, word: str) -> int:
    """How often a line has ``word``, which can be the whole file: it is taken in parts."""
    decoder = codecs.getincrementaldecoder(encoding)("replace")
    times, left, unmarked = 0, "", False
    for at in range(0, len(line), _PART):
        part = decoder.decode(line[at : at + _PART], at + _PART >= len(line))
        unmarked = unmarked or _UNMARKED in part
        text = left + folded(part)
        times += text.count(word)
        # The next place can begin in what was read, but not over the last one: where
        # that one ends matters only where a place begins so near the end.
        last = 0
        if text.find(word, max(len(text) - 2 * len(word) + 2, 0)) >= 0:
            # which no look from the end tells of a word that can lie over itself; no
            # file that is shown has a zero byte
            behind = text.replace(word, "\0")
            last = len(text) - (len(behind) - 1 - behind.rfind("\0"))
        left = text[max(last, len(text) - len(word) + 1) :]
    return min(times, 1) if unmarked else times


def _has(line: _Data, encoding: str, word: str) -> bool:
    decoder = codecs.getincrementaldecoder(encoding)("replace")
    before = ""  # the end of the part before, where a word can begin
    for at in range(0, len(line), _PART):
        text = before + decoder.decode(line[at : at + _PART], at + _PART >= len(line))
        if word in folded(text):
            return True
        before = text[-len(word) :]
    return False
