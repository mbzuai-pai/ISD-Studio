"""The owner lock of a project (ADR 0003, section 2, "Ownership")."""

import errno
import json
import logging
import os
import signal
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest

from isd_studio.workspace import lock as lock_module
from isd_studio.workspace.lock import (
    FileLock,
    FileLockRefused,
    IdentityLock,
    LockFileRefused,
    LockUnavailable,
    NotOwner,
    OwnerLock,
    read_owner,
)
from isd_studio.workspace.projectfile import create_layout

HOLD = (
    "import sys, time\n"
    "from pathlib import Path\n"
    "from isd_studio.workspace.lock import OwnerLock\n"
    "lock = OwnerLock(Path(sys.argv[1]))\n"
    "lock.acquire(port=int(sys.argv[2]))\n"
    "print('held', flush=True)\n"
    "time.sleep(120)\n"
)


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    create_layout(tmp_path)
    return tmp_path


def hold_in_another_process(folder: Path, port: int) -> subprocess.Popen[str]:
    child = subprocess.Popen(
        [sys.executable, "-c", HOLD, str(folder), str(port)],
        stdout=subprocess.PIPE,
        text=True,
    )
    assert child.stdout is not None and child.stdout.readline().strip() == "held"
    return child


def test_the_owner_is_described_while_the_lock_is_held(folder: Path) -> None:
    lock = OwnerLock(folder)
    lock.acquire(port=48123)
    assert lock.held
    owner = read_owner(folder)
    assert owner is not None and (owner.pid, owner.port) == (os.getpid(), 48123)
    assert owner.started is not None and "port 48123" in str(owner)
    lock.set_port(48124)
    owner = read_owner(folder)
    assert owner is not None and owner.port == 48124
    lock.release()
    assert not lock.held and read_owner(folder) is None


def test_a_second_owner_is_refused_with_the_first_ones_port_and_process(
    folder: Path,
) -> None:
    first = OwnerLock(folder)
    first.acquire(port=48123)
    second = OwnerLock(folder)
    with pytest.raises(NotOwner) as refused:
        second.acquire()
    assert refused.value.owner.pid == os.getpid() and refused.value.owner.port == 48123
    assert str(refused.value.folder) == str(folder) and not second.held
    first.release()
    second.acquire()  # released, so the next one may own it
    assert second.held
    second.release()


def test_a_lock_is_released_with_its_context_and_may_be_released_twice(
    folder: Path,
) -> None:
    with OwnerLock(folder) as lock:
        assert read_owner(folder) is not None
        with pytest.raises(RuntimeError, match="already holds"):
            lock.acquire()
    assert read_owner(folder) is None
    lock.release()


def test_a_lock_file_that_no_one_holds_describes_no_owner(folder: Path) -> None:
    (folder / ".isd" / "lock").write_text(
        json.dumps({"pid": 4242, "port": 1, "started": "2020-01-01T00:00:00+00:00"})
    )
    assert read_owner(folder) is None
    lock = OwnerLock(folder)
    lock.acquire()  # the text of a dead owner does not stand in the way
    assert lock.held
    lock.release()


def test_looking_for_an_owner_makes_nothing(tmp_path: Path) -> None:
    assert read_owner(tmp_path) is None
    assert list(tmp_path.iterdir()) == []


def test_owning_needs_the_isd_folder(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        OwnerLock(tmp_path).acquire()
    assert list(tmp_path.iterdir()) == []


def test_a_release_leaves_an_empty_file_not_the_dead_owner(folder: Path) -> None:
    lock = OwnerLock(folder)
    lock.acquire(port=1)
    lock.release()
    assert (folder / ".isd" / "lock").read_bytes() == b""


def test_another_process_owns_and_is_described(folder: Path) -> None:
    child = hold_in_another_process(folder, 51000)
    try:
        owner = read_owner(folder)
        assert owner is not None and (owner.pid, owner.port) == (child.pid, 51000)
        with pytest.raises(NotOwner) as refused:
            OwnerLock(folder).acquire()
        assert refused.value.owner.pid == child.pid
    finally:
        child.kill()
        child.wait()


@pytest.mark.skipif(os.name == "nt", reason="POSIX signals")
def test_a_service_that_dies_leaves_the_project_free(folder: Path) -> None:
    child = hold_in_another_process(folder, 51000)
    os.kill(child.pid, signal.SIGKILL)
    child.wait()
    deadline = time.monotonic() + 5
    while read_owner(folder) is not None and time.monotonic() < deadline:
        time.sleep(0.05)
    assert read_owner(folder) is None
    lock = OwnerLock(folder)
    lock.acquire()
    assert lock.held
    lock.release()


@pytest.mark.skipif(os.name == "nt", reason="POSIX signals")
def test_a_worker_the_owner_started_does_not_keep_the_lock_alive(folder: Path) -> None:
    script = (
        "import subprocess, sys, time\n"
        "from pathlib import Path\n"
        "from isd_studio.workspace.lock import OwnerLock\n"
        "lock = OwnerLock(Path(sys.argv[1]))\n"
        "lock.acquire(port=1)\n"
        "worker = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        "print(worker.pid, flush=True)\n"
        "time.sleep(120)\n"
    )
    owner = subprocess.Popen(
        [sys.executable, "-c", script, str(folder)], stdout=subprocess.PIPE, text=True
    )
    assert owner.stdout is not None
    worker = int(owner.stdout.readline())
    try:
        assert read_owner(folder) is not None
        os.kill(owner.pid, signal.SIGKILL)
        owner.wait()
        os.kill(worker, 0)  # the worker is still running
        deadline = time.monotonic() + 5
        while read_owner(folder) is not None and time.monotonic() < deadline:
            time.sleep(0.05)
        assert read_owner(folder) is None  # a worker is not the owner
    finally:
        try:
            os.kill(worker, signal.SIGKILL)
        except ProcessLookupError:
            pass


FILE_HOLD = (
    "import sys, time\n"
    "from pathlib import Path\n"
    "from isd_studio.workspace.lock import FileLock\n"
    "lock = FileLock(Path(sys.argv[1]))\n"
    "lock.acquire()\n"
    "print('held', flush=True)\n"
    "time.sleep(120)\n"
)


def test_a_file_lock_excludes_another_handle_until_it_is_released(
    tmp_path: Path,
) -> None:
    path = tmp_path / "a" / "b" / "work.lock"  # the folders are made
    first, second = FileLock(path), FileLock(path)
    first.acquire()
    assert first.held and not second.held
    started = time.monotonic()
    with pytest.raises(TimeoutError, match="locked"):
        second.acquire(timeout=0.2)
    assert time.monotonic() - started >= 0.2 and not second.held
    with pytest.raises(RuntimeError, match="already holds"):
        first.acquire()
    first.release()
    first.release()  # twice is fine
    second.acquire()
    assert second.held
    second.release()
    assert path.exists() and path.read_bytes() == b""


def test_a_file_lock_waits_for_its_holder_and_a_killed_holder_frees_it(
    tmp_path: Path,
) -> None:
    path = tmp_path / "work.lock"
    child = subprocess.Popen(
        [sys.executable, "-c", FILE_HOLD, str(path)], stdout=subprocess.PIPE, text=True
    )
    try:
        assert child.stdout is not None and child.stdout.readline().strip() == "held"
        with pytest.raises(TimeoutError):
            FileLock(path).acquire(timeout=0.1)
        child.send_signal(signal.SIGKILL)
        child.wait(timeout=30)
        with FileLock(path) as lock:  # the system released it with the process
            assert lock.held
    finally:
        child.kill()
        child.wait()


# The lock file is Studio's own, not whatever `.isd/lock` points at ------------------------


@pytest.mark.skipif(os.name == "nt", reason="needs symbolic links")
def test_a_lock_file_that_is_a_link_is_refused_and_what_it_points_at_is_untouched(
    folder: Path, tmp_path_factory: pytest.TempPathFactory
) -> None:
    outside = tmp_path_factory.mktemp("elsewhere") / "persons-file.txt"
    outside.write_text("the person's file")
    (folder / ".isd" / "lock").symlink_to(outside)
    lock = OwnerLock(folder)
    with pytest.raises(OSError):
        lock.acquire(port=1)
    with pytest.raises(OSError):
        read_owner(folder)
    assert not lock.held
    assert outside.read_text() == "the person's file"


@pytest.mark.skipif(os.name == "nt", reason="needs symbolic links")
def test_an_isd_folder_that_is_a_link_is_refused_and_nothing_is_made_where_it_points(
    tmp_path: Path, tmp_path_factory: pytest.TempPathFactory
) -> None:
    target = tmp_path_factory.mktemp("elsewhere")
    (tmp_path / ".isd").symlink_to(target, target_is_directory=True)
    with pytest.raises(OSError):
        OwnerLock(tmp_path).acquire()
    with pytest.raises(OSError):
        read_owner(tmp_path)
    assert list(target.iterdir()) == []


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="needs named pipes")
def test_a_lock_file_that_is_a_pipe_is_refused_at_once_and_does_not_hang(
    folder: Path,
) -> None:
    import threading

    os.mkfifo(folder / ".isd" / "lock")
    outcome: list[BaseException | None] = []

    def ask() -> None:
        try:
            read_owner(folder)
            outcome.append(None)
        except OSError as exc:
            outcome.append(exc)

    thread = threading.Thread(target=ask, daemon=True)
    thread.start()
    thread.join(5)
    assert not thread.is_alive(), "read_owner blocked on a named pipe"
    # By the message, so that the check is what refuses it on every system: on macOS a
    # ``flock`` on a pipe fails too, and any ``OSError`` would pass without the check.
    assert isinstance(outcome[0], LockFileRefused)
    assert outcome[0].code == "lock_not_a_file"
    with pytest.raises(LockFileRefused) as refused:
        OwnerLock(folder).acquire()
    assert refused.value.code == "lock_not_a_file"


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
def test_a_lock_file_that_is_a_hard_link_is_refused_and_the_other_name_is_untouched(
    folder: Path, tmp_path_factory: pytest.TempPathFactory
) -> None:
    """``O_NOFOLLOW`` does not see a hard link: it is the file. A copy of the folder made
    with hard links, or a tool that links identical files, shares ``.isd/lock``, and an
    agent can link any file of the person's on the same disk."""
    outside = tmp_path_factory.mktemp("elsewhere") / "persons-file.txt"
    outside.write_text("the person's file")
    try:
        os.link(outside, folder / ".isd" / "lock")
    except OSError as exc:
        pytest.skip(f"hard links are not available here: {exc}")
    lock = OwnerLock(folder)
    with pytest.raises(LockFileRefused) as refused:
        lock.acquire(port=1)
    message = str(refused.value)
    assert refused.value.code == "lock_shared"  # nobody holds it
    assert "Delete .isd/lock in this folder, and open it again" in message
    assert refused.value.shared and refused.value.holder is None
    with pytest.raises(LockFileRefused):
        read_owner(folder)
    assert not lock.held
    assert outside.read_text() == "the person's file"  # not written, not truncated
    (folder / ".isd" / "lock").unlink()  # what the message says to do
    fresh = OwnerLock(folder)
    fresh.acquire(port=2)
    assert read_owner(folder) is not None
    fresh.release()
    assert outside.read_text() == "the person's file"


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
def test_a_shared_lock_file_that_a_service_holds_names_the_process_and_the_port(
    folder: Path, tmp_path_factory: pytest.TempPathFactory
) -> None:
    """The text is read through the descriptor that was opened and checked, and only when
    the lock cannot be taken: the person is told which process to close the project in."""
    other = tmp_path_factory.mktemp("copy")
    create_layout(other)
    child = hold_in_another_process(folder, 4711)
    try:
        try:
            os.link(folder / ".isd" / "lock", other / ".isd" / "lock")
        except OSError as exc:
            pytest.skip(f"hard links are not available here: {exc}")
        before = (folder / ".isd" / "lock").read_bytes()
        attempts: list[Callable[[], object]] = [
            lambda: OwnerLock(other).acquire(port=1),
            lambda: read_owner(other),
        ]
        for attempt in attempts:
            with pytest.raises(LockFileRefused) as refused:
                attempt()
            message = str(refused.value)
            assert refused.value.shared
            assert refused.value.holder is not None
            assert (refused.value.holder.pid, refused.value.holder.port) == (
                child.pid,
                4711,
            )
            assert refused.value.code == "lock_shared_held"
            assert f"process {child.pid}" in message
            assert "close the project there, then delete .isd/lock" in message
        assert (folder / ".isd" / "lock").read_bytes() == before  # nothing written
        (
            other / ".isd" / "lock"
        ).unlink()  # the other name goes: the owner's own folder
        holder = read_owner(folder)  # is readable again, and it still holds
        assert holder is not None and holder.pid == child.pid
    finally:
        child.kill()
        child.wait()


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
def test_a_shared_lock_file_that_no_one_holds_has_no_holder_whatever_it_says(
    folder: Path, tmp_path_factory: pytest.TempPathFactory
) -> None:
    """A text in the file is only an owner's while the lock is held: a file that an agent
    linked, with a process and a port in it, names no one."""
    outside = tmp_path_factory.mktemp("elsewhere") / "persons-file.json"
    outside.write_text(json.dumps({"pid": 1, "port": 1}))
    try:
        os.link(outside, folder / ".isd" / "lock")
    except OSError as exc:
        pytest.skip(f"hard links are not available here: {exc}")
    with pytest.raises(LockFileRefused) as refused:
        OwnerLock(folder).acquire(port=1)
    assert refused.value.holder is None and "process 1" not in str(refused.value)


@pytest.mark.skipif(os.name == "nt", reason="the POSIX lock")
def test_the_owners_text_is_read_from_the_file_that_was_checked_not_from_its_path(
    folder: Path,
    tmp_path_factory: pytest.TempPathFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner = OwnerLock(folder)
    owner.acquire(port=4242)
    outside = tmp_path_factory.mktemp("elsewhere") / "persons-file.txt"
    outside.write_text(json.dumps({"pid": 1, "port": 1}))
    real = lock_module._try_lock
    swapped: list[bool] = []

    def swap_then_try(descriptor: int, *, shared: bool = False) -> bool:
        if not swapped:  # after the open and the checks, before the text is read
            swapped.append(True)
            link = folder / ".isd" / "swap"
            link.symlink_to(outside)
            os.replace(link, folder / ".isd" / "lock")
        return real(descriptor, shared=shared)

    monkeypatch.setattr(lock_module, "_try_lock", swap_then_try)
    seen = read_owner(folder)
    assert swapped and seen is not None and seen.port == 4242  # not the link's text
    owner.release()


# A file system without locks is not a project someone else owns -----------------------------


@pytest.mark.skipif(os.name == "nt", reason="the POSIX lock")
@pytest.mark.parametrize("code", [errno.ENOTSUP, errno.ENOLCK])
def test_a_file_system_without_locks_is_said_so_and_is_not_an_owner(
    folder: Path, monkeypatch: pytest.MonkeyPatch, code: int
) -> None:
    import fcntl

    def refuse(descriptor: int, operation: int) -> None:
        raise OSError(code, os.strerror(code))

    monkeypatch.setattr(fcntl, "flock", refuse)
    lock = OwnerLock(folder)
    with pytest.raises(LockUnavailable, match=os.strerror(code)):
        lock.acquire()
    assert not lock.held
    (folder / ".isd" / "lock").write_text('{"pid": 4242}')  # someone's old text
    with pytest.raises(LockUnavailable, match=os.strerror(code)):
        read_owner(folder)


@pytest.mark.skipif(os.name == "nt", reason="the POSIX lock")
def test_a_lock_that_is_held_is_still_an_owner_and_not_a_missing_feature(
    folder: Path,
) -> None:
    first = OwnerLock(folder)
    first.acquire(port=7)
    try:
        with pytest.raises(NotOwner) as refused:
            OwnerLock(folder).acquire()
        assert not isinstance(refused.value, LockUnavailable)
        owner = read_owner(folder)
        assert owner is not None and owner.port == 7
    finally:
        first.release()


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
def test_a_forked_child_of_the_owner_does_not_keep_the_lock_alive(folder: Path) -> None:
    script = (
        "import os, sys, time\n"
        "from pathlib import Path\n"
        "from isd_studio.workspace.lock import OwnerLock\n"
        "lock = OwnerLock(Path(sys.argv[1]))\n"
        "lock.acquire(port=1)\n"
        "child = os.fork()  # as multiprocessing and ProcessPoolExecutor do on Linux\n"
        "if child == 0:\n"
        "    time.sleep(60)\n"
        "    os._exit(0)\n"
        "print(child, flush=True)\n"
        "time.sleep(120)\n"
    )
    owner = subprocess.Popen(
        [sys.executable, "-c", script, str(folder)], stdout=subprocess.PIPE, text=True
    )
    assert owner.stdout is not None
    forked = int(owner.stdout.readline())
    try:
        assert read_owner(folder) is not None
        os.kill(owner.pid, signal.SIGKILL)
        owner.wait()
        os.kill(forked, 0)  # the forked child is still running
        deadline = time.monotonic() + 5
        while read_owner(folder) is not None and time.monotonic() < deadline:
            time.sleep(0.05)
        assert read_owner(folder) is None  # a copy of the descriptor is not the owner
        lock = OwnerLock(folder)
        lock.acquire()
        lock.release()
    finally:
        try:
            os.kill(forked, signal.SIGKILL)
        except ProcessLookupError:
            pass


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
def test_a_forked_child_that_releases_does_not_empty_a_file_of_its_own(
    folder: Path, tmp_path: Path
) -> None:
    """The child closed its copy of the descriptor, and may open a file that gets the same
    number. A ``release()`` that it then reaches (a ``finally``, an ``atexit``) must not
    truncate that file, and the parent must keep the project."""
    lock = OwnerLock(folder)
    lock.acquire(port=4242)
    number = lock._descriptor
    assert number is not None
    mine = tmp_path / "childs-file.txt"
    child = os.fork()
    if child == 0:
        code = 1
        try:
            descriptor = os.open(mine, os.O_RDWR | os.O_CREAT, 0o600)
            os.dup2(descriptor, number)  # the number the lock had is now this file's
            os.write(number, b"the child's data")
            lock.release()  # must forget the lock, not truncate what is at that number
            code = 0
        finally:
            os._exit(code)
    _, status = os.waitpid(child, 0)
    assert os.waitstatus_to_exitcode(status) == 0
    assert mine.read_text() == "the child's data"
    assert lock.held
    owner = read_owner(folder)
    assert owner is not None and owner.pid == os.getpid()
    lock.release()


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
def test_a_lock_released_before_a_fork_is_not_closed_twice(folder: Path) -> None:
    lock = OwnerLock(folder)
    lock.acquire()
    lock.release()
    child = os.fork()
    if child == 0:  # a forked child must not close a descriptor that is not its own
        os._exit(0)
    _, status = os.waitpid(child, 0)
    assert os.waitstatus_to_exitcode(status) == 0


@pytest.mark.skipif(os.name == "nt", reason="the POSIX lock")
def test_a_readers_probe_that_holds_the_lock_for_an_instant_does_not_refuse_an_owner(
    folder: Path,
) -> None:
    """``read_owner`` takes the lock to test it; an owner arriving then waits a moment."""
    import fcntl
    import threading

    path = folder / ".isd" / "lock"
    path.touch()
    probe = os.open(path, os.O_RDONLY)
    fcntl.flock(probe, fcntl.LOCK_SH)

    def let_go() -> None:
        fcntl.flock(probe, fcntl.LOCK_UN)

    timer = threading.Timer(0.03, let_go)
    timer.start()
    lock = OwnerLock(folder)
    try:
        lock.acquire()
        assert lock.held
    finally:
        timer.join()
        os.close(probe)
        lock.release()


def test_a_junction_where_the_isd_folder_belongs_is_refused_by_the_lock(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Python 3.11 reports a Windows junction as a folder; ``is_link_or_junction`` says what it
    is, and the lock refuses it as it refuses a link. Run only by the stand-in here."""
    monkeypatch.setattr(lock_module, "is_link_or_junction", lambda status: True)
    with pytest.raises(NotADirectoryError, match="link or a file"):
        OwnerLock(folder).acquire()
    with pytest.raises(NotADirectoryError, match="link or a file"):
        read_owner(folder)


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
def test_a_forked_child_of_a_file_lock_holder_does_not_keep_the_lock_alive(
    tmp_path: Path,
) -> None:
    path = tmp_path / "work.lock"
    script = (
        "import os, sys, time\n"
        "from pathlib import Path\n"
        "from isd_studio.workspace.lock import FileLock\n"
        "lock = FileLock(Path(sys.argv[1]))\n"
        "lock.acquire()\n"
        "child = os.fork()\n"
        "if child == 0:\n"
        "    time.sleep(60)\n"
        "    os._exit(0)\n"
        "print(child, flush=True)\n"
        "time.sleep(120)\n"
    )
    holder = subprocess.Popen(
        [sys.executable, "-c", script, str(path)], stdout=subprocess.PIPE, text=True
    )
    assert holder.stdout is not None
    forked = int(holder.stdout.readline())
    try:
        with pytest.raises(TimeoutError):  # the holder has it
            FileLock(path).acquire(timeout=0.1)
        os.kill(holder.pid, signal.SIGKILL)
        holder.wait()
        os.kill(forked, 0)  # the forked child is still running
        lock = FileLock(path)
        lock.acquire(timeout=5)  # a copy of the descriptor does not hold it
        lock.release()
    finally:
        try:
            os.kill(forked, signal.SIGKILL)
        except ProcessLookupError:
            pass


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
def test_a_forked_child_that_releases_a_file_lock_does_not_touch_a_file_of_its_own(
    tmp_path: Path,
) -> None:
    """As for the owner's lock: the child forgot its copy of the lock with its descriptor, and
    a ``release()`` that it reaches must not unlock or close what now has that number."""
    lock = FileLock(tmp_path / "work.lock")
    lock.acquire()
    number = lock._descriptor
    assert number is not None
    mine = tmp_path / "childs-file.txt"
    child = os.fork()
    if child == 0:
        code = 1
        try:
            descriptor = os.open(mine, os.O_RDWR | os.O_CREAT, 0o600)
            os.dup2(descriptor, number)
            os.write(number, b"the child's data")
            lock.release()
            os.write(number, b" and more")  # the number is still the child's file
            code = 0
        finally:
            os._exit(code)
    _, status = os.waitpid(child, 0)
    assert os.waitstatus_to_exitcode(status) == 0
    assert mine.read_text() == "the child's data and more"
    assert lock.held
    with pytest.raises(TimeoutError):  # the parent still has it
        FileLock(tmp_path / "work.lock").acquire(timeout=0.1)
    lock.release()


@pytest.mark.skipif(os.name == "nt", reason="the POSIX lock")
@pytest.mark.parametrize("code", [errno.ENOTSUP, errno.ENOLCK])
def test_a_file_lock_on_a_file_system_without_locks_says_so_and_does_not_wait(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, code: int
) -> None:
    import fcntl

    def refuse(descriptor: int, operation: int) -> None:
        raise OSError(code, os.strerror(code))

    monkeypatch.setattr(fcntl, "flock", refuse)
    lock = FileLock(tmp_path / "work.lock")
    started = time.monotonic()
    with pytest.raises(LockUnavailable, match=os.strerror(code)):
        lock.acquire(timeout=30)
    assert time.monotonic() - started < 5 and not lock.held


# A lock file of the data folder is never followed, waited for or taken for a folder -------


@pytest.mark.skipif(not hasattr(os, "symlink"), reason="needs links")
def test_a_file_lock_does_not_follow_a_link_and_makes_nothing_at_its_end(
    tmp_path: Path,
) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    target = outside / "target"
    target.write_text("keep", encoding="utf-8")
    dangling = outside / "not-there"
    folder = tmp_path / "data" / "migration"
    folder.mkdir(parents=True)
    (folder / "a.lock").symlink_to(target)
    (folder / "b.lock").symlink_to(dangling)
    for name in ("a.lock", "b.lock"):
        lock = FileLock(folder / name)
        with pytest.raises(FileLockRefused) as refused:
            lock.acquire()
        assert refused.value.code == "data_lock_is_a_link" and not lock.held
    assert target.read_text(encoding="utf-8") == "keep"  # not opened, not truncated
    assert not dangling.exists()  # no file made at the end of a dangling link
    assert sorted(p.name for p in outside.iterdir()) == ["target"]


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="needs named pipes")
def test_a_file_lock_on_a_pipe_is_refused_and_does_not_wait(tmp_path: Path) -> None:
    pipe = tmp_path / "work.lock"
    os.mkfifo(pipe)
    started = time.monotonic()
    with pytest.raises(FileLockRefused) as refused:
        FileLock(pipe).acquire(timeout=5)
    assert refused.value.code == "data_lock_not_a_file"
    assert time.monotonic() - started < 2


def test_a_file_lock_where_a_folder_is_says_so(tmp_path: Path) -> None:
    (tmp_path / "work.lock").mkdir()
    with pytest.raises(FileLockRefused) as refused:
        FileLock(tmp_path / "work.lock").acquire()
    assert refused.value.code == "data_lock_is_a_folder"
    (tmp_path / "plain").write_text("x", encoding="utf-8")
    with pytest.raises(FileLockRefused) as refused:
        FileLock(tmp_path / "plain" / "work.lock").acquire()
    assert refused.value.code == "data_folder_not_a_folder"


@pytest.mark.skipif(
    sys.platform == "win32" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="permissions do not apply to root, and the test is POSIX",
)
def test_a_file_lock_in_a_folder_the_account_cannot_write_says_so(
    tmp_path: Path,
) -> None:
    data = tmp_path / "data"
    data.mkdir()
    data.chmod(0o500)
    try:
        for path in (data / "work.lock", data / "migration" / "work.lock"):
            with pytest.raises(FileLockRefused) as refused:
                FileLock(path).acquire()  # the second would have to make the folder
            assert refused.value.code == "data_folder_not_writable"
    finally:
        data.chmod(0o700)
    assert list(data.iterdir()) == []


def test_a_hard_linked_file_lock_is_still_taken_because_nothing_is_written(
    tmp_path: Path,
) -> None:
    first = tmp_path / "a.lock"
    first.write_bytes(b"")
    second = tmp_path / "b.lock"
    os.link(first, second)
    with FileLock(second) as lock:
        assert lock.held
    assert first.read_bytes() == b""


@pytest.mark.parametrize(
    "which, fails",
    [("folder", "ftruncate"), ("identity", "write"), ("identity", "ftruncate")],
)
def test_a_lock_is_given_up_when_its_note_cannot_be_written(
    folder: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    which: str,
    fails: str,
) -> None:
    """A full disk, as APFS shows it at the release of a lock: a raw ``OSError`` then came
    out of every close."""

    def make() -> OwnerLock:
        if which == "folder":
            return OwnerLock(folder)
        return IdentityLock(tmp_path / "data", "0" * 32, folder)

    def full(*args: object) -> int:
        raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC))

    lock = make()
    lock.acquire(port=1)
    with monkeypatch.context() as patch, caplog.at_level(logging.WARNING):
        patch.setattr(os, fails, full)
        lock.release()
    assert not lock.held and "given up all the same" in caplog.text
    other = make()
    other.acquire()  # no one holds it
    other.release()
