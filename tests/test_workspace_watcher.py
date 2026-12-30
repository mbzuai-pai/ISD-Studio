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
from dataclasses import replace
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
from isd_studio.workspace.periods import Changes, Period, Times, times_of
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
    return set(watcher._look_once()[0])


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


# What changed over a stretch of time, such as an agent's turn (ADR 0021) --------------


class Wall:
    """A wall clock that a test moves, and what the files say of when they were changed:
    a real file's change time cannot be set."""

    def __init__(self) -> None:
        self.now = 2_000_000_000.25  # far from the files' own times: all are at rest
        self.said: dict[Path, float | Times | None] = {}

    def __call__(self) -> float:
        return self.now

    def tick(self) -> float:
        self.now += 100
        return self.now

    def times_of(self, path: Path) -> Times | None:
        """What a test has not set was changed just now; one time stands for both."""
        if not os.path.lexists(path):
            return None
        said = self.said.get(path, self.now)
        return Times(said, said) if isinstance(said, float) else said


@pytest.fixture
def wall(monkeypatch: pytest.MonkeyPatch) -> Wall:
    one = Wall()
    monkeypatch.setattr(watcher_module, "times_of", one.times_of)
    return one


def put(wall: Wall, file: Path, data: str = "x") -> str:
    """Write a file at the next moment of the wall clock, and return its pin."""
    pin = write(file.parent, file.name, data)
    wall.said[file] = wall.said[file.parent] = wall.tick()
    return pin


def remove(wall: Wall, file: Path) -> None:
    file.unlink()
    wall.said[file.parent] = wall.tick()


def watching(make: Make, wall: Wall) -> Watcher:
    watcher = make(wall=wall)
    watcher.look()
    wall.tick()
    return watcher


def ended(watcher: Watcher, wall: Wall) -> Callable[[], Changes]:
    """A period that begins now; what is returned ends it and says what it came to."""
    wall.tick()
    period = watcher.begin()

    def finish() -> Changes:
        wall.tick()
        watcher.end(period)
        wall.tick()
        return watcher.finish(period)

    return finish


def pinned(changes: Changes) -> dict[str, str | None]:
    listed = {path: parse_ref(ref) for path, ref in changes.files}
    assert [path for path, _ in changes.files] == sorted(listed)
    assert [ref.path[0].id for ref in listed.values()] == list(listed)
    return {path: ref.version for path, ref in listed.items()}


def test_a_period_lists_what_was_made_written_and_removed_in_it(
    make: Make, project: Project, folder: Path, wall: Wall
) -> None:
    for name in ("edited.txt", "gone.txt", "same.txt"):
        put(wall, folder / name, "old")
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    made = put(wall, folder / "results" / "new.csv", "new")
    edited = put(wall, folder / "edited.txt", "edited")
    remove(wall, folder / "gone.txt")
    changes = finish()
    assert changes.looked == "all"
    assert pinned(changes) == {
        "edited.txt": edited,
        "gone.txt": "absent",
        "results/new.csv": made,
    }
    refs = {ref["uri"] for r in recorded(project) for ref in r.refs}
    assert {ref for _, ref in changes.files} == refs


def test_what_was_changed_before_a_period_and_noticed_in_it_is_not_its(
    make: Make, project: Project, folder: Path, wall: Wall
) -> None:
    put(wall, folder / "sub" / "gone.txt")
    watcher = watching(make, wall)
    put(wall, folder / "early.txt")
    remove(wall, folder / "sub" / "gone.txt")
    assert ended(watcher, wall)() == Changes("all", [])
    assert latest(project).keys() == {"early.txt", "sub/gone.txt"}  # all the same


def test_what_was_noticed_before_a_period_is_its_once_written_again(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    put(wall, folder / "both.txt", "before")
    put(wall, folder / "once.txt", "before")
    # seen by a look that records nothing of them yet
    wall.said[folder] = wall.now
    watcher._tracker.look()
    finish = ended(watcher, wall)
    again = put(wall, folder / "both.txt", "within it")
    assert pinned(finish()) == {"both.txt": again}


def test_a_folder_removed_before_a_period_is_told_by_the_one_above_it(
    make: Make, folder: Path, wall: Wall
) -> None:
    put(wall, folder / "sub" / "deeper" / "gone.txt")
    watcher = watching(make, wall)
    shutil.rmtree(folder / "sub")
    wall.said[folder] = wall.tick()
    assert ended(watcher, wall)() == Changes("all", [])


def test_where_nothing_says_when_a_change_was_it_is_listed(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    pin = put(wall, folder / "a.txt")
    wall.said[folder / "a.txt"] = None  # gone again by the time it is asked
    assert pinned(ended(watcher, wall)()) == {"a.txt": pin}


def test_a_removal_whose_folder_changed_since_cannot_be_told_and_is_listed(
    make: Make, folder: Path, wall: Wall
) -> None:
    put(wall, folder / "sub" / "gone.txt")
    watcher = watching(make, wall)
    remove(wall, folder / "sub" / "gone.txt")
    finish = ended(watcher, wall)
    made = put(wall, folder / "sub" / "new.txt")
    assert pinned(finish()) == {"sub/gone.txt": "absent", "sub/new.txt": made}


def test_what_is_changed_after_a_period_ended_is_not_its(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    period = watcher.begin()
    within = put(wall, folder / "within.txt")
    wall.tick()
    watcher.end(period)
    put(wall, folder / "after.txt")
    assert pinned(watcher.finish(period)) == {"within.txt": within}


def test_what_is_removed_after_a_look_that_followed_the_end_is_not_its(
    make: Make, folder: Path, wall: Wall
) -> None:
    put(wall, folder / "kept.txt")
    watcher = watching(make, wall)
    period = watcher.begin()
    wall.tick()
    watcher.end(period)
    wall.tick()
    watcher.look()
    remove(wall, folder / "kept.txt")
    assert watcher.finish(period) == Changes("all", [])


def test_a_removal_in_a_folder_that_changed_again_afterwards_is_listed(
    make: Make, folder: Path, wall: Wall
) -> None:
    put(wall, folder / "sub" / "gone.txt")
    watcher = watching(make, wall)
    period = watcher.begin()
    remove(wall, folder / "sub" / "gone.txt")
    wall.tick()
    watcher.end(period)
    put(wall, folder / "sub" / "after.txt")
    assert pinned(watcher.finish(period)) == {"sub/gone.txt": "absent"}


def test_what_came_between_two_looks_of_a_period_is_its_whatever_its_time(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    watcher.look()
    wall.tick()
    pin = put(wall, folder / "moved-here.txt")
    wall.said[folder / "moved-here.txt"] = (
        1.5  # a move can leave both times as they were
    )
    watcher.look()
    assert pinned(finish()) == {"moved-here.txt": pin}


@pytest.mark.parametrize(
    ("time_of_start", "earlier", "listed"),
    [(0.25, 0.05, True), (0.25, 0.5, False), (0.0, 1.0, True), (0.0, 4.0, False)],
)
def test_a_files_time_is_given_what_the_disk_and_its_clock_may_be_off(
    make: Make,
    folder: Path,
    wall: Wall,
    time_of_start: float,
    earlier: float,
    listed: bool,
) -> None:
    watcher = watching(make, wall)
    wall.now = int(wall.now) + 100 + time_of_start
    period = watcher.begin()
    start = wall.now
    put(wall, folder / "a.txt")
    wall.said[folder / "a.txt"] = start - earlier  # in whole seconds where start is
    wall.tick()
    watcher.end(period)
    assert bool(watcher.finish(period).files) == listed


def test_what_was_first_recorded_after_it_was_written_again_is_listed_as_it_is(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    period = watcher.begin()
    put(wall, folder / "notes.txt", "within")
    os.utime(folder / "notes.txt", (wall.now, wall.now))  # it may still be written
    assert step(watcher) == {"notes.txt"}  # seen, and not recorded
    wall.tick()
    watcher.end(period)
    later = put(wall, folder / "notes.txt", "after it")
    assert pinned(watcher.finish(period)) == {"notes.txt": later}


@pytest.mark.parametrize("brought", [-3600.0, 4 * 3600.0])
def test_a_file_that_came_with_times_of_its_own_is_listed(
    make: Make, folder: Path, wall: Wall, brought: float
) -> None:
    """As one that was moved, unpacked or copied there: its times say nothing of when."""
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    pin = put(wall, folder / "moved" / "a.csv")
    wall.said[folder / "moved" / "a.csv"] = wall.now + brought
    changes = finish()
    assert changes.looked == "all" and pinned(changes) == {"moved/a.csv": pin}


def test_a_file_written_after_the_end_and_perhaps_before_is_not_left_out_unsaid(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    period = watcher.begin()
    wall.tick()
    watcher.end(period)
    put(wall, folder / "log.txt")
    assert watcher.finish(period) == Changes("part", [])


def test_what_the_next_period_writes_again_before_a_look_leaves_the_first_partly_told(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    first = watcher.begin()
    put(wall, folder / "r.csv", "first")
    wall.tick()
    watcher.end(first)
    wall.tick()
    second = watcher.begin()
    pin = put(wall, folder / "r.csv", "second")
    wall.tick()
    watcher.end(second)
    assert watcher.finish(first) == Changes("part", [])
    changes = watcher.finish(second)
    assert changes.looked == "all" and pinned(changes) == {"r.csv": pin}


def test_a_change_of_permissions_after_the_end_takes_nothing_from_a_period(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    period = watcher.begin()
    pin = put(wall, folder / "r.csv")
    written = wall.now
    wall.tick()
    watcher.end(period)
    wall.tick()
    wall.said[folder / "r.csv"] = Times(changed=wall.now, written=written)
    changes = watcher.finish(period)
    assert changes.looked == "all" and pinned(changes) == {"r.csv": pin}


@pytest.mark.parametrize(
    ("time_of_end", "later", "looked"),
    [(0.25, 0.05, "all"), (0.25, 0.5, "part"), (0.0, 1.0, "all"), (0.0, 4.0, "part")],
)
def test_a_time_after_the_end_is_given_the_same_leeway(
    make: Make,
    folder: Path,
    wall: Wall,
    time_of_end: float,
    later: float,
    looked: str,
) -> None:
    watcher = watching(make, wall)
    period = watcher.begin()
    wall.now = int(wall.now) + 100 + time_of_end
    watcher.end(period)
    end = wall.now
    put(wall, folder / "a.txt")
    wall.said[folder / "a.txt"] = end + later  # in whole seconds where end is
    changes = watcher.finish(period)
    assert (changes.looked, bool(changes.files)) == (looked, looked == "all")


def test_a_watcher_that_stops_between_two_looks_leaves_a_period_partly_told(
    make: Make, folder: Path, wall: Wall, monkeypatch: pytest.MonkeyPatch
) -> None:
    watcher = watching(make, wall)
    period = watcher.begin()
    put(wall, folder / "late.csv")
    wall.tick()
    watcher.end(period)
    os.utime(folder / "late.csv", (wall.now, wall.now))  # it may still be written
    once, looks = watcher._look_once, []

    def stopped_after_one() -> Any:
        looks.append(1)
        if len(looks) == 2:
            watcher.stop()
        return once()

    monkeypatch.setattr(watcher, "_look_once", stopped_after_one)
    assert watcher.finish(period) == Changes("part", [])
    assert len(looks) == 2


def test_a_first_look_that_saw_less_is_not_made_good_by_the_next(
    make: Make, folder: Path, wall: Wall, monkeypatch: pytest.MonkeyPatch
) -> None:
    watcher = watching(make, wall)
    period = watcher.begin()
    put(wall, folder / "late.csv")
    wall.tick()
    watcher.end(period)
    os.utime(folder / "late.csv", (wall.now, wall.now))  # it may still be written
    once, looks = watcher._look_once, []

    def saw_less_at_first() -> Any:
        held, whole = once()
        looks.append(1)
        return held, whole and len(looks) > 1

    monkeypatch.setattr(watcher, "_look_once", saw_less_at_first)
    assert watcher.finish(period).looked == "part"
    assert len(looks) > 1


def test_a_period_that_is_answered_or_dropped_is_forgotten(
    make: Make, wall: Wall
) -> None:
    watcher = watching(make, wall)
    answered, unlooked, dropped = (watcher.begin() for _ in range(3))
    watcher.end(answered)
    watcher.finish(answered)
    assert watcher._periods == {unlooked, dropped}
    watcher.so_far(unlooked)
    assert watcher._periods == {dropped}
    watcher.drop(dropped)
    assert watcher._periods == set()


def test_a_listing_under_way_when_a_period_begins_is_no_look_at_it(
    make: Make, wall: Wall, monkeypatch: pytest.MonkeyPatch
) -> None:
    watcher = watching(make, wall)
    listing, begun = watcher._tracker._look, []

    def under_way(ignored: Any) -> Any:
        wall.tick()
        begun.append(watcher.begin())
        return listing(ignored)

    monkeypatch.setattr(watcher._tracker, "_look", under_way)
    step(watcher)
    watcher.end(begun[0])
    assert watcher.so_far(begun[0]) == Changes("none", [])


def test_a_later_write_does_not_take_the_place_of_the_periods(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    period = watcher.begin()
    within = put(wall, folder / "notes.txt", "within")
    watcher.look()
    watcher.end(period)
    put(wall, folder / "notes.txt", "after it")
    assert pinned(watcher.finish(period)) == {"notes.txt": within}


def test_a_period_begins_while_the_last_is_still_to_be_looked_at(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    first = watcher.begin()
    one = put(wall, folder / "one.txt")
    wall.tick()
    watcher.end(first)
    wall.tick()
    second = watcher.begin()
    two = put(wall, folder / "two.txt")
    assert pinned(watcher.finish(first)) == {"one.txt": one}
    wall.tick()
    watcher.end(second)
    assert pinned(watcher.finish(second)) == {"two.txt": two}


def test_what_a_command_of_studios_wrote_is_not_listed(
    make: Make, projects: Projects, project: Project, wall: Wall
) -> None:
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    wall.tick()
    Content(projects).import_dataset(
        project.project_id, actor=PERSON, filename="d.csv", text="id,sequence\na,ACGU\n"
    )
    (made,) = project.folder.glob("data/*.csv")
    wall.said[made] = wall.now  # written now, by the clock of this test
    assert finish() == Changes("all", [])


def test_a_period_that_begins_before_the_first_look_may_miss_changes(
    make: Make, wall: Wall
) -> None:
    watcher = make(wall=wall)
    period = watcher.begin()
    wall.tick()
    watcher.end(period)
    assert watcher.finish(period) == Changes("part", [])


def test_a_watcher_that_has_stopped_has_not_looked(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    put(wall, folder / "a.txt")
    watcher.stop()
    assert finish() == Changes("none", [])


def test_what_was_recorded_before_a_watcher_stopped_is_part_of_it(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    pin = put(wall, folder / "a.txt")
    watcher.look()
    watcher.stop()
    changes = finish()
    assert changes.looked == "part" and pinned(changes) == {"a.txt": pin}


def test_without_a_look_a_period_is_at_most_partly_told(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    period = watcher.begin()
    assert watcher.so_far(period) == Changes("none", [])
    period = watcher.begin()
    put(wall, folder / "a.txt")
    wall.tick()
    watcher.look()
    assert watcher.so_far(period).looked == "part"


@posix
def test_a_folder_that_cannot_be_listed_leaves_a_period_partly_told(
    make: Make, folder: Path, wall: Wall
) -> None:
    (folder / "sub").mkdir()
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    (folder / "sub").chmod(0)
    try:
        assert finish() == Changes("part", [])
    finally:
        (folder / "sub").chmod(0o755)


@posix
def test_a_name_that_no_reference_holds_leaves_a_period_partly_told(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    put(wall, folder / "a\\b.txt")
    assert finish() == Changes("part", [])


def test_a_file_that_gets_no_answer_leaves_a_period_partly_told(
    make: Make, folder: Path, wall: Wall, drive: "Drive"
) -> None:
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    pin = put(wall, folder / "read.txt")
    put(wall, folder / "hang.txt", "read after the smaller one")
    changes = finish()
    assert changes.looked == "part" and pinned(changes) == {"read.txt": pin}


def test_more_files_than_a_revision_lists_are_all_in_the_period(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    for number in range(REVISION_REF_CAP + 5):
        put(wall, folder / f"{number:03}.txt")
    changes = finish()
    assert (changes.looked, len(changes.files)) == ("all", REVISION_REF_CAP + 5)


def test_periods_that_end_while_a_look_runs_share_the_next(
    make: Make, folder: Path, wall: Wall, monkeypatch: pytest.MonkeyPatch
) -> None:
    watcher = watching(make, wall)
    looks, under_way, go_on = [], threading.Event(), threading.Event()
    look = watcher.look

    def held() -> Any:
        looks.append(1)
        under_way.set()
        assert go_on.wait(5)
        return look()

    monkeypatch.setattr(watcher, "look", held)
    periods = [watcher.begin() for _ in range(4)]
    pin = put(wall, folder / "a.txt")
    wall.tick()
    for period in periods:
        watcher.end(period)

    def lookers() -> set[threading.Thread]:
        return {t for t in threading.enumerate() if t.name == "isd-turn-look"}

    others_looking = lookers()
    first = watcher.finish_later(periods[0])
    assert under_way.wait(5)
    others = [watcher.finish_later(period) for period in periods[1:]]
    assert len(lookers() - others_looking) == 1
    others[0].cancel()  # nobody waits for it any more
    go_on.set()
    for found in (first, others[1], others[2]):
        assert pinned(found.result(5)) == {"a.txt": pin}
    assert len(looks) == 2
    again = watcher.finish_later(watcher.begin())  # who looked has gone
    assert again.result(5).looked == "all" and len(looks) == 3


def test_a_look_that_fails_outright_answers_all_the_same(
    make: Make, wall: Wall, monkeypatch: pytest.MonkeyPatch
) -> None:
    watcher = watching(make, wall)

    def fails() -> Any:
        raise RuntimeError("a mistake of the watcher's")

    monkeypatch.setattr(watcher, "look", fails)
    period = watcher.begin()
    watcher.end(period)
    assert watcher.finish_later(period).result(5) == Changes("none", [])


def test_a_copy_says_it_was_changed_now_whatever_time_it_brings(tmp_path: Path) -> None:
    before = time.time() - 60
    file = tmp_path / "unpacked.txt"
    file.write_text("x")
    os.utime(file, (0, 0))
    said = times_of(file)
    assert said is not None and said.changed >= before and said.written == 0
    assert times_of(tmp_path / "gone.txt") is None


# Which of what changed is new ----------------------------------------------------------


def looked_after(watcher: Watcher, wall: Wall) -> Callable[[], Changes]:
    """As :func:`ended`, with a look after the period has begun: of what comes after
    that look it can be told whether it is new."""
    finish = ended(watcher, wall)
    wall.tick()
    step(watcher)
    return finish


def test_a_file_that_was_not_there_is_new_and_one_written_over_is_not(
    make: Make, folder: Path, wall: Wall
) -> None:
    put(wall, folder / "raw.csv", "raw")
    put(wall, folder / "old.txt")
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    put(wall, folder / "raw.csv", "written over")
    put(wall, folder / "results" / "fold.csv")
    remove(wall, folder / "old.txt")
    changes = finish()
    assert sorted(pinned(changes)) == ["old.txt", "raw.csv", "results/fold.csv"]
    assert changes.new == {
        "raw.csv": False,
        "results/fold.csv": True,
    }  # none of old.txt


def test_what_comes_before_a_look_after_the_beginning_is_not_told_new(
    make: Make, folder: Path, wall: Wall
) -> None:
    put(wall, folder / "raw.csv", "raw")
    watcher = watching(make, wall)
    finish = ended(watcher, wall)  # no look until it has ended
    put(wall, folder / "raw.csv", "written over")
    put(wall, folder / "fold.csv")
    changes = finish()
    assert sorted(pinned(changes)) == ["fold.csv", "raw.csv"]
    assert changes.new == {"raw.csv": False}  # it was there, and is


def test_a_file_saved_just_before_and_written_over_is_not_told_new(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    put(wall, folder / "raw.csv")  # no look between this and the beginning
    finish = looked_after(watcher, wall)
    put(wall, folder / "raw.csv", "written over")
    changes = finish()
    assert sorted(pinned(changes)) == ["raw.csv"]
    assert changes.new == {}


def test_a_renamed_file_is_new_under_its_new_name(
    make: Make, folder: Path, wall: Wall
) -> None:
    put(wall, folder / "a.csv", "data")
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    (folder / "a.csv").rename(folder / "b.csv")
    wall.said[folder / "b.csv"] = wall.said[folder] = wall.tick()
    changes = finish()
    assert sorted(pinned(changes)) == ["a.csv", "b.csv"]
    assert changes.new == {"b.csv": True}


def test_the_files_of_a_folder_that_is_moved_in_are_new(
    make: Make, folder: Path, tmp_path: Path, wall: Wall
) -> None:
    write(tmp_path / "away", "a.csv")
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    (tmp_path / "away").rename(folder / "moved")
    wall.said[folder / "moved" / "a.csv"] = wall.now - 3600  # it keeps its own times
    assert finish().new == {"moved/a.csv": True}


@pytest.mark.parametrize("old_one_moved_aside", [False, True])
def test_a_file_that_is_replaced_by_rename_is_not_new(
    make: Make, folder: Path, wall: Wall, old_one_moved_aside: bool
) -> None:
    """As editors and R save: the new content is written beside the file and renamed over
    it. Some move the old one aside first, and a look can come between."""
    put(wall, folder / "data.csv", "data")
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    if old_one_moved_aside:
        (folder / "data.csv").rename(folder / "data.csv~")
        wall.tick()
        step(watcher)
    write(folder, "data.csv.new", "written over")
    (folder / "data.csv.new").replace(folder / "data.csv")
    wall.said[folder / "data.csv"] = wall.said[folder] = wall.tick()
    changes = finish()
    assert sorted(pinned(changes)) == ["data.csv"]
    assert changes.new == {"data.csv": False}


def test_a_rename_that_changes_only_the_case_makes_nothing_new(
    make: Make, folder: Path, wall: Wall
) -> None:
    """On macOS and Windows both spellings are the same file, so the one that came is not
    said to be new."""
    put(wall, folder / "Data.csv", "data")
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    (folder / "Data.csv").rename(folder / "data.csv")
    wall.said[folder / "data.csv"] = wall.said[folder] = wall.tick()
    changes = finish()
    assert sorted(pinned(changes)) == ["Data.csv", "data.csv"]
    assert changes.new == {}


@pytest.mark.parametrize("seen_gone", [False, True])
def test_a_file_that_is_taken_away_and_put_there_again_is_not_new(
    make: Make, folder: Path, wall: Wall, seen_gone: bool
) -> None:
    put(wall, folder / "a.txt", "old")
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    remove(wall, folder / "a.txt")
    if seen_gone:
        wall.tick()
        step(watcher)
    put(wall, folder / "a.txt", "new")
    assert finish().new == {"a.txt": False}


def test_a_file_that_went_and_came_around_the_beginning_is_told_neither(
    make: Make, folder: Path, wall: Wall
) -> None:
    put(wall, folder / "a.txt", "old")
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    remove(wall, folder / "a.txt")
    wall.tick()
    step(watcher)  # the first look after the beginning finds it gone
    put(wall, folder / "a.txt", "new")
    changes = finish()
    assert sorted(pinned(changes)) == ["a.txt"]
    assert changes.new == {}


def test_a_file_that_was_there_under_an_ignored_name_is_not_told_new(
    make: Make, folder: Path, wall: Wall
) -> None:
    put(wall, folder / ".gitignore", "raw.csv\n")
    put(wall, folder / "raw.csv", "raw")
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    put(wall, folder / ".gitignore", "\n")
    wall.tick()
    step(watcher)  # the first look that sees raw.csv
    put(wall, folder / "raw.csv", "written over")
    changes = finish()
    assert sorted(pinned(changes)) == [".gitignore", "raw.csv"]
    assert changes.new == {".gitignore": False}
    finish = looked_after(watcher, wall)  # by now it is a file that was there
    put(wall, folder / "raw.csv", "once more")
    assert finish().new == {"raw.csv": False}


@posix
def test_what_no_look_had_seen_until_the_period_is_not_told_new(
    make: Make, folder: Path, wall: Wall
) -> None:
    put(wall, folder / "locked" / "a.csv")
    (folder / "locked").chmod(0)
    try:
        watcher = watching(make, wall)
        finish = ended(watcher, wall)
    finally:
        (folder / "locked").chmod(0o755)
    wall.tick()
    step(watcher)  # the first look that sees in there
    put(wall, folder / "locked" / "a.csv", "written over")
    changes = finish()
    assert sorted(pinned(changes)) == ["locked/a.csv"]
    assert changes.new == {}


@posix
def test_what_the_look_before_could_not_see_is_not_told_new(
    make: Make, folder: Path, wall: Wall
) -> None:
    (folder / "locked").mkdir()
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    (folder / "locked").chmod(0)
    try:
        wall.tick()
        step(watcher)  # after the beginning, but it does not see in there
    finally:
        (folder / "locked").chmod(0o755)
    put(wall, folder / "locked" / "a.csv")
    put(wall, folder / "b.csv")
    changes = finish()
    assert sorted(pinned(changes)) == ["b.csv", "locked/a.csv"]
    assert changes.new == {"b.csv": True}


def test_nothing_is_told_new_where_no_look_came_before_the_beginning(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = make(wall=wall)
    period = watcher.begin()
    wall.tick()
    step(watcher)  # the first look there is
    put(wall, folder / "a.txt")
    wall.tick()
    watcher.end(period)
    wall.tick()
    changes = watcher.finish(period)
    assert sorted(pinned(changes)) == ["a.txt"]
    assert changes.new == {}


def test_names_are_checked_without_holding_the_lock(
    make: Make, folder: Path, wall: Wall, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With very many files that takes long, and would hold up whoever begins or ends a
    period meanwhile."""
    watcher = watching(make, wall)
    finish = ended(watcher, wall)
    put(wall, folder / "a.txt")
    uri, finished, held = watcher._uri, watcher._finished, []

    def asked(path: str, version: str | None) -> str | None:
        held.append(watcher._lock.locked())
        return uri(path, version)

    def finishing(*args: Any) -> Changes:  # once the look is done
        monkeypatch.setattr(watcher, "_uri", asked)
        return finished(*args)

    monkeypatch.setattr(watcher, "_finished", finishing)
    assert finish().looked == "all"
    assert held == [False]


@posix
def test_ordinary_results_are_told_new_beside_what_is_not_looked_at(
    make: Make, folder: Path, tmp_path: Path, wall: Wall
) -> None:
    write(tmp_path, "store/big.bin")
    (folder / "big.bin").symlink_to(tmp_path / "store" / "big.bin")
    (folder / "linked").symlink_to(tmp_path / "store")
    write(folder, ".gitignore", "*.log\nbuild/\n")
    for name in ("run.log", "build/out.o", "node_modules/x.js", "env/pyvenv.cfg"):
        write(folder, name)
    write(folder, "env/bin/python")
    put(wall, folder / "data" / "raw.csv", "the person's")
    watcher = watching(make, wall)
    # The first of them comes right after the first look of the turn.
    finish = looked_after(watcher, wall)
    made = ["fold.csv", "data/stats.csv", "results/1/a.csv", "results/2/a.csv"]
    for name in made:
        put(wall, folder / name)
    put(wall, folder / "data" / "raw.csv", "written over")
    changes = finish()
    assert changes.new == {**dict.fromkeys(made, True), "data/raw.csv": False}


@posix
@pytest.mark.parametrize("linked", ["before the last look", "after it"])
def test_a_link_that_gives_way_is_not_called_new(
    make: Make, folder: Path, tmp_path: Path, wall: Wall, linked: str
) -> None:
    """As git-annex and DVC have data in a folder."""
    write(tmp_path, "store/a.csv", "the person's")

    def link() -> None:
        (folder / "a.csv").symlink_to(tmp_path / "store" / "a.csv")
        (folder / "data").symlink_to(tmp_path / "store")

    if linked == "before the last look":
        link()
    watcher = watching(make, wall)
    if linked == "after it":
        link()
    finish = looked_after(watcher, wall)
    (folder / "a.csv").unlink()
    put(wall, folder / "a.csv", "unlocked and changed")
    (folder / "data").unlink()
    put(wall, folder / "data" / "a.csv", "copied and changed")
    changes = finish()
    assert sorted(pinned(changes)) == ["a.csv", "data/a.csv"]
    assert changes.new == {}


@pytest.mark.parametrize("opened", ["before the first look of the turn", "after it"])
@pytest.mark.parametrize(
    "place", ["ignored folder", "ignored file", "unreadable folder", "environment"]
)
def test_what_is_made_again_where_no_look_had_been_is_not_called_new(
    make: Make, folder: Path, wall: Wall, place: str, opened: str
) -> None:
    """The person's file is there all along, where no look sees it."""
    if place == "unreadable folder" and sys.platform == "win32":
        pytest.skip("POSIX permissions")
    write(folder, "results/a.csv", "the person's")
    rule = {"ignored folder": "results/\n", "ignored file": "a.csv\n"}.get(place)
    if rule:
        write(folder, ".gitignore", rule)
    if place == "environment":
        write(folder, "results/pyvenv.cfg")
        write(folder, "results/bin/python")
    if place == "unreadable folder":
        (folder / "results").chmod(0)
    try:
        watcher = watching(make, wall)
        finish = ended(watcher, wall)
        if opened == "after it":
            wall.tick()
            step(watcher)
    finally:
        (folder / "results").chmod(0o755)
    shutil.rmtree(folder / "results")
    if rule:
        write(folder, ".gitignore", "\n")
    wall.tick()
    step(watcher)  # a look passes: the place is looked at, and has nothing
    put(wall, folder / "results" / "a.csv", "made again")
    put(wall, folder / "other.csv")
    changes = finish()
    assert "results/a.csv" in pinned(changes)
    assert changes.new.get("results/a.csv") is None
    assert changes.new["other.csv"] is True


def with_a_disk(
    watcher: Watcher, monkeypatch: pytest.MonkeyPatch, *, mounted: bool
) -> list[bool]:
    """Make ``disk/`` of the folder a disk of its own while the one value in what is
    returned is true."""
    listing, there = watcher._tracker._look, [mounted]

    def look(ignored: Any) -> Any:
        found = listing(ignored)
        assert found is not None
        return replace(found, mounts=frozenset({"disk"})) if there[0] else found

    monkeypatch.setattr(watcher._tracker, "_look", look)
    return there


def test_what_is_on_a_disk_that_was_away_is_not_called_new(
    make: Make, folder: Path, wall: Wall, monkeypatch: pytest.MonkeyPatch
) -> None:
    put(wall, folder / "disk" / "a.csv")
    watcher = make(wall=wall)
    mounted = with_a_disk(watcher, monkeypatch, mounted=True)
    watcher.look()
    mounted[0] = False  # unplugged: the folder that it was mounted on is empty
    remove(wall, folder / "disk" / "a.csv")
    finish = looked_after(watcher, wall)
    mounted[0] = True  # back, with what was made on it meanwhile
    put(wall, folder / "disk" / "made-elsewhere.csv")
    put(wall, folder / "here.csv")
    changes = finish()
    assert "disk/made-elsewhere.csv" in pinned(changes)
    assert changes.new == {"here.csv": True}


@pytest.mark.parametrize("then", ["written over", "renamed in case only"])
def test_a_file_that_was_still_being_written_at_the_beginning_is_not_called_new(
    make: Make, folder: Path, wall: Wall, then: str
) -> None:
    """It was seen before the turn and is not settled yet: nothing has it as known."""
    watcher = watching(make, wall)

    def writing(name: str, data: str) -> None:
        write(folder, name, data)
        os.utime(folder / name, (wall.now, wall.now))  # it may still be written

    writing("Early.csv", "a person's")
    step(watcher)  # seen, and held
    period = watcher.begin()
    step(watcher)  # the first look of the turn: as it was
    if then == "written over":
        writing("Early.csv", "written over by the agent")
        expected = {"Early.csv": False}
    else:
        (folder / "Early.csv").rename(folder / "early.csv")
        expected = {}
    step(watcher)
    wall.tick()
    watcher.end(period)
    wall.tick()
    changes = watcher.finish(period)
    assert changes.files
    assert changes.new == expected


@pytest.mark.parametrize("set_back", [2.0, 30.0])
def test_a_clock_that_is_set_back_before_the_turn_makes_nothing_new(
    make: Make, folder: Path, wall: Wall, set_back: float
) -> None:
    watcher = watching(make, wall)
    write(folder, "early.csv", "a person's")  # no look between this and the turn
    wall.now -= 100 + set_back  # to before the last look began
    period = watcher.begin()
    put(wall, folder / "early.csv", "written over")
    wall.tick()
    watcher.end(period)
    wall.tick()
    changes = watcher.finish(period)
    assert sorted(pinned(changes)) == ["early.csv"]
    assert changes.new == {}


def test_a_listing_that_is_under_way_at_the_beginning_is_one_from_before_it(
    make: Make, folder: Path, wall: Wall, monkeypatch: pytest.MonkeyPatch
) -> None:
    watcher = watching(make, wall)
    listing = watcher._tracker._look
    begun: list[Period] = []

    def under_way(ignored: Any) -> Any:
        found = listing(ignored)  # the folder as it was
        if not begun:
            write(folder, "early.csv", "a person's")
            begun.append(watcher.begin())
        return found

    monkeypatch.setattr(watcher._tracker, "_look", under_way)
    step(watcher)
    put(wall, folder / "early.csv", "written over")
    wall.tick()
    watcher.end(begun[0])
    wall.tick()
    changes = watcher.finish(begun[0])
    assert sorted(pinned(changes)) == ["early.csv"]
    assert changes.new == {}


@pytest.mark.parametrize(
    ("was", "comes"), [("Data.csv", "data.csv"), ("e\u0301.csv", "\u00e9.csv")]
)
def test_another_spelling_of_a_file_that_went_is_not_called_new(
    make: Make, folder: Path, wall: Wall, was: str, comes: str
) -> None:
    """Also where it went in an earlier look than the one that brings the other."""
    put(wall, folder / was, "data")
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    remove(wall, folder / was)
    wall.tick()
    step(watcher)  # seen gone
    step(watcher)
    put(wall, folder / comes, "other data")
    changes = finish()
    assert comes in pinned(changes)
    assert changes.new == {}


def test_a_result_that_is_made_again_within_the_turn_stays_new(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    put(wall, folder / "fold.csv", "first")
    wall.tick()
    step(watcher)
    remove(wall, folder / "fold.csv")
    wall.tick()
    step(watcher)
    step(watcher)
    put(wall, folder / "fold.csv", "again")
    assert finish().new == {"fold.csv": True}


def test_nothing_is_noted_in_a_period_once_it_is_asked_about(
    make: Make, folder: Path, wall: Wall, monkeypatch: pytest.MonkeyPatch
) -> None:
    """So that it can be read without the lock."""
    watcher = watching(make, wall)
    period = watcher.begin()
    put(wall, folder / "a.txt")

    def meanwhile(path: Path) -> Times | None:
        watcher.drop(period)  # another thread, while a listing is being noted
        return times_of(path)

    monkeypatch.setattr(watcher_module, "times_of", meanwhile)
    step(watcher)
    assert (period.paths, period.new) == (set(), {})


def test_what_is_on_a_disk_that_comes_during_a_turn_is_not_called_new(
    make: Make, folder: Path, wall: Wall, monkeypatch: pytest.MonkeyPatch
) -> None:
    watcher = make(wall=wall)
    mounted = with_a_disk(watcher, monkeypatch, mounted=False)
    watcher.look()
    finish = looked_after(watcher, wall)
    mounted[0] = True  # plugged in for the first time, with what was on it
    put(wall, folder / "disk" / "raw.csv", "the disk's own")
    put(wall, folder / "here.csv")
    changes = finish()
    assert "disk/raw.csv" in pinned(changes)
    assert changes.new == {"here.csv": True}


def being_written(wall: Wall, file: Path, data: str) -> None:
    """Write a file whose time says that it may still be written: a look holds it."""
    write(file.parent, file.name, data)
    os.utime(file, (wall.now, wall.now))


@pytest.mark.parametrize("again", [True, False])
def test_a_file_that_goes_before_it_was_recorded(
    make: Make, folder: Path, wall: Wall, again: bool
) -> None:
    """Seen before the turn, and no revision has it: made again it is not new, and
    else nothing tells that it went."""
    watcher = watching(make, wall)
    being_written(wall, folder / "raw.csv", "a person's")
    step(watcher)  # seen, and held
    finish = ended(watcher, wall)
    (folder / "raw.csv").unlink()
    step(watcher)
    if again:
        put(wall, folder / "raw.csv", "made again")
    put(wall, folder / "fold.csv")
    changes = finish()
    assert changes.new == {"fold.csv": True}
    assert changes.looked == ("all" if again else "part")


def test_a_file_of_the_turn_that_goes_before_it_was_recorded_is_no_loss(
    make: Make, folder: Path, wall: Wall
) -> None:
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    being_written(wall, folder / "scratch.csv", "of the turn")
    step(watcher)
    (folder / "scratch.csv").unlink()
    step(watcher)
    put(wall, folder / "fold.csv")
    changes = finish()
    assert (changes.looked, changes.new) == ("all", {"fold.csv": True})


@pytest.mark.parametrize("again", [None, "results/a.csv", "results/A.csv"])
def test_a_file_that_is_ignored_and_removed_between_two_looks_is_not_forgotten(
    make: Make, folder: Path, wall: Wall, again: str | None
) -> None:
    write(folder, "results/a.csv", "a person's")
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    write(folder, ".gitignore", "results/\n")
    shutil.rmtree(folder / "results")
    wall.tick()
    step(watcher)  # one look sees both
    write(folder, ".gitignore", "\n")
    wall.tick()
    step(watcher)
    if again:
        put(wall, folder / again, "made again")
    changes = finish()
    assert set(changes.new) <= {".gitignore"}
    assert changes.looked == ("all" if again == "results/a.csv" else "part")


def test_naming_what_is_still_there_in_the_ignore_file_leaves_a_turn_all(
    make: Make, folder: Path, wall: Wall
) -> None:
    write(folder, "results/a.csv")
    write(folder, "run.log")
    watcher = watching(make, wall)
    finish = looked_after(watcher, wall)
    being_written(wall, folder / "train.log", "step")
    step(watcher)  # held, and never recorded
    write(folder, ".gitignore", "results/\n*.log\n")
    wall.tick()
    step(watcher)
    assert finish().looked == "all"
