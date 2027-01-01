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
from collections.abc import Callable, Hashable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Final, Generic, TypeVar

__all__ = [
    "FILES",
    "KEPT",
    "Changed",
    "Files",
    "Held",
    "as_opened",
    "identity",
    "whole",
]

FILES: Final = 4
"""Files that are remembered, for one route in one service."""
KEPT: Final = 4
"""Orders or searches remembered of each of them."""
_STEP: Final = 1 << 20
"""Bytes that are compared at a time."""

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


def whole(descriptor: int, status: os.stat_result) -> bytes:
    """The whole file, unless it changed since ``status``, which is from its opening."""
    with open(descriptor, "rb", closefd=False) as stream:
        stream.seek(0)
        # Ask for its size and no more. macOS keeps a freed block for the next request
        # that fits in it: asked for the limit, each pass left another block of the
        # file's size in the process.
        data = stream.read(status.st_size + 1)
    if identity(os.fstat(descriptor)) != identity(status):
        raise Changed
    return data


def as_opened(descriptor: int, status: os.stat_result) -> bytes:
    """The bytes that the file had at its opening, which ``status`` is from, also where
    it was added to since, as the log of a run is that still writes: then they are read
    a second time, and being the same, the file only grew. :class:`Changed` where it is
    anything else."""
    with open(descriptor, "rb", closefd=False) as stream:
        stream.seek(0)
        data = stream.read(status.st_size)
    now = os.fstat(descriptor)
    if identity(now) == identity(status):
        return data
    if len(data) == status.st_size < now.st_size:
        # a stream of its own: the first can still hold what it read then
        with open(descriptor, "rb", closefd=False) as stream:
            stream.seek(0)
            parts = (data[at : at + _STEP] for at in range(0, len(data), _STEP))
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
