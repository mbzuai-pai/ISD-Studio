"""One connection at a time for a database file (``workspace/database_files.py``).

The last tests ask a second process for SQLite's write lock while the first one holds it.
SQLite 3.50.4, the installers', gives it away now and then when connections of one process
to the file are made and closed side by side; with the file's turn it never does.
"""

import contextlib
import os
import sqlite3
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import AbstractContextManager
from pathlib import Path
from typing import Any, TypeVar
from urllib.parse import unquote, urlsplit

import pytest
from legacy_data import build_v1

from isd_studio.jobs import Jobs
from isd_studio.workspace import database_files, v1
from isd_studio.workspace import registry as registry_module
from isd_studio.workspace import store as store_module
from isd_studio.workspace.database_files import TurnBusy, database_file
from isd_studio.workspace.legacy import LegacyReader
from isd_studio.workspace.lock import OwnerLock
from isd_studio.workspace.projectfile import create_layout
from isd_studio.workspace.registry import Registry, RegistryBusy
from isd_studio.workspace.store import ProjectStore, damaged, peek

_T = TypeVar("_T")

posix = pytest.mark.skipif(
    sys.platform == "win32", reason="the lock is lost only where locks are POSIX locks"
)


def _elsewhere(action: Callable[[], _T]) -> _T:
    """What ``action`` returns or raises on another thread."""
    with ThreadPoolExecutor(1) as pool:
        return pool.submit(action).result(timeout=30)


def _connecting(path: Path) -> Callable[[], sqlite3.Connection]:
    return lambda: sqlite3.connect(path, check_same_thread=False)


@contextlib.contextmanager
def _project(tmp_path: Path) -> Iterator[tuple[Path, OwnerLock]]:
    folder = tmp_path.resolve() / "project"
    create_layout(folder)
    lock = OwnerLock(folder)
    lock.acquire()
    try:
        yield folder, lock
    finally:
        lock.release()


def test_one_thread_has_the_turn_and_another_is_told_the_database_is_locked(
    tmp_path: Path,
) -> None:
    file = database_file(tmp_path / "a.sqlite3")

    def take() -> str:
        with file.one(0.05):
            return "had it"

    with file.one(1):
        with file.one(1):  # the thread that has it may take it again
            pass
        with pytest.raises(sqlite3.OperationalError, match="database is locked") as no:
            _elsewhere(take)
        assert no.value.sqlite_errorcode == sqlite3.SQLITE_BUSY
    assert _elsewhere(take) == "had it"


def test_one_file_has_one_turn_by_whatever_name_it_is_reached(tmp_path: Path) -> None:
    folder = tmp_path / "folder"
    folder.mkdir()
    file = database_file(folder / "a.sqlite3")

    assert database_file(folder / "A.sqlite3") is file  # a disk that ignores case
    assert database_file(folder / "b.sqlite3") is not file
    assert database_file(tmp_path / "a.sqlite3") is not file
    if sys.platform != "win32":
        (tmp_path / "link").symlink_to(folder)
        assert database_file(tmp_path / "link" / "a.sqlite3") is file


def _database(path: Path, mode: str) -> None:
    with contextlib.closing(sqlite3.connect(path)) as db:
        db.execute(f"PRAGMA journal_mode={mode}")
        db.execute("CREATE TABLE t(x)")
        db.commit()


@pytest.mark.parametrize("mode", ["wal", "delete"])
def test_only_a_wal_read_leaves_the_turn_free_while_it_is_on(
    tmp_path: Path, mode: str
) -> None:
    path = tmp_path / "a.sqlite3"
    _database(path, mode)
    file = database_file(path)

    def read() -> str:
        with file.read(_connecting(path), 0.05):
            return "read"

    with file.read(_connecting(path), 1):
        if mode == "wal":
            assert _elsewhere(read) == "read"
        else:
            with pytest.raises(TurnBusy):
                _elsewhere(read)
    with file.one(1), pytest.raises(TurnBusy):  # no connection is made meanwhile
        _elsewhere(read)


def test_the_close_of_a_wal_read_takes_the_turn(tmp_path: Path) -> None:
    """However long ago the connection was made: the writer it read beside may have gone
    and another come."""
    path = tmp_path / "a.sqlite3"
    _database(path, "wal")
    file = database_file(path)
    inside, go, closed = threading.Event(), threading.Event(), threading.Event()

    def read() -> None:
        with file.read(_connecting(path), 1):
            inside.set()
            assert go.wait(30)
        closed.set()

    reader = threading.Thread(target=read)
    reader.start()
    assert inside.wait(30)
    with file.one(1):
        go.set()
        assert not closed.wait(0.3)
    assert closed.wait(30)
    reader.join(30)


def test_folders_without_numbers_for_their_files_have_their_own_turns(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, second = tmp_path / "first", tmp_path / "second"
    first.mkdir()
    second.mkdir()
    real = os.stat

    def numberless(path: Any, *args: Any, **kwargs: Any) -> os.stat_result:
        status = real(path, *args, **kwargs)
        if Path(path) not in (first, second):
            return status
        return os.stat_result((status.st_mode, 0, *status[2:10]))

    monkeypatch.setattr(os, "stat", numberless)
    file = database_file(first / "a.sqlite3")
    assert database_file(second / "a.sqlite3") is not file
    assert database_file(first / "A.sqlite3") is file


def _path_of(database: object) -> Path:
    text = str(database)
    return Path(unquote(urlsplit(text).path) if text.startswith("file:") else text)


@posix
def test_every_connection_to_a_studio_database_is_under_its_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Made and closed by the thread that has the file's turn, and used by it unless the
    connection is in WAL mode, where its own lock keeps it."""
    data, outside = tmp_path / "data", tmp_path / "outside"
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(data))
    built = build_v1(data, outside)
    real = sqlite3.connect
    seen: set[str] = set()
    bare: list[str] = []

    def covered(path: Path) -> bool:
        return bool(database_file(path)._turn._is_owned())  # type: ignore[attr-defined]

    def watched(database: Any, *args: Any, **kwargs: Any) -> sqlite3.Connection:
        path = _path_of(database)
        studio = path.name in {"workspace.sqlite3", "jobs.sqlite3", "studio.sqlite3"}

        def look(what: str) -> None:
            if studio and not covered(path):
                bare.append(f"{what} {path.name}")

        class Watched(sqlite3.Connection):
            def execute(self, sql: str, *more: Any) -> sqlite3.Cursor:
                if studio and not covered(path):
                    mode = super().execute("PRAGMA journal_mode").fetchone()[0]
                    if mode != "wal":
                        bare.append(f"{sql[:40]} {path.name}")
                if sql.startswith("ATTACH") and not covered(built.workspace_db):
                    bare.append("version 1.0's file attached")
                return super().execute(sql, *more)

            def close(self) -> None:
                look("close")
                super().close()

        look("connect")
        seen.add(path.name)
        return real(database, *args, factory=Watched, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", watched)

    v1.list_projects()
    legacy = LegacyReader(data)
    first = legacy.project_ids()[0]
    legacy.digest(first)
    legacy.jobs(first)
    with legacy.read(first, tmp_path / "scratch"):
        pass
    queue = Jobs(data / "jobs.sqlite3", {})
    queue.list()
    queue.submitter(1)
    queue.close()
    Jobs.read(data / "jobs.sqlite3", 1)
    registry = Registry(data)
    registry.entries()
    registry.set_migration_parent(tmp_path)  # a write

    with _project(tmp_path) as (folder, lock):
        for network in (False, True):
            store = ProjectStore.open_owner(folder, lock, network=network)
            with store.writing_sessions():
                pass
            with store.read() as db:
                db.execute("SELECT 1")
            assert store.check() is None
            assert store.synchronous == 2
            assert store.journal_mode == ("delete" if network else "wal")
            ProjectStore.open_reader(folder).close()
            store.close()
            peek(folder)
            assert not damaged(folder)

    assert seen >= {"workspace.sqlite3", "jobs.sqlite3", "studio.sqlite3"}
    assert not bare


@posix
def test_a_read_inside_a_write_leaves_the_writers_lock_held(tmp_path: Path) -> None:
    """The second connection of the same thread is closed while the first holds its
    lock: SQLite puts off that close, and the lock stays."""
    with _project(tmp_path) as (folder, lock):
        store = ProjectStore.open_owner(folder, lock, network=True)
        with store.writing_sessions(), _asking(store.path) as other_gets_it:
            for _ in range(20):
                assert store.command("none") is None
                with store.read() as db:
                    db.execute("SELECT count(*) FROM revisions").fetchone()
                assert not other_gets_it()
        store.close()


def test_a_registry_that_cannot_have_the_turn_says_it_is_busy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = Registry(tmp_path)
    registry.entries()
    monkeypatch.setattr(registry_module, "_BUSY_SECONDS", 0.05)
    with database_file(registry.path).one(1), pytest.raises(RegistryBusy):
        _elsewhere(registry.entries)
    assert registry.entries() == []


def test_a_look_that_cannot_have_the_turn_does_not_call_the_file_damaged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with _project(tmp_path) as (folder, lock):
        store = ProjectStore.open_owner(folder, lock, network=True)
        monkeypatch.setattr(store_module, "_BUSY_SECONDS", 0.05)
        with database_file(store.path).one(1):
            monkeypatch.setattr(store_module, "_BUSY_SECONDS", 20.0)
            started = time.monotonic()
            assert _elsewhere(store.check) is None  # and it does not wait for the turn
            assert time.monotonic() - started < 10
            monkeypatch.setattr(store_module, "_BUSY_SECONDS", 0.05)

            def write() -> None:
                with store.writing_sessions():
                    pass

            with pytest.raises(sqlite3.OperationalError, match="database is locked"):
                _elsewhere(write)
        write()  # nothing was kept against it
        store.close()


_ASK = """
import sqlite3, sys
for _ in sys.stdin:
    db = sqlite3.connect(sys.argv[1], timeout=0, isolation_level=None)
    try:
        db.execute("BEGIN IMMEDIATE")
        db.execute("ROLLBACK")
        print("got it", flush=True)
    except sqlite3.OperationalError:
        print("busy", flush=True)
    finally:
        db.close()
"""


@contextlib.contextmanager
def _asking(path: Path) -> Iterator[Callable[[], bool]]:
    """A second process, and the question whether it gets the write lock of ``path``."""
    child = subprocess.Popen(
        [sys.executable, "-I", "-c", _ASK, str(path)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    assert child.stdin is not None and child.stdout is not None
    ask, answer = child.stdin, child.stdout

    def gets_it() -> bool:
        ask.write("\n")
        ask.flush()
        return answer.readline().strip() == "got it"

    try:
        yield gets_it
    finally:
        ask.close()
        child.wait()


def _lost(
    path: Path,
    write: Callable[[], AbstractContextManager[object]],
    read: Callable[[], object],
    *,
    rounds: int,
    seconds: float,
    until_one: bool = False,
) -> tuple[int, int]:
    """How often another process got the write lock of ``path`` while this one held it,
    and in how many rounds, with three threads that read the file meanwhile."""
    stop = threading.Event()

    def reading() -> None:
        while not stop.is_set():
            with contextlib.suppress(sqlite3.Error, RegistryBusy):
                read()
            time.sleep(0.0005)

    readers = [threading.Thread(target=reading) for _ in range(3)]
    for reader in readers:
        reader.start()
    lost = done = 0
    end = time.monotonic() + seconds
    try:
        with _asking(path) as other_gets_it:
            while done < rounds and time.monotonic() < end and not (until_one and lost):
                busy = contextlib.suppress(sqlite3.OperationalError, RegistryBusy)
                with busy, write():
                    lost += other_gets_it()
                    done += 1
                time.sleep(0.0002)
    finally:
        stop.set()
        for reader in readers:
            reader.join()
    return lost, done


@contextlib.contextmanager
def _registry(tmp_path: Path) -> Iterator[tuple[Path, Any, Any]]:
    registry = Registry(tmp_path)
    registry.entries()

    def write() -> AbstractContextManager[object]:
        return registry._connect(write=True)

    yield registry.path, write, registry.entries


@contextlib.contextmanager
def _network_store(tmp_path: Path) -> Iterator[tuple[Path, Any, Any]]:
    with _project(tmp_path) as (folder, lock):
        store = ProjectStore.open_owner(folder, lock, network=True)

        def read() -> None:
            with store.read() as db:
                db.execute("SELECT count(*) FROM revisions").fetchone()

        try:
            yield store.path, store.writing_sessions, read
        finally:
            store.close()


@contextlib.contextmanager
def _network_store_reading_inside(tmp_path: Path) -> Iterator[tuple[Path, Any, Any]]:
    """Each write reads on a second connection, as a command does."""
    with _project(tmp_path) as (folder, lock):
        store = ProjectStore.open_owner(folder, lock, network=True)

        @contextlib.contextmanager
        def write() -> Iterator[None]:
            with store.writing_sessions():
                assert store.command("none") is None
                yield

        def read() -> None:
            with store.read() as db:
                db.execute("SELECT count(*) FROM revisions").fetchone()

        try:
            yield store.path, write, read
        finally:
            store.close()


@posix
@pytest.mark.parametrize(
    "case", [_registry, _network_store, _network_store_reading_inside]
)
def test_no_second_process_gets_a_lock_that_this_one_holds(
    tmp_path: Path,
    case: Callable[[Path], AbstractContextManager[tuple[Path, Any, Any]]],
) -> None:
    with case(tmp_path) as (path, write, read):
        lost, done = _lost(path, write, read, rounds=3000, seconds=60)
    assert lost == 0
    assert done >= 1000


@posix
@pytest.mark.parametrize("case", [_registry, _network_store])
def test_without_the_turn_a_second_process_gets_it(
    tmp_path: Path,
    case: Callable[[Path], AbstractContextManager[tuple[Path, Any, Any]]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """That the test above can see a loss at all. Skipped where the SQLite in use shows
    none, as a fixed one would not."""
    monkeypatch.setattr(
        database_files.DatabaseFile,
        "one",
        lambda self, wait, **how: contextlib.nullcontext(),
    )
    with case(tmp_path) as (path, write, read):
        lost, done = _lost(path, write, read, rounds=10**9, seconds=30, until_one=True)
    if not lost:
        pytest.skip(
            f"SQLite {sqlite3.sqlite_version} lost no lock here in {done} rounds"
        )
