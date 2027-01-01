"""What a route remembers of the large files that it reads (``tables_api``, ``text_api``),
so that a page of one does not cost a pass over it: what was made of the last few, each
known again by what was opened. None of their text is kept.

Nothing is answered from a file that changed: :class:`Changed` says that one did. For
text, a file that was only added to has not: what was read of it still stands
(:func:`as_opened`).
"""

import os
import threading
from collections import OrderedDict
from collections.abc import Callable, Hashable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import IO, Any, Final, Generic, TypeVar

__all__ = [
    "FILES",
    "KEPT",
    "Changed",
    "Files",
    "Held",
    "as_opened",
    "identity",
    "roomy",
    "taken",
    "whole",
]

FILES: Final = 4
"""Files that are remembered, for one route in one service."""
KEPT: Final = 4
"""Orders or searches remembered of each of them."""
_STEP: Final = 1 << 20
"""Bytes that are read or compared at a time."""
_LEAST: Final = 1 << 16
"""No block of :func:`roomy` is smaller, and no fewer bytes need one."""

_Index = TypeVar("_Index")
_Made = TypeVar("_Made")


class Changed(Exception):
    """The file is no longer what it was when it was opened, or when it was read."""


def identity(status: os.stat_result) -> tuple[int, ...]:
    return (
        status.st_dev,
        status.st_ino,
        status.st_size,
        status.st_mtime_ns,
        status.st_ctime_ns,
    )


def roomy(parts: "Iterable[bytes | bytearray | memoryview]", size: int) -> bytearray:
    """``parts``, which are ``size`` bytes together or little less, in a block of the
    next power of two.

    macOS keeps blocks that were freed, up to 64 of them, for requests that fit in one.
    A file that grows, asked for as large as it is, needed a little more at every read:
    no block fitted, and each read left as much as the file's size behind in the
    process. So its bytes, and any long copy of them, are put into a block of one of few
    sizes, which the next read can have."""
    block = bytearray(max(1 << (size - 1).bit_length(), _LEAST))
    at = 0
    # through a view: a bytearray makes a copy of what is put into it, of its size
    with memoryview(block) as view:
        for part in parts:
            view[at : at + len(part)] = part
            at += len(part)
    del block[at:]  # which gives no room back while half of it or more is used
    return block


def _parts(stream: IO[bytes], size: int) -> Iterator[bytes]:
    """The next ``size`` bytes of ``stream``, or as many as there are, a step at a time:
    joined in one call, they would be asked for at their size."""
    while size and (part := stream.read(min(size, _STEP))):
        size -= len(part)
        yield part


def taken(stream: IO[bytes], at: int, size: int) -> "bytes | bytearray":
    """``size`` bytes of ``stream`` from ``at``, in a block of :func:`roomy` where they
    are many."""
    stream.seek(at)
    if size <= _LEAST:
        return stream.read(size)
    return roomy(_parts(stream, size), size)


def whole(descriptor: int, status: os.stat_result) -> bytearray:
    """The whole file, unless it changed since ``status``, which is from its opening."""
    with open(descriptor, "rb", closefd=False) as stream:
        stream.seek(0)
        # one byte more than its size, which a file that grew has
        data = roomy(_parts(stream, status.st_size + 1), status.st_size + 1)
    if identity(os.fstat(descriptor)) != identity(status):
        raise Changed
    return data


def as_opened(descriptor: int, status: os.stat_result) -> bytearray:
    """As many bytes from the beginning of the file as it had at its opening, which
    ``status`` is from, also where it was added to since, as the log of a run is that
    still writes: then they are read a second time, and being the same, the file is
    taken to have only grown. :class:`Changed` where it is anything else.

    They are the bytes as they were first read. Of a file that was written over with a
    longer one between its opening and that read, they are the beginning of the new
    one, which nothing here can tell from a file that was added to."""
    size = status.st_size
    with open(descriptor, "rb", closefd=False) as stream:
        stream.seek(0)
        data = roomy(_parts(stream, size), size)
    now = os.fstat(descriptor)
    if identity(now) == identity(status):
        return data
    if len(data) == size < now.st_size:
        # a stream of its own: the first can still hold what it read then
        with open(descriptor, "rb", closefd=False) as stream:
            stream.seek(0)
            parts = (data[at : at + _STEP] for at in range(0, size, _STEP))
            if all(stream.read(len(part)) == part for part in parts):
                return data
    raise Changed


@dataclass
class Held(Generic[_Index, _Made]):
    """What is remembered of one file, made while ``lock`` is held."""

    lock: threading.Lock = field(default_factory=threading.Lock)
    index: _Index | None = None
    made: "OrderedDict[Hashable, _Made]" = field(default_factory=OrderedDict)

    def keep(self, wanted: Hashable, make: Callable[[], _Made]) -> _Made:
        """What ``make`` gives for ``wanted``, made now or remembered; of the last
        :data:`KEPT` only."""
        found = self.made.get(wanted)
        if found is None:
            found = self.made[wanted] = make()
            while len(self.made) > KEPT:
                self.made.popitem(last=False)
        self.made.move_to_end(wanted)
        return found


class Files(Generic[_Index, _Made]):
    """The last files that were asked for."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._held: OrderedDict[Hashable, Held[_Index, _Made]] = OrderedDict()

    @contextmanager
    def of(
        self, key: Hashable, instead: Callable[[Any, _Index], bool] | None = None
    ) -> Iterator[Held[_Index, _Made]]:
        """What is remembered of the file of ``key``, or of one that ``instead`` says yes
        to, by its key and what was made of it. It is forgotten where the file changed,
        and where it was refused before anything was made of it."""
        with self._lock:
            if instead is not None:
                key = next(
                    (
                        known
                        for known, held in self._held.items()
                        if held.index is not None and instead(known, held.index)
                    ),
                    key,
                )
            held = self._held.setdefault(key, Held())
            self._held.move_to_end(key)
            while len(self._held) > FILES:
                self._held.popitem(last=False)
        try:
            yield held
        except (Changed, ValueError) as exc:
            if isinstance(exc, Changed) or held.index is None:
                with self._lock:
                    self._held.pop(key, None)
            raise

    def trim(self, size: Callable[[_Index], int], most: int) -> None:
        """Forget the files asked for longest ago while the ``size`` of those that are
        remembered is more together than ``most``."""
        with self._lock:
            while len(self._held) > 1 and most < sum(
                size(held.index) for held in self._held.values() if held.index
            ):
                self._held.popitem(last=False)
