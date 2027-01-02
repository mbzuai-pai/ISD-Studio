"""What a NumPy file (``.npy``, ``.npz``) or a Safetensors file holds: its arrays, some
values of one, and what all the values of one come to
(``docs/design/workspace-protocol-details.md``, "Arrays").

Every file here is taken to be made to do harm. Nothing is unpickled: a NumPy header is
read as a literal, and only where it is nothing but one, an array of Python objects is
listed and not opened, and no file of a ``.npz`` is written. A file is read in pieces and
never whole. What is not read is refused with an :class:`ArrayError`, whose sentences say
what to do.

Who gives a stream here may refuse to read on, to end the work: its ``read`` then raises,
and is called also, for no bytes, where what is read next comes from memory.
"""

import ast
import errno
import itertools
import json
import math
import operator
import re
import struct
import sys
import time
import zipfile
import zlib
from array import array
from collections import Counter
from collections.abc import Callable, Container, Iterable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from decimal import ROUND_CEILING, Context, Decimal
from functools import lru_cache, partial
from typing import IO, Any, Final, Literal

__all__ = [
    "BINS",
    "MAX_BYTES",
    "MOST_LISTED",
    "MOST_READ",
    "MOST_SUMMED",
    "MOST_VALUES",
    "SUFFIXES",
    "ArrayError",
    "Cells",
    "Entry",
    "Index",
    "Summary",
    "cells",
    "entry",
    "index",
    "passes_over",
    "shortest",
    "summary",
    "too_large",
    "uncelled",
    "unsummed",
    "window",
]

MAX_BYTES: Final = 4 << 30
SUFFIXES: Final = (".npy", ".npz", ".safetensors")
MOST_LISTED: Final = 10_000
MOST_VALUES: Final = 20_000
"""Values of one window, and cells of one."""
MOST_READ: Final = 1 << 24
"""Values that are gone through for the cells of one answer."""
MOST_SUMMED: Final = 250_000_000
"""An array of more values has no summary."""
BINS: Final = 40
LONGEST_NAME: Final = 1_000
MOST_AXES: Final = 64  # as NumPy has it
_MOST_SAID: Final = 1 << 53
"""The most values of an array whose bytes do not say how many it has: a window holds
larger numbers wrongly."""
# The .npy header, as NumPy writes it, and the Safetensors one, which may be 100 MB.
_LONGEST_HEADER: Final = 1 << 16
_LONGEST_JSON: Final = 16 << 20
# Parsed, a header takes many times its length, so how much it holds is bounded too.
_MOST_TENSORS: Final = 100_000
# A .npz is a zip: its list of members, which is read into memory, how many there may be,
# and what they may grow to, one and all together.
_LARGEST_DIRECTORY: Final = 8 << 20
_MOST_MEMBERS: Final = 100_000
_LARGEST_MEMBER: Final = MAX_BYTES
_LARGEST_TOGETHER: Final = 4 * MAX_BYTES
_TIME_TO_LIST: Final = 30.0
_TIME_TO_UNPACK: Final = 120.0
"""Seconds for the headers of a .npz, and for one pass over a member that is packed."""
_PIECE: Final = 1 << 16
"""Values worked on at a time: no step then holds Python's lock for long."""
# A read lets go of that lock at each step of the database and of the disk, and beside a
# summary, which lets go of it for neither, has it back only milliseconds later each time:
# a window of values then takes a quarter of a second and not a few thousandths. So a
# summary stands still for a moment after each while of work.
_WORKING: Final = 0.01
_PAUSE: Final = 0.001
_STEP: Final = 1 << 20
"""Bytes that are unpacked at a time on the way to those wanted."""
_NULS: Final = bytes(_STEP)
_GAP: Final = 1 << 12
"""Values of a window that lie closer than this many bytes are read at once."""
_SPAN: Final = 1 << 20
"""Bytes that are read at a time for cells; four times as many where a line has at least
``_MANY`` cells, each of which has a few values in every span."""
_MANY: Final = 1_000
_MOST_NOTED: Final = 3
_LONGEST_TEXT: Final = 2_000
_ALL_TEXT: Final = 2_000_000
"""Characters of one value of text in a window, and of the texts of a window about: which
one value may all have where it is asked for alone."""
_LOOKED_BEHIND: Final = 1 << 26
"""Bytes behind the NULs at which the parts read of texts end, in a window of several: to
tell texts that go on from the padding of short ones."""
_MOST_PAIRS: Final = 200
_LONGEST_KEY: Final = 200
_LONGEST_VALUE: Final = 4_000
_ALL_METADATA: Final = 1 << 16

_SAVE: Final = "Save the array again with numpy.save."
_NOT_NUMPY: Final = "This file does not begin as a .npy file does, so it is not read. "
_NOT_PLAIN: Final = (
    "The header of this array is not a plain list of its type and shape, so Studio does "
    "not read it. " + _SAVE
)
_UNKNOWN_TYPE: Final = (
    "The header of this array names a type that Studio does not know. " + _SAVE
)
_CUT: Final = (
    "The array is shorter than its header says: the file is damaged or was cut off. "
    "Write it again."
)
_OBJECTS: Final = (
    "This array holds Python objects. Studio does not open them, since reading one can "
    "run code. Save it again as numbers or text."
)
_DAMAGED_NPZ: Final = (
    "This is not a .npz file, or it is damaged. Save it again with numpy.savez."
)
_TOO_MANY: Final = (
    "This .npz file has too many files in it to be read. Save fewer arrays in one file."
)
_TOO_SLOW: Final = (
    "Unpacking this file takes too long, so it is not read. Save the array without "
    "packing it, with numpy.save."
)
_TOO_GROWN: Final = (
    "This file grows to more than is read when it is unpacked. Save a part of it."
)
_TOO_MANY_TENSORS: Final = (
    "The header of this file holds too much to be read. Write the arrays in several "
    "files."
)
_DAMAGED_TENSORS: Final = (
    "This is not a .safetensors file, or its header is damaged. Write it again."
)
_TOO_LONG: Final = (
    "The header of this array gives it more values than any file can hold, so it is not "
    "read. Write it again."
)
_ROTTEN: Final = (
    "The values of this array are not those that were written: the checksum of the .npz "
    "file differs. Save the file again, or copy it again from where it came."
)
_MISPLACED: Final = (
    "The header of this file does not fit its data: an array lies outside the file or "
    "over another one, or has the wrong length. Write the file again."
)
_TWICE: Final = (
    "This file names an array twice, so it is not read. Write it again with different "
    "names."
)


class ArrayError(ValueError):
    """A file, or an array in one, that is not read; the text is for the person."""


def too_large(size: int) -> str:
    return (
        f"The file has {size:,} bytes, more than the {MAX_BYTES:,} "
        f"({MAX_BYTES >> 30} GiB) that are read as arrays. Save a part of it, or save "
        "it in several files."
    )


@dataclass(frozen=True)
class Kind:
    """A kind of value."""

    name: str
    """In the usual words, as ``float32``."""
    size: int | None
    """The bytes of one value in the file; null where that is not known."""
    code: str = ""
    """How values are read; empty where they are not."""
    unknown: bool = False
    """Whether it is a type of a Safetensors file that Studio does not know."""


def _numbers_of(*codes: str) -> dict[str, Kind]:
    names = {"b": "bool", "i": "int", "u": "uint", "f": "float", "c": "complex"}
    return {
        code: Kind(
            "bool" if code == "b1" else f"{names[code[0]]}{8 * int(code[1:])}",
            int(code[1:]),
            code,
        )
        for code in codes
    }


_NUMBERS: Final = _numbers_of(
    *("b1", "i1", "i2", "i4", "i8", "u1", "u2", "u4", "u8", "f2", "f4", "f8"),
    *("c8", "c16"),
)
_BFLOAT16: Final = Kind("bfloat16", 2, "bf16")
_OBJECT: Final = Kind("object", None)
# NumPy's numbers of more bytes than Python has.
_WIDE: Final = {
    "f12": Kind("float96", 12),
    "f16": Kind("float128", 16),
    "c24": Kind("complex192", 24),
    "c32": Kind("complex256", 32),
}
_TIMES: Final = {"M8": "datetime64", "m8": "timedelta64"}
# How Safetensors names them.
_TENSORS: Final = {
    "BOOL": _NUMBERS["b1"],
    "I8": _NUMBERS["i1"],
    "I16": _NUMBERS["i2"],
    "I32": _NUMBERS["i4"],
    "I64": _NUMBERS["i8"],
    "U8": _NUMBERS["u1"],
    "U16": _NUMBERS["u2"],
    "U32": _NUMBERS["u4"],
    "U64": _NUMBERS["u8"],
    "F16": _NUMBERS["f2"],
    "BF16": _BFLOAT16,
    "F32": _NUMBERS["f4"],
    "F64": _NUMBERS["f8"],
    "C64": _NUMBERS["c8"],
}
# Those of them that are listed and not read, with the bits of one value.
_SHORT: Final = {
    "F8_E4M3": ("float8_e4m3", 8),
    "F8_E5M2": ("float8_e5m2", 8),
    "F8_E4M3FN": ("float8_e4m3fn", 8),
    "F8_E4M3FNUZ": ("float8_e4m3fnuz", 8),
    "F8_E5M2FNUZ": ("float8_e5m2fnuz", 8),
    "F8_E4M3B11FNUZ": ("float8_e4m3b11fnuz", 8),
    "F8_E8M0": ("float8_e8m0", 8),
    "F6_E2M3FN": ("float6_e2m3fn", 6),
    "F6_E3M2FN": ("float6_e3m2fn", 6),
    "F4": ("float4", 4),
}


@dataclass
class Entry:
    """One array, and where its values are."""

    name: str
    kind: Kind
    shape: tuple[int, ...]
    bytes: int | None = None
    """Of its values in the file, unpacked; null where that is not known."""
    fortran: bool = False
    """Whether the first axis is the fastest, and not the last."""
    big: bool = False
    """Whether its numbers begin with their largest byte."""
    start: int = 0
    """Where its values begin: in the file, or in ``member`` unpacked."""
    member: str | None = None
    """The packed member of a ``.npz`` that holds it."""
    held: int = 0
    """The bytes of all of its member of a ``.npz``, unpacked; 0 elsewhere."""
    stored: tuple[int, int] | None = None
    """Of a member that is stored as it is: where it begins and its checksum."""

    @property
    def size(self) -> int:
        return math.prod(self.shape)


@dataclass
class Summary:
    """What all the values of one array come to."""

    nan: int = 0
    infinite: int = 0
    zero: int = 0
    least: str | None = None
    greatest: str | None = None
    mean: float | None = None
    spread: float | None = None
    bins: list[int] = field(default_factory=list)
    first_nan: list[int] | None = None
    """Where the first value that is no number stands, in C order: the place on each
    axis."""
    first_infinite: list[int] | None = None
    first_least: list[int] | None = None
    """The same of the first value that is ``least``; of zeros, whatever their sign."""
    first_greatest: list[int] | None = None


@dataclass
class Index:
    """What one content of a file holds."""

    format: str
    content: str
    """The hash of the bytes that were read."""
    arrays: dict[str, Entry]
    """By name, in the order of the file; of a ``.npz``, the first ones alone."""
    further: dict[str, str] = field(default_factory=dict)
    """The members of a ``.npz`` that are not listed, by the names of their arrays."""
    more: int = 0
    """The arrays that are not listed."""
    metadata: dict[str, str] = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)

    def listed(self) -> list[Entry]:
        return list(itertools.islice(self.arrays.values(), MOST_LISTED))


def index(stream: IO[bytes], size: int, suffix: str, content: str) -> Index:
    """What the file of ``stream``, of ``size`` bytes whose hash is ``content``, holds.
    ``suffix`` says how its bytes are read."""
    stream.seek(0)
    if suffix == ".npz":
        return _packed_index(stream, size, content)
    if suffix == ".safetensors":
        return _tensor_index(stream, size, content)
    found = _numpy("", stream)
    after = size - found.start
    notes = []
    if found.bytes is not None:
        if found.bytes > after:
            raise ArrayError(_CUT)
        if found.bytes < after:
            notes.append(
                "The file holds more after this array, and only this one is shown. Save "
                "several arrays in one file with numpy.savez."
            )
    return Index("npy", content, {"": found}, notes=notes)


# NumPy ------------------------------------------------------------------------------

_MAGIC: Final = b"\x93NUMPY"
# What a header of a type and a shape is made of: no name, sign or operator.
_STRING: Final = r"""'(?:[^'\\\r\n]++|\\.)*+'|"(?:[^"\\\r\n]++|\\.)*+\""""
_STRINGS: Final = re.compile(_STRING)
_PLAIN: Final = re.compile(rf"(?:{_STRING}|True|False|[0-9]++|[{{}}\[\](),: \n]++)*+")
_DEEPEST: Final = 16
_TYPE: Final = re.compile(r"([<>|=]?)([A-Za-z])([0-9]{0,9})(\[[0-9]*[A-Za-zμ]+\])?")


def _numpy(name: str, stream: IO[bytes]) -> Entry:
    """The array of the ``.npy`` file that ``stream`` is at the beginning of; ``start`` is
    the length of its header."""
    first = stream.read(8)
    if first[:6] != _MAGIC or len(first) < 8:
        raise ArrayError(_NOT_NUMPY + _SAVE)
    version = (first[6], first[7])
    if version not in ((1, 0), (2, 0), (3, 0)):
        raise ArrayError(
            f"This .npy file is of version {version[0]}.{version[1]}, which Studio "
            "does not read. " + _SAVE
        )
    width = 2 if version == (1, 0) else 4
    counted = stream.read(width)
    length = int.from_bytes(counted, "little")
    if len(counted) < width:
        raise ArrayError(_CUT)
    if length > _LONGEST_HEADER:
        raise ArrayError(
            f"The header of this array is longer than {_LONGEST_HEADER >> 10} KiB, so it "
            "is not read. " + _SAVE
        )
    header = stream.read(length)
    if len(header) < length:
        raise ArrayError(_CUT)
    try:
        text = header.decode("utf-8" if version == (3, 0) else "latin-1")
    except UnicodeDecodeError:
        raise ArrayError(_NOT_PLAIN) from None
    said = _literal(text.strip(" \n"))
    shape, fortran = said["shape"], said["fortran_order"]
    if type(fortran) is not bool or type(shape) is not tuple or not _whole(shape):
        raise ArrayError(_NOT_PLAIN)
    kind, big = _kind(said["descr"])
    if not kind.size and math.prod(shape) > _MOST_SAID:  # which no length can refute
        raise ArrayError(_TOO_LONG)
    size = None if kind.size is None else math.prod(shape) * kind.size
    start = 8 + width + length
    return Entry(name, kind, shape, size, fortran, big, start)


def _literal(text: str) -> dict[str, Any]:
    """The three things that a header says, where it is a literal and no code."""
    if not _PLAIN.fullmatch(text):
        raise ArrayError(_NOT_PLAIN)
    deep = 0
    for mark in _STRINGS.sub("", text):
        if mark in "([{":
            deep += 1
            if deep > _DEEPEST:
                raise ArrayError(_NOT_PLAIN)
        elif mark in ")]}":
            deep -= 1
    try:
        said = ast.literal_eval(text)
    except (ValueError, SyntaxError, TypeError, MemoryError, RecursionError):
        raise ArrayError(_NOT_PLAIN) from None
    if type(said) is not dict or said.keys() != {"descr", "fortran_order", "shape"}:
        raise ArrayError(_NOT_PLAIN)
    return said


def _whole(numbers: Sequence[object], most: int = MOST_AXES) -> bool:
    """Whether these are the sizes of axes, or places: whole and not negative."""
    return len(numbers) <= most and all(
        type(number) is int and 0 <= number < 1 << 63 for number in numbers
    )


def _kind(said: object) -> tuple[Kind, bool]:
    """The kind that ``descr`` names, and whether its largest byte comes first."""
    if type(said) is list:
        size, objects = _record(said, 0)
        return (_OBJECT if objects else Kind("record", size)), False
    found = _TYPE.fullmatch(said) if type(said) is str else None
    if found is None:
        raise ArrayError(_UNKNOWN_TYPE)
    order, letter, digits, unit = found.groups()
    big = order == ">"
    if letter == "O":
        return _OBJECT, False
    if not digits:
        raise ArrayError(_UNKNOWN_TYPE)
    code, size = letter + digits, int(digits)
    if code in _TIMES:
        return Kind(_TIMES[code], size), big
    if unit is None:
        if letter == "S":
            return Kind("text", size, "S"), big
        if letter == "U":
            return Kind("text", 4 * size, "U"), big
        if letter == "V":
            return Kind("record", size), big
        if code in _NUMBERS:
            return _NUMBERS[code], big
        if code in _WIDE:
            return _WIDE[code], big
    raise ArrayError(_UNKNOWN_TYPE)


def _record(fields: list[object], deep: int) -> tuple[int, bool]:
    """The bytes of one record, and whether any of it is a Python object."""
    total, objects = 0, False
    for one in fields:
        if type(one) is not tuple or len(one) not in (2, 3) or deep > _DEEPEST // 2:
            raise ArrayError(_UNKNOWN_TYPE)
        form = one[1]
        if type(form) is list:
            size, held = _record(form, deep + 1)
        else:
            kind = _kind(form)[0]
            size, held = kind.size or 0, kind is _OBJECT
        times = one[2] if len(one) == 3 else ()
        times = (times,) if type(times) is int else times
        if type(times) is not tuple or not _whole(times):
            raise ArrayError(_UNKNOWN_TYPE)
        total += size * math.prod(times)
        objects = objects or held
        if total > MAX_BYTES:
            raise ArrayError(_UNKNOWN_TYPE)
    return total, objects


# A .npz -----------------------------------------------------------------------------


class _Limited:
    """A zip file as ``zipfile`` may read it: never much at once. It reads the list of
    the members in one piece, which a file can make as long as itself."""

    def __init__(self, stream: IO[bytes], size: int) -> None:
        self._stream = stream
        self._size = size
        self.failed: OSError | None = None
        """What the disk said where it could not be read, which ``zipfile`` takes for a
        fault of the file in some places."""

    def read(self, count: int | None = None) -> bytes:
        if count is None or count < 0:
            count = max(self._size - self._stream.tell(), 0)
        if count > _LARGEST_DIRECTORY:
            raise ArrayError(_TOO_MANY)
        try:
            return self._stream.read(count)
        except OSError as exc:
            self.failed = exc
            raise

    def seek(self, offset: int, whence: int = 0) -> int:
        return self._stream.seek(offset, whence)

    def tell(self) -> int:
        return self._stream.tell()

    def seekable(self) -> bool:
        return True


# What ``zipfile`` and ``zlib`` raise of a file that is not what it says.
_BROKEN: Final = (
    zipfile.BadZipFile,
    zlib.error,
    struct.error,
    EOFError,
    KeyError,
    NotImplementedError,
    OverflowError,
    RuntimeError,
    ValueError,
)


@contextmanager
def _zip(stream: IO[bytes], size: int) -> Iterator[zipfile.ZipFile]:
    limited = _Limited(stream, size)
    try:
        with zipfile.ZipFile(limited) as found:
            yield found
    except ArrayError:
        raise
    except _BROKEN as exc:
        if limited.failed is not None:  # which says nothing of the file
            raise limited.failed from exc
        # which zipfile raises where a member is read to its end and does not add up
        rotten = isinstance(exc, zipfile.BadZipFile) and str(exc).startswith("Bad CRC")
        raise ArrayError(_ROTTEN if rotten else _DAMAGED_NPZ) from exc
    except OSError as exc:
        # of a seek, it is a place before the beginning of the file
        if exc.errno != errno.EINVAL or limited.failed is not None:
            raise
        raise ArrayError(_DAMAGED_NPZ) from exc


def _packed_index(stream: IO[bytes], size: int, content: str) -> Index:
    with _zip(stream, size) as found:
        members = found.infolist()
        if len(members) > _MOST_MEMBERS:
            raise ArrayError(_TOO_MANY)
        if sum(one.file_size for one in members) > _LARGEST_TOGETHER:
            raise ArrayError(_TOO_GROWN)
        if len({one.filename for one in members}) < len(members):
            raise ArrayError(_TWICE)
        for one in members:
            if one.flag_bits & 1:
                raise ArrayError(
                    f"This .npz file holds {_quoted(one.filename)} encrypted, so it is "
                    "not read. Save the arrays again with numpy.savez."
                )
            if one.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise ArrayError(
                    f"This .npz file holds {_quoted(one.filename)} packed in a way "
                    "that Studio does not read. Save the arrays again with "
                    "numpy.savez_compressed."
                )
        arrays: dict[str, Entry] = {}
        others: list[str] = []
        unread: list[str] = []
        further: dict[str, str] = {}
        long = 0
        deadline = time.monotonic() + _TIME_TO_LIST
        for one in members:
            if one.is_dir():
                continue
            if not one.filename.endswith(".npy"):
                others.append(one.filename)
                continue
            name = one.filename.removesuffix(".npy")
            if len(name) > LONGEST_NAME:
                long += 1
                continue
            if len(arrays) + len(unread) >= MOST_LISTED:
                further[name] = one.filename
                continue
            if time.monotonic() > deadline:
                raise ArrayError(_TOO_SLOW)
            try:
                arrays[name] = _member(found, stream, size, name, one)
            except ArrayError as exc:
                unread.append(f"{_quoted(name)} is left out. {exc}")
    notes = unread[:_MOST_NOTED]
    if len(unread) > _MOST_NOTED:
        notes.append(f"{len(unread) - _MOST_NOTED:,} more arrays are left out too.")
    if others:
        named = ", ".join(map(_quoted, others[:_MOST_NOTED]))
        if len(others) > _MOST_NOTED:
            named += f" and {len(others) - _MOST_NOTED:,} more"
        notes.append(f"Left out, as they are no arrays (.npy): {named}.")
    notes += _unlisted(len(further), long)
    return Index("npz", content, arrays, further, len(further), notes=notes)


def _member(
    found: zipfile.ZipFile,
    stream: IO[bytes],
    size: int,
    name: str,
    info: zipfile.ZipInfo,
) -> Entry:
    """The array of one member, from its header."""
    try:
        with found.open(info) as member:
            one = _numpy(name, member)
    except ArrayError:
        raise
    except _BROKEN as exc:
        raise ArrayError("It is damaged. Save the file again.") from exc
    end = one.start + (one.bytes or 0)
    if end > _LARGEST_MEMBER:
        raise ArrayError(_TOO_GROWN)
    if end > info.file_size:
        raise ArrayError(_CUT)
    one.held = info.file_size
    if info.compress_type != zipfile.ZIP_STORED:
        one.member = info.filename
        return one
    # Where it is stored as it is, its values are read from the file itself.
    stream.seek(info.header_offset)
    local = stream.read(30)
    begins = info.header_offset + 30
    begins += int.from_bytes(local[26:28], "little")
    begins += int.from_bytes(local[28:30], "little")
    if info.compress_size != info.file_size or begins + info.file_size > size:
        raise ArrayError(_CUT)
    one.start += begins
    one.stored = begins, info.CRC
    return one


def entry(stream: IO[bytes], size: int, found: Index, name: str) -> Entry | None:
    """The array ``name`` of the file, listed or not; None where it has none."""
    one = found.arrays.get(name)
    member = found.further.get(name)
    if one is not None or member is None:
        return one
    with _zip(stream, size) as opened:
        return _member(opened, stream, size, name, opened.getinfo(member))


# Safetensors ------------------------------------------------------------------------


class _Twice(Exception):
    pass


def _once(pairs: list[tuple[str, object]]) -> dict[str, object]:
    found = dict(pairs)
    if len(found) < len(pairs):
        raise _Twice
    return found


def _tensor_index(stream: IO[bytes], size: int, content: str) -> Index:
    first = stream.read(8)
    length = int.from_bytes(first, "little")
    if len(first) < 8:
        raise ArrayError(_DAMAGED_TENSORS)
    if length > _LONGEST_JSON:
        raise ArrayError(
            f"The header of this file is longer than {_LONGEST_JSON >> 20} MiB, the most "
            "that Studio reads. Write the arrays in several files."
        )
    if 8 + length > size:
        raise ArrayError(_DAMAGED_TENSORS)
    raw = stream.read(length)
    # each array is an object with two lists, and a comma parts one thing from the next
    held = raw.count(b"{") + raw.count(b"[")
    if held > 4 * _MOST_TENSORS or raw.count(b",") > 12 * _MOST_TENSORS:
        raise ArrayError(_TOO_MANY_TENSORS)
    try:
        header = json.loads(raw.decode("utf-8"), object_pairs_hook=_once)
    except _Twice:
        raise ArrayError(_TWICE) from None
    except (ValueError, RecursionError):
        raise ArrayError(_DAMAGED_TENSORS) from None
    if type(header) is not dict:
        raise ArrayError(_DAMAGED_TENSORS)
    said = header.pop("__metadata__", {})
    if len(header) > _MOST_TENSORS:
        raise ArrayError(_TOO_MANY_TENSORS)
    data = size - 8 - length
    arrays: dict[str, Entry] = {}
    taken: list[tuple[int, int]] = []
    long = 0
    for name, told in header.items():
        if type(told) is not dict:
            raise ArrayError(_DAMAGED_TENSORS)
        form, shape, offsets = map(told.get, ("dtype", "shape", "data_offsets"))
        if (
            type(form) is not str
            or not 0 < len(form) <= 32
            or type(shape) is not list
            or not _whole(shape)
            or type(offsets) is not list
            or len(offsets) != 2
            or not _whole(offsets)
        ):
            raise ArrayError(_DAMAGED_TENSORS)
        begin, end = offsets
        if not begin <= end <= data:
            raise ArrayError(_MISPLACED)
        kind, bits = _TENSORS.get(form), None
        if kind is not None:
            bits = 8 * (kind.size or 0)
        elif form in _SHORT:
            named, bits = _SHORT[form]
            kind = Kind(named, bits // 8 if bits == 8 else None)
        else:  # one that came after this was written: its length cannot be checked
            kind = Kind(_clean(form), None, unknown=True)
        if bits is None and math.prod(shape) > _MOST_SAID:
            raise ArrayError(_TOO_LONG)
        if bits is not None and end - begin != (math.prod(shape) * bits + 7) // 8:
            raise ArrayError(_MISPLACED)
        taken.append((begin, end))
        name = _clean(name)
        if len(name) > LONGEST_NAME:
            long += 1
            continue
        if name in arrays:
            raise ArrayError(_TWICE)
        arrays[name] = Entry(
            name, kind, tuple(shape), end - begin, start=8 + length + begin
        )
    reached = 0
    for begin, end in sorted(taken):
        if begin < reached and end > begin:
            raise ArrayError(_MISPLACED)
        reached = max(reached, end)
    metadata, some = _metadata(said)
    notes = _unlisted(max(len(arrays) - MOST_LISTED, 0), long)
    if some:
        notes.append("Some of the metadata is not shown: there is too much of it.")
    more = max(len(arrays) - MOST_LISTED, 0)
    return Index(
        "safetensors", content, arrays, more=more, metadata=metadata, notes=notes
    )


def _metadata(said: object) -> tuple[dict[str, str], bool]:
    """The text pairs of the header, and whether any of it is left out."""
    if type(said) is not dict:
        return {}, True
    kept: dict[str, str] = {}
    room, some = _ALL_METADATA, False
    for key, value in said.items():
        if (
            type(value) is not str
            or len(key) > _LONGEST_KEY
            or len(value) > _LONGEST_VALUE
            or len(key) + len(value) > room
            or len(kept) >= _MOST_PAIRS
        ):
            some = True
            continue
        room -= len(key) + len(value)
        kept[_clean(key)] = _clean(value)
    return kept, some


def _clean(text: str) -> str:
    """``text``, without the halves of characters that JSON can name and an answer
    cannot hold."""
    return text.encode("utf-8", "replace").decode("utf-8")


def _unlisted(more: int, long: int) -> list[str]:
    notes = []
    if more:
        notes.append(
            f"{more:,} more arrays are not listed: a list has at most {MOST_LISTED:,}."
        )
    if long:
        notes.append(
            f"{long:,} arrays are left out, as their names have more than "
            f"{LONGEST_NAME:,} characters."
        )
    return notes


def _quoted(name: str) -> str:
    return f"“{name if len(name) <= 60 else name[:59] + '…'}”"


# Values -----------------------------------------------------------------------------


class _Stored:
    """Values that stand in the file as they are, from ``start`` on."""

    def __init__(self, stream: IO[bytes], start: int) -> None:
        self._stream = stream
        self._start = start

    def at(self, offset: int, count: int) -> bytes:
        self._stream.seek(self._start + offset)
        data = self._stream.read(count)
        if len(data) < count:
            raise ArrayError(_CUT)
        return data

    def rest(self) -> None:
        """Nothing: the checksum of a member that is stored is compared by itself."""


class _Unpacked:
    """The same of a packed member: what stands before is unpacked and left, so the
    places asked for go up. The time that unpacking takes is counted, and not that of what
    is done with the values in between: the processor's for this thread, since by the clock
    each step also waits for Python's lock, and beside one busy thread counts thirty
    times as much."""

    def __init__(self, member: IO[bytes], start: int, stream: IO[bytes]) -> None:
        self._member = member
        self._start = start
        self._stream = stream
        self._at = 0
        self._taken = 0.0

    def at(self, offset: int, count: int) -> bytes:
        skip = self._start + offset - self._at
        while skip:
            passed = len(self._read(min(skip, _STEP)))
            if not passed:
                raise ArrayError(_CUT)
            skip -= passed
        data = self._read(count)
        if len(data) < count:
            raise ArrayError(_CUT)
        return data

    def rest(self) -> None:
        """Unpack what is left of the member, if anything: at its end ``zipfile``
        compares the checksum."""
        while self._read(_STEP):
            pass

    def _read(self, count: int) -> bytes:
        # Much can come from little of the file: the stream is asked whether to go on.
        self._stream.read(0)
        if self._taken > _TIME_TO_UNPACK:
            raise ArrayError(_TOO_SLOW)
        begun = time.thread_time()
        data = self._member.read(count)
        self._taken += time.thread_time() - begun
        self._at += len(data)
        return data


_Source = _Stored | _Unpacked


@contextmanager
def _data(stream: IO[bytes], size: int, one: Entry) -> Iterator[_Source]:
    if one.member is None:
        yield _Stored(stream, one.start)
        return
    with _zip(stream, size) as found, found.open(one.member) as member:
        yield _Unpacked(member, one.start, stream)


def unsummed(one: Entry) -> str | None:
    """Why there is no summary of the array, and for records no values either; None
    where there is one. Raises where no value of it is shown."""
    code = one.kind.code
    if one.kind is _OBJECT:
        raise ArrayError(_OBJECTS)
    if one.kind.name == "record":
        return (
            "Studio lists records, but does not show their values. Save the field that "
            "you want as an array of its own."
        )
    if one.kind.unknown:
        raise ArrayError(
            f"Studio does not know the type {_quoted(one.kind.name)} that this file "
            "gives the array, so it does not show its values. Write the file with one "
            "of the types of Safetensors, as F32."
        )
    if not code:
        wanted = {"datetime64": "int64", "timedelta64": "int64"}
        wanted |= {"float96": "float64", "float128": "float64"}
        wanted |= {"complex192": "complex128", "complex256": "complex128"}
        raise ArrayError(
            f"Studio does not show the values of {one.kind.name} yet. Save the array "
            f"as {wanted.get(one.kind.name, 'float32')} to see them."
        )
    if code in ("S", "U"):
        return "There is no summary of text."
    if code[0] == "c":
        return "There is no summary of complex numbers."
    if one.size > MOST_SUMMED:
        return (
            f"The array has more than {MOST_SUMMED:,} values, so there is no summary "
            "of it. Save a part of it to have one."
        )
    return None


def window(
    stream: IO[bytes],
    size: int,
    one: Entry,
    at: Sequence[int],
    rows: range,
    columns: range,
    alone: bool = False,
) -> tuple[list[list[str]], int | None]:
    """The values at ``rows`` of the axis before the last and ``columns`` of the last,
    where ``at`` fixes the others; and where texts among them are cut, the number of
    characters that they are cut at. An array of one axis is one column, one of none is
    one value. ``alone``: the one value of the window is asked for by itself, and its
    text is given as far as that of a whole window goes."""
    if one.kind.name == "record" or not one.size:
        return [], None
    first, down, across = _frame(one, at)
    places = [first + r * down + c * across for r in rows for c in columns]
    item = one.kind.size
    assert item is not None  # every kind that is read has one
    take = item
    longest = _LONGEST_TEXT
    if one.kind.code in ("S", "U"):
        longest = min(longest, max(_ALL_TEXT // max(len(places), 1), 50))
        if alone:
            longest = _ALL_TEXT
        # A character takes 4 bytes at most, so these hold one more than are given,
        # however long the value is said to be: a text that is cut ends at a whole one.
        take = min(item, 4 * longest + 4)
    with _data(stream, size, one) as source:
        raw, longer = _gathered(source, places, item, take, item if alone else None)
    texts = _texts(one, raw, len(places), take, longer)
    cut = None
    if one.kind.code in ("S", "U") and any(len(text) > longest for text in texts):
        texts = [text[:longest] for text in texts]
        cut = longest
    width = len(columns)
    return [texts[r * width : (r + 1) * width] for r in range(len(rows))], cut


def _frame(one: Entry, at: Sequence[int]) -> tuple[int, int, int]:
    """In values from the beginning: where the first one of the two last axes stands at
    the places ``at`` of those before, what lies between two rows, and what between two
    columns."""
    strides = [0] * len(one.shape)
    step = 1
    axes = range(len(one.shape))
    for axis in axes if one.fortran else reversed(axes):
        strides[axis], step = step, step * one.shape[axis]
    first = sum(map(operator.mul, at, strides))
    down = strides[-2] if len(strides) > 1 else strides[-1] if strides else 0
    return first, down, strides[-1] if len(strides) > 1 else 0


def _gathered(
    source: _Source, places: list[int], item: int, take: int, look: int | None = None
) -> tuple[bytes, set[int]]:
    """The first ``take`` bytes of the value at each of ``places``, in their order, and
    which of these go on behind NULs at the end of that part. ``look``: how many bytes
    are read for that at most; what they do not reach counts as padding."""
    ordered = sorted(set(places))
    held: dict[int, bytes] = {}
    longer: set[int] = set()
    left = _LOOKED_BEHIND if look is None else look
    first = 0
    while first < len(ordered):
        start = ordered[first] * item
        last = first
        while last + 1 < len(ordered):
            following = ordered[last + 1] * item
            if following - ordered[last] * item - take > _GAP:
                break
            if following + take - start > _STEP:
                break
            last += 1
        data = source.at(start, ordered[last] * item + take - start)
        for place in ordered[first : last + 1]:
            begins = place * item - start
            held[place] = data[begins : begins + take]
            if take == item or any(held[place][-4:]):
                continue
            behind = data[begins + take : begins + item]  # of all but the last
            offset = place * item + take + len(behind)
            while _NULS.startswith(behind) and offset < (place + 1) * item and left > 0:
                behind = source.at(offset, min((place + 1) * item - offset, _STEP))
                offset += len(behind)
                left -= len(behind)
            if not _NULS.startswith(behind):
                longer.add(place)
        first = last + 1
    return b"".join(held[place] for place in places), {
        number for number, place in enumerate(places) if place in longer
    }


# The letters by which ``array`` reads them; those of two bytes, by their bits.
_LETTERS: Final = {
    "i1": "b",
    "u1": "B",
    "i2": "h",
    "u2": "H",
    "i4": "i",
    "u4": "I",
    "i8": "q",
    "u8": "Q",
    "f2": "H",
    "bf16": "H",
    "f4": "f",
    "f8": "d",
    "c8": "f",
    "c16": "d",
}


def _read_as(raw: bytes, letter: str, big: bool) -> "array[Any]":
    numbers: array[Any] = array(letter)
    numbers.frombytes(raw)
    if big != (sys.byteorder == "big"):
        numbers.byteswap()
    return numbers


def _texts(
    one: Entry, raw: bytes, count: int, take: int, longer: Container[int] = ()
) -> list[str]:
    """The texts of ``count`` values of ``take`` bytes each. NULs at the end of a text are
    its padding, but not of those that are ``longer`` than what was read of them."""
    code = one.kind.code
    if code == "b1":
        return ["true" if byte else "false" for byte in raw]
    if code in ("S", "U"):
        coding = "utf-8" if code == "S" else "utf-32-be" if one.big else "utf-32-le"
        parts = (raw[at * take : (at + 1) * take] for at in range(count))
        texts = (part.decode(coding, "replace") for part in parts)
        return [
            text if at in longer else text.rstrip("\0") for at, text in enumerate(texts)
        ]
    numbers = _read_as(raw, _LETTERS[code], one.big)
    if code in ("f2", "bf16"):
        return [_half(code, bits) for bits in numbers]
    if code == "f4":
        return [_single(number) for number in numbers]
    if code[0] == "c":
        write = _single if code == "c8" else repr
        halves = iter(numbers)
        return [
            _complex(write(real), write(other)) for real, other in zip(halves, halves)
        ]
    return [repr(number) for number in numbers]


def _complex(real: str, imaginary: str) -> str:
    sign = "" if imaginary.startswith("-") else "+"
    return f"{real}{sign}{imaginary}j"


# Cells ------------------------------------------------------------------------------
# A window of more values than can be shown, in cells: of each the least and the greatest
# finite value, so that no peak is lost, the mean, since noise would look like peaks
# without it, and how many values are not finite.


@dataclass
class Cells:
    down: int
    """Rows of a cell; the last row of cells may be of fewer."""
    along: int
    """Columns of a cell; the last column of cells may be of fewer."""
    least: list[list[str | None]]
    """Row by row, written as values are; null where a cell has no finite one."""
    greatest: list[list[str | None]]
    mean: list[list[float | None]]
    """Of the finite values; of booleans the share of those that are true."""
    odd: list[list[int]]
    """How many values of each cell are nan or infinite."""


def uncelled(one: Entry) -> str | None:
    """Why the array is not shown in cells; None where it has numbers."""
    what = {"S": "text", "U": "text", "c": "complex numbers"}.get(one.kind.code[:1])
    if one.kind.name == "record":
        what = "records"
    if what is None:
        return None
    return (
        f"There are no cells of {what}, which have no least and no greatest value. "
        "Ask with “down” and “along” of 1."
    )


def passes_over(one: Entry, rows: range, columns: range) -> int:
    """About how many bytes of the file :func:`cells` goes through for the values at
    ``rows`` and ``columns``, a read of its own counted as the ``_GAP`` that it takes as
    long as: a few values can lie all over the file."""
    item = one.kind.size
    assert item is not None
    _, down, across = _frame(one, [0] * len(one.shape[:-2]))
    lines = sorted(((down, len(rows)), (across, len(columns))))  # the nearest first
    cost = whole = item  # of what is taken so far, and from its first byte to its last
    together = True
    for step, count in lines:
        if count < 2:
            cost *= count
            continue
        together = together and step * item - whole <= _GAP
        whole += (count - 1) * step * item
        cost = whole if together else count * max(cost, _GAP)
    return cost


# The bytes of a value, by how many they are, as one number that is moved and not read.
_UNSIGNED: Final[dict[int, Literal["B", "H", "I", "Q"]]] = {
    1: "B",
    2: "H",
    4: "I",
    8: "Q",
}
# The bits of the exponent in the upper byte of a float, all set where it may not be
# finite.
_EXPONENT: Final = {"f2": 0x7C, "bf16": 0x7F, "f4": 0x7F, "f8": 0x7F}


def cells(
    stream: IO[bytes],
    size: int,
    one: Entry,
    at: Sequence[int],
    rows: range,
    columns: range,
    down: int,
    along: int,
) -> Cells:
    """The values at ``rows`` and ``columns``, as :func:`window` takes them, in cells of
    ``down`` rows and ``along`` columns, of an array of which :func:`uncelled` says
    nothing. Read in the order of the file, a span at a time."""
    high = len(range(0, len(rows), down))
    if not one.size:
        return Cells(down, along, [], [], [], [])
    if not rows or not columns:
        empty: list[list[Any]] = [[] for _ in range(high)]
        return Cells(down, along, empty, empty, empty, empty)
    first, between_rows, between_columns = _frame(one, at)
    origin = first + rows.start * between_rows + columns.start * between_columns
    # The values stand in lines along the axis on which they lie nearer to one another,
    # and the lines follow one another along the other.
    downward = (len(rows), between_rows or 1, down)
    sideways = (len(columns), between_columns or 1, along)
    by_rows = len(columns) > 1 and (len(rows) == 1 or between_columns < between_rows)
    inside, outside = (sideways, downward) if by_rows else (downward, sideways)
    found = _reduced(stream, size, one, origin, inside, outside)
    if not by_rows:  # the lines were the columns
        found = tuple([list(row) for row in zip(*each)] for each in found)
    least, greatest, mean, odd = found
    written = partial(_written, one)
    return Cells(
        down,
        along,
        [[None if x is None else written(x) for x in row] for row in least],
        [[None if x is None else written(x) for x in row] for row in greatest],
        mean,
        odd,
    )


def _reduced(
    stream: IO[bytes],
    size: int,
    one: Entry,
    origin: int,
    inside: tuple[int, int, int],
    outside: tuple[int, int, int],
) -> tuple[list[list[Any]], ...]:
    """The least, greatest, mean and odd of the cells, by the cells along ``outside`` and
    within them along ``inside``; each of the two is the values of the window along its
    axis, what lies between two of them in the file, and how many make a cell. ``origin``
    is where the first value of the window stands."""
    length, step, wide = inside
    lines, stride, deep = outside
    item, code = one.kind.size, one.kind.code
    assert item is not None
    decode = _decoder(one)
    exponent = _EXPONENT.get(code)
    endless = bytes(b & exponent == exponent for b in range(256)) if exponent else b""
    upper = 0 if one.big else item - 1
    many = len(range(0, length, wide)) >= _MANY
    most = (4 * _SPAN if many else _SPAN) // item  # values that are held at a time
    # What lies between the values that are wanted is read with them where it is short,
    # and passed over where it is long; of a packed member all of it is unpacked anyway.
    one_by_one = one.member is None and (step - 1) * item > _GAP
    kept = 1 if one_by_one else step  # from one value of a line to the next, as held
    width = min(
        length, (most - 1) // kept + 1
    )  # values of a line that are held at once
    line = (width - 1) * kept + 1
    by_line = one.member is None and (stride - (width - 1) * step - 1) * item > _GAP
    apart = line if by_line else stride  # from one line to the next, as held
    shape = range(0, lines, deep), range(0, length, wide)
    least: list[list[Any]] = [[None] * len(shape[1]) for _ in shape[0]]
    greatest: list[list[Any]] = [[None] * len(shape[1]) for _ in shape[0]]
    mean: list[list[Any]] = [[None] * len(shape[1]) for _ in shape[0]]
    counted = [[0] * len(shape[1]) for _ in shape[0]]  # that the mean is of
    odd = [[0] * len(shape[1]) for _ in shape[0]]
    since = time.monotonic()
    with _data(stream, size, one) as source:
        for group, start in enumerate(shape[0]):
            end = min(start + deep, lines)
            together = 1
            if width == length:  # whole lines, as many as are held at once
                together = max((most - line) // apart + 1, 1)
            for top in range(start, end, together):
                here = min(together, end - top)
                for left in range(0, length, width):
                    right = min(left + width, length)
                    first = origin + top * stride + left * step
                    count = right - left
                    if one_by_one:
                        raw = b"".join(
                            [
                                source.at((first + j * stride + i * step) * item, item)
                                for j in range(here)
                                for i in range(count)
                            ]
                        )
                    elif by_line:
                        run = ((count - 1) * step + 1) * item
                        raw = b"".join(
                            [
                                source.at((first + j * stride) * item, run)
                                for j in range(here)
                            ]
                        )
                    else:
                        run = (here - 1) * stride + (count - 1) * step + 1
                        raw = source.at(first * item, run * item)
                    unsure = signed = False
                    if exponent:
                        bytes_of_signs = raw[upper::item]
                        unsure = 1 in bytes_of_signs.translate(endless)
                        signed = 0x80 in bytes_of_signs  # as that of -0.0 is
                    view = memoryview(raw).cast(_UNSIGNED[item])
                    for cell in range(left // wide, (right - 1) // wide + 1):
                        low = max(cell * wide, left) - left
                        past = min((cell + 1) * wide, right) - left
                        # the fewer of the lines of a cell and of its values in one
                        if here <= past - low:
                            parts = [
                                view[n + low * kept : n + (past - 1) * kept + 1 : kept]
                                for n in range(0, here * apart, apart)
                            ]
                        else:
                            parts = [
                                view[n : n + (here - 1) * apart + 1 : apart]
                                for n in range(low * kept, past * kept, kept)
                            ]
                        numbers = decode(b"".join([part.tobytes() for part in parts]))
                        if unsure and not math.isfinite(sum(numbers)):
                            finite = list(filter(math.isfinite, numbers))
                            odd[group][cell] += len(numbers) - len(finite)
                            numbers = finite
                        if numbers:
                            smallest, largest = min(numbers), max(numbers)
                            if signed and not (smallest and largest):
                                smallest, largest = _of_zeros(
                                    numbers, smallest, largest
                                )
                            held = least[group][cell]
                            if held is None or _below(smallest, held):
                                least[group][cell] = smallest
                            held = greatest[group][cell]
                            if held is None or _below(held, largest):
                                greatest[group][cell] = largest
                            before = counted[group][cell]
                            counted[group][cell] = before + len(numbers)
                            if not exponent:  # the sum as yet, which is exact
                                own = numbers
                                if code == "b1":  # bytes: any but 0 is true
                                    own = (len(numbers) - bytes(numbers).count(0),)
                                mean[group][cell] = sum(own, mean[group][cell] or 0)
                            else:
                                part = _mean(numbers, smallest, largest)
                                if before:  # by their shares, as a sum may have no end
                                    share = len(numbers) / counted[group][cell]
                                    part = (
                                        mean[group][cell] * (1 - share) + part * share
                                    )
                                mean[group][cell] = min(
                                    max(part, least[group][cell]), greatest[group][cell]
                                )
                        if time.monotonic() - since >= _WORKING:
                            time.sleep(_PAUSE)
                            since = time.monotonic()
    if not exponent:
        mean = [list(map(operator.truediv, *each)) for each in zip(mean, counted)]
    return least, greatest, mean, odd


def _mean(numbers: Sequence[float], least: float, greatest: float) -> float:
    """Of finite floats, also where their sum is more than one holds. Rounding can take it
    past their ends, and those of the largest floats past any."""
    mean = sum(numbers) / len(numbers)
    if not math.isfinite(mean):
        mean = sum(number / len(numbers) for number in numbers)
    return min(max(mean, least), greatest)


def _below(one: float, other: float) -> bool:
    """Whether ``one`` is less than ``other``, where -0.0 is less than 0.0."""
    if one or other:
        return one < other
    return math.copysign(1.0, one) < math.copysign(1.0, other)


def _of_zeros(
    numbers: Sequence[float], smallest: float, largest: float
) -> tuple[float, float]:
    """The ends of ``numbers``, of which at least one is a zero, as :func:`_below`
    orders them: ``min`` and ``max`` take whichever zero comes first."""
    signs = {math.copysign(1.0, number) for number in numbers if not number}
    if not smallest:
        smallest = -0.0 if -1.0 in signs else 0.0
    if not largest:
        largest = 0.0 if 1.0 in signs else -0.0
    return smallest, largest


def _decoder(one: Entry) -> Callable[[bytes], Sequence[Any]]:
    """What reads the numbers of the bytes of values of ``one``."""
    code, big = one.kind.code, one.big
    if code == "b1":  # any byte but 0 is true, as the least and greatest of them say
        return lambda data: data
    if code == "f2":
        order = ">" if big else "<"
        return lambda data: struct.unpack(f"{order}{len(data) // 2}e", data)
    if code == "bf16":
        return partial(_widened, big=big)
    letter = _LETTERS[code]
    return lambda data: _read_as(data, letter, big).tolist()


def _widened(data: bytes, big: bool) -> list[float]:
    """The bfloat16 numbers of ``data``, each the upper half of a float32."""
    wide = bytearray(2 * len(data))
    wide[2::4] = data[1 if big else 0 :: 2]
    wide[3::4] = data[0 if big else 1 :: 2]
    numbers: list[float] = _read_as(bytes(wide), "f", False).tolist()
    return numbers


def _written(one: Entry, number: Any) -> str:
    """The text of ``number`` as :func:`window` writes a value of ``one``."""
    code = one.kind.code
    if code == "b1":
        return "true" if number else "false"
    if code in ("f2", "bf16"):
        return _half_of(code, number)
    if code == "f4":
        return _single(number)
    return repr(number)


# The shortest text ------------------------------------------------------------------


def shortest(value: float, below: float, above: float, even: bool, uneven: bool) -> str:
    """The shortest decimal that is read back as ``value``, a positive number of a kind
    whose numbers are read from what lies between ``below`` and ``above``, the middles to
    its neighbours, which count too where ``value`` is ``even``. ``uneven``: the neighbour
    below is nearer than the one above, as at a power of two."""
    for digits in range(1, 18):
        text = f"{value:.{digits - 1}e}"
        near = float(text)
        # A float on the far side of a middle settles it; one on the middle does not.
        if below < near < above:
            return repr(near)
        if near in (below, above) and _within(Decimal(text), below, above, even):
            return repr(near)
        if uneven:  # the nearest can lie below, and the next one above within
            context = Context(prec=digits, rounding=ROUND_CEILING)
            higher = context.plus(Decimal(value))
            if _within(higher, below, above, even):
                return repr(float(higher))
    return repr(value)


def _within(number: Decimal, below: float, above: float, even: bool) -> bool:
    low, high = Decimal(below), Decimal(above)  # exactly
    return low <= number <= high if even else low < number < high


def _of_bits(
    bits: int, decode: Callable[[int], float], mantissa: int, infinity: int
) -> str:
    """The text of the number of ``bits``, its sign aside, of a kind with ``mantissa``
    bits behind the point and ``infinity`` for its bits of no end."""
    if bits == 0:
        return "0.0"
    if bits >= infinity:
        return "inf" if bits == infinity else "nan"
    value, lower = decode(bits), decode(bits - 1)
    higher = decode(bits + 1) if bits + 1 < infinity else value + (value - lower)
    uneven = not bits & ((1 << mantissa) - 1)
    return shortest(
        value, (lower + value) / 2, (value + higher) / 2, not bits & 1, uneven
    )


def _signed(negative: int, text: str) -> str:
    return text if not negative or text == "nan" else "-" + text


def _float32(bits: int) -> float:
    return float(struct.unpack("<f", struct.pack("<I", bits))[0])


def _float16(bits: int) -> float:
    return float(struct.unpack("<e", struct.pack("<H", bits))[0])


def _bfloat16(bits: int) -> float:
    return _float32(bits << 16)


def _single(value: float) -> str:
    """The text of a float32."""
    bits = struct.unpack("<I", struct.pack("<f", value))[0]
    return _signed(bits >> 31, _of_bits(bits & 0x7FFFFFFF, _float32, 23, 0x7F800000))


@lru_cache(maxsize=1 << 17)
def _half(code: str, bits: int) -> str:
    """The text of a float16 or a bfloat16."""
    if code == "f2":
        text = _of_bits(bits & 0x7FFF, _float16, 10, 0x7C00)
    else:
        text = _of_bits(bits & 0x7FFF, _bfloat16, 7, 0x7F80)
    return _signed(bits >> 15, text)


# The summary ------------------------------------------------------------------------


def summary(stream: IO[bytes], size: int, one: Entry) -> Summary:
    """What all the values of ``one`` come to, of which :func:`unsummed` says nothing.
    Refused where the member of a ``.npz`` that holds them is not what was written."""
    if one.stored is not None:
        _compare(stream, one.held, *one.stored)
    code = one.kind.code
    if code in ("b1", "i1", "u1", "i2", "u2", "f2", "bf16"):
        return _counted(stream, size, one)
    if code in ("f4", "f8"):
        return _floating(stream, size, one)
    return _whole_numbers(stream, size, one)


def _compare(stream: IO[bytes], length: int, begins: int, checksum: int) -> None:
    """The bytes of a member that is stored as it is, against its checksum in the zip.
    (Of a packed one ``zipfile`` does that, where :func:`_pieces` reads to its end.)"""
    stream.seek(begins)
    found = 0
    while length and (piece := stream.read(min(length, _STEP))):
        found = zlib.crc32(piece, found)
        length -= len(piece)
    if found != checksum:
        raise ArrayError(_ROTTEN)


def _pieces(stream: IO[bytes], size: int, one: Entry) -> Iterator[bytes]:
    """The values of ``one`` as they stand, a piece at a time, for a summary: which
    stands still for a moment as it goes."""
    item, total = one.kind.size, one.size
    assert item is not None
    with _data(stream, size, one) as source:
        since = time.monotonic()
        for at in range(0, total, _PIECE):
            if time.monotonic() - since >= _WORKING:
                time.sleep(_PAUSE)
                since = time.monotonic()
            yield source.at(at * item, min(_PIECE, total - at) * item)
        source.rest()


# Where the first values that are not finite stand. C order is that of the places: the
# last axis is the fastest, whatever the order in the file.


def _settled(best: list[int] | None, one: Entry) -> bool:
    """Whether no value that is read later can stand before ``best``. In Fortran order
    what comes later has a greater place on a later axis, so it stands before only by a
    smaller one on an earlier axis, of which there is none where all those are 0."""
    return best is not None and (not one.fortran or not any(best[:-1]))


def _earlier(
    best: list[int] | None, marks: bytes, start: int, one: Entry
) -> list[int] | None:
    """``best``, or the place of a value that comes before it in C order: ``marks`` has a
    byte 1 for each one wanted among the values that are read from ``start`` on."""
    if _settled(best, one):
        return best
    at = marks.find(1)
    if at < 0:
        return best
    if one.fortran:
        found = _first_of_fortran(marks, start, one.shape)
    else:
        found = _place(start + at, one.shape)
    return found if best is None else min(best, found)


def _first_of(
    best: list[int] | None,
    value: float,
    numbers: list[Any],
    start: int,
    one: Entry,
) -> list[int] | None:
    """``best``, or the place of one of ``numbers``, which are read from ``start`` on,
    that is ``value`` and comes before it in C order."""
    if _settled(best, one):
        return best
    if not one.fortran:  # the first that is read stands first
        return _place(start + numbers.index(value), one.shape)
    return _earlier(best, bytes(map(value.__eq__, numbers)), start, one)


def _first_places(
    stream: IO[bytes], size: int, one: Entry, wanted: list[set[int]]
) -> list[list[int] | None]:
    """Of each of ``wanted``, the bits of numbers of one or two bytes that stand in the
    array, where one of them comes first in C order: it is read once more, as far as that
    takes."""
    item = one.kind.size
    assert item is not None
    found: list[list[int] | None] = [None] * len(wanted)
    for number, piece in enumerate(_pieces(stream, size, one)):
        for which, bits in enumerate(wanted):
            if not _settled(found[which], one):
                marks = _having(piece, bits, item, one.big)
                found[which] = _earlier(found[which], marks, number * _PIECE, one)
        if all(_settled(best, one) for best in found):
            break
    return found


def _having(piece: bytes, wanted: set[int], item: int, big: bool) -> bytes:
    """A byte 1 for each value of ``piece`` whose bits are among ``wanted``."""
    if item == 1:
        return piece.translate(bytes(byte in wanted for byte in range(256)))
    upper, lower = piece[0 if big else 1 :: 2], piece[1 if big else 0 :: 2]
    marks = 0
    for bits in wanted:  # both bytes of one of them, all values at once
        marks |= int.from_bytes(upper.translate(_only(bits >> 8)), "little") & (
            int.from_bytes(lower.translate(_only(bits & 0xFF)), "little")
        )
    return marks.to_bytes(len(upper), "little")


@lru_cache
def _only(byte: int) -> bytes:
    return bytes(other == byte for other in range(256))


def _place(number: int, shape: tuple[int, ...]) -> list[int]:
    """The place on each axis of the value ``number`` of an array in C order."""
    place = []
    for length in reversed(shape):
        number, at = divmod(number, length)
        place.append(at)
    return place[::-1]


def _first_of_fortran(marks: bytes, start: int, shape: tuple[int, ...]) -> list[int]:
    """The same of the first in C order of the marked values of a piece of an array in
    Fortran order, whose first axis is the fastest: axis by axis, the least place that a
    marked value has on it, and among those that have it the next."""
    place = []
    for length in shape:
        if len(marks) >= length:  # the piece goes round the axis: each place in turn
            for at in range(length):
                first = (at - start) % length
                here = marks[first::length]
                if 1 in here:
                    break
            marks, start = here, (start + first) // length
        else:  # it goes round once at most: what comes after the turn is first
            found = marks.find(1, length - start % length)
            if found < 0:
                found = marks.find(1)
            at = (start + found) % length
            marks, start = b"\x01", (start + found) // length
        place.append(at)
    return place


# Of the kinds of two bytes: the bits of the exponent, all set where a value is not
# finite, and those behind the point, none set where it is without end.
_BITS: Final = {"f2": (0x7C00, 0x03FF), "bf16": (0x7F80, 0x007F)}


@lru_cache
def _unfinished(code: str) -> tuple[bytes, bytes, bytes]:
    """By the upper byte of a number of the kind ``code``, 1 where it may be not finite;
    by all its bits, 1 where it is no number, and 1 where it is without end."""
    exponent, behind = _BITS[code]
    top = exponent >> 8
    upper = bytes(byte & top == top for byte in range(256))
    every = range(1 << 16)
    nan = bytes(bits & exponent == exponent and bits & behind != 0 for bits in every)
    endless = bytes(bits & exponent == exponent and not bits & behind for bits in every)
    return upper, nan, endless


def _counted(stream: IO[bytes], size: int, one: Entry) -> Summary:
    """Of a kind of no more than two bytes: how often each value stands there says
    everything, and there are no more than 65,536 of them."""
    code = one.kind.code
    tally: Counter[int] = Counter()
    first_nan = first_infinite = None
    for number, piece in enumerate(_pieces(stream, size, one)):
        numbers = piece if one.kind.size == 1 else _read_as(piece, "H", one.big)
        tally.update(numbers)
        if code not in _BITS:
            continue
        upper, nan, endless = _unfinished(code)
        # a look at the upper bytes alone: most pieces have no such value
        if 1 not in piece[0 if one.big else 1 :: 2].translate(upper):
            continue
        start = number * _PIECE
        if not _settled(first_nan, one):
            marks = bytes(map(nan.__getitem__, numbers))
            first_nan = _earlier(first_nan, marks, start, one)
        if not _settled(first_infinite, one):
            marks = bytes(map(endless.__getitem__, numbers))
            first_infinite = _earlier(first_infinite, marks, start, one)
    numbers_of: dict[int, float]  # by the bits that stand in the array
    if code in _BITS:
        decode = _float16 if code == "f2" else _bfloat16
        numbers_of = {bits: decode(bits) for bits in tally}
    elif code == "b1":
        numbers_of = {bits: int(bits != 0) for bits in tally}
    else:
        over = 1 << (8 * (one.kind.size or 0))
        half = over // 2 if code[0] == "i" else over
        numbers_of = {bits: bits - over if bits >= half else bits for bits in tally}
    found = _of_counts([(numbers_of[bits], n) for bits, n in tally.items()], code)
    found.first_nan, found.first_infinite = first_nan, first_infinite
    finite = [number for number in numbers_of.values() if math.isfinite(number)]
    if finite:
        ends = min(finite), max(finite)
        wanted = [{b for b, number in numbers_of.items() if number == e} for e in ends]
        found.first_least, found.first_greatest = _first_places(
            stream, size, one, wanted
        )
    return found


def _of_counts(values: Iterable[tuple[float, int]], code: str) -> Summary:
    """The summary of values of a small kind, each with how often it stands there."""
    found = Summary()
    finite: Counter[float] = Counter()
    for value, count in values:
        if math.isnan(value):
            found.nan += count
        elif math.isinf(value):
            found.infinite += count
        else:
            finite[value] += count
    found.zero = finite[0]
    total = sum(finite.values())
    if not total:
        return found
    low, high = min(finite), max(finite)
    halves = code in ("f2", "bf16")
    if code == "b1":
        write: Callable[[float], str] = lambda value: "true" if value else "false"
    elif halves:
        write = partial(_half_of, code)
    else:
        write = str
    found.least, found.greatest = write(low), write(high)
    if halves:
        mean = math.fsum(value * n for value, n in finite.items()) / total
        squares = math.fsum((value - mean) ** 2 * n for value, n in finite.items())
        found.mean, found.spread = mean, math.sqrt(squares / total)
    else:  # integers: the sums are exact
        added = sum(int(value) * n for value, n in finite.items())
        squared = sum(int(value) ** 2 * n for value, n in finite.items())
        found.mean = added / total
        found.spread = math.sqrt((total * squared - added * added) / (total * total))
    if low == high:
        found.mean, found.spread, found.bins = float(low), 0.0, [total]
        return found
    found.bins = [0] * BINS
    for value, count in finite.items():
        if halves:
            # first times, then by, which is exact for a value that stands on an edge
            place = int((value - low) * BINS / (high - low))
        else:
            place = int((value - low) * BINS // (high - low))
        found.bins[min(place, BINS - 1)] += count
    return found


def _half_of(code: str, value: float) -> str:
    """The text of ``value``, a number of the kind ``code`` of two bytes."""
    if code == "f2":
        return _half(code, struct.unpack("<H", struct.pack("<e", value))[0])
    return _half(code, struct.unpack("<I", struct.pack("<f", value))[0] >> 16)


def _marked(bins: list[int], marks: bytes) -> None:
    """Count the ``marks``, each the number of a bin; the greatest value stands one past
    the last."""
    for number, count in Counter(marks).items():
        bins[min(number, BINS - 1)] += count


def _whole_numbers(stream: IO[bytes], size: int, one: Entry) -> Summary:
    """Of integers of four or eight bytes: Python's are of any size, so the sums are
    exact."""
    letter = _LETTERS[one.kind.code]
    found = Summary()
    low = high = None
    total = added = squared = 0
    for number, piece in enumerate(_pieces(stream, size, one)):
        numbers = _read_as(piece, letter, one.big).tolist()
        found.zero += numbers.count(0)
        total += len(numbers)
        added += sum(numbers)
        squared += sum(map(operator.mul, numbers, numbers))
        least, greatest = min(numbers), max(numbers)
        start = number * _PIECE
        if low is None or least < low:
            low, found.first_least = least, None
        if least == low:
            args = (least, numbers, start, one)
            found.first_least = _first_of(found.first_least, *args)
        if high is None or greatest > high:
            high, found.first_greatest = greatest, None
        if greatest == high:
            args = (greatest, numbers, start, one)
            found.first_greatest = _first_of(found.first_greatest, *args)
    if low is None or high is None:
        return found
    found.least, found.greatest = str(low), str(high)
    found.mean = added / total
    found.spread = math.sqrt((total * squared - added * added) / (total * total))
    if low == high:
        found.bins = [total]
        return found
    found.bins = [0] * BINS
    for piece in _pieces(stream, size, one):
        numbers = _read_as(piece, letter, one.big).tolist()
        shifted = map((-low).__add__, numbers)
        scaled = map(BINS.__mul__, shifted)
        _marked(
            found.bins,
            bytes(map(operator.floordiv, scaled, itertools.repeat(high - low))),
        )
    return found


def _finite(numbers: list[float]) -> list[float]:
    return list(filter(math.isfinite, numbers))


def _floating(stream: IO[bytes], size: int, one: Entry) -> Summary:
    """Of float32 and float64, in two passes: what the ends are, and then the rest.

    The mean is the exactly rounded sum of all values (``math.fsum``) by their number.
    The spread is from the differences to a number near the mean, corrected by their
    own mean. Where squares would leave what a float holds, all is scaled by a power of
    two, which changes no digit."""
    letter = _LETTERS[one.kind.code]
    found = Summary()
    low, high, total, about = math.inf, -math.inf, 0, 0.0
    for number, piece in enumerate(_pieces(stream, size, one)):
        numbers = _read_as(piece, letter, one.big).tolist()
        stands, start = numbers, number * _PIECE  # with what is not finite
        added = sum(numbers)
        if not math.isfinite(added):  # something is not, or the sum itself is too large
            kept = _finite(numbers)
            marks = bytes(map(math.isnan, numbers))
            not_numbers = marks.count(1)
            ended = len(numbers) - len(kept) - not_numbers
            found.nan += not_numbers
            found.infinite += ended
            found.first_nan = _earlier(found.first_nan, marks, start, one)
            if ended and not _settled(found.first_infinite, one):
                marks = bytes(map(math.isinf, numbers))
                found.first_infinite = _earlier(found.first_infinite, marks, start, one)
            numbers, added = kept, sum(kept)
        if numbers:
            least, greatest = min(numbers), max(numbers)
            if least < low:
                low, found.first_least = least, None
            if least == low:
                args = (least, stands, start, one)
                found.first_least = _first_of(found.first_least, *args)
            if greatest > high:
                high, found.first_greatest = greatest, None
            if greatest == high:
                args = (greatest, stands, start, one)
                found.first_greatest = _first_of(found.first_greatest, *args)
            total += len(numbers)
            about += added
            found.zero += numbers.count(0.0)
    if not total:
        return found
    write = _single if one.kind.code == "f4" else repr
    found.least, found.greatest = write(low), write(high)
    if low == high:
        found.mean, found.spread, found.bins = low, 0.0, [total]
        return found
    largest = max(-low, high)
    power = 0 if 1e-100 < largest < 1e100 else math.frexp(largest)[1]
    near = about / total
    if not low <= near <= high:
        near = low / 2 + high / 2
    near = math.ldexp(near, -power)
    bottom = math.ldexp(low, -power)
    whole = math.ldexp(high, -power) - bottom
    found.bins = [0] * BINS
    firsts: list[float] = []
    seconds: list[float] = []

    def scaled() -> Iterable[list[float]]:
        for piece in _pieces(stream, size, one):
            numbers = _read_as(piece, letter, one.big).tolist()
            if not math.isfinite(sum(numbers)):
                numbers = _finite(numbers)
            if power:
                numbers = list(map(math.ldexp, numbers, itertools.repeat(-power)))
            differences = [value - near for value in numbers]
            firsts.append(sum(differences))
            seconds.append(sum(map(operator.mul, differences, differences)))
            above = map(bottom.__rsub__, numbers)
            # first times, then by, which is exact for a value that stands on an edge
            parts = map(whole.__rtruediv__, map(float(BINS).__mul__, above))
            _marked(found.bins, bytes(map(math.trunc, parts)))
            yield numbers

    exact = math.fsum(itertools.chain.from_iterable(scaled()))
    off = math.fsum(firsts) / total
    variance = max(math.fsum(seconds) / total - off * off, 0.0)
    found.mean = math.ldexp(exact / total, power)
    found.spread = math.ldexp(math.sqrt(variance), power)
    return found
