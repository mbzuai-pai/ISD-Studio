"""Project folders that do not answer: a folder on a drive that has stopped answering holds
up its own project and nothing else.

A system call into such a folder returns when the drive likes, and Python cannot take a
thread back. So what one folder costs is bounded here:

* a call that does I/O in a project folder is noted while it runs (:meth:`Folder.call`).
  Once one is older than :data:`STUCK` seconds, or :data:`CROWD` are older than
  :data:`SLOW`, further calls are refused at the door (:meth:`Folder.refuse`);
* a lock of the project that a call may wait for is waited for through the folder
  (:meth:`Folder.waited`): once a call is older than :data:`SLOW`, at most :data:`CROWD`
  wait, so that one folder cannot take the threads of the service;
* folders that are only compared are looked at on threads of their own (:func:`looks`).

A refusal says "not now" and no more: nothing is closed, released or removed for it. The
one who closes a project waits for its locks for as long as it takes, and takes them as
they are, not through the folder.
"""

import os
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Final, TypeVar

from isd_studio.workspace.words import Said

__all__ = [
    "CROWD",
    "LOOK",
    "SLOW",
    "STUCK",
    "Folder",
    "Unanswered",
    "folder_of",
    "looks",
]

STUCK: Final = 15.0
"""Seconds after which one call in a folder says that the folder does not answer."""
SLOW: Final = 2.0
"""Seconds after which a call counts as slow."""
CROWD: Final = 4
"""Slow calls that say the same as one stuck one, and most calls that wait for one."""
LOOK: Final = 2.0
"""Seconds that a look at folders, to compare them, waits for them all."""
_AGAIN: Final = 0.2  # how often a waiting call looks at how old the one before it is

_Found = TypeVar("_Found")


class Unanswered(Said, RuntimeError):
    """A call that was not made: the project's folder does not answer
    (``folder_not_answering``), or so many wait for the project that another would only
    wait with them (``project_busy_now``). Nothing was done. ``retry_after`` says in how
    many seconds to ask again."""

    def __init__(self, code: str, folder: Path, retry_after: int) -> None:
        super().__init__(code, folder=folder)
        self.retry_after = retry_after


class Folder:
    """The calls under way in one project folder, and those that wait to make one."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = (
            threading.Lock()
        )  # over the two below, and nothing is taken under it
        self._calls: dict[object, float] = {}  # when each call under way began
        self._waiting: list[object] = []  # those that wait for a lock, first come first
        self._mine = (
            threading.local()
        )  # how deep this thread is in calls of this folder

    @property
    def _depth(self) -> int:
        return int(getattr(self._mine, "depth", 0))

    def _ages(self, now: float) -> list[float]:
        """The ages of the calls under way; the table's lock is held."""
        return [now - began for began in self._calls.values()]

    def refuse(self) -> None:
        """At the door, before any lock: raise :class:`Unanswered` where the folder does
        not answer. A call made inside another on the same thread goes on: a command that
        reads inside its own write is one call."""
        if self._depth:
            return
        with self._lock:
            ages = self._ages(time.monotonic())
        if ages and max(ages) > STUCK:
            raise Unanswered("folder_not_answering", self.path, 15)
        if sum(age > SLOW for age in ages) >= CROWD:  # slow, or only much to do
            raise Unanswered("project_busy_now", self.path, 5)

    @contextmanager
    def call(self) -> Iterator[None]:
        """Note the block as I/O under way in the folder. A call inside another one on the
        same thread is part of it. Waiting for a lock is no I/O: take the lock first."""
        depth = self._depth
        note = object()
        if not depth:
            with self._lock:
                self._calls[note] = time.monotonic()
        self._mine.depth = depth + 1
        try:
            yield
        finally:
            self._mine.depth = depth
            if not depth:
                with self._lock:
                    self._calls.pop(note, None)

    @contextmanager
    def waited(
        self,
        lock: "threading.Lock | threading.RLock",
        wait: float | None = None,
        late: Callable[[], Exception] | None = None,
    ) -> Iterator[None]:
        """Hold ``lock``, one of the project's, for the block. Raises
        :class:`Unanswered` in place of waiting for a call that is stuck, or with more than
        :data:`CROWD` others for one that is slow. After ``wait`` seconds it raises
        what ``late`` makes, or says that the project is busy; with None it waits for as
        long as the calls before this one go on answering."""
        if not lock.acquire(blocking=False):
            self._wait_for(lock, wait, late)
        try:
            yield
        finally:
            lock.release()

    def _wait_for(
        self,
        lock: "threading.Lock | threading.RLock",
        wait: float | None,
        late: Callable[[], Exception] | None,
    ) -> None:
        too_late = late or (lambda: Unanswered("project_busy_now", self.path, 5))
        if wait == 0:
            raise too_late()
        if self._depth:  # inside a call of its own: what it waits for is its own work's
            if not lock.acquire(timeout=-1 if wait is None else wait):
                raise too_late()
            return
        until = None if wait is None else time.monotonic() + wait
        place = object()
        with self._lock:
            self._waiting.append(place)
        try:
            while True:
                now = time.monotonic()
                with self._lock:
                    oldest = max(self._ages(now), default=0.0)
                    before = self._waiting.index(place)
                if oldest > STUCK:
                    raise Unanswered("folder_not_answering", self.path, 15)
                if oldest > SLOW and before >= CROWD:
                    raise Unanswered("project_busy_now", self.path, 5)
                left = _AGAIN if until is None else min(_AGAIN, until - now)
                if left <= 0:
                    raise too_late()
                if lock.acquire(timeout=left):
                    return
        finally:
            with self._lock:
                self._waiting.remove(place)


_FOLDERS: dict[str, Folder] = {}
_LOOKING: dict[tuple[str, object], "_Look"] = {}
_TABLE = threading.Lock()  # over the two tables, and nothing is taken or asked under it


def folder_of(folder: Path) -> Folder:
    """The one :class:`Folder` of the process for a project folder, by the path it is
    known by: the folder is not looked at."""
    key = str(folder)
    with _TABLE:
        found = _FOLDERS.get(key)
        if found is None:
            found = _FOLDERS[key] = Folder(folder)
        return found


class _Look:
    """One look at one folder, on a thread of its own, which may never come back."""

    def __init__(
        self, key: tuple[str, object], path: Path, look: Callable[[Path], Any]
    ) -> None:
        self.key = key
        self.done = threading.Event()
        self.found: Any = None
        self.raised: Exception | None = None
        threading.Thread(
            target=self._run, args=(path, look), name="isd-look", daemon=True
        ).start()

    def _run(self, path: Path, look: Callable[[Path], Any]) -> None:
        try:
            self.found = look(path)
        except OSError:
            pass  # it cannot be told, which is what no answer says
        except Exception as exc:  # noqa: BLE001 (raised again by who asked)
            self.raised = exc
        finally:
            with _TABLE:
                if _LOOKING.get(self.key) is self:
                    del _LOOKING[self.key]
            self.done.set()


def looks(
    paths: Sequence[Path],
    look: Callable[[Path], _Found],
    *,
    kind: object = None,
) -> list[_Found | None]:
    """What ``look`` finds at each of ``paths``: each looked at on a thread of its own, all
    started together and waited for one shared :data:`LOOK` seconds. None for a path that
    did not answer, or whose look raised :class:`OSError`; anything else it raises is
    raised here.

    A look that is still out is not started a second time. ``kind`` says which looks are
    the same ones; by default, those of the same ``look`` function."""
    asked = []
    with _TABLE:
        for path in paths:
            key = (str(path), look if kind is None else kind)
            out = _LOOKING.get(key)
            if out is None:
                out = _LOOKING[key] = _Look(key, path, look)
            asked.append(out)
    until = time.monotonic() + LOOK
    found: list[_Found | None] = []
    for out in asked:
        if not out.done.wait(max(0.0, until - time.monotonic())):
            found.append(None)
            continue
        if out.raised is not None:
            raise out.raised
        found.append(out.found)
    return found


def _after_fork() -> None:
    # A child has one thread: a lock that another held would stay taken for ever.
    global _TABLE
    _TABLE = threading.Lock()
    _FOLDERS.clear()
    _LOOKING.clear()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork)
