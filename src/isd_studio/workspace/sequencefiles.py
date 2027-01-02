"""FASTA files: their sequences, and where a motif stands in them
(``docs/design/workspace-protocol-details.md``, "Sequences").

:func:`index` reads a file once, a block at a time, and keeps of each record where its
name, its letters and its brackets stand and how long it is, and of the file where its
blocks begin. :func:`rows`, :func:`matching` (which finds records by words of the line of
their name) and :func:`search` read names and letters from the file again, as far as they
are asked for, and hold none of them after an answer.

Every file here is taken to be made to do harm: no pattern can give back what it has
taken, and nothing grows with a file but what is bounded here. A file that is not read is
refused with a :class:`SequenceError`, whose sentences say what to do. The work is done in
a thread, which rests now and then for the others.
"""

import codecs
import hashlib
import re
import time
from array import array
from bisect import bisect_left, bisect_right
from collections import deque
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass
from functools import lru_cache, partial
from itertools import chain
from typing import IO, Final, NamedTuple

from isd_studio.workspace import remembered
from isd_studio.workspace.tablefiles import folded

__all__ = [
    "LONGEST_STRUCTURE",
    "LONGEST_WHAT",
    "MAX_BYTES",
    "MAX_RECORDS",
    "MOST_LETTERS",
    "MOST_SEARCHED",
    "SUFFIXES",
    "Index",
    "Motif",
    "Searched",
    "SequenceError",
    "index",
    "matching",
    "motif",
    "reading",
    "rows",
    "search",
    "too_large",
]

MAX_BYTES: Final = (4 << 30) - 1
"""As for arrays but for one byte, so that every place in a file fits in four bytes."""
MAX_RECORDS: Final = 5_000_000
SUFFIXES: Final = (
    *(".fa", ".fasta", ".fna", ".ffn", ".frn", ".faa"),
    *(".fas", ".afa"),
)
MOST_LETTERS: Final = 1_000_000
"""Letters of all the rows of an answer together, the brackets under them not counted."""
MOST_SEARCHED: Final = 1 << 28
"""Bytes of a file that one answer of a search goes through. A record counts as
:data:`_LEAST_CHARGE` at least, and a long motif as more than a short one."""
LONGEST_STRUCTURE: Final = 1_000_000
"""Signs of the brackets under a record; longer lines of them are letters."""
LONGEST_NAME: Final = 1_000
LONGEST_ABOUT: Final = 2_000
LONGEST_WHAT: Final = 5_000
"""Letters of a motif. A request line of the service has room for about 15,000, so that
any motif of this length arrives."""

_MOST_BRACKET_LINES: Final = 50_000
"""Lines that a structure of dots alone stands on at most; of several structures as many
lines are kept in memory."""
_MOST_LOOKED: Final = 20_000_000
"""Lines at the ends of the records of a file that are looked at for brackets, beside one
for each 32 bytes of it: each takes a step of its own, however short it is."""
_BLOCK: Final = 1 << 16
"""Bytes that are looked at in one step, and about as far as a mark is from the next."""
_CHUNK: Final = 1 << 20
"""Bytes that are read at a time."""
_TAIL: Final = 96
"""A line that is longer than a block is cut so far before its end at least, so that an
energy behind brackets is whole in its last part."""
_FIRST_LOOK: Final = 1 << 12
"""Bytes at the end of a record that are looked at first for the brackets under it."""
_HEAD: Final = 1 << 16
"""Bytes of a line of a name that are read."""
_UNDER: Final = 2 * LONGEST_STRUCTURE
"""Bytes that are looked through at once for the brackets at the end of a record, and that
those of one structure stand in at most, with their energies and what is between."""
_SAMPLE: Final = 100_000
"""So many letters say what the file holds."""
_LEAST_CHARGE: Final = 1024
_RUN_CHARGE: Final = 128
"""What a run of unknown letters that is long enough costs, as bytes of a file: each is
a step of its own, unlike the letters between them."""
_GAP_CHARGE: Final = 64
"""What each stretch of letters between gaps costs, where a column is asked for in a
piece of an alignment: a step of its own too."""
_WORKING: Final = 0.01
_PAUSE: Final = 0.001
"""A thread that holds Python's lock for long keeps others waiting, so it stands still
for a moment after each while of work, as a summary of arrays does."""
_BOM: Final = b"\xef\xbb\xbf"

# How a part of the lines leaves the last one: at its start; with only blanks and numbers
# so far; within its letters; within a comment; or within a line of a name.
_LINE, _NUMBERING, _LETTERS, _COMMENT, _NAME = range(5)
# What is said of a record.
_FOLDED, _OTHER_NAME = 1, 2

_BRACKETS: Final = b"()[]{}<>"
_SIGNS: Final = b".-,|_~:&"
"""What a line of brackets has beside them; ``&`` stands between the two strands of
``RNAcofold``, among the letters too."""
_QUADRUPLEX: Final = b"+"
"""The Gs of a G-quadruplex, as ``RNAfold -g`` writes them: they are paired, without a
bracket."""
_ENERGY: Final = re.compile(
    rb"[-+]?+[0-9]++(?:\.[0-9]*+)?+"
    rb"(?:[ \t]*+=(?:[ \t+]*+[-+]?+[0-9]++(?:\.[0-9]*+)?+){1,3}+)?+"
    rb"(?:[ \t]++[A-Za-z]++=[-+]?+[0-9]++(?:\.[0-9]*+)?+)?+"
    rb"(?:[ \t]*+kcal/mol)?+"
)
"""An energy between brackets, and what is written behind some: ``-1.20 d=0.30``,
``-1.20 MEA=8.50``, ``-1.20 kcal/mol``; and with its parts, as ``RNAalifold`` writes it:
``-1.20 = -1.00 + -0.20``."""
_INDEX: Final = re.compile(rb"[ \t]*+\[sci = [-+]?+[0-9.]++\]")
"""What ``RNAalifold --sci`` writes behind the energy."""
_BARE: Final = re.compile(rb"[-+]?+[0-9]++\.[0-9]++")
"""An energy without brackets, as ``RNAsubopt`` writes it."""
_CHANCE: Final = re.compile(rb"[0-9]++(?:\.[0-9]++)?+(?:e-[0-9]++)?+")
"""The probability that ``RNAsubopt --stochBT_en`` writes behind such an energy."""
_RANGE: Final = re.compile(
    rb"[ \t]++[-+]?+[0-9]++(?:\.[0-9]++)?+[ \t]++[0-9]++(?:\.[0-9]++)?+[ \t]*+\Z"
)
"""What ``RNAsubopt`` writes behind the sequence: the least energy and the range."""
_LONGEST_RANGE: Final = 64
_OPENS: Final = {b")": b"(", b"]": b"[", b"}": b"{"}
_ENSEMBLE: Final = re.compile(
    rb"[ \t]*+(?:frequency of mfe structure in|free energy of) ensemble [ -~\t]*+"
)
"""The last line of ``RNAfold -p``, and of ``-p0``."""
_BLANK: Final = re.compile(rb"[ \t]")
_COMMENTS: Final = re.compile(rb"\n;[^\n]*+")
_NUMBERS: Final = re.compile(rb"\n[ \t]*+[0-9][ \t0-9]*+")
"""The numbers at the start of a line, as GenBank writes them."""
# Printable ASCII as it is, and every other byte as a NUL, which is shown as "?".
_SHOWN: Final = bytes(c if 32 < c < 127 else 0 for c in range(256))
_NAMELESS: Final = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz*-."
"""What a file without a line of a name may be made of."""
# What each letter counts as, one bit of each byte, so that the letters of a block are
# counted as the bits of one number: far faster than counting in the bytes themselves.
_COUNTED: Final = bytes(
    1
    if c in b"GCgc"
    else 2
    if c in b"ATUatu"
    else 4
    if c == 45
    else 8
    if c == 46
    else 16
    if c in _BRACKETS
    else 0
    for c in range(256)
)
_GC: Final = int.from_bytes(b"\x01" * _BLOCK, "little")
_ATU: Final = _GC << 1
_DASH: Final = _GC << 2
_DOT: Final = _GC << 3
_BRACKET: Final = _GC << 4

# The four bases that each letter of IUPAC stands for, one bit for each; and inosine, which
# has a bit of its own, so that only I and N find it.
_CODES: Final = dict(
    zip(
        b"ACGTURYSWKMBDHVIN",
        (1, 2, 4, 8, 8, 5, 10, 6, 9, 12, 3, 14, 13, 11, 7, 16, 31),
    )
)
_ANY: Final = 0
"""The X of a motif of proteins: any letter."""

Read = Callable[[int, int], bytes]
"""So many bytes of the file from a place in it, every CR made an LF."""


class SequenceError(ValueError):
    """A file that is not read, or a motif that is not looked for; its message is a
    sentence for a person."""


def too_large(size: int) -> str:
    return (
        f"The file has {size:,} bytes, more than the {MAX_BYTES:,} (4 GiB) that are "
        "read as sequences. Ask your agent for a part of it, or for the file in parts."
    )


def _too_many() -> SequenceError:
    return SequenceError(
        f"The file has more than {MAX_RECORDS:,} sequences, the most that is read. "
        "Ask your agent for a part of it, or for the file in parts."
    )


_BEFORE: Final = (
    "The file has letters before its first line that begins with “>”, so it is not "
    "read. Put a line such as “>name” above them."
)
_UTF_16: Final = (
    "The file is UTF-16 text, which is not read. Save it as UTF-8 and open it again."
)


def _refuse_other_files(start: bytes) -> None:
    """Refuse a file whose first bytes say that it is packed, or not read as bytes."""
    if start.startswith(b"\x1f\x8b"):
        raise SequenceError(
            "This file is compressed (gzip), so it is not read. Unpack it, with "
            "gunzip, and open the FASTA file that comes out."
        )
    if start.startswith(b"PK\x03\x04"):
        raise SequenceError(
            "This is a zip file, not FASTA. Unpack it and open the FASTA file in it."
        )
    if start.startswith((b"\xff\xfe", b"\xfe\xff")):
        raise SequenceError(_UTF_16)


def _is_letters(text: bytes) -> bool:
    """Whether ``text``, the beginning of a line, is letters and nothing else."""
    signs = text.lstrip(b" \t0123456789").translate(None, b" \t")
    return not signs.translate(None, _NAMELESS) and bool(signs.translate(None, b"*-."))


def _looks_like(start: bytes) -> str:
    """Why a file is not read that does not begin as FASTA does, from its ``start``."""
    text = start.lstrip()
    line = text.split(b"\n", 1)[0]
    if b"\0" in start:
        return (
            "This file is not text. FASTA is text in which a line that begins with "
            "“>” names each sequence."
        )
    advice = "Ask your agent for the sequences as FASTA."
    for begins, what in (
        (b"@", "a FASTQ file (reads with their qualities)"),
        (b"LOCUS ", "a GenBank file"),
        (b"ID   ", "an EMBL file"),
        (b"# STOCKHOLM", "an alignment in Stockholm form"),
        (b"CLUSTAL", "an alignment of Clustal"),
        (b"#NEXUS", "a Nexus file"),
        (b"<", "a web page or XML"),
        (b"{", "JSON"),
    ):
        if text.startswith(begins):
            return f"This looks like {what}, not FASTA. {advice}"
    if b"," in line or b"\t" in line:
        return f"This looks like a table, not FASTA. {advice}"
    return (
        "This file does not look like FASTA: it does not begin with a line of a name, "
        "and it is not letters alone. Put a line such as “>name” above each sequence."
    )


def _rest(since: float) -> float:
    """Stand still for a moment after each while of work since ``since``; the time from
    which the next while counts."""
    if time.monotonic() - since < _WORKING:
        return since
    time.sleep(_PAUSE)
    return time.monotonic()


# The letters of a part of a file ----------------------------------------------------


def _cleaned(part: bytes, state: int) -> tuple[bytes, int]:
    """The letters in ``part`` of the lines of a record, and how it leaves its last line.
    ``state``: how the line was left that it begins in. Blanks, ends of lines, comment
    lines and the numbers at the start of a line are no letters; a byte that is no
    printable ASCII is given as a NUL."""
    if state == _COMMENT:
        end = part.find(b"\n")
        if end < 0:
            return b"", _COMMENT
        part, state = part[end:], _LETTERS
    elif state == _NUMBERING:
        part = part.lstrip(b" \t0123456789")
        if not part:
            return b"", _NUMBERING
        state = _LETTERS
    after = _left(part, state)
    if state == _LINE:
        part = b"\n" + part  # so that the first line is a line as the others are
    if b";" in part:
        part = _COMMENTS.sub(b"\n", part)
    part = _NUMBERS.sub(b"\n", part)
    return part.translate(_SHOWN, b"\n \t"), after


def _left(part: bytes, state: int) -> int:
    """How ``part``, which begins in a line left as ``state``, leaves its last one."""
    end = part.rfind(b"\n")
    if end >= 0:
        part, state = part[end + 1 :], _LINE
    if not part or state != _LINE:
        return state
    if part.startswith(b";"):
        return _COMMENT
    return _LETTERS if part.lstrip(b" \t0123456789") else _NUMBERING


class _Counts(NamedTuple):
    gc: int
    known: int
    """A, C, G, T and U."""
    gaps: int
    brackets: int


def _counts(letters: bytes) -> _Counts:
    gc = atu = gaps = brackets = 0
    for at in range(0, len(letters), _BLOCK):
        part = letters[at : at + _BLOCK].translate(_COUNTED)
        counted = int.from_bytes(part, "little")
        gc += (counted & _GC).bit_count()
        atu += (counted & _ATU).bit_count()
        dashes = (counted & _DASH).bit_count()
        gaps += dashes + (counted & _DOT).bit_count()
        brackets += (counted & _BRACKET).bit_count()
    return _Counts(gc, gc + atu, gaps, brackets)


def _without_energy(line: bytes) -> bytes:
    """``line`` without an energy behind it, such as `` (-12.30)`` of RNAfold,
    `` [-12.84]`` and `` {-12.30 d=1.25}`` of ``RNAfold -p``, or `` -12.30`` and
    `` -12.30 kcal/mol``; or as the other programs of the package write it."""
    text = line.rstrip(b" \t")
    at = text.rfind(b"[sci = ") if text.endswith(b"]") else -1
    if at > 0 and _INDEX.fullmatch(text, at):
        text = text[:at].rstrip(b" \t")
    if text.endswith(b"kcal/mol"):
        text = text[: -len(b"kcal/mol")].rstrip(b" \t")
    if opens := _OPENS.get(text[-1:]):
        at = text.rfind(opens)
        inner = text[at + 1 : -1].strip(b" \t")
        if at > 0 and text[at - 1] in b" \t" and _ENERGY.fullmatch(inner):
            return text[:at]
    else:
        at = _last_word(text)
        if at > 0 and _BARE.fullmatch(text, at + 1):
            first = text[:at].rstrip(b" \t")
            before = _last_word(first)
            return first[:before] if _is_bare(first, before) else text[:at]
        if at > 0 and _CHANCE.fullmatch(text, at + 1):
            first = text[:at].rstrip(b" \t")
            before = _last_word(first)
            if _is_bare(first, before):
                return first[:before]
    return line


def _last_word(text: bytes) -> int:
    """Where the last blank of ``text`` is, or -1."""
    return max(text.rfind(b" "), text.rfind(b"\t"))


def _is_bare(text: bytes, at: int) -> bool:
    return at > 0 and _BARE.fullmatch(text, at + 1) is not None


def _blocks(chunks: Iterable[bytes], at: int) -> Iterator[tuple[bytes, int]]:
    """The bytes of ``chunks``, the first of which stands at ``at``, in blocks of
    :data:`_BLOCK` at most, each with its place. A block ends behind the end of a line
    where it has one; else it is a part of a line that goes on."""
    buffer = b""
    for chunk in chain(chunks, (b"",)):  # at the empty one, the rest is a block
        buffer += chunk
        pos = 0
        while len(buffer) - pos >= _BLOCK or (not chunk and pos < len(buffer)):
            stop = buffer.rfind(b"\n", pos, pos + _BLOCK) + 1
            if not stop:
                stop = pos + _BLOCK - _TAIL
                if not chunk and len(buffer) - pos <= _BLOCK:
                    stop = len(buffer)
            yield buffer[pos:stop], at + pos
            pos = stop
        buffer, at = buffer[pos:], at + pos


def _chunks(read: Read, at: int, end: int) -> Iterator[bytes]:
    """The bytes from ``at`` to ``end``, a block at a time."""
    while at < end:
        chunk = read(at, min(end - at, _BLOCK))
        if not chunk:  # it was there as the file was looked through
            raise remembered.Changed
        at += len(chunk)
        yield chunk


# The brackets under a record --------------------------------------------------------


# What a line under the letters of a record can be: with a bracket and no letters; with a
# bracket and letters, as of pseudoknots; dots alone, or with the ``&`` between strands;
# other signs alone; or the words that RNAfold writes last.
_PURE, _KNOT, _DOTS, _GAPS, _WORDS = range(5)


class _Line(NamedTuple):
    """A line that can be of brackets, counted together with all such lines behind it."""

    at: int
    kind: int
    # What they were counted as, as letters.
    letters: int
    gc: int
    known: int
    gaps: int
    brackets: int
    signs: int
    """Without energies."""
    pure: bool
    """One has a bracket and no letters."""
    bracket: bool
    """One has a bracket."""
    dots: bool
    """All are dots."""


_NO_LINE: Final = _Line(0, _WORDS, 0, 0, 0, 0, 0, 0, False, False, True)


class _Under(NamedTuple):
    """Lines at the end of a record that are brackets and no letters."""

    fits: bool
    """Whether they, or the first of them, are as long as the letters before them; else
    they are left out."""
    several: bool
    """Whether there are more behind those that fit."""
    line: _Line
    behind: int | None
    """Where the line behind those that fit begins, if there is one."""


def _kind(sign: bytes, line: bytes) -> int | None:
    """What ``line`` can be under letters, from its signs; None for a line of letters."""
    bare = sign.translate(None, _BRACKETS)
    others = bare.translate(None, _SIGNS + _QUADRUPLEX)
    if len(bare) < len(sign) and (not others or others.isalpha()):
        return _KNOT if others else _PURE
    if others:
        return _WORDS if _ENSEMBLE.fullmatch(line) else None
    if not sign:
        return None
    if _QUADRUPLEX in sign:
        return _PURE
    # dots, also with the ``&`` between two strands
    return _GAPS if sign.strip(b".&") or b"." not in sign else _DOTS


def _line_under(line: bytes, at: int, last: _Line, bracketed: bool) -> _Line | None:
    """``line``, which begins at ``at`` and has letters, as one that can be of brackets,
    with ``last``, those behind it; None for a line of letters. ``bracketed`` where the
    record has a bracket at all."""
    text = sign = line.lstrip(b" \t0123456789").translate(_SHOWN, b" \t")
    bare = _without_energy(line)
    if bare is not line:
        sign = bare.lstrip(b" \t0123456789").translate(_SHOWN, b" \t")
    kind = _kind(sign, line)
    if kind is None or kind == _WORDS and not bracketed:
        return None
    if kind == _DOTS and bare is not line:  # an energy: a structure, and no gaps
        kind = _PURE
    if len(sign) > LONGEST_STRUCTURE:
        return None
    counts = _counts(text)
    return _Line(
        at,
        kind,
        last.letters + len(text),
        last.gc + counts.gc,
        last.known + counts.known,
        last.gaps + counts.gaps,
        last.brackets + counts.brackets,
        last.signs + (0 if kind == _WORDS else len(sign)),
        last.pure or kind == _PURE,
        last.bracket or kind in (_PURE, _KNOT),
        last.dots and kind in (_DOTS, _WORDS),
    )


def _under(lines: list[_Line], length: int, gaps: int) -> _Under | None:
    """Which of ``lines``, from the first on, are the brackets of a record of ``length``
    letters, ``gaps`` of them gaps, its brackets counted as letters.

    A line may be of brackets where it has only ``. ( ) [ ] { } < > , | - _ ~ : &``, or a
    bracket and beside those only letters, as of pseudoknots. The lines at the end that
    may be are the brackets from the one on with which they are as long as the letters
    before: where they have a bracket, or are all dots under letters without gaps (dots
    under gaps are gaps of an alignment, and so are lines with “-” and no bracket). What
    stands behind a line of brackets alone is no letters, so of several structures the
    first is taken. Where none is as long, lines that have a bracket or are all dots are
    left out. A record that has only such lines, and no letters in the first, is a
    structure by itself, and they are its letters."""
    if lines and lines[0].letters == length:  # the first line of the record
        if lines[0].kind != _KNOT:
            return None
        del lines[0]
    top = None
    for number, line in enumerate(lines):
        before = length - line.letters
        dots = line.dots and gaps == line.gaps  # and no gaps before them
        if line.signs == before and (line.bracket or dots):
            return _Under(True, False, line, None)
        if top is None and line.kind in (_PURE, _DOTS) and (line.pure or dots):
            top = number
        if line.kind == _PURE:
            break
    if top is None:
        return None
    line, pure, dots = lines[top], False, gaps == lines[top].gaps
    for here, behind in zip(lines[top:], lines[top + 1 :]):
        pure, dots = pure or here.kind == _PURE, dots and here.kind == _DOTS
        signs = line.signs - behind.signs
        if signs >= length - line.letters:
            if signs == length - line.letters and (pure or dots):
                return _Under(True, True, line, behind.at)
            break
    return _Under(False, False, line, None)


# Looking through a file -------------------------------------------------------------


@dataclass
class Index:
    """Where the records of one content of a file stand. Of record ``n``, from 0: its
    line of a name begins at ``heads[n]`` and its letters at ``begins[n]``, which is the
    same where it has none; its letters end at ``ends[n]``, behind which its brackets
    stand where it is ``_FOLDED``."""

    content: str
    """The hash of the bytes that were read."""
    size: int
    letters: str
    aligned: bool
    shortest: int
    longest: int
    sum: int
    notes: list[str]
    heads: "array[int]"
    begins: "array[int]"
    ends: "array[int]"
    lengths: "array[int]"
    gc: "array[int]"
    known: "array[int]"
    named: "array[int]"
    """The bytes from behind ">" to the end of each name."""
    flags: bytearray
    # Places at which a block of a record begins: where, how many letters stand before it
    # in its record, and how its line is left there.
    marks_at: "array[int]"
    marks_letters: "array[int]"
    marks_state: bytearray

    @property
    def records(self) -> int:
        return len(self.heads)


@dataclass
class _Tally:
    """Records of which a note says the same."""

    first: tuple[int, bytes] | None = None
    count: int = 0

    def add(self, nth: int, name: bytes) -> None:
        self.first = self.first or (nth, name)
        self.count += 1

    def take_in(self, other: "_Tally") -> None:
        both = [one for one in (self.first, other.first) if one is not None]
        self.first = min(both, default=None)
        self.count += other.count

    def more(self, others: str) -> str:
        if self.count < 2:
            return ""
        return f" So {others} {self.count - 1:,} more of the sequences."


class _Scan:
    """What has been found so far as a file is looked through."""

    def __init__(self, read: Read) -> None:
        self.read = read
        self.heads, self.begins, self.ends = array("I"), array("I"), array("I")
        self.lengths, self.gc_of, self.known_of = array("I"), array("I"), array("I")
        self.named, self.flags = array("I"), bytearray()
        self.marks_at, self.marks_letters = array("I"), array("I")
        self.marks_state = bytearray()
        self.sample = bytearray()
        self.gapped = self.lettered = False
        self.looked = 0  # lines, for brackets
        self.since = time.monotonic()
        # The records whose last lines are all dots, and how many: the brackets under them,
        # or gaps, which only the whole file tells.
        self.dotted, self.dots = array("I"), array("I")
        self.start = b""  # of the file, to say what it looks like
        self.block, self.block_at = b"", 0
        self.state = _LINE
        # The record that is being read, where one is ``open``.
        self.open = self.nameless = False
        self.head = self.begin = self.name = self.sampled = 0
        self.other = False
        self.length = self.gc = self.known = self.gaps = self.last = self.closing = 0
        self.odd = self.fours = False
        self.brackets = 0
        # The line of a name, as far as it is read.
        self.name_line, self.name_at = bytearray(), 0
        self.nth_name = b""
        # What the notes say.
        self.first_odd: tuple[int, bytes] | None = None
        self.misfits, self.several = _Tally(), _Tally()
        self.misfit_dots, self.several_dots = _Tally(), _Tally()
        self.joined = _Tally()  # a “>” among the letters
        self.among = _Tally()  # other brackets among them
        self.foreign = False  # a name that is not UTF-8

    def take(self, block: bytes, at: int) -> None:
        """The next block of the file, from ``at``."""
        self.block, self.block_at = block, at
        pos = 0
        if self.state != _LINE:  # the line that the block before ended in
            end = block.find(b"\n")
            self._part(block if end < 0 else block[:end])
            if end < 0:
                self._mark(at + len(block))
                return
            if self.state == _NAME:
                self._record(bytes(self.name_line), self.name_at, at + end + 1)
            self.state = _LINE
            pos = end + 1
        whole = block.rfind(b"\n") + 1
        if pos < whole:
            self._lines(pos, whole)
            pos = whole
        if pos < len(block):  # the first part of a line that goes on, or ends the file
            if not block.startswith(b">", pos):
                self._without_name(at + pos)
                found = block.find(b">", pos)
                if found >= 0 and self._joins(pos, found):
                    self._end_at(pos, found)
                    pos = found
            if block.startswith(b">", pos):
                self.state, self.name_at = _NAME, at + pos
                self.name_line = bytearray(block[pos : pos + _HEAD])
            else:
                self._part(block[pos:])
        self._mark(at + len(block))

    def _mark(self, at: int) -> None:
        if self.open and self.state != _NAME:
            self.marks_at.append(at)
            self.marks_letters.append(self.length)
            self.marks_state.append(self.state)

    def _part(self, part: bytes) -> None:
        """A part of a line."""
        if self.state == _NAME:
            self.name_line += part[: _HEAD - len(self.name_line)]
        else:
            letters, self.state = _cleaned(part, self.state)
            self._count(letters)

    def _lines(self, pos: int, end: int) -> None:
        """Whole lines of the block, from ``pos`` to ``end``."""
        block, at = self.block, self.block_at
        stop = pos  # where the letters end that are read, looked for once
        while pos < end:
            if block.startswith(b">", pos):
                name_end = block.find(b"\n", pos)
                self._record(block[pos:name_end], at + pos, at + name_end + 1)
                pos = name_end + 1
                continue
            if stop <= pos:
                found = block.find(b"\n>", pos, end)
                stop = end if found < 0 else found + 1
            self._without_name(at + pos)
            pos = self._letter_lines(pos, stop)

    def _letter_lines(self, pos: int, end: int) -> int:
        """Whole lines of letters of the block, from ``pos`` to ``end``, or to where
        files were joined; where to go on."""
        block, at = self.block, self.block_at
        counted = pos
        found = block.find(b">", pos, end)
        while found >= 0:
            start = block.rfind(b"\n", pos, found) + 1 or pos
            stop = block.find(b"\n", found, end)
            self._count(_cleaned(block[counted:start], _LINE)[0])
            counted = start
            if self._joins(start, found):
                self._end_at(start, found)
                self._record(block[found:stop], at + found, at + stop + 1)
                return stop + 1
            found = block.find(b">", stop, end)
        self._count(_cleaned(block[counted:end], _LINE)[0])
        return end

    def _joins(self, start: int, found: int) -> bool:
        """Whether the “>” at ``found``, in the line of letters from ``start``, is where
        files were joined: behind a byte order mark, or behind letters alone where it
        cannot close a bracket of the record."""
        before = self.block[start:found]
        if before.startswith(b";"):
            return False
        return before.endswith(_BOM) or not self.brackets and _is_letters(before)

    def _end_at(self, start: int, found: int) -> None:
        """The record ends within the line from ``start``, before the “>” at ``found``."""
        before = self.block[start:found].removesuffix(_BOM)
        self._count(_cleaned(before, _LINE)[0])
        self.close(self.block_at + start + len(before))

    def _count(self, letters: bytes) -> None:
        if not letters:
            return
        if self.nameless and letters.translate(None, _NAMELESS):
            raise SequenceError(_looks_like(self.start))
        self.length += len(letters)
        self.last = letters[-1]
        counts = _counts(letters)
        self.gc += counts.gc
        self.known += counts.known
        self.gaps += counts.gaps
        self.brackets += counts.brackets
        if counts.brackets:
            self.closing += letters.count(b">") - letters.count(b"<")
        if b"\0" in letters:
            self.odd = True
        if _QUADRUPLEX in letters:
            self.fours = True
        if not self.lettered and letters.translate(
            None, _BRACKETS + _SIGNS + _QUADRUPLEX
        ):
            self.lettered = True
        if len(self.sample) < _SAMPLE:
            shown = letters.translate(None, b"-.")
            self.sample += shown[: _SAMPLE - len(self.sample)]

    def _without_name(self, at: int) -> None:
        """Letters before the first name, from ``at``, are a record without one."""
        if not self.open:
            self._begin(at, at, 0, False)
            self.nameless = True

    def _begin(self, head: int, begin: int, name: int, other: bool) -> None:
        self.open, self.nameless = True, False
        self.head, self.begin, self.name, self.other = head, begin, name, other
        self.length = self.gc = self.known = self.gaps = self.last = self.closing = 0
        self.odd = self.fours = self.lettered = False
        self.brackets = 0
        self.sampled = len(self.sample)

    def _record(self, line: bytes, head: int, begin: int) -> None:
        """A line of a name, which begins at ``head``; its letters begin at ``begin``."""
        if self.nameless and self.length:
            raise SequenceError(_BEFORE)
        self.close(head)
        if len(self.heads) == MAX_RECORDS:
            raise _too_many()
        line = line[:_HEAD]
        first = len(line) - len(line[1:].lstrip(b" \t"))  # of the first word
        blank = _BLANK.search(line, first)
        name = (blank.start() if blank else len(line)) - 1
        other = not line.isascii()
        if other:
            try:
                # a line that was cut can end within a letter
                decoder = codecs.getincrementaldecoder("utf-8")()
                decoder.decode(line, len(line) < _HEAD)
            except UnicodeDecodeError:
                self.foreign = True
        self._begin(head, begin, name, other)
        self.nth_name = line[first : 1 + name]

    def _bytes(self, start: int, end: int) -> bytes:
        at = self.block_at
        if start >= at and end <= at + len(self.block):
            return self.block[start - at : end - at]
        return self.read(start, end - start)

    def _brackets(self, end: int) -> _Under | None:
        """The brackets at the end of the record that is read, which ends at ``end``."""
        # Without a pair, only lines of dots can be meant, which end in a dot, in the sign
        # between two strands or in the energy behind them. So most records need not be
        # looked at again.
        if not (self.brackets or self.fours) and self.last not in b".&0123456789l":
            return None
        # The topmost are kept, where the first structure is; each has the sums of all
        # behind it.
        lines: deque[_Line] = deque(maxlen=_MOST_BRACKET_LINES + 1)
        last = _NO_LINE
        above = None  # the line of letters before them
        for looked, (at, line) in enumerate(self._from_the_last(end), 1):
            self.looked += 1
            if self.looked > _MOST_LOOKED + (end >> 5):
                raise SequenceError(
                    "The file has too many short lines of brackets or dots to look "
                    "through. Ask your agent for the file with each structure on one line."
                )
            if not looked % 1024:
                self.since = _rest(self.since)
            if not line.startswith(b";") and line.lstrip(b" \t0123456789"):
                under = _line_under(line, at, last, self.brackets > 0)
                if under is None:
                    above = line, at
                    break
                lines.append(last := under)
            # without a line of brackets alone they can only be one structure
            if not last.pure and (
                last.signs > LONGEST_STRUCTURE or len(lines) > _MOST_BRACKET_LINES
            ):
                return None
        found = _under(list(reversed(lines)), self.length, self.gaps)
        if lines and above and not (found and found.fits):
            found = self._under_a_range(list(reversed(lines)), *above) or found
        if found and found.fits:
            signs = self.length - found.line.letters
            extent = (found.behind or end) - found.line.at
            if signs > LONGEST_STRUCTURE or extent > 2 * _UNDER:
                return None  # more than an answer may have to read
        return found

    def _from_the_last(self, end: int) -> Iterator[tuple[int, bytes]]:
        """The lines of the record that is read, which ends at ``end``, from the last one
        up, each with its place. Of one that is longer than any structure only the end is
        given, as the last."""
        size, stop = _FIRST_LOOK, end
        while stop > self.begin:
            start, had = max(self.begin, stop - size), stop
            window = self._bytes(start, stop)
            at = len(window) - window.endswith(b"\n")
            while at >= 0:
                begins = window.rfind(b"\n", 0, at) + 1
                if not begins and start > self.begin:
                    break  # the rest of it is in the next window
                stop = start + begins
                yield stop, window[begins:at]
                at = begins - 1
            if stop < had:
                size = min(size * 8, max(size, 4 * _BLOCK))
            elif size < _UNDER:  # for one long line only
                size *= 8
            else:
                yield start, window[:at]
                return

    def _under_a_range(
        self, lines: list[_Line], above: bytes, at: int
    ) -> _Under | None:
        """The brackets in ``lines`` where ``above``, the line before them, at ``at``, is a
        sequence with the energy and the range behind it that ``RNAsubopt`` writes there:
        those are no letters where a structure is as long as the letters without them."""
        found = _RANGE.search(above, max(len(above) - _LONGEST_RANGE, 0))
        if not found:
            return None
        letters = _cleaned(above[: found.start()], _LINE)[0]
        numbers = found[0].translate(None, b" \t")
        # only behind the first line of the record, and only behind letters
        all_ = len(letters) + len(numbers) + lines[0].letters == self.length
        if not all_ or _kind(letters, b"") is not None:
            return None
        gaps = numbers.count(b"-") + numbers.count(b".")
        under = _under(lines, self.length - len(numbers), self.gaps - gaps)
        if under is None or not under.fits or under.line is not lines[0]:
            return None
        line = under.line
        return under._replace(
            line=line._replace(
                at=at + found.start(),
                letters=line.letters + len(numbers),
                gaps=line.gaps + gaps,
            )
        )

    def close(self, end: int) -> None:
        """The record that is read ends at ``end``: which of its lines are the brackets
        under it is known now."""
        if not self.open or (self.nameless and not self.length):
            self.open = self.nameless = False
            return
        self.since = _rest(self.since)  # a block can have thousands of records
        self.open = False
        nth = len(self.heads) + 1
        folded_ = 0
        under = None if self.nameless else self._brackets(end)
        if under:
            if under.fits:
                folded_ = _FOLDED
            line = under.line
            # and nothing else: no energy behind them, and no strands
            dots = line.dots and line.gaps == line.letters
            if under.several:
                tally = self.several_dots if dots else self.several
                tally.add(nth, self.nth_name)
            elif not under.fits:
                tally = self.misfit_dots if dots else self.misfits
                tally.add(nth, self.nth_name)
            # those lines were counted as letters, which they are not
            end = line.at
            self.length -= line.letters
            self.gc -= line.gc
            self.known -= line.known
            self.gaps -= line.gaps
            self.brackets -= line.brackets
            del self.sample[self.sampled + self.length - self.gaps :]
            if dots:
                self.dotted.append(nth - 1)
                self.dots.append(line.letters)
        if not self.lettered:  # a structure by itself says nothing of the letters
            del self.sample[self.sampled :]
        elif self.closing > 0:
            self.joined.add(nth, self.nth_name)
        elif self.brackets > 0:
            self.among.add(nth, self.nth_name)
        if self.odd and self.first_odd is None:
            self.first_odd = nth, self.nth_name
        self.gapped = self.gapped or self.gaps > 0
        self.heads.append(self.head)
        self.begins.append(self.begin)
        self.ends.append(end)
        self.lengths.append(self.length)
        self.gc_of.append(self.gc)
        self.known_of.append(self.known)
        self.named.append(self.name)
        self.flags.append(folded_ | (_OTHER_NAME if self.other else 0))

    def finish(self, size: int) -> None:
        if self.state == _NAME:
            self._record(bytes(self.name_line), self.name_at, size)
        self.close(size)
        self._gaps_at_ends(size)

    def _gaps_at_ends(self, size: int) -> None:
        """Lines of dots at the end of a record are gaps, and no structure, where the
        records are of one length with them and are not without."""
        whole = self.lengths[:]
        for record, dots in zip(self.dotted, self.dots):
            whole[record] += dots
        if self.dotted and _of_one(whole) and not _of_one(self.lengths):
            self.lengths, self.gapped = whole, True
            for record in self.dotted:
                last = record + 1 == len(self.heads)
                self.ends[record] = size if last else self.heads[record + 1]
                self.flags[record] &= ~_FOLDED
        else:
            self.misfits.take_in(self.misfit_dots)
            self.several.take_in(self.several_dots)

    def notes(self) -> list[str]:
        notes = []
        if self.foreign:
            notes.append(
                "Some names are not UTF-8, so they are read as Windows-1252: check "
                "accented letters and signs such as µ."
            )
        if self.first_odd:
            notes.append(
                "Some letters are not printable ASCII and are shown as “?”, first in "
                f"{_which(*self.first_odd)}."
            )
        if self.misfits.first:
            notes.append(
                f"The line of brackets under {_which(*self.misfits.first)} is not as long "
                "as its letters, so it is left out."
                + self.misfits.more("are those under")
            )
        if self.several.first:
            notes.append(
                f"There is more than one structure under {_which(*self.several.first)}, "
                "and only the first is shown." + self.several.more("it is with")
            )
        if self.joined.first:
            notes.append(
                f"There is a “>” among the letters of {_which(*self.joined.first)}. Where "
                "two files were joined without the end of a line between them, ask your "
                "agent to join them again." + self.joined.more("is there one in")
            )
        if self.among.first:
            notes.append(
                f"There are brackets among the letters of {_which(*self.among.first)}. If "
                "they are a structure, it is not written in a way that is read as one."
                + self.among.more("it is with")
            )
        return notes


def _which(nth: int, name: bytes) -> str:
    text = _decoded(name, 60)[0]
    return f"sequence {nth:,}" + (f" (“{text}”)" if text else "")


def reading(stream: IO[bytes]) -> Read:
    """``stream`` as :func:`rows`, :func:`matching` and :func:`search` read it."""

    def read(at: int, size: int) -> bytes:
        stream.seek(at)
        return stream.read(size).replace(b"\r", b"\n")

    return read


def index(stream: IO[bytes], size: int) -> Index:
    """Look through the file of ``stream``, of ``size`` bytes."""
    digest = hashlib.sha256()

    def chunks() -> Iterator[bytes]:
        at = 0
        while at < size:
            stream.seek(at)  # the brackets under a record are read between
            chunk = stream.read(min(size - at, _CHUNK))
            if not chunk:
                raise remembered.Changed
            at += len(chunk)
            digest.update(chunk)
            yield chunk.replace(b"\r", b"\n") if b"\r" in chunk else chunk

    scan = _Scan(reading(stream))
    for block, at in _blocks(chunks(), 0):
        if not at:
            _refuse_other_files(block)
            if block.startswith(_BOM):
                block, at = block[len(_BOM) :], len(_BOM)
            scan.start = block[:4096]
        scan.take(block, at)
        scan.since = _rest(scan.since)
    scan.finish(size)
    lengths = scan.lengths
    shortest, longest, total = _measured(lengths)
    letters, notes = _what(bytes(scan.sample)), scan.notes()
    sample = scan.sample.upper()
    if letters in ("rna", "dna") and b"U" in sample and b"T" in sample:
        notes.append("The file has both U and T. A motif finds one for the other.")
    return Index(
        "sha256:" + digest.hexdigest(),
        size,
        letters,
        len(lengths) > 1 and shortest == longest and scan.gapped,
        shortest,
        longest,
        total,
        notes,
        scan.heads,
        scan.begins,
        scan.ends,
        lengths,
        scan.gc_of,
        scan.known_of,
        scan.named,
        scan.flags,
        scan.marks_at,
        scan.marks_letters,
        scan.marks_state,
    )


def _measured(lengths: "array[int]") -> tuple[int, int, int]:
    """The shortest, the longest and the sum of ``lengths``, a part at a time: each of
    these holds every other thread until it is done."""
    shortest = longest = total = 0
    since = time.monotonic()
    for at in range(0, len(lengths), _BLOCK):
        part = lengths[at : at + _BLOCK]
        shortest = min(part) if not at else min(shortest, min(part))
        longest = max(longest, max(part))
        total += sum(part)
        since = _rest(since)
    return shortest, longest, total


def _of_one(lengths: "array[int]") -> bool:
    shortest, longest, _ = _measured(lengths)
    return shortest == longest


def _what(sample: bytes) -> str:
    """What the file holds, from its first letters that are no gap. This is the one place
    of the rule: ``rna`` or ``dna`` where at least 9 of 10 are A, C, G, T, U or N, or where
    at least 2 of 3 are and all others are codes of nucleotides, as in a primer, with each
    of the four bases among them; ``rna`` where there are more U than T. Else ``protein``
    where at least 99 of 100 are the twenty amino acids, X, B, Z or ``*`` and there is one
    that no code of a nucleotide has; else ``other``."""
    upper = sample.upper().translate(None, b"&_")
    total = len(upper)
    plain = total - len(upper.translate(None, b"ACGTUN"))
    coded = 3 * plain >= 2 * total and not upper.translate(None, bytes(_CODES))
    four = all(base in upper for base in b"ACG") and (b"T" in upper or b"U" in upper)
    if total and (10 * plain >= 9 * total or coded and four):
        return "rna" if upper.count(b"U") > upper.count(b"T") else "dna"
    amino = total - len(upper.translate(None, b"ACDEFGHIKLMNPQRSTVWYXBZ*"))
    foreign = any(letter in upper for letter in b"EFILPQXZ*")
    if total and 100 * amino >= 99 * total and foreign:
        return "protein"
    return "other"


# Reading it again -------------------------------------------------------------------


def _record_letters(
    index: Index, read: Read, record: int, first: int
) -> Iterator[tuple[bytes, int, bool]]:
    """The letters of ``record`` from its letter ``first`` on, a block at a time: of each
    the letters, how many bytes of the file it took, and whether it is the last."""
    at, end = index.begins[record], index.ends[record]
    have, state = 0, _LINE
    low = bisect_right(index.marks_at, at)
    high = bisect_left(index.marks_at, end, low)
    mark = bisect_right(index.marks_letters, first, low, high) - 1
    if mark >= low:
        at, have = index.marks_at[mark], index.marks_letters[mark]
        state = index.marks_state[mark]
    if at >= end:
        yield b"", 0, True
        return
    for chunk in _chunks(read, at, end):
        at += len(chunk)
        letters, state = _cleaned(chunk, state)
        skip = max(first - have, 0)
        have += len(letters)
        yield letters[skip:] if skip else letters, len(chunk), at >= end


def _record_signs(index: Index, read: Read, record: int) -> Iterator[bytes]:
    """The brackets under ``record``, a line or a part of a long one at a time."""
    at = index.ends[record]
    end = index.heads[record + 1] if record + 1 < index.records else index.size
    # behind the letters of a sequence of RNAsubopt the rest of their line is passed over
    state = _LINE if read(at - 1, 1) == b"\n" else _COMMENT
    for block, _ in _blocks(_chunks(read, at, end), at):
        parts = block.split(b"\n")
        for place, part in enumerate(parts, 1):
            if _ENSEMBLE.fullmatch(part):
                part = b""
            signs, state = _cleaned(_without_energy(part), state)
            if place < len(parts):
                state = _LINE
            yield signs


def _window(pieces: Iterable[bytes], skip: int, count: int) -> str:
    """``count`` letters of ``pieces`` after the first ``skip``, or as many as there
    are."""
    taken: list[bytes] = []
    if count:
        for piece in pieces:
            part = piece[skip : skip + count]
            skip = max(skip - len(piece), 0)
            taken.append(part)
            count -= len(part)
            if not count:
                break
    return b"".join(taken).replace(b"\0", b"?").decode("ascii")


def _decoded(raw: bytes, most: int) -> tuple[str, bool]:
    """A name, or what stands behind it, as text of ``most`` characters at most, and
    whether it is longer. UTF-8, or else Windows-1252."""
    part = raw[: 4 * most + 4]  # four bytes are the most that one character takes
    try:
        text = codecs.getincrementaldecoder("utf-8")().decode(
            part, len(part) == len(raw)
        )
    except UnicodeDecodeError:
        text = part.decode("cp1252", "replace")
    return text[:most], len(text) > most


def _names(index: Index, read: Read, record: int) -> tuple[str, bool, str, bool]:
    """The name of ``record`` and whether it is cut, and the same of the rest of its
    line."""
    head, begin = index.heads[record], index.begins[record]
    if head == begin:  # a file without a line of a name
        return "", False, "", False
    line = read(head, min(begin - head, _HEAD))
    named = index.named[record]
    name, long = _decoded(line[1 : 1 + named].lstrip(b" \t"), LONGEST_NAME)
    about, longer = _decoded(line[1 + named :].strip(b" \t\n"), LONGEST_ABOUT)
    return name, long, about, longer or begin - head > _HEAD + 1


def rows(
    index: Index,
    read: Read,
    records: Sequence[int],
    left: int,
    across: int,
) -> list[dict[str, object]]:
    """The rows of ``records``, from 0, each with its letters from ``left`` on,
    ``across`` of them at most: as many rows as have :data:`MOST_LETTERS` together, and
    one at least."""
    answered: list[dict[str, object]] = []
    room = MOST_LETTERS
    nucleic = index.letters in ("rna", "dna")
    since = time.monotonic()
    for record in records:
        count = max(0, min(across, index.lengths[record] - left))
        if answered and count > room:
            break
        room -= count
        name, long, about, longer = _names(index, read, record)
        under = bool(index.flags[record] & _FOLDED)
        letters = _record_letters(index, read, record, left)
        structure = None
        if under and across:
            structure = _window(_record_signs(index, read, record), left, count)
        row: dict[str, object] = {
            "nth": record + 1,
            "name": name,
            "about": about,
            "length": index.lengths[record],
            "gc": index.gc[record] if nucleic else None,
            "known": index.known[record] if nucleic else None,
            "folded": under,
            "sequence": _window((piece for piece, _, _ in letters), 0, count),
            "structure": structure,
        }
        if long or longer:
            row["cut"] = True
        answered.append(row)
        since = _rest(since)
    return answered


# Names ------------------------------------------------------------------------------

# The two signs beyond ASCII whose small letters are, or begin with, one of ASCII, as
# UTF-8.
_DOTTED_I: Final = "\u0130".encode()
_KELVIN: Final = "\u212a".encode()


def matching(
    index: Index, read: Read, words: Sequence[str]
) -> tuple["array[int]", int]:
    """The records, from 0, in whose line of a name all of ``words`` are, which are
    folded and without blanks; and how many of them have them all in the name itself."""
    found = array("I")
    named = 0
    heads, begins = index.heads, index.begins
    # the longest first: it is the likeliest to be missing
    words = sorted(words, key=len, reverse=True)
    plain = all(word.isascii() for word in words)
    wanted = [word.encode() for word in words] if plain else []
    since = time.monotonic()
    first = 0
    while first < index.records:
        start = heads[first]
        # the lines that begin within a chunk are read at once, unless they lie so far
        # apart that the letters between them would be most of what is read
        after = bisect_left(heads, start + _CHUNK, first + 1)
        end = min(begins[after - 1], heads[after - 1] + _HEAD)
        if after - first < (end - start) >> 14:
            after, end = first + 1, min(begins[first], start + _HEAD)
        data = read(start, end - start)
        lower = data.lower()
        for record, head, begin, size, flag in zip(
            range(first, after),
            heads[first:after],
            begins[first:after],
            index.named[first:after],
            index.flags[first:after],
        ):
            # the name, and behind it the rest of the line; nothing where there is none
            at = head - start + 1
            name_end = at + size
            line_end = head - start + min(begin - head, _HEAD)
            # A line that is not ASCII is read as text, which takes far longer, unless
            # its bytes tell the same: for words that are ASCII, where no letter of the
            # line is one that is an ASCII letter in small letters.
            if flag & _OTHER_NAME and not (
                plain
                and lower.find(_DOTTED_I, at, line_end) < 0
                and lower.find(_KELVIN, at, line_end) < 0
            ):
                name = folded(_decoded(data[at:name_end], _HEAD)[0])
                rest = folded(_decoded(data[name_end:line_end], _HEAD)[0])
                if all(word in name or word in rest for word in words):
                    found.append(record)
                    named += all(word in name for word in words)
            elif plain:
                for word in wanted:
                    if lower.find(word, at, line_end) < 0:
                        break
                else:
                    found.append(record)
                    named += all(lower.find(word, at, name_end) >= 0 for word in wanted)
        first = after
        since = _rest(since)
    return found, named


# Motifs -----------------------------------------------------------------------------


@dataclass(frozen=True)
class Motif:
    """What is looked for, as codes that stand for the letters of a file."""

    nucleic: bool
    """Whether a code is the set of the bases that it stands for; else a letter."""
    table: bytes
    """The code of each byte of the file; 0 of one that nothing finds."""
    forward: tuple[int, ...]
    reverse: tuple[int, ...] | None
    """The other strand, where it is looked for and reads another way."""
    unknown: bytes = b""
    """``N`` or ``X``, where what is looked for are runs of it as it is written: the
    letters that are not known. Then there are no codes."""
    least: int = 0
    """The letters of the shortest such run that is told."""


def motif(what: str, letters: str, both: bool) -> Motif:
    """``what`` as it is looked for in a file that holds ``letters``."""
    if len(what) > LONGEST_WHAT:
        raise SequenceError(
            f"A motif takes {LONGEST_WHAT:,} letters at most. Look for a part of it."
        )
    nucleic = letters in ("rna", "dna")
    unknown = "N" if nucleic else "X" if letters == "protein" else ""
    if what and unknown and set(what) <= {unknown, unknown.lower()}:
        return Motif(nucleic, b"", (), None, unknown.encode(), len(what))
    if len(what) < 2:
        alone = (
            f" Only {unknown} can be looked for alone: it finds the letters that are "
            f"written {unknown}."
        )
        raise SequenceError(
            "A motif takes 2 letters at least." + (alone if unknown else "")
        )
    if nucleic:
        codes = [_CODES.get(ord(c.upper())) if c.isascii() else None for c in what]
        if None in codes:
            raise SequenceError(
                "A motif of nucleotides takes A, C, G, T, U, I and the codes R, Y, S, "
                "W, K, M, B, D, H, V and N. Take the other letters out."
            )
        forward = tuple(code for code in codes if code)
        # the other strand: A for T and C for G, which turns the four bits about
        reverse = tuple(
            code & 16 | int(f"{code & 15:04b}"[::-1], 2) for code in reversed(forward)
        )
        table = bytes(_CODES.get(_upper(c), 0) for c in range(256))
        return Motif(
            True, table, forward, reverse if both and reverse != forward else None
        )
    if letters == "protein":
        if not all(c.isascii() and (c.isalpha() or c == "*") for c in what):
            raise SequenceError(
                "A motif of proteins takes letters, X for any of them, and “*”. Take "
                "the other signs out."
            )
        forward = tuple(_ANY if c in "Xx" else ord(c.upper()) for c in what)
        table = bytes(
            u if 65 <= (u := _upper(c)) <= 90 or u == 42 else 0 for c in range(256)
        )
    else:
        if not all("!" <= c <= "~" and c not in "-." for c in what):
            raise SequenceError(
                "A motif takes letters and signs that are printed, without blanks, "
                "“-” and “.”."
            )
        forward = tuple(ord(c.upper()) for c in what)
        table = bytes(
            _upper(c) if 32 < c < 127 and c not in b"-." else 0 for c in range(256)
        )
    return Motif(False, table, forward, None)


def _upper(byte: int) -> int:
    return byte - 32 if 97 <= byte <= 122 else byte


@lru_cache(maxsize=64)
def _every(size: int, value: int) -> int:
    """``value`` in each of ``size`` bytes, as one number."""
    return int.from_bytes(bytes((value,)) * size, "little")


class _Text:
    """Some codes of letters, and where each code of a motif finds one. A place is the
    highest bit of its byte, so all of them are looked at at once."""

    def __init__(self, codes: bytes, nucleic: bool) -> None:
        self.size = 1 << max(len(codes).bit_length(), 12)  # a few sizes, made once
        self._all = int.from_bytes(codes, "little")
        self._nucleic = nucleic
        self._found: dict[int, int] = {}
        self.steps = 0

    def _where(self, code: int) -> int:
        found = self._found.get(code)
        if found is None:
            size, text = self.size, self._all
            high, low = _every(size, 0x80), _every(size, 0x7F)
            if self._nucleic:
                # a letter, and none of its bases is one that the code does not take
                letter = (text + low) & high
                other = ((text & _every(size, 31 ^ code)) + low) & high
                found = letter ^ other
            elif code == _ANY:  # from A on, and not behind Z
                from_a = (text + _every(size, 128 - 65)) & high
                found = from_a ^ ((text + _every(size, 128 - 91)) & high)
            else:
                found = high ^ (((text ^ _every(size, code)) + low) & high)
            self._found[code] = found
        return found

    def starts(self, runs: Sequence[tuple[int, int, int]]) -> int:
        """Where the motif of ``runs`` begins: of each run, how far into the motif it
        stands, how long it is and of which code."""
        found = -1
        for offset, length, code in runs:
            run, have = self._where(code), 1
            while have < length:  # twice as long at each step
                more = min(have, length - have)
                run &= run >> 8 * more
                have += more
                self.steps += 1
            found &= run >> 8 * offset
            self.steps += 1
            if not found:
                break
        return found

    def marked(self, found: int) -> bytes:
        return found.to_bytes(self.size, "little")


def _runs(codes: tuple[int, ...]) -> list[tuple[int, int, int]]:
    """``codes`` as runs of one code, those first that the fewest letters match."""
    runs: list[tuple[int, int, int]] = []
    for offset, code in enumerate(codes):
        if runs and runs[-1][2] == code:
            at, length, _ = runs[-1]
            runs[-1] = at, length + 1, code
        else:
            runs.append((offset, 1, code))
    breadth = {code: code.bit_count() if 0 < code < 32 else 1 for code in codes}
    breadth[_ANY] = 26
    return sorted(runs, key=lambda run: (breadth[run[2]], -run[1]))


class _Piece:
    """Some letters of a record that are searched: the last ones of the piece before,
    then a block of the file. A place in ``letters`` has a column in the record."""

    def __init__(
        self,
        record: int,
        before: tuple[list[int], bytes],
        block: bytes,
        column: int,
        gaps: bytes,
    ) -> None:
        self.record = record
        self._at, tail = before
        self._block = block
        self._column = column
        self._own = block.translate(None, gaps) if gaps else block
        self.letters = tail + self._own
        self._runs: tuple[list[int], list[int]] | None = None

    def cut(self, stop: int, length: int) -> bool:
        """Leave of the letters what a motif of ``length`` letters that begins before the
        column ``stop`` can be in; whether nothing that follows is wanted for one."""
        places = bisect_left(range(len(self.letters)), stop, key=self.column)
        had, needed = len(self.letters), places + length - 1
        self.letters = self.letters[:needed]
        return had >= needed or places == 0 < had

    def column(self, place: int) -> int:
        """The column, from 0, of the letter at ``place``."""
        if place < len(self._at):
            return self._at[place]
        place -= len(self._at)
        if len(self._own) == len(self._block):
            return self._column + place
        if self._runs is None:  # where the letters stand between the gaps
            places, columns, total = [], [], 0
            for stretch in re.finditer(rb"[^\-.]++", self._block):
                places.append(total)
                columns.append(stretch.start())
                total += stretch.end() - stretch.start()
            self._runs = places, columns
        places, columns = self._runs
        run = bisect_right(places, place) - 1
        return self._column + columns[run] + place - places[run]

    def cost(self) -> int:
        """What the columns that were asked for cost."""
        return _GAP_CHARGE * len(self._runs[0]) if self._runs else 0

    def tail(self, keep: int) -> tuple[list[int], bytes]:
        """The last ``keep`` letters and their columns, which the next piece begins
        with."""
        letters = self.letters[max(len(self.letters) - keep, 0) :]
        old = len(letters) - min(len(self._own), len(letters))
        at = self._at[len(self._at) - old :]
        new = len(letters) - old
        if len(self._own) == len(self._block):
            end = self._column + len(self._block)
            at += range(end - new, end)
        elif new:  # from the end back, as far as it takes
            found = re.finditer(rb"[^\-.]", self._block[::-1])
            places = [one.start() for one, _ in zip(found, range(new))]
            last = self._column + len(self._block) - 1
            at += [last - place for place in reversed(places)]
        return at, letters


@dataclass
class Searched:
    """What one answer of a search has."""

    hits: list[dict[str, object]]
    counted: int
    """All there are as far as it was looked, those of ``hits`` and behind them."""
    whole: bool
    """Whether it was looked to the end."""
    next: str | None
    """Where to go on, as ``after`` takes it."""


class _Search:
    def __init__(self, sought: Motif, limit: int) -> None:
        self.length = len(sought.forward)
        self.nucleic = sought.nucleic
        self.table = sought.table
        self.strands = [("+", _runs(sought.forward))]
        if sought.reverse is not None:
            self.strands.append(("-", _runs(sought.reverse)))
        self.limit = limit
        self.hits: list[tuple[int, int, int, str]] = []  # record, from, to, strand
        self.counted = 0
        self.full = False

    def look(self, pieces: list[_Piece]) -> int:
        """Search ``pieces``; what it cost beside reading them."""
        # an end of a line, which no code finds, stands between two pieces
        joined = b"\n".join(piece.letters for piece in pieces)
        text = _Text(joined.translate(self.table), self.nucleic)
        found = [(strand, text.starts(runs)) for strand, runs in self.strands]
        together = 0
        for _, starts in found:
            self.counted += starts.bit_count()
            together |= starts
        if together and not self.full:
            marks = [(strand, text.marked(starts)) for strand, starts in found]
            self._take(pieces, text.marked(together), marks)
        gaps = sum(piece.cost() for piece in pieces)
        return len(joined) * text.steps // 16 + gaps

    def _take(
        self, pieces: list[_Piece], together: bytes, marks: list[tuple[str, bytes]]
    ) -> None:
        begins, total = [], 0
        for piece in pieces:
            begins.append(total)
            total += len(piece.letters) + 1
        place = together.find(0x80)
        while place >= 0 and not self.full:
            strands = [strand for strand, mark in marks if mark[place]]
            # the two strands of one place are never parted, as "after" could not say so
            if self.hits and len(self.hits) + len(strands) > self.limit:
                self.full = True
                break
            number = bisect_right(begins, place) - 1
            piece, at = pieces[number], place - begins[number]
            first = piece.column(at) + 1
            last = piece.column(at + self.length - 1) + 1
            self.hits += [(piece.record, first, last, strand) for strand in strands]
            self.full = len(self.hits) >= self.limit
            place = together.find(0x80, place + 1)


_UNKNOWN: Final = {b"N": re.compile(rb"N++"), b"X": re.compile(rb"X++")}
# What a search leaves: its hits as record, first and last column from 1, and strand;
# how many there are; and the record and column where it stopped, if it did.
_Found = tuple[list[tuple[int, int, int, str]], int, tuple[int, int] | None]


def search(
    index: Index,
    read: Read,
    sought: Motif,
    records: range,
    first: int,
    limit: int,
    until: tuple[int, int] | None = None,
) -> Searched:
    """Where ``sought`` stands in ``records``, from 0, beginning at the column ``first``
    of the first of them: ``limit`` hits at most, and none further than
    :data:`MOST_SEARCHED` bytes lead. ``until`` is a record and how many of its columns
    are before the end of what is asked: a hit that begins there or behind is not told,
    and no more is read than tells the ones before."""
    covered = True
    if until is not None:
        record, columns = until
        if records:
            covered = record > records[-1] or (
                record == records[-1] and columns >= index.lengths[record]
            )
        records = range(records.start, min(records.stop, record + (columns > 0)))
    ahead = _Ahead(read)
    look = _run_hits if sought.unknown else _motif_hits
    found, counted, stopped = look(
        index, ahead.read, sought, records, first, until, limit
    )
    following = None
    if counted > len(found):
        record, at = found[-1][:2]
        following = f"{record + 1}:{at}"
    elif stopped:
        following = f"{stopped[0] + 1}:{stopped[1]}"
    names = lru_cache(maxsize=1)(partial(_names, index, read))
    hits: list[dict[str, object]] = []
    for record, start, end, strand in found:
        name, long, _, _ = names(record)
        hit: dict[str, object] = {
            "nth": record + 1,
            "name": name,
            "from": start,
            "to": end,
            "strand": strand,
        }
        if long:
            hit["cut"] = True
        hits.append(hit)
    return Searched(hits, counted, covered and stopped is None, following)


def _motif_hits(
    index: Index,
    read: Read,
    sought: Motif,
    records: range,
    first: int,
    until: tuple[int, int] | None,
    limit: int,
) -> _Found:
    found = _Search(sought, limit)
    gaps = b"-." if index.aligned else b""
    keep = found.length - 1
    waiting: list[_Piece] = []
    size = cost = 0
    stopped: tuple[int, int] | None = None
    since = time.monotonic()
    for record in records:
        column = first if record == records.start else 0
        stop = until[1] if until and until[0] == record else None
        before: tuple[list[int], bytes] = [], b""
        cost += _LEAST_CHARGE
        for letters, taken, last in _record_letters(index, read, record, column):
            piece = _Piece(record, before, letters, column, gaps)
            column += len(letters)
            cost += taken
            done = stop is not None and piece.cut(stop, found.length)
            if not (last or done):
                before = piece.tail(keep)
            if len(piece.letters) >= found.length:
                waiting.append(piece)
                size += len(piece.letters) + 1
            if waiting and (size >= _BLOCK or cost >= MOST_SEARCHED):
                cost += found.look(waiting)
                waiting, size = [], 0
            since = _rest(since)  # short records never fill what is looked through
            if done:
                break
            if cost < MOST_SEARCHED:
                continue
            if last:
                if record + 1 < records.stop:
                    stopped = record + 1, 0
            else:
                # no motif that begins in the letters that are kept was looked at
                at = before[0][0] if before[0] else column
                if record == records.start and at <= first:
                    continue  # nothing is done yet that "next" could leave behind
                stopped = record, at
            break
        if stopped:
            break
    if waiting:
        found.look(waiting)
    return found.hits, found.counted, stopped


@dataclass
class _Run:
    """Unknown letters one after another, as far as they are read."""

    first: int
    """Its first column; -1 where it began before what this answer looks at."""
    letters: int = 0
    last: int = 0

    def add(self, letters: int, last: int) -> None:
        self.letters += letters
        self.last = last


def _run_hits(
    index: Index,
    read: Read,
    sought: Motif,
    records: range,
    first: int,
    until: tuple[int, int] | None,
    limit: int,
) -> _Found:
    """As :func:`_motif_hits`, of the runs of unknown letters. A run is never parted: an
    answer that has to end within one leaves it to the next, from where it begins, unless
    the answer began there too. Then only this one can end it."""
    unknown, least = sought.unknown, sought.least
    needle, pattern = unknown * least, _UNKNOWN[unknown]
    gaps = b"-." if index.aligned else b""
    hits: list[tuple[int, int, int, str]] = []
    counted = cost = 0
    stopped: tuple[int, int] | None = None
    stop: int | None = None

    def tell(record: int, begin: int, end: int) -> None:
        nonlocal counted
        if begin >= 0 and (stop is None or begin < stop):
            counted += 1
            if len(hits) < limit:
                hits.append((record, begin + 1, end + 1, "+"))

    since = time.monotonic()
    for record in records:
        column = first if record == records.start else 0
        stop = until[1] if until and until[0] == record else None
        # a run that goes on from before the first column was told, if at all, there
        passed = column > 0 and _follows(index, read, record, column, unknown, gaps)
        run: _Run | None = None
        cost += _LEAST_CHARGE
        for letters, taken, last in _record_letters(index, read, record, column):
            piece = _Piece(record, ([], b""), letters, column, gaps)
            column += len(letters)
            cost += taken
            body = piece.letters.upper()
            if body:
                size = len(body)
                lead = size - len(body.lstrip(unknown))
                if lead:
                    run = run or _Run(-1 if passed else piece.column(0))
                    run.add(lead, piece.column(lead - 1))
                passed = False
                if lead < size:
                    if run and run.letters >= least:
                        tell(record, run.first, run.last)
                    run = None
                    tail = size - len(body.rstrip(unknown))
                    # within the block, the runs that are long enough, found at once
                    at = body.find(needle, lead, size - tail)
                    while at >= 0:
                        match = pattern.match(body, at)
                        assert match
                        tell(record, piece.column(at), piece.column(match.end() - 1))
                        cost += _RUN_CHARGE
                        at = body.find(needle, match.end(), size - tail)
                    if tail:
                        run = _Run(piece.column(size - tail))
                        run.add(tail, piece.column(size - 1))
            if last and run:
                if run.letters >= least:
                    tell(record, run.first, run.last)
                run = None
            cost += piece.cost()
            since = _rest(since)
            # nothing more is wanted where no run that began before "until" goes on
            going = run is not None and stop is not None and 0 <= run.first < stop
            if stop is not None and column >= stop and not going:
                break
            if cost < MOST_SEARCHED:
                continue
            if last:
                if record + 1 < records.stop:
                    stopped = record + 1, 0
            else:
                at = run.first if run and run.first >= 0 else column
                if record == records.start and at <= first:
                    continue  # nothing is done yet that "next" could leave behind
                stopped = record, at
            break
        if stopped:
            break
    return hits, counted, stopped


def _follows(
    index: Index, read: Read, record: int, column: int, unknown: bytes, gaps: bytes
) -> bool:
    """Whether the letter before ``column`` of ``record``, gaps passed over, is
    ``unknown``."""
    column = min(column, index.lengths[record])
    back = 1
    while column:
        start = max(column - back, 0)
        found, wanted = b"", column - start
        for letters, _, _ in _record_letters(index, read, record, start):
            found = letters[:wanted].translate(None, gaps)[-1:] or found
            wanted -= len(letters)
            if wanted <= 0:
                break
        if found or not start:
            return found.upper() == unknown
        back *= 4096
    return False


class _Ahead:
    """Reads of short records one after another, from a chunk that is read at once."""

    def __init__(self, read: Read) -> None:
        self._read = read
        self._at = 0
        self._data = b""

    def read(self, at: int, size: int) -> bytes:
        start = at - self._at
        if start < 0 or start + size > len(self._data):
            if size >= _BLOCK:
                return self._read(at, size)
            self._at, start = at, 0
            self._data = self._read(at, _CHUNK)
        return self._data[start : start + size]
