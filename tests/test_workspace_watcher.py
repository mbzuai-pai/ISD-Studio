"""The watcher of an owned project: what it records of the folder, and what it leaves alone."""

import asyncio
import builtins
import hashlib
import io
import json
import logging
import os
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import closing
from pathlib import Path
from queue import Empty, SimpleQueue
from typing import Any

import pytest

from isd_studio.workspace import reader as reader_module
from isd_studio.workspace import reading
from isd_studio.workspace import watcher as watcher_module
from isd_studio.workspace.answering import Folder, Unanswered
from isd_studio.workspace.content import Content
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.reader import (
    ANSWER_SECONDS,
    GIVE_UP,
    IDLE_SECONDS,
    LONGEST_WAIT_SECONDS,
    SILENT_AFTER,
    NoAnswer,
    Reader,
)
from isd_studio.workspace.scanning import (
    HOLD_SECONDS,
    LONGEST_PAUSE_SECONDS,
    PAUSE_SECONDS,
)
from isd_studio.workspace.store import (
    REVISION_REF_CAP,
    ProjectStore,
    StoredRevision,
    StoreReadOnly,
)
from isd_studio.workspace.watcher import READ_SECONDS, Watcher
from isd_workspace_protocol import Actor
from isd_workspace_protocol.refs import parse_ref

STUDIO = {"kind": "studio"}
PERSON = Actor(kind="person")
posix = pytest.mark.skipif(sys.platform == "win32", reason="POSIX files and locks")


class Clock:
    """The time a test moves. It also ticks a little at every reading, so that a look that
    waits for what never comes ends by itself and the test fails instead of hanging. Files
    are written now, so for the wall clock, an hour ahead, every one of them is at rest."""

    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        self.now += 0.01
        return self.now

    def wall(self) -> float:
        return time.time() + 3600


def no_hazard(folder: Path) -> list[Hazard]:
    return []


@pytest.fixture(autouse=True)
def started() -> Iterator[list["subprocess.Popen[bytes]"]]:
    """The reading processes that a test started, none of which it may leave."""
    processes: list[subprocess.Popen[bytes]] = []
    real = reader_module._Helper.__init__

    def noted(helper: Any) -> None:
        real(helper)
        processes.append(helper.process)

    with pytest.MonkeyPatch.context() as patched:
        patched.setattr(reader_module._Helper, "__init__", noted)
        yield processes  # set up first, so torn down after the watchers
    assert [p.pid for p in processes if p.poll() is None] == []


@pytest.fixture(autouse=True)
def short_waits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(watcher_module, "REST_SECONDS", 0.01)


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def data_dir(tmp_path: Path) -> Path:
    return tmp_path / "data"


@pytest.fixture
def projects(data_dir: Path) -> Iterator[Projects]:
    service = Projects(data_dir, detector=no_hazard)
    yield service
    service.close()


@pytest.fixture
def project(projects: Projects, tmp_path: Path) -> Project:
    (tmp_path / "work").mkdir()
    return projects.create("Lab", tmp_path / "work")


@pytest.fixture
def folder(project: Project) -> Path:
    return project.folder


Make = Callable[..., Watcher]


@pytest.fixture
def make(project: Project, clock: Clock, data_dir: Path) -> Iterator[Make]:
    made: list[Watcher] = []

    def one(**options: Any) -> Watcher:
        options.setdefault("keep_out", (data_dir,))
        options.setdefault("clock", clock)
        options.setdefault("wall", clock.wall)
        watcher = Watcher(project.store, project.uuid, **options)
        made.append(watcher)
        return watcher

    yield one
    for watcher in made:
        watcher.stop()


@pytest.fixture
def watcher(make: Make) -> Watcher:
    """One that has taken its baseline."""
    watcher = make()
    watcher.look()
    return watcher


def recorded(project: Project, after: int = 0) -> list[StoredRevision]:
    return [r for r in project.store.revisions(after) if r.op == "files.changed"]


def said(revision: StoredRevision) -> dict[str, str | None]:
    """Each file a revision lists, with its pin."""
    listed = [parse_ref(ref["uri"]) for ref in revision.refs]
    return {ref.path[0].id: ref.version for ref in listed}


def write(folder: Path, path: str, data: str | bytes = "x") -> str:
    """Write a file and return the pin its content has."""
    file = folder / path
    file.parent.mkdir(parents=True, exist_ok=True)
    content = data.encode() if isinstance(data, str) else data
    file.write_bytes(content)
    return "sha256:" + hashlib.sha256(content).hexdigest()


def later(file: Path, seconds: int = 5) -> None:
    """Give a file another modification time, with the same content."""
    status = file.stat()
    os.utime(file, ns=(status.st_atime_ns, status.st_mtime_ns + seconds * 10**9))


def digests(
    monkeypatch: pytest.MonkeyPatch, before: Callable[[str], None]
) -> dict[str, str | None]:
    """Call ``before`` with each path that is about to be read, and return what each read
    answers with."""
    real = Reader.digest
    answered: dict[str, str | None] = {}

    def noted(files: Reader, path: str, stamp: tuple[int, int]) -> str | None:
        before(path)
        answered[path] = real(files, path, stamp)
        return answered[path]

    monkeypatch.setattr(Reader, "digest", noted)
    return answered


def step(watcher: Watcher) -> set[str]:
    """One look, without the waiting that :meth:`Watcher.look` does."""
    return set(watcher._look_once())


# Stopping: first, since what follows stops watchers without a limit on the wait -------


def test_stop_ends_the_watchers_thread_and_waits_for_it(
    project: Project, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    run = Watcher._run

    def slow_to_end(watcher: Watcher) -> None:
        run(watcher)
        time.sleep(0.05)

    monkeypatch.setattr(Watcher, "_run", slow_to_end)
    # Not with ``make``, which stops what it made and would wait for ever.
    watcher = Watcher(project.store, project.uuid, keep_out=(data_dir,))
    watcher.start()
    stopper = threading.Thread(target=watcher.stop, daemon=True)
    stopper.start()
    stopper.join(10)
    assert not stopper.is_alive() and not watcher._thread.is_alive()


# What is recorded --------------------------------------------------------------------


def test_the_first_look_records_nothing(
    project: Project, folder: Path, make: Make
) -> None:
    write(folder, "a.csv")
    before = project.store.rev
    watcher = make()
    watcher.look()
    watcher.look()
    assert project.store.rev == before


def test_files_made_changed_and_removed_are_one_revision_by_studio(
    project: Project, folder: Path, make: Make
) -> None:
    write(folder, "changed.txt", "old")
    write(folder, "removed.txt")
    watcher = make()
    watcher.look()
    changed = write(folder, "changed.txt", "newer")
    made = write(folder, "results/made file.csv", "1,2\n")
    (folder / "removed.txt").unlink()
    before = project.store.rev
    watcher.look()

    (revision,) = recorded(project, before)
    assert revision.actor == {"kind": "studio"}
    assert revision.command is None
    assert revision.observed_actor is None
    assert revision.more == 0
    assert said(revision) == {
        "changed.txt": changed,
        "removed.txt": "absent",
        "results/made file.csv": made,
    }
    assert [ref["label"] for ref in revision.refs] == [
        "changed.txt",
        "removed.txt",
        "results/made file.csv",
    ]
    assert revision.refs[2]["uri"] == (
        f"isd://{project.uuid}/file/results%2Fmade%20file.csv?v={made}"
    )
    revision.as_protocol()  # a client's parser takes it


def test_who_made_what_the_watcher_saw_is_not_known(
    project: Project, folder: Path, watcher: Watcher
) -> None:
    pin = write(folder, "a.txt")
    watcher.look()
    reference = f"isd://{project.uuid}/file/a.txt"
    (maker,) = project.store.makers([(reference, "content", pin)])
    assert maker is not None
    assert (maker.studio, maker.op) == ("watcher", "files.changed")


def test_a_renamed_file_is_gone_under_one_name_and_there_under_the_other(
    project: Project, folder: Path, make: Make
) -> None:
    pin = write(folder, "old.txt", "same")
    watcher = make()
    watcher.look()
    before = project.store.rev
    (folder / "old.txt").rename(folder / "new.txt")
    watcher.look()
    (revision,) = recorded(project, before)
    assert said(revision) == {"new.txt": pin, "old.txt": "absent"}


def test_a_time_that_changes_alone_is_not_recorded_twice(
    project: Project, folder: Path, watcher: Watcher
) -> None:
    write(folder, "a.txt")
    watcher.look()
    before = project.store.rev
    later(folder / "a.txt")
    watcher.look()
    assert project.store.rev == before


def test_a_removal_is_recorded_once_and_a_return_again(
    project: Project, folder: Path, watcher: Watcher
) -> None:
    pin = write(folder, "a.txt")
    watcher.look()
    (folder / "a.txt").unlink()
    watcher.look()
    write(folder, "a.txt")
    watcher.look()
    assert [said(r)["a.txt"] for r in recorded(project)] == [pin, "absent", pin]


def registered(project: Project, projects: Projects, file: Path) -> None:
    """Register ``file`` as an artifact of a new experiment, as a command does."""
    content = Content(projects)
    dataset = content.import_dataset(
        project.project_id, actor=PERSON, filename="d.csv", text="id,sequence\na,ACGU\n"
    )
    content.save_experiment(
        project.project_id,
        int(str(dataset["id"])),
        "E",
        [("Figure", "plot", file)],
        actor=PERSON,
    )


def test_what_a_command_recorded_is_not_recorded_again(
    project: Project, projects: Projects, folder: Path, watcher: Watcher
) -> None:
    write(folder, "figure.svg", "<svg/>")
    registered(project, projects, folder / "figure.svg")  # and imports a dataset
    watcher.look()
    assert (folder / "data" / "1-d.csv").is_file()  # which wrote this
    assert not recorded(project)


def test_a_return_to_a_registered_content_after_another_is_recorded(
    project: Project, projects: Projects, folder: Path, watcher: Watcher
) -> None:
    first = write(folder, "figure.svg", "first")
    registered(project, projects, folder / "figure.svg")
    watcher.look()
    second = write(folder, "figure.svg", "second")
    watcher.look()
    write(folder, "figure.svg", "first")
    later(folder / "figure.svg")
    watcher.look()
    listed = [said(r).get("figure.svg") for r in recorded(project)]
    assert [pin for pin in listed if pin] == [second, first]


def test_a_registration_after_a_look_counts_over_what_the_look_said(
    project: Project, projects: Projects, folder: Path, watcher: Watcher
) -> None:
    write(folder, "figure.svg", "first")
    watcher.look()
    write(folder, "figure.svg", "second")
    registered(project, projects, folder / "figure.svg")
    watcher.look()
    listed = [said(r).get("figure.svg") for r in recorded(project)]
    assert len([pin for pin in listed if pin]) == 1


def test_a_command_that_records_a_file_while_it_is_read_is_not_repeated(
    project: Project,
    projects: Projects,
    folder: Path,
    watcher: Watcher,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    write(folder, "figure.svg", "content")
    done: list[str] = []

    def command(path: str) -> None:
        if not done:
            done.append(path)
            registered(project, projects, folder / "figure.svg")

    digests(monkeypatch, command)
    watcher.look()
    assert done == ["figure.svg"]
    assert not [r for r in recorded(project) if "figure.svg" in said(r)]


def test_a_name_that_no_reference_can_hold_is_left_out(
    project: Project, folder: Path, watcher: Watcher
) -> None:
    if sys.platform == "win32":
        pytest.skip("Windows has no such names")
    write(folder, "c:drive")
    write(folder, "back\\slash")
    watcher.look()
    assert recorded(project) == []
    write(folder, "fine")
    watcher.look()
    assert [list(said(r)) for r in recorded(project)] == [["fine"]]


def test_a_file_that_is_too_large_is_listed_without_a_pin(
    project: Project, folder: Path, watcher: Watcher, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(reader_module, "HASH_LIMIT", 4)
    write(folder, "big.bin", "12345")
    watcher.look()
    write(folder, "big.bin", "123456")
    watcher.look()
    assert [said(r) for r in recorded(project)] == [
        {"big.bin": None},
        {"big.bin": None},
    ]


@posix
def test_a_file_that_cannot_be_read_is_listed_without_a_pin(
    project: Project, folder: Path, watcher: Watcher
) -> None:
    write(folder, "locked.txt")
    (folder / "locked.txt").chmod(0)
    if os.access(folder / "locked.txt", os.R_OK):
        pytest.skip("this account reads every file")
    watcher.look()
    (revision,) = recorded(project)
    assert said(revision) == {"locked.txt": None}


def test_a_file_that_goes_away_between_the_listing_and_the_read(
    project: Project,
    folder: Path,
    make: Make,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    write(folder, "old.txt")
    watcher = make()
    watcher.look()
    write(folder, "old.txt", "changed")
    write(folder, "new.txt")

    def vanish(path: str) -> None:
        (folder / path).unlink(missing_ok=True)

    before = project.store.rev
    with monkeypatch.context() as patched:
        digests(patched, vanish)
        step(watcher)
    assert project.store.rev == before
    watcher.look()
    (revision,) = recorded(project, before)
    assert said(revision) == {"old.txt": "absent"}
    assert not caplog.records


def test_past_the_cap_files_are_counted_and_not_read(
    project: Project, folder: Path, watcher: Watcher, monkeypatch: pytest.MonkeyPatch
) -> None:
    for number in range(REVISION_REF_CAP + 50):
        write(folder, f"{number:03}.txt", str(number))
    read: list[str] = []
    digests(monkeypatch, read.append)
    watcher.look()
    (revision,) = recorded(project)
    assert len(revision.refs) == len(read) == REVISION_REF_CAP
    assert revision.more == 50
    assert all(said(revision).values())


def test_files_that_were_recorded_before_do_not_take_a_place_in_the_list(
    project: Project, folder: Path, watcher: Watcher, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(watcher_module, "REVISION_REF_CAP", 2)
    for name in ("a", "b"):
        write(folder, name)
    watcher.look()
    for name in ("a", "b"):
        later(folder / name)
    pins = {name: write(folder, name, name) for name in ("c", "d")}
    watcher.look()
    assert said(recorded(project)[-1]) == pins


def test_thousands_of_files_at_once_make_one_revision(
    project: Project, folder: Path, watcher: Watcher, monkeypatch: pytest.MonkeyPatch
) -> None:
    (folder / "out").mkdir()
    for number in range(5000):
        (folder / "out" / f"{number}.txt").write_bytes(b"x")
    reading, turned = threading.Event(), threading.Event()
    held: list[str] = []

    def wait_for_the_loop(path: str) -> None:
        reading.set()
        if not held and not turned.wait(30):
            held.append(path)

    digests(monkeypatch, wait_for_the_loop)

    async def serve() -> None:
        looking = asyncio.create_task(asyncio.to_thread(watcher.look))
        while not looking.done():
            await asyncio.sleep(0.001)
            if reading.is_set():
                turned.set()  # the loop went round while a file was being read
        await looking

    before = project.store.rev
    asyncio.run(serve())
    (revision,) = recorded(project, before)
    assert len(revision.refs) == REVISION_REF_CAP
    assert revision.more == 5000 - REVISION_REF_CAP
    assert reading.is_set() and not held, "the event loop was held"


def test_the_store_can_be_written_while_files_are_read(
    project: Project, folder: Path, watcher: Watcher, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(folder, "a.txt")
    wrote: list[bool] = []

    def command(path: str) -> None:
        def write_something() -> None:
            with project.store.transaction(STUDIO, "workspace.label"):
                pass

        other = threading.Thread(target=write_something, daemon=True)
        other.start()
        other.join(10)
        wrote.append(not other.is_alive())

    digests(monkeypatch, command)
    watcher.look()
    assert wrote == [True]


def test_files_are_read_on_the_watchers_own_thread(
    project: Project, folder: Path, make: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    readers: list[str] = []
    looked = threading.Event()
    watcher = make()
    watcher.look()
    digests(monkeypatch, lambda _: readers.append(threading.current_thread().name))
    monkeypatch.setattr(watcher_module, "pause_after", lambda took: 0.01)
    project.store.listen(looked.set)
    write(folder, "a.txt")
    watcher.start()
    assert looked.wait(10)
    watcher.stop()
    assert readers == ["isd-watch"]


def test_the_pause_follows_what_the_last_look_took(
    make: Make, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    watcher = make()
    took: list[float] = []
    twice = threading.Event()

    def slow() -> set[str]:
        clock.now += 3
        return set()

    def pause(seconds: float) -> float:
        took.append(seconds)
        if len(took) > 1:
            twice.set()
        return 0.01

    monkeypatch.setattr(watcher, "_look_once", slow)
    monkeypatch.setattr(watcher_module, "pause_after", pause)
    watcher.start()
    assert twice.wait(10)
    watcher.stop()
    assert took[:2] == pytest.approx([3, 3], abs=0.1)


# Waiting for a look ------------------------------------------------------------------


def fresh(file: Path, clock: Clock) -> None:
    """Make a file one that was modified at this moment of the watcher's wall clock."""
    now = int(clock.wall() * 1e9)
    os.utime(file, ns=(now, now))


def test_a_look_waits_until_what_was_there_is_recorded(
    project: Project, folder: Path, make: Make, clock: Clock
) -> None:
    still = [time.time() + 3600]
    watcher = make(wall=lambda: still[0])
    watcher.look()
    write(folder, "a.txt")
    os.utime(folder / "a.txt", ns=(int(still[0] * 1e9),) * 2)  # written this moment
    waiting = threading.Thread(target=watcher.look, daemon=True)
    waiting.start()
    waiting.join(0.05)
    assert waiting.is_alive()
    assert recorded(project) == []
    still[0] += 1  # it rests
    waiting.join(10)
    assert not waiting.is_alive()
    assert [list(said(r)) for r in recorded(project)] == [["a.txt"]]


def just_written(folder: Path, path: str) -> None:
    """Write a file whose time is a moment before 1 second past 1970."""
    write(folder, path)
    os.utime(folder / path, ns=(10**9 - 7, 10**9 - 7))


def test_a_look_waits_ten_seconds_at_most(
    project: Project, folder: Path, make: Make, clock: Clock
) -> None:
    watcher = make(wall=lambda: 1.0)
    watcher.look()
    just_written(folder, "a.txt")  # for this wall clock, for ever
    waiting = threading.Thread(target=watcher.look, daemon=True)
    waiting.start()
    waiting.join(0.05)
    assert waiting.is_alive()
    clock.now += 11
    waiting.join(10)
    assert not waiting.is_alive()
    assert [list(said(r)) for r in recorded(project)] == [["a.txt"]]


def test_a_look_at_a_folder_that_went_away_ends(
    project: Project, folder: Path, make: Make, clock: Clock, tmp_path: Path
) -> None:
    watcher = make(wall=lambda: 1.0)
    watcher.look()
    just_written(folder, "a.txt")
    assert step(watcher) == {"a.txt"}
    folder.rename(tmp_path / "away")
    waiting = threading.Thread(target=watcher.look, daemon=True)
    waiting.start()
    clock.now += 11
    waiting.join(10)
    assert not waiting.is_alive()
    (tmp_path / "away").rename(folder)


# What is left alone ------------------------------------------------------------------


@pytest.mark.parametrize("gone", ["folder", "isd"])
def test_a_project_folder_that_is_not_there_is_not_emptied(
    project: Project,
    folder: Path,
    make: Make,
    tmp_path: Path,
    gone: str,
    caplog: pytest.LogCaptureFixture,
) -> None:
    write(folder, "a.txt")
    watcher = make()
    watcher.look()
    before = project.store.rev
    what = folder if gone == "folder" else folder / ".isd"
    what.rename(tmp_path / "away")
    watcher.look()
    watcher.look()
    (tmp_path / "away").rename(what)
    watcher.look()
    assert project.store.rev == before
    assert not caplog.records
    assert not watcher.stopped


_PROBE = """
import fcntl, struct, sys
start, length = int(sys.argv[2]), int(sys.argv[3])
mac = sys.platform == "darwin"  # struct flock differs
layout = "qqihh" if mac else "hhqqi0q"
if mac:
    asked = struct.pack(layout, start, length, 0, fcntl.F_WRLCK, 0)
else:
    asked = struct.pack(layout, fcntl.F_WRLCK, 0, start, length, 0)
with open(sys.argv[1], "rb+") as file:
    found = struct.unpack(layout, fcntl.fcntl(file, fcntl.F_GETLK, asked))
kind, holder = (found[3], found[2]) if mac else (found[0], found[4])
print(0 if kind == fcntl.F_UNLCK else holder)
"""


def lock_holder(path: Path, start: int, length: int) -> int:
    """The process that holds a lock on these bytes, asked from another one with
    ``F_GETLK``; 0 where nobody does."""
    asked = subprocess.run(
        [sys.executable, "-c", _PROBE, str(path), str(start), str(length)],
        capture_output=True,
        text=True,
        check=True,
    )
    return int(asked.stdout)


def locks_are_held(store: ProjectStore) -> tuple[bool, bool]:
    """SQLite's SHARED lock on the database, and its lock on the shared memory."""
    return (
        lock_holder(store.path, 0x40000002, 510) == os.getpid(),
        lock_holder(Path(f"{store.path}-shm"), 128, 1) == os.getpid(),
    )


@posix
def test_the_watcher_drops_none_of_sqlites_locks(
    project: Project, folder: Path, watcher: Watcher
) -> None:
    write(folder, "a.txt")
    watcher.look()
    assert locks_are_held(project.store) == (True, True)
    names = ["studio.sqlite3", "studio.sqlite3-wal", "studio.sqlite3-shm"]
    (folder / "links").mkdir()
    for name in names:
        os.link(folder / ".isd" / name, folder / "links" / name)
        (folder / "links" / f"to-{name}").symlink_to(folder / ".isd" / name)
    (folder / "links" / "isd").symlink_to(folder / ".isd")
    (folder / ".gitignore").symlink_to(folder / ".isd" / "studio.sqlite3")
    before = project.store.rev
    watcher.look()
    write(folder, "b.txt")
    watcher.look()
    assert locks_are_held(project.store) == (True, True)
    listed = [path for r in recorded(project, before) for path in said(r)]
    assert listed == ["b.txt"]


STORE_FILES = ["studio.sqlite3", "studio.sqlite3-wal", "studio.sqlite3-shm"]
# The bytes that SQLite locks in them; it locks none of the log's.
LOCKED = {"studio.sqlite3": (0x40000002, 510), "studio.sqlite3-shm": (128, 1)}


@posix
@pytest.mark.parametrize("name", STORE_FILES)
def test_the_projects_own_store_file_read_under_another_name_keeps_its_locks(
    project: Project, folder: Path, watcher: Watcher, name: str
) -> None:
    # Without it the store cannot be used, so the watcher is not the one to ask.
    moved = folder / "moved.bin"
    (folder / ".isd" / name).rename(moved)
    try:
        status = moved.stat()
        stamp = (status.st_size, status.st_mtime_ns)
        assert watcher._reader.digest("moved.bin", stamp) is not None
        step(watcher)
        if name in LOCKED:
            assert lock_holder(moved, *LOCKED[name]) == os.getpid()
    finally:
        moved.rename(folder / ".isd" / name)
    assert locks_are_held(project.store) == (True, True)


@posix
@pytest.mark.parametrize("name", STORE_FILES)
@pytest.mark.parametrize("to", ["moved.bin", ".gitignore"])
def test_a_file_of_another_store_moved_in_is_read_and_keeps_its_locks(
    projects: Projects,
    project: Project,
    watcher: Watcher,
    folder: Path,
    tmp_path: Path,
    name: str,
    to: str,
) -> None:
    # Nothing tells it from any other file: it is read, and by another process.
    (tmp_path / "second").mkdir()
    other = projects.create("Other", tmp_path / "second")
    watcher.look()
    moved = folder / to
    (other.folder / ".isd" / name).rename(moved)
    try:
        watcher.look()
        assert said(recorded(project)[-1])[to] is not None
        if name in LOCKED:
            assert lock_holder(moved, *LOCKED[name]) == os.getpid()
    finally:
        moved.rename(other.folder / ".isd" / name)


@posix
@pytest.mark.parametrize("to", ["moved.bin", ".gitignore", "deep/er/cache.pyc"])
def test_another_database_of_the_service_moved_in_keeps_its_locks(
    project: Project,
    folder: Path,
    watcher: Watcher,
    data_dir: Path,
    to: str,
) -> None:
    watcher.look()
    db = sqlite3.connect(data_dir / "other.sqlite3", isolation_level=None)
    try:
        db.execute("CREATE TABLE t (x)")
        db.execute("BEGIN")
        db.execute("SELECT * FROM t").fetchall()  # holds SQLite's SHARED lock
        moved = folder / to
        moved.parent.mkdir(parents=True, exist_ok=True)
        (data_dir / "other.sqlite3").rename(moved)
        content = "sha256:" + hashlib.sha256(moved.read_bytes()).hexdigest()
        db.execute("COMMIT")  # reading it here has just dropped the lock
        db.execute("BEGIN")
        db.execute("SELECT * FROM t").fetchall()
        watcher.look()
        assert lock_holder(moved, 0x40000002, 510) == os.getpid()
    finally:
        db.close()
    assert [said(r) for r in recorded(project)] == [{to: content}]


@posix
def test_the_store_of_a_project_inside_is_left_alone_when_its_folder_is_renamed(
    projects: Projects, project: Project, folder: Path, watcher: Watcher
) -> None:
    inner = projects.create("Inner", folder)
    watcher.look()
    (inner.folder / ".isd").rename(inner.folder / "isd-old")
    moved = inner.folder / "isd-old" / "studio.sqlite3"
    before = project.store.rev
    watcher.look()
    write(inner.folder, "isd-old/more.txt")  # not the person's files either
    watcher.look()
    assert lock_holder(moved, 0x40000002, 510) == os.getpid()
    assert lock_holder(Path(f"{moved}-shm"), 128, 1) == os.getpid()
    assert recorded(project, before) == []
    (inner.folder / "isd-old").rename(inner.folder / ".isd")


# The reading process ------------------------------------------------------------------


@posix
def test_the_service_opens_no_file_of_the_project(
    folder: Path, watcher: Watcher, monkeypatch: pytest.MonkeyPatch
) -> None:
    pins = {name: write(folder, name, name) for name in ("a.txt", "deep/down/b")}
    write(folder, ".gitignore", "*.log\n")
    opened: list[str] = []

    def noted(real: Callable[..., Any]) -> Callable[..., Any]:
        def one(path: Any, *args: Any, **options: Any) -> Any:
            if not isinstance(path, int) and path != os.devnull:
                folder_only = args and isinstance(args[0], int)
                if not (folder_only and args[0] & os.O_DIRECTORY):
                    opened.append(os.fsdecode(path))
            return real(path, *args, **options)

        return one

    with monkeypatch.context() as patched:
        for module, name in ((os, "open"), (io, "open"), (builtins, "open")):
            patched.setattr(module, name, noted(getattr(module, name)))
        answered = digests(patched, lambda _: None)
        watcher.look()
    assert {name: answered[name] for name in pins} == pins
    assert opened == []


def test_a_file_that_got_no_answer_is_left_for_a_later_look(
    project: Project, folder: Path, watcher: Watcher, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = Reader.digest
    silent = ["a.txt"]

    def once(files: Reader, path: str, stamp: tuple[int, int]) -> str | None:
        if path in silent:
            silent.remove(path)
            raise NoAnswer(path)
        return real(files, path, stamp)

    monkeypatch.setattr(Reader, "digest", once)
    pins = {name: write(folder, name, name) for name in ("a.txt", "b.txt")}
    before = project.store.rev
    step(watcher)
    assert [said(r) for r in recorded(project, before)] == [{"b.txt": pins["b.txt"]}]
    step(watcher)  # asked for again
    assert said(recorded(project)[-1]) == {"a.txt": pins["a.txt"]}


def test_an_idle_reading_process_is_ended_between_looks(
    folder: Path,
    watcher: Watcher,
    clock: Clock,
    started: list["subprocess.Popen[bytes]"],
) -> None:
    write(folder, "a.txt")
    watcher.look()
    (process,) = started
    step(watcher)
    assert process.poll() is None
    clock.now += IDLE_SECONDS
    step(watcher)
    assert process.poll() == 0


def test_stopping_the_watcher_ends_its_reading_process(
    folder: Path, watcher: Watcher, started: list["subprocess.Popen[bytes]"]
) -> None:
    write(folder, "a.txt")
    watcher.look()
    (process,) = started
    watcher.stop()
    assert process.poll() == 0


def test_a_watcher_that_stops_itself_ends_its_reading_process(
    project: Project,
    folder: Path,
    watcher: Watcher,
    started: list["subprocess.Popen[bytes]"],
) -> None:
    write(folder, "a.txt")
    watcher.look()
    (process,) = started
    project.store.close()
    step(watcher)
    assert watcher.stopped and process.poll() == 0


def hanging(monkeypatch: pytest.MonkeyPatch) -> threading.Event:
    """A reading process that never gets back from a file whose name begins "hang", and an
    event that is set once one has been asked for."""
    source = str(Path(reader_module.__file__).parents[2])
    code = f"""
import sys, time
sys.path.insert(0, {source!r})
from isd_studio.workspace import reading
real = reading.answer
def answer(root, path, *rest):
    if path.startswith("hang"):
        time.sleep(60)
    return real(root, path, *rest)
reading.answer = answer
reading.main()
"""
    monkeypatch.setattr(reader_module, "_command", lambda: [sys.executable, "-c", code])
    asked = threading.Event()
    real = reader_module._Helper.ask

    def noted(helper: Any, request: bytes, seconds: float) -> bytes:
        if b'"path": "hang' in request:
            asked.set()
        return real(helper, request, seconds)

    monkeypatch.setattr(reader_module._Helper, "ask", noted)
    return asked


def test_stop_does_not_wait_for_a_drive_that_does_not_answer(
    project: Project,
    folder: Path,
    watcher: Watcher,
    monkeypatch: pytest.MonkeyPatch,
    started: list["subprocess.Popen[bytes]"],
) -> None:
    asked = hanging(monkeypatch)
    write(folder, "hang.bin")
    looking = threading.Thread(target=watcher.look, daemon=True)
    looking.start()
    assert asked.wait(30)
    before = time.monotonic()
    watcher.stop()
    assert time.monotonic() - before < 10  # its time is 20 seconds
    looking.join(10)
    assert not looking.is_alive()
    assert recorded(project) == []
    assert all(process.poll() is not None for process in started)


def test_one_project_that_waits_for_its_drive_holds_up_no_other(
    projects: Projects,
    project: Project,
    watcher: Watcher,
    folder: Path,
    clock: Clock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "other-work").mkdir()
    other = projects.create("Other", tmp_path / "other-work")
    second = Watcher(other.store, other.uuid, clock=clock, wall=clock.wall)
    second.look()
    asked = hanging(monkeypatch)
    write(other.folder, "hang.bin")
    looking = threading.Thread(target=second.look, daemon=True)
    looking.start()
    try:
        assert asked.wait(30)
        write(folder, "a.txt")
        watcher.look()
        assert [list(said(r)) for r in recorded(project)] == [["a.txt"]]
        assert looking.is_alive()
    finally:
        second.stop()
        looking.join(10)


# What is being changed while it is looked at -----------------------------------------


def test_a_file_saved_by_moving_the_old_one_aside_is_changed_and_not_removed(
    project: Project, folder: Path, make: Make
) -> None:
    write(folder, "paper.md", "one")
    watcher = make()
    watcher.look()
    (folder / "paper.md").rename(folder / "paper.md~")
    step(watcher)  # a look falls between the two steps of the save
    pin = write(folder, "paper.md", "two")
    (folder / "paper.md~").unlink()
    watcher.look()
    assert [said(r) for r in recorded(project)] == [{"paper.md": pin}]


def test_a_file_that_is_back_before_the_revision_is_written_is_not_said_to_be_gone(
    project: Project, folder: Path, make: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(folder, "paper.md", "one")
    watcher = make()
    watcher.look()
    (folder / "paper.md").unlink()
    big = write(folder, "big.bin", "b")
    back: list[str] = []

    def written_meanwhile(path: str) -> None:
        if path == "big.bin":
            back.append(write(folder, "paper.md", "two"))

    digests(monkeypatch, written_meanwhile)
    watcher.look()
    assert [said(r) for r in recorded(project)] == [
        {"big.bin": big},
        {"paper.md": back[0]},
    ]


@posix
def test_a_folder_that_a_link_replaces_has_lost_its_files(
    project: Project, folder: Path, make: Make, tmp_path: Path
) -> None:
    write(folder, "data/x.csv")
    watcher = make()
    watcher.look()
    (folder / "data").rename(tmp_path / "elsewhere")
    (folder / "data").symlink_to(tmp_path / "elsewhere")
    watcher.look()
    assert [said(r) for r in recorded(project)] == [{"data/x.csv": "absent"}]


def test_a_name_that_changes_its_case_alone_is_one_gone_and_one_there(
    project: Project, folder: Path, make: Make
) -> None:
    write(folder, "a.txt")
    watcher = make()
    watcher.look()
    (folder / "a.txt").rename(folder / "A.txt")
    watcher.look()
    (revision,) = recorded(project)
    assert said(revision).keys() == {"a.txt", "A.txt"}
    assert said(revision)["a.txt"] == "absent"


def test_what_the_ignore_file_leaves_out_stays_so_while_it_is_not_read(
    project: Project, folder: Path, make: Make, tmp_path: Path
) -> None:
    write(folder, ".gitignore", "private/\n")
    write(folder, "private/patients.csv", "1")
    watcher = make()
    watcher.look()
    os.link(folder / ".gitignore", tmp_path / "copy-of-the-ignore-file")
    write(folder, "private/patients.csv", "22")
    watcher.look()
    assert recorded(project) == []


@pytest.mark.parametrize("name", ["studio.sqlite3", "pyvenv.cfg"])
def test_a_folder_that_one_such_file_was_copied_into_stays_watched(
    project: Project, folder: Path, make: Make, name: str
) -> None:
    write(folder, "results/fig.svg", "1")
    watcher = make()
    watcher.look()
    write(folder, f"results/{name}", "copy")
    watcher.look()
    (folder / "results" / name).unlink()
    watcher.look()
    after = project.store.rev
    changed = write(folder, "results/fig.svg", "changed later")
    made = write(folder, "results/new.csv", "new")
    watcher.look()
    assert [said(r) for r in recorded(project, after)] == [
        {"results/fig.svg": changed, "results/new.csv": made}
    ]


def test_a_folder_that_does_not_answer_is_not_looked_at(
    project: Project, folder: Path, watcher: Watcher, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(folder, "a.txt")
    looked: list[bool] = []

    def refuse(asked: Folder) -> None:
        raise Unanswered("folder_not_answering", asked.path, 15)

    with monkeypatch.context() as patched:
        patched.setattr(Folder, "refuse", refuse)
        patched.setattr(watcher._tracker, "look", lambda: looked.append(True))
        step(watcher)
    assert not looked and not watcher.stopped
    watcher.look()
    assert [list(said(r)) for r in recorded(project)] == [["a.txt"]]


def test_a_closed_store_stops_the_watcher_quietly(
    project: Project, folder: Path, watcher: Watcher, caplog: pytest.LogCaptureFixture
) -> None:
    project.store.close()
    write(folder, "a.txt")
    watcher.look()
    assert watcher.stopped
    assert not caplog.records


def test_a_replaced_store_stops_the_watcher_quietly(
    project: Project,
    folder: Path,
    watcher: Watcher,
    caplog: pytest.LogCaptureFixture,
    started: list["subprocess.Popen[bytes]"],
) -> None:
    database = folder / ".isd" / "studio.sqlite3"
    write(folder, "a.txt")
    watcher.look()
    before = database.read_bytes()
    os.replace(write_beside(database, before), database)
    write(folder, "b.txt")
    watcher.look()
    assert watcher.stopped
    assert project.store.read_only_reason == "replaced"
    assert started and all(process.poll() == 0 for process in started)
    assert not caplog.records


def write_beside(database: Path, data: bytes) -> Path:
    beside = database.with_name("restored")
    beside.write_bytes(data)
    return beside


def test_a_store_that_is_closed_under_a_look_stops_the_watcher(
    project: Project,
    folder: Path,
    watcher: Watcher,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    write(folder, "a.txt")
    digests(monkeypatch, lambda _: project.store.close())
    watcher.look()
    assert watcher.stopped
    assert not caplog.records


def test_a_look_that_fails_is_said_once_and_tried_again(
    project: Project,
    folder: Path,
    watcher: Watcher,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    write(folder, "a.txt")
    real = project.store.transaction

    def busy(*args: Any, **options: Any) -> Any:
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(project.store, "transaction", busy)
    caplog.set_level(logging.DEBUG, watcher_module.__name__)
    step(watcher)
    step(watcher)
    assert [r.levelno for r in caplog.records] == [logging.WARNING, logging.DEBUG]
    monkeypatch.setattr(project.store, "transaction", real)
    watcher.look()
    assert [list(said(r)) for r in recorded(project)] == [["a.txt"]]
    assert not watcher.stopped


def test_stop_returns_once_the_look_under_way_has_ended(
    project: Project, folder: Path, watcher: Watcher, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(folder, "a.txt")
    reading, go_on = threading.Event(), threading.Event()

    def wait(path: str) -> None:
        reading.set()
        go_on.wait(10)

    digests(monkeypatch, wait)
    looking = threading.Thread(target=watcher.look, daemon=True)
    looking.start()
    assert reading.wait(10)
    stopping = threading.Thread(target=watcher.stop, daemon=True)
    stopping.start()
    stopping.join(0.05)
    assert stopping.is_alive()
    go_on.set()
    stopping.join(10)
    assert not stopping.is_alive()
    assert recorded(project) == []  # a read that is told to stop records nothing
    watcher.look()  # and a stopped watcher looks no more
    assert recorded(project) == []


# In a service ------------------------------------------------------------------------


@pytest.fixture
def service(data_dir: Path) -> Iterator[Projects]:
    watching = Projects(data_dir, detector=no_hazard, watch=True)
    yield watching
    watching.close()


@pytest.fixture
def work(tmp_path: Path) -> Path:
    path = tmp_path / "work"
    path.mkdir()
    return path


def test_a_project_that_a_service_holds_has_a_watcher_until_it_is_closed(
    service: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = service.create("Lab", work)
    watcher = project.watcher
    assert watcher is not None
    assert watcher._thread.is_alive()
    order: list[bool] = []
    real = project.store.close

    def close_store() -> None:
        order.append(watcher._thread.is_alive())
        real()

    monkeypatch.setattr(project.store, "close", close_store)
    service.close()
    assert order == [False], "the watcher had not ended when the store closed"
    again = service.get(project.project_id)
    assert again.watcher is not watcher
    assert again.watcher is not None and not again.watcher.stopped


def test_the_watcher_of_a_service_records_what_changes(
    service: Projects, work: Path
) -> None:
    project = service.create("Lab", work)
    assert project.watcher is not None
    project.watcher.look()
    write(project.folder, "a.txt")
    project.watcher.look()
    assert [list(said(r)) for r in recorded(project)] == [["a.txt"]]
    assert recorded(project)[0].actor == {"kind": "studio"}


def test_a_service_does_not_watch_its_own_data_folder(tmp_path: Path) -> None:
    # A person can open as a project a folder that holds Studio's data folder. What the
    # service writes there when it records a revision must not make the next one.
    (tmp_path / "outer").mkdir()
    service = Projects(tmp_path / "outer" / "studio", detector=no_hazard, watch=True)
    try:
        project = service.open(tmp_path / "outer")
        assert project.watcher is not None
        project.watcher.look()
        write(service.data_dir, "written.log")
        write(project.folder, "a.txt")
        project.watcher.look()
        assert [list(said(r)) for r in recorded(project)] == [["a.txt"]]
    finally:
        service.close()


def test_a_forgotten_project_is_not_watched(service: Projects, work: Path) -> None:
    project = service.create("Lab", work)
    watcher = project.watcher
    assert watcher is not None
    service.forget(project.project_id)
    assert watcher.stopped


def test_only_the_owner_watches(service: Projects, work: Path, tmp_path: Path) -> None:
    project = service.create("Lab", work)
    other = Projects(tmp_path / "data", detector=no_hazard, watch=True)
    read = other.get(project.project_id)
    assert not read.owner
    assert read.watcher is None
    other.close()


def test_projects_that_no_service_holds_are_not_watched(project: Project) -> None:
    assert project.watcher is None


def test_an_opened_folder_is_watched_and_a_shut_down_leaves_no_watcher(
    service: Projects, work: Path
) -> None:
    write(work, "old.txt")
    shutil.copytree(work, work.with_name("copied"))
    project = service.open(work)
    assert project.watcher is not None
    service.shutdown()
    assert project.watcher.stopped
    assert not project.watcher._thread.is_alive()


def test_a_watcher_that_is_stopped_before_it_is_started_stays_stopped(
    make: Make,
) -> None:
    watcher = make()
    watcher.stop()
    watcher.look()
    watcher.start()
    watcher._thread.join(10)
    assert not watcher._thread.is_alive()


def test_a_store_that_is_read_only_is_not_looked_at(
    project: Project, folder: Path, make: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    watcher = make()
    monkeypatch.setattr(
        type(project.store), "read_only_reason", property(lambda _: "modified")
    )
    write(folder, "a.txt")
    watcher.look()
    assert watcher.stopped


def test_a_read_only_store_found_at_the_write_stops_quietly(
    project: Project,
    watcher: Watcher,
    folder: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    write(folder, "a.txt")

    def refused(*args: Any, **options: Any) -> Any:
        raise StoreReadOnly("modified", "changed_underneath", folder=folder)

    monkeypatch.setattr(project.store, "transaction", refused)
    watcher.look()
    assert watcher.stopped
    assert not caplog.records


def test_the_preview_service_watches_its_projects(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_studio import preview

    (tmp_path / "chosen").mkdir()
    monkeypatch.setattr(preview, "check", lambda: (tmp_path / "pre", tmp_path))
    monkeypatch.setattr(preview, "_vet", lambda folder: None)
    served = preview.open_projects(None)
    project = served.create("Lab", tmp_path / "chosen")
    assert project.watcher is not None
    served.shutdown()
    assert project.watcher.stopped
    with closing(sqlite3.connect(project.folder / ".isd" / "studio.sqlite3")) as db:
        assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


# A drive or a process that does not answer --------------------------------------------


class Drive:
    """Stands for the reading processes of a test: they read in this one, and give no
    answer about the paths that ``hangs`` says, which takes their time on the test's
    clock."""

    def __init__(self, clock: Clock) -> None:
        self.clock = clock
        self.hangs: Callable[[str], bool] = lambda path: path.startswith("hang")
        self.starts = True  # whether a process can be had
        self.dies = True  # whether one that hangs goes away when it is killed
        self.takes = 0.0  # seconds that an answer takes
        self.asked: list[str] = []

    def helper(self) -> "StandIn":
        if not self.starts:
            raise OSError("no process")
        return StandIn(self)


class StandIn:
    def __init__(self, drive: Drive) -> None:
        self.drive = drive
        self.answers: SimpleQueue[bytes] = SimpleQueue()
        self.process = self

    def ask(self, request: bytes, seconds: float) -> bytes:
        asked = json.loads(request)
        root, path = (
            os.fsdecode(asked[key].encode("latin-1")) for key in ("root", "path")
        )
        self.drive.asked.append(path)
        if self.drive.hangs(path):
            self.drive.clock.now += seconds
            raise Empty
        self.drive.clock.now += self.drive.takes
        stamp = asked["stamp"] and tuple(asked["stamp"])
        reply = reading.answer(root, path, asked["limit"], stamp)
        return json.dumps(reply).encode("ascii")

    def end(self) -> bool:
        return self.drive.dies

    def poll(self) -> int | None:
        return 0 if self.drive.dies else None


@pytest.fixture
def drive(monkeypatch: pytest.MonkeyPatch, clock: Clock) -> Drive:
    one = Drive(clock)
    monkeypatch.setattr(reader_module, "_Helper", one.helper)
    monkeypatch.setattr(reader_module, "_STUCK", {})
    return one


def latest(project: Project) -> dict[str, str | None]:
    """Each path that the log lists, with the pin it was last listed with."""
    return {p: pin for r in recorded(project) for p, pin in said(r).items()}


def watched(
    watcher: Watcher,
    clock: Clock,
    until: Callable[[], bool],
    every: float | None = None,
) -> float:
    """Look as the watcher's thread does, on the test's clock, until ``until``, and return
    how long that took. With ``every``, look so often instead."""
    began = clock.now
    for _ in range(1000):
        if until():
            return clock.now - began
        pause = watcher._look_and_pace()
        clock.now += pause if every is None else every
    raise AssertionError("it never came")


def test_a_wait_for_an_answer_that_never_came_does_not_make_the_watcher_rest(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    watcher = make()
    watcher.look()
    write(folder, "hang")
    began = clock.now
    pause = watcher._look_and_pace()
    assert clock.now - began >= ANSWER_SECONDS and drive.asked == ["hang"]
    assert pause == PAUSE_SECONDS


def test_without_a_process_to_read_what_changed_is_listed_soon_and_pinned_later(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    write(folder, "gone.txt")
    watcher = make()
    watcher.look()
    drive.starts = False
    (folder / "gone.txt").unlink()
    pins = {name: write(folder, name, name) for name in ("f0", "f1", "f2")}
    assert watched(watcher, clock, lambda: pins.keys() <= latest(project).keys()) < 120
    assert latest(project) == {"gone.txt": "absent"} | dict.fromkeys(pins)
    pins["note.md"] = write(folder, "note.md", "n")
    assert watched(watcher, clock, lambda: "note.md" in latest(project)) < 5
    listed = len(recorded(project))
    for _ in range(20):
        step(watcher)
        clock.now += LONGEST_WAIT_SECONDS
    assert len(recorded(project)) == listed  # said once
    drive.starts = True
    watched(watcher, clock, lambda: latest(project).items() >= pins.items())
    assert len(recorded(project)) == listed + 1
    assert drive.asked and not watcher._owed


def test_one_file_that_hangs_holds_the_others_back_only_briefly(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    watcher = make()
    watcher.look()
    pins = {name: write(folder, name, name) for name in ("a.txt", "hang", "z.txt")}
    assert watched(watcher, clock, lambda: "z.txt" in latest(project)) < 60
    watched(watcher, clock, lambda: "hang" in latest(project))
    assert latest(project) == pins | {"hang": None}
    pins["note.md"] = write(folder, "note.md", "n")
    assert watched(watcher, clock, lambda: "note.md" in latest(project)) < 30
    listed = len(recorded(project))
    for _ in range(20):
        step(watcher)
        clock.now += LONGEST_WAIT_SECONDS
    assert drive.asked.count("hang") == GIVE_UP and len(recorded(project)) == listed


def test_ten_files_that_hang_do_not_hold_back_the_note_that_sorts_after_them(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    watcher = make()
    watcher.look()
    hung = [f"hang{number}" for number in range(10)]
    for name in hung:
        write(folder, name, name)
    note = write(folder, "note.md", "a longer note")  # it is asked for after them
    assert watched(watcher, clock, lambda: "note.md" in latest(project)) < 120
    assert len(drive.asked) == SILENT_AFTER  # then all of it was listed
    assert latest(project) == dict.fromkeys([*hung, "note.md"])
    # In that very look: where nothing answers, no time for reading is up.
    assert len(recorded(project)) == 1
    # The newest of what has no pin is tried first, and so it comes back.
    assert watched(watcher, clock, lambda: latest(project)["note.md"] == note) < 120
    watched(watcher, clock, lambda: not watcher._owed, every=LONGEST_WAIT_SECONDS)
    assert latest(project) == dict.fromkeys(hung) | {"note.md": note}
    listed = [path for r in recorded(project) for path in said(r)]
    assert [listed.count(path) for path in hung] == [1] * 10  # said once each


def test_a_process_that_hangs_and_does_not_die_holds_back_only_the_pins(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    watcher = make()
    watcher.look()
    drive.dies = False
    write(folder, "hang")
    note = write(folder, "note.md", "n")
    assert watched(watcher, clock, lambda: "note.md" in latest(project)) < 120
    write(folder, "later.txt")
    assert watched(watcher, clock, lambda: "later.txt" in latest(project)) < 5
    assert drive.asked == ["hang"]  # no other process is started beside it
    drive.dies = True  # the drive comes back and it ends
    watched(watcher, clock, lambda: latest(project)["note.md"] == note)


def test_what_got_no_answer_is_asked_for_after_what_has_not_been_asked(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    watcher = make()
    watcher.look()
    write(folder, "hang")
    write(folder, "z.txt")
    watched(watcher, clock, lambda: len(drive.asked) == 3)
    assert drive.asked == ["hang", "z.txt", "hang"]


def test_what_was_listed_without_a_pin_and_has_changed_since_is_pinned_as_it_is(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    watcher = make()
    watcher.look()
    drive.starts = False
    write(folder, "f0", "1")
    write(folder, "f1", "1")
    watched(watcher, clock, lambda: {"f0", "f1"} <= latest(project).keys())
    (folder / "f0").unlink()
    new = write(folder, "f1", "longer")
    watched(watcher, clock, lambda: latest(project)["f0"] == "absent")
    listed = len(recorded(project))
    drive.starts = True
    watched(watcher, clock, lambda: latest(project)["f1"] == new)
    assert len(recorded(project)) == listed + 1
    assert latest(project) == {"f0": "absent", "f1": new} and not watcher._owed


def test_no_pin_is_owed_for_what_has_been_ignored_since(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    watcher = make()
    watcher.look()
    drive.starts = False
    write(folder, "data/x.csv")
    pin = write(folder, "a.txt")
    watched(watcher, clock, lambda: "data/x.csv" in latest(project))
    write(folder, ".gitignore", "data/\n")
    drive.starts = True
    watched(watcher, clock, lambda: latest(project)["a.txt"] == pin)
    watched(watcher, clock, lambda: not watcher._owed)
    assert latest(project)["data/x.csv"] is None


def test_while_the_ignore_file_gets_no_answer_what_changes_is_still_listed(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    write(folder, ".gitignore", "data/\n")
    watcher = make()
    watcher.look()
    drive.hangs = lambda path: path == ".gitignore"
    write(folder, ".gitignore", "data/\nother/\n")
    pin = write(folder, "a.txt")
    write(folder, "data/x.csv")  # what was last read of it still holds
    assert watched(watcher, clock, lambda: "a.txt" in latest(project)) < 120
    assert latest(project)["a.txt"] is None and "data/x.csv" not in latest(project)
    drive.hangs = lambda path: False
    watched(watcher, clock, lambda: latest(project)["a.txt"] == pin)
    assert "data/x.csv" not in latest(project)


def test_a_file_that_was_away_and_is_back_is_listed_again(
    project: Project,
    folder: Path,
    make: Make,
    clock: Clock,
    drive: Drive,
    tmp_path: Path,
) -> None:
    watcher = make()
    watcher.look()
    drive.starts = False
    write(folder, "f0")
    watched(watcher, clock, lambda: "f0" in latest(project))
    (folder / "f0").rename(tmp_path / "away")
    watched(watcher, clock, lambda: latest(project)["f0"] == "absent")
    (tmp_path / "away").rename(folder / "f0")  # with the size and time that it had
    watched(watcher, clock, lambda: latest(project)["f0"] is None)


def test_a_pin_is_still_owed_when_the_revision_could_not_be_written(
    project: Project,
    folder: Path,
    make: Make,
    clock: Clock,
    drive: Drive,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    watcher = make()
    watcher.look()
    drive.starts = False
    pin = write(folder, "a.txt")
    watched(watcher, clock, lambda: "a.txt" in latest(project))
    drive.starts = True
    with monkeypatch.context() as patched:

        def busy(*args: Any) -> None:
            raise sqlite3.OperationalError("database is locked")

        patched.setattr(project.store, "transaction", busy)
        clock.now += LONGEST_WAIT_SECONDS
        step(watcher)
    assert latest(project) == {"a.txt": None}
    watched(watcher, clock, lambda: latest(project)["a.txt"] == pin)


def test_no_more_pins_are_owed_than_a_revision_lists(
    project: Project,
    folder: Path,
    make: Make,
    clock: Clock,
    drive: Drive,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(watcher_module, "REVISION_REF_CAP", 3)
    watcher = make()
    watcher.look()
    drive.starts = False
    for number in range(5):
        write(folder, f"f{number}")
    watched(watcher, clock, lambda: len(latest(project)) == 5)
    write(folder, "g")
    watched(watcher, clock, lambda: "g" in latest(project))
    assert len(watcher._owed) == 3


# Folders that stop being left out ----------------------------------------------------


def test_removing_an_environment_that_was_never_listed_records_nothing(
    project: Project, folder: Path, make: Make
) -> None:
    for name in ("pyvenv.cfg", "bin/python", "lib/a.py", "lib/b.py"):
        write(folder, f"env/{name}")
    watcher = make()
    watcher.look()
    (folder / "env" / "pyvenv.cfg").unlink()  # the first that a removal takes
    step(watcher)
    (folder / "env" / "lib" / "a.py").unlink()
    watcher.look()
    shutil.rmtree(folder / "env")
    watcher.look()
    assert recorded(project) == []


def test_removing_a_file_that_was_there_at_the_open_is_recorded_after_all(
    project: Project, folder: Path, make: Make
) -> None:
    write(folder, "analysis/fit.py")
    write(folder, "analysis/bin/tool")
    watcher = make()
    watcher.look()
    write(folder, "analysis/pyvenv.cfg")  # now it is taken for an environment
    watcher.look()
    (folder / "analysis" / "pyvenv.cfg").unlink()
    watcher.look()
    (folder / "analysis" / "fit.py").unlink()
    watcher.look()
    assert latest(project) == {"analysis/fit.py": "absent"}


def test_removing_a_file_that_the_log_has_is_recorded_though_an_environment_held_it(
    project: Project, folder: Path, make: Make
) -> None:
    earlier = make()
    earlier.look()
    write(folder, "tool/x.csv")
    earlier.look()
    write(folder, "tool/bin/python")
    write(folder, "tool/pyvenv.cfg")  # taken for an environment from now on
    earlier.stop()
    watcher = make()
    watcher.look()  # which has never listed the file
    (folder / "tool" / "pyvenv.cfg").unlink()
    watcher.look()
    (folder / "tool" / "x.csv").unlink()
    watcher.look()
    assert latest(project)["tool/x.csv"] == "absent"


@pytest.mark.parametrize("there_at_the_open", [True, False])
def test_removing_what_the_ignore_file_no_longer_names_is_recorded(
    project: Project, folder: Path, make: Make, there_at_the_open: bool
) -> None:
    write(folder, ".gitignore", "data/\n")
    if there_at_the_open:
        write(folder, "data/x.csv")
    watcher = make()
    watcher.look()
    write(folder, "data/x.csv")
    write(folder, "data/y.csv")
    write(folder, ".gitignore", "")
    watcher.look()
    (folder / "data" / "x.csv").unlink()
    watcher.look()
    shutil.rmtree(folder / "data")
    watcher.look()
    assert latest(project)["data/x.csv"] == "absent"
    assert latest(project)["data/y.csv"] == "absent"


def test_removing_a_large_file_is_recorded_after_its_folder_was_ignored_for_a_while(
    project: Project, folder: Path, watcher: Watcher, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(reader_module, "HASH_LIMIT", 4)
    write(folder, "data/n.bam", "too large to be read")
    watcher.look()
    assert latest(project) == {"data/n.bam": None}
    write(folder, ".gitignore", "data/\n")
    watcher.look()
    write(folder, ".gitignore", "")
    watcher.look()
    (folder / "data" / "n.bam").unlink()
    watcher.look()
    assert latest(project)["data/n.bam"] == "absent"


# What an unpinned listing says of who made what --------------------------------------


def test_a_listing_without_a_pin_leaves_the_maker_that_the_log_has(
    project: Project,
    projects: Projects,
    folder: Path,
    make: Make,
    clock: Clock,
    drive: Drive,
) -> None:
    watcher = make()
    watcher.look()
    drive.starts = False
    Content(projects).import_dataset(
        project.project_id, actor=PERSON, filename="d.csv", text="id,sequence\na,ACGU\n"
    )
    csv = (folder / "data" / "1-d.csv").read_bytes()
    pin = "sha256:" + hashlib.sha256(csv).hexdigest()
    reference = f"isd://{project.uuid}/file/data%2F1-d.csv"

    def made_by() -> object:
        (maker,) = project.store.makers([(reference, "content", pin)])
        assert maker is not None
        return maker.actor["kind"]

    watched(watcher, clock, lambda: "data/1-d.csv" in latest(project))
    assert latest(project)["data/1-d.csv"] is None and made_by() == "person"
    drive.starts = True
    watched(watcher, clock, lambda: not watcher._owed, every=LONGEST_WAIT_SECONDS)
    assert latest(project)["data/1-d.csv"] is None and made_by() == "person"


def test_a_file_that_came_back_without_a_pin_is_said_to_be_gone_again(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    write(folder, "f0")
    watcher = make()
    watcher.look()
    (folder / "f0").unlink()
    watcher.look()
    drive.starts = False
    write(folder, "f0", "again")
    watched(watcher, clock, lambda: latest(project)["f0"] is None)
    (folder / "f0").unlink()
    watched(watcher, clock, lambda: latest(project)["f0"] == "absent")


# Reading for a limited time ----------------------------------------------------------


def test_a_look_reads_for_a_limited_time_and_the_next_goes_on(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    watcher = make()
    watcher.look()
    drive.takes = READ_SECONDS / 2
    pins = {f"big{n}": write(folder, f"big{n}", "x" * 100) for n in range(5)}
    pause = watcher._look_and_pace()
    assert pause == pytest.approx(READ_SECONDS, abs=0.1)  # as long as it read
    assert latest(project) == {name: pins[name] for name in ("big0", "big1")}
    pins["note.md"] = write(folder, "note.md", "n")
    step(watcher)  # the smallest first
    assert set(latest(project)) == {"big0", "big1", "note.md", "big2"}
    step(watcher)
    assert latest(project) == pins
    assert [list(said(r)) for r in recorded(project)] == [
        ["big0", "big1"],
        ["big2", "note.md"],
        ["big3", "big4"],
    ]


def test_reading_in_several_looks_reads_no_more_files_than_one_revision_lists(
    project: Project,
    folder: Path,
    watcher: Watcher,
    drive: Drive,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(watcher_module, "REVISION_REF_CAP", 3)
    drive.takes = READ_SECONDS / 2
    # the later the name, the smaller the file
    pins = {f"f{n}": write(folder, f"f{n}", "x" * (9 - n)) for n in range(6)}
    for _ in range(3):
        step(watcher)
    assert [said(r) for r in recorded(project)] == [
        {"f2": pins["f2"], "f1": pins["f1"], "f3": None, "f4": None, "f5": None},
        {"f0": pins["f0"]},
    ]
    assert drive.asked == ["f2", "f1", "f0"]  # which are read goes by the name


def test_a_larger_file_is_read_though_smaller_ones_take_all_the_time_in_every_look(
    project: Project, folder: Path, watcher: Watcher, clock: Clock, drive: Drive
) -> None:
    drive.takes = READ_SECONDS / 2  # two files fill the time of a look
    pin = write(folder, "big", "x" * 100)
    for number in range(4):
        write(folder, f"a{number}")
        write(folder, f"b{number}")
        clock.now += watcher._look_and_pace()
        if number == 0:
            assert "big" not in latest(project)  # it waits for the smaller ones
    assert latest(project)["big"] == pin
    assert drive.asked.index("big") == 4  # at the next look, after that look's two
    assert len(latest(project)) == 9


@pytest.mark.parametrize(
    "takes, pause",
    [(1.0, PAUSE_SECONDS), (20.0, 20.0), (90.0, LONGEST_PAUSE_SECONDS)],
)
def test_the_pause_is_as_long_as_the_reading(
    project: Project,
    folder: Path,
    watcher: Watcher,
    drive: Drive,
    takes: float,
    pause: float,
) -> None:
    drive.takes = takes
    write(folder, "a")
    assert watcher._look_and_pace() == pytest.approx(pause, abs=0.1)


def test_a_look_that_is_asked_for_waits_for_all_the_reading(
    project: Project, folder: Path, watcher: Watcher, clock: Clock, drive: Drive
) -> None:
    drive.takes = HOLD_SECONDS  # one file takes as long as it waits for a writer
    pins = {f"big{n}": write(folder, f"big{n}") for n in range(3)}
    watcher.look()
    assert latest(project) == pins


def test_what_has_been_read_is_recorded_when_the_watcher_stops(
    project: Project, folder: Path, make: Make, drive: Drive
) -> None:
    write(folder, "gone")
    watcher = make()
    watcher.look()
    (folder / "gone").unlink()
    pin = write(folder, "a", "1")
    write(folder, "b", "22")
    write(folder, "c", "333")

    def stops_at_b(path: str) -> bool:
        if path != "b":
            return False
        watcher._stopping.set()
        watcher._reader.close()  # as stop() does while a file is being read
        return True

    drive.hangs = stops_at_b
    step(watcher)
    step(watcher)  # a removal is due at the second look that does not find it
    assert latest(project) == {"a": pin, "gone": "absent"}
    assert drive.asked == ["a", "b"]


# The ignore file ---------------------------------------------------------------------


def test_what_changes_waits_for_the_ignore_file_to_have_been_read(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    write(folder, ".gitignore", "private/\n")
    write(folder, "private/patients.csv", "1")
    write(folder, "private/old.csv", "1")
    drive.hangs = lambda path: path == ".gitignore"
    watcher = make()
    watcher.look()
    write(folder, "private/patients.csv", "22")
    pin = write(folder, "a.txt")
    (folder / "private" / "old.csv").unlink()  # which no reading would hold back
    step(watcher)
    step(watcher)
    assert recorded(project) == []
    drive.hangs = lambda path: False
    watched(watcher, clock, lambda: "a.txt" in latest(project))
    assert latest(project) == {"a.txt": pin}


def test_once_the_folder_does_not_answer_nothing_waits_for_the_ignore_file(
    project: Project, folder: Path, make: Make, clock: Clock, drive: Drive
) -> None:
    write(folder, ".gitignore", "private/\n")
    drive.starts = False
    watcher = make()
    watcher.look()
    write(folder, "a.txt")
    assert watched(watcher, clock, lambda: "a.txt" in latest(project)) < 120
    assert latest(project) == {"a.txt": None}
