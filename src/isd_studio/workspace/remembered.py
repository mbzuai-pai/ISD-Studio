"""What a route remembers of the large files that it reads (``tables_api``, ``text_api``),
so that a page of one does not cost a pass over it: what was made of the last few, each
known again by what was opened. None of their text is kept.

Nothing is answered from a file that changed: :class:`Changed` says that one did.
"""

import os
import threading
from collections import OrderedDict
from collections.abc import Callable, Hashable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Final, Generic, TypeVar

__all__ = ["FILES", "KEPT", "Changed", "Files", "Held", "identity", "whole"]

FILES: Final = 4
"""Files that are remembered, for one route in one service."""
KEPT: Final = 4
"""Orders or searches remembered of each of them."""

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
    def of(self, key: Hashable) -> Iterator[Held[_Index, _Made]]:
        """What is remembered of the file of ``key``. It is forgotten where the file
        changed, and where it was refused before anything was made of it."""
        with self._lock:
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
