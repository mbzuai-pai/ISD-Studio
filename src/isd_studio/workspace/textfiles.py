"""Any text file of a project: a script, the log of a run, a Markdown report
(``docs/design/workspace-protocol-details.md``, "Text").

A file is taken in pieces of whole lines, of :data:`_PIECE` bytes at most; a longer line
is a piece by itself. :func:`index` reads a file once and keeps, of each piece, where it
begins, the number of its first line and its checksum: some thousands of numbers for the
largest file, however many lines it has. :func:`page` and :func:`search` read pieces
again, and :func:`shown_lines` says what a piece shows.

A file that is not read is refused with a :class:`TextError`, whose sentence says what to
do about it. As for a table, the work is done in a thread, and nothing here holds Python's
lock over the whole of a large file for long.
"""

import codecs
import re
from array import array
from bisect import bisect_right
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Final, TypeAlias

from isd_studio.workspace import remembered
from isd_studio.workspace.tablefiles import check_of, content_of, encoding_of, folded

__all__ = [
    "LONGEST_LINE",
    "MAX_BYTES",
    "Found",
    "Index",
    "TextError",
    "index",
    "page",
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
"""Lines that an answer names of those that have a word."""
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
Found: TypeAlias = "tuple[array[int], int]"
"""What :func:`search` gives."""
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
    if encoding != "utf-8" and _cut_utf_8(data, at):
        encoding, notes = "utf-8", []
    end = b"\n" if b"\n" in data else b"\r"
    starts, firsts, checks = array("I"), array("I"), array("I")
    lines = longest = 0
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
    content = content_of(data)
    return Index(content, encoding, notes, end, lines, longest, starts, firsts, checks)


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


def check_end(index: Index, read: Read) -> None:
    """:class:`~isd_studio.workspace.remembered.Changed` where the file no longer has the
    last piece of what ``index`` is of."""
    if index.checks:
        _checked(index, read, len(index.checks) - 1)


def page(
    index: Index, read: Read, first: int, limit: int, whole: bool
) -> list[dict[str, object]]:
    """The lines from ``first`` on, ``limit`` of them or as many as a page holds."""
    lines: list[dict[str, object]] = []
    left = MOST_TEXT
    for number, shown in _pieces(index, read, first):
        for line in shown[max(first - number, 0) :]:
            text, cut = _cut(line, index.encoding, whole)
            left -= len(text.encode())
            if lines and left < 0:  # never none, however long it is
                return lines
            lines.append({"text": text, "cut": True} if cut else {"text": text})
            if len(lines) == limit:
                return lines
    return lines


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


def search(index: Index, read: Read, word: str) -> Found:
    """The numbers of the lines that have ``word``, which is :func:`folded`: the first
    :data:`MOST_FOUND` of them, and how many there are."""
    found = array("I")
    total = 0
    for number, lines in _pieces(index, read, 0):
        having = _having(lines, index.encoding, word)
        total += len(having)
        found.extend(number + at for at in having[: MOST_FOUND - len(found)])
    return found, total


def _having(lines: list[_Data], encoding: str, word: str) -> list[int]:
    """Which of the lines of a piece have ``word``, by their places from 0."""
    if len(lines) == 1:  # which can be the whole file
        return [0] if _has(lines[0], encoding, word) else []
    # all at once first: most pieces have no line with it
    text = folded(b"\n".join(lines).decode(encoding, "replace"))
    if word not in text:
        return []
    return [at for at, line in enumerate(text.split("\n")) if word in line]


def _has(line: _Data, encoding: str, word: str) -> bool:
    decoder = codecs.getincrementaldecoder(encoding)("replace")
    before = ""  # the end of the part before, where a word can begin
    for at in range(0, len(line), _PART):
        text = before + decoder.decode(line[at : at + _PART], at + _PART >= len(line))
        if word in folded(text):
            return True
        before = text[-len(word) :]
    return False
