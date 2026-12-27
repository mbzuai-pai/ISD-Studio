"""One connection at a time for a database file, in this process.

SQLite 3.50.4, which the installers carry, closes a file's descriptor after it has let go of
the mutex that guards this process's locks on the file (``unixClose``). A connection of the
same process that takes a lock in between loses it to that close, because a POSIX lock
belongs to the process and closing any descriptor of the file drops it. SQLite goes on
counting the lock as held, and another process can then take it: measured, a second process
got the write lock inside the first one's write transaction.

So a connection to a database with a rollback journal is made under the file's turn
(:func:`one_at_a_time`), which it holds from before it connects until it has closed. The
writer of a project in a network folder keeps its connection open: it takes the turn to make
it and to close it, and in between for each transaction and each statement outside one
(``ProjectStore.check`` reads ``data_version`` on it), and holds no lock between.

In WAL mode an open connection holds a shared lock on the file for as long as it lives, and
while any connection holds a lock SQLite puts off the close of every descriptor. So beside a
writer of this process that keeps its connection (:meth:`DatabaseFile.keep`), readers go on
together and take no turn. The one moment that is not covered is the writer's own close,
while a reader has not yet taken its lock: the close waits for the readers that are opening.

A thread that has a turn may take it again and make a second connection, as a command does
that reads inside its own write. That is safe: one thread takes its locks one after another,
and while the first connection holds one, SQLite puts off the close of the second. With a
rollback journal such a read comes before anything large is written, or it uses the writer's
connection: once the writer's changes outgrow its page cache (about 2 MB), it has the file to
itself, and another connection is told "database is locked".

A thread that has the turn of a project's store may take that of a file in the data folder
(a write reads the registry for its settings), never the other way round.

Every connection to one file must come through here. A turn belongs to a thread, so it is
not held across a ``yield`` that another thread may resume.
"""

import os
import sqlite3
import threading
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, closing, contextmanager, nullcontext
from pathlib import Path

Through = Callable[
    ["threading.Lock | threading.RLock", float | None, Callable[[], Exception]],
    AbstractContextManager[None],
]
"""Holds a lock for a block, or refuses to wait for it: a project folder's
:meth:`~isd_studio.workspace.answering.Folder.waited`. The last argument makes what is
raised where the time is up."""


class TurnBusy(sqlite3.OperationalError):
    """The file's turn was not had in time. To a caller it is SQLite's "database is
    locked", which is what it would have said."""

    sqlite_errorcode = sqlite3.SQLITE_BUSY  # what the registry reads
    sqlite_errorname = "SQLITE_BUSY"


class DatabaseFile:
    """The turn of one database file. Get it from :func:`database_file`."""

    def __init__(self) -> None:
        self._turn = threading.RLock()
        self._descriptors = threading.Lock()
        self._state = threading.Condition()  # guards the two counts
        self._kept = 0  # writers that keep a connection open in WAL mode
        self._opening = 0  # readers beside them that have not yet taken their lock

    @contextmanager
    def one(
        self, wait: float | None, *, through: Through | None = None
    ) -> Iterator[None]:
        """The file's turn: no other thread makes, uses or closes a connection that needs
        it meanwhile. A thread that has it may take it again. Raises :class:`TurnBusy`
        after ``wait`` seconds; None waits for as long as it takes. ``through`` is how a
        project's file is waited for, which can refuse sooner and in its own words."""
        held = (
            _taken(self._turn, wait)
            if through is None
            else through(self._turn, wait, _busy)
        )
        with held:
            yield

    @contextmanager
    def descriptors(self, wait: float | None) -> Iterator[None]:
        """Around the opening of a descriptor of the file, and around its closing, so that
        none is closed after a later owner of the file has connected: closing any of them
        drops the process's locks. A thread may take it while it has the turn, not the
        other way round, and does not take it twice. Raises :class:`TurnBusy` after
        ``wait`` seconds; None, which a close passes, waits for as long as it takes."""
        with _taken(self._descriptors, wait):
            yield

    @contextmanager
    def read(
        self,
        connect: Callable[[], sqlite3.Connection],
        wait: float,
        *,
        through: Through | None = None,
        counted: Callable[[], AbstractContextManager[None]] = nullcontext,
    ) -> Iterator[sqlite3.Connection]:
        """The connection that ``connect`` makes, closed at the end of the block.
        ``connect`` has read the file when it returns, so the connection holds what lock it
        is going to hold. ``counted`` is entered once there is nothing left to wait for, and
        lasts while the connection does; ``through`` is as in :meth:`one`."""
        with self._state:
            beside = self._kept > 0
            if beside:
                self._opening += 1
        if not beside:
            with self.one(wait, through=through), counted(), closing(connect()) as db:
                yield db
            return
        with counted():
            try:
                db = connect()
            finally:
                with self._state:
                    self._opening -= 1
                    self._state.notify_all()
            with closing(db):
                yield db

    def keep(self) -> None:
        """A writer keeps a connection open in WAL mode from now on. Called by the thread
        that has the turn, once the connection has read the file."""
        with self._state:
            self._kept += 1

    def unkeep(self, wait: float) -> None:
        """That writer is about to close. Called by the thread that has the turn, so no
        reader starts to open after this; those that are opening are waited for, for up to
        ``wait`` seconds. One that takes longer reads without the protection, and reads
        only."""
        with self._state:
            self._kept -= 1
            self._state.wait_for(lambda: not self._opening, timeout=wait)


def _busy() -> TurnBusy:
    return TurnBusy("database is locked")


@contextmanager
def _taken(
    lock: "threading.Lock | threading.RLock", wait: float | None
) -> Iterator[None]:
    if not lock.acquire(timeout=-1 if wait is None else wait):
        raise _busy()
    try:
        yield
    finally:
        lock.release()


_FILES: dict[tuple[int, int, str] | str, DatabaseFile] = {}
"""Never removed from: a thread may be waiting for an entry's turn."""
_FILES_LOCK = threading.Lock()


def database_file(path: Path) -> DatabaseFile:
    """The one :class:`DatabaseFile` of ``path``, by whatever name its folder is reached.
    The file itself need not exist yet. Whoever keeps a connection keeps what this returned:
    the path may be renamed under it."""
    name = path.name.casefold()  # a disk that ignores case has one file for both
    try:
        folder = os.stat(path.parent)
        key: tuple[int, int, str] | str = (folder.st_dev, folder.st_ino, name)
    except OSError:
        key = os.path.abspath(path).casefold()  # the connection says what is wrong
    with _FILES_LOCK:
        found = _FILES.get(key)
        if found is None:
            found = _FILES[key] = DatabaseFile()
        return found


@contextmanager
def one_at_a_time(path: Path, wait: float) -> Iterator[None]:
    """:meth:`DatabaseFile.one` for the file at ``path``, for a connection that is made and
    closed inside the block."""
    with database_file(path).one(wait):
        yield


def _forget_turns_in_child() -> None:
    """A forked child holds no locks, and another thread may have had a turn at the fork:
    it starts with none."""
    global _FILES_LOCK
    _FILES_LOCK = threading.Lock()
    _FILES.clear()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_forget_turns_in_child)
