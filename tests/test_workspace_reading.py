"""The process that reads a project's files: what it reads and refuses, and that it never
holds the service up or outlives it."""

import hashlib
import json
import os
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest

from isd_studio.workspace import projectfile, reader, reading
from isd_studio.workspace.reader import (
    GIVE_UP,
    HASH_LIMIT,
    IDLE_SECONDS,
    LONGEST_WAIT_SECONDS,
    WAIT_SECONDS,
    NoAnswer,
    NotNow,
    Reader,
    Stopped,
)

posix = pytest.mark.skipif(sys.platform == "win32", reason="POSIX files and processes")

SOURCE = str(Path(reading.__file__).parents[2])
# The real process, which never gets back from reading a file whose name begins "hang".
HANGING = f"""
import sys, time
sys.path.insert(0, {SOURCE!r})
from isd_studio.workspace import reading
real = reading.answer
def answer(root, path, *rest):
    if path.startswith("hang"):
        time.sleep(60)
    return real(root, path, *rest)
reading.answer = answer
reading.main()
"""
# The real process on a slow drive: a byte at a time, each after a while.
SLOW = f"""
import os, sys, time
sys.path.insert(0, {SOURCE!r})
from isd_studio.workspace import reading
real = os.read
def read(descriptor, size):
    time.sleep(0.05)
    return real(descriptor, size)
os.read = read
reading._BLOCK = 1
reading.main()
"""


def make(root: Path, *paths: str, text: str = "x") -> None:
    for path in paths:
        file = root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)


@pytest.fixture(autouse=True)
def no_process_left() -> Iterator[None]:
    """Each reading process that a test starts is gone when it ends."""
    started: list[subprocess.Popen[bytes]] = []
    real = reader._Helper.__init__

    def noted(helper: Any) -> None:
        real(helper)
        started.append(helper.process)

    with pytest.MonkeyPatch.context() as patched:
        patched.setattr(reader._Helper, "__init__", noted)
        yield  # set up first, so torn down after what closes the processes
    left = [process for process in started if process.poll() is None]
    for process in left:
        process.kill()  # whatever the test did, none is left behind
    assert not left


@pytest.fixture
def root(tmp_path: Path) -> Path:
    folder = tmp_path / "project"
    folder.mkdir()
    return folder


def stamp_of(file: Path) -> tuple[int, int]:
    status = file.stat()
    return status.st_size, status.st_mtime_ns


def sha(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


# What is read ------------------------------------------------------------------------


def digest(
    root: Path, path: str, stamp: tuple[int, int], limit: int = HASH_LIMIT
) -> str | None:
    """What the reading process answers, asked in this one."""
    reply = reading.answer(str(root), path, limit, stamp)
    if "errno" in reply:
        raise OSError(reply["errno"], path)
    return reply.get("sha256")


def watch_opens(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The names that are opened from here on."""
    opened: list[str] = []
    real = os.open

    def noted(path: Any, *args: Any, **options: Any) -> int:
        opened.append(Path(path).name)
        return real(path, *args, **options)

    monkeypatch.setattr(os, "open", noted)
    return opened


def test_the_digest_is_of_the_files_bytes(root: Path) -> None:
    data = os.urandom(3 * (1 << 20) + 5)
    make(root, "a/b.bin")
    (root / "a/b.bin").write_bytes(data)
    assert digest(root, "a/b.bin", stamp_of(root / "a/b.bin")) == sha(data)
    make(root, "empty", text="")
    assert digest(root, "empty", stamp_of(root / "empty")) == sha(b"")


def test_the_bytes_are_read_to_the_end_however_few_come_at_a_time(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a", text="abcde")
    real = os.read
    monkeypatch.setattr(os, "read", lambda descriptor, count: real(descriptor, 1))
    assert reading.answer(str(root), "a", 5, None) == {"data": "abcde"}


def test_a_file_that_is_too_large_is_not_read(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a", text="12345")
    opened = watch_opens(monkeypatch)
    assert digest(root, "a", stamp_of(root / "a"), limit=4) is None
    assert reading.answer(str(root), "a", 4, None) == {"refused": True}
    assert "a" not in opened


class Flagged:
    """What ``stat`` says of a file, with a flag more."""

    def __init__(self, status: os.stat_result, flags: dict[str, int]) -> None:
        self.status = status
        self.__dict__.update(flags)

    def __getattr__(self, name: str) -> Any:
        return getattr(self.status, name)


@pytest.mark.parametrize(
    "flags",
    [
        {"st_flags": 0x40000000},  # macOS, dataless
        {"st_file_attributes": 0x1000},  # Windows, offline
        {"st_file_attributes": 0x40000},  # recall on open
        {"st_file_attributes": 0x400000},  # recall on data access
    ],
)
def test_a_file_that_is_not_on_this_disk_is_never_opened(
    root: Path, monkeypatch: pytest.MonkeyPatch, flags: dict[str, int]
) -> None:
    make(root, "cloud.csv")
    stamp = stamp_of(root / "cloud.csv")
    real = os.stat

    def placeholder(path: Any, *args: Any, **options: Any) -> Any:
        status = real(path, *args, **options)
        return Flagged(status, flags) if Path(path).name == "cloud.csv" else status

    monkeypatch.setattr(os, "stat", placeholder)
    opened = watch_opens(monkeypatch)
    assert digest(root, "cloud.csv", stamp) is None
    assert "cloud.csv" not in opened


@posix
def test_a_file_with_another_name_is_not_opened(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a.db")
    os.link(root / "a.db", root / "b.db")
    opened = watch_opens(monkeypatch)
    assert digest(root, "a.db", stamp_of(root / "a.db")) is None
    assert "a.db" not in opened


@posix
def test_no_link_is_followed(root: Path, tmp_path: Path) -> None:
    make(tmp_path, "outside/a.txt")
    (root / "file").symlink_to(tmp_path / "outside/a.txt")
    (root / "folder").symlink_to(tmp_path / "outside")
    stamp = stamp_of(tmp_path / "outside/a.txt")
    assert digest(root, "file", stamp) is None
    with pytest.raises(OSError):
        digest(root, "folder/a.txt", stamp)


@posix
def test_a_link_put_in_place_after_the_look_is_not_followed(
    root: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a.txt")
    make(tmp_path, "outside.txt")
    stamp = stamp_of(root / "a.txt")
    real = os.open

    def swapped(path: Any, flags: int, *args: Any, **options: Any) -> int:
        if Path(path).name == "a.txt":
            (root / "a.txt").unlink()
            (root / "a.txt").symlink_to(tmp_path / "outside.txt")
        return real(path, flags, *args, **options)

    monkeypatch.setattr(os, "open", swapped)
    with pytest.raises(OSError):
        digest(root, "a.txt", stamp)


@posix
def test_a_fifo_is_neither_opened_nor_waited_for(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    os.mkfifo(root / "pipe")
    opened = watch_opens(monkeypatch)
    assert digest(root, "pipe", (0, 0)) is None
    assert "pipe" not in opened


@posix
def test_a_fifo_that_takes_a_files_place_after_the_look_at_it(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a", text="")
    stamp = stamp_of(root / "a")
    real = os.open

    def swapped(path: Any, flags: int, *args: Any, **options: Any) -> int:
        if Path(path).name == "a":
            (root / "a").unlink()
            os.mkfifo(root / "a")
            # Its size and time are those of the file, so that only its type tells.
            os.utime(root / "a", ns=(stamp[1], stamp[1]))
            assert flags & os.O_NONBLOCK, "the open would wait for a writer"
        return real(path, flags, *args, **options)

    monkeypatch.setattr(os, "open", swapped)
    assert digest(root, "a", stamp) is None


@posix
def test_a_file_that_gets_a_second_name_while_it_is_opened_is_not_read(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a")
    stamp = stamp_of(root / "a")
    real = os.open

    def named_again(path: Any, *args: Any, **options: Any) -> int:
        if Path(path).name == "a":
            os.link(root / "a", root / "b")
        return real(path, *args, **options)

    monkeypatch.setattr(os, "open", named_again)
    assert digest(root, "a", stamp) is None


def test_a_file_that_is_not_as_the_look_found_it_is_not_read(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a", text="one")
    stamp = stamp_of(root / "a")
    (root / "a").write_text("three")
    monkeypatch.setattr(os, "read", lambda *_: pytest.fail("it was read"))
    assert digest(root, "a", stamp) is None


@pytest.mark.parametrize("change", [b"more", None])
def test_a_file_that_changes_while_it_is_read_has_no_digest(
    root: Path, monkeypatch: pytest.MonkeyPatch, change: bytes | None
) -> None:
    make(root, "a", text="abc")
    stamp = stamp_of(root / "a")
    real = os.read

    def written_meanwhile(descriptor: int, count: int) -> bytes:
        if change is None:  # cut short
            (root / "a").write_bytes(b"")
        block = real(descriptor, count)
        if change is not None:
            with (root / "a").open("ab") as file:
                file.write(change)
        return block

    monkeypatch.setattr(os, "read", written_meanwhile)
    assert digest(root, "a", stamp) is None


def test_a_file_that_is_gone(root: Path) -> None:
    with pytest.raises(FileNotFoundError):
        digest(root, "gone", (0, 0))


def test_where_a_folder_cannot_be_opened_from_no_link_is_followed_either(
    root: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(reading, "_WALKS", False)  # as on Windows
    make(root, "a/b")
    assert digest(root, "a/b", stamp_of(root / "a/b")) == sha(b"x")
    if sys.platform != "win32":
        (root / "linked").symlink_to(root / "a")
        with pytest.raises(OSError):
            digest(root, "linked/b", stamp_of(root / "a/b"))


@pytest.mark.parametrize(
    ("attributes", "tag"),
    [
        (0x400, 0xA0000003),  # a junction
        (0x400, 0xA000000C),  # a link
        (0x400, 0x9000001A),  # a cloud placeholder
        (0x400, 0),
        (0, 0xA0000003),
        (0, 0),
    ],
)
def test_a_link_is_what_the_project_files_call_one(
    root: Path, monkeypatch: pytest.MonkeyPatch, attributes: int, tag: int
) -> None:
    monkeypatch.setattr(projectfile, "_WINDOWS", True)
    status: Any = Flagged(
        os.lstat(root), {"st_file_attributes": attributes, "st_reparse_tag": tag}
    )
    assert reading.is_link(status) is projectfile.is_link_or_junction(status)


# The process -------------------------------------------------------------------------


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def files(root: Path, clock: Clock) -> Iterator[Reader]:
    one = Reader(root, clock=clock)
    yield one
    one.close()


def pid(files: Reader) -> int:
    assert files._helper is not None
    return files._helper.process.pid


def ask(files: Reader, root: Path, path: str) -> str | None:
    return files.digest(path, stamp_of(root / path))


def command(monkeypatch: pytest.MonkeyPatch, code: str) -> None:
    monkeypatch.setattr(reader, "_command", lambda: [sys.executable, "-c", code])


def test_one_process_reads_what_is_asked(root: Path, files: Reader) -> None:
    names = ["a.csv", "deep/down/b b", "é 中文.txt", "line\nbreak"]
    if sys.platform == "win32":
        names.pop()
    make(root, *names, text="abc")
    assert files._helper is None  # none until something is to be read
    assert [ask(files, root, name) for name in names] == [sha(b"abc")] * len(names)
    first = pid(files)
    assert files.content("a.csv", 100) == b"abc"
    assert files.content("a.csv", 2) is None
    assert pid(files) == first


def test_what_the_process_cannot_read_is_said_as_it_would_be_here(
    root: Path, files: Reader
) -> None:
    with pytest.raises(FileNotFoundError):
        files.digest("gone", (0, 0))
    with pytest.raises(FileNotFoundError):
        files.content("gone", 10)
    if sys.platform != "win32":
        make(root, "locked")
        (root / "locked").chmod(0)
        try:
            with pytest.raises(PermissionError):
                ask(files, root, "locked")
        finally:
            (root / "locked").chmod(0o644)


def test_the_process_is_ended_when_nothing_was_asked_of_it_for_a_while(
    root: Path, files: Reader, clock: Clock
) -> None:
    make(root, "a")
    ask(files, root, "a")
    assert files._helper is not None
    process = files._helper.process
    clock.now += IDLE_SECONDS - 1
    files.tidy()
    assert process.poll() is None
    clock.now += 2
    files.tidy()
    assert process.poll() == 0 and files._helper is None
    assert ask(files, root, "a") == sha(b"x")  # another one


def test_closing_ends_the_process_and_stops_who_asks(root: Path, files: Reader) -> None:
    make(root, "a")
    ask(files, root, "a")
    assert files._helper is not None
    process = files._helper.process
    files.close()
    assert process.poll() == 0
    with pytest.raises(Stopped):
        ask(files, root, "a")


def test_a_process_that_ends_by_itself_is_replaced_after_a_wait(
    root: Path, files: Reader, clock: Clock
) -> None:
    make(root, "a")
    ask(files, root, "a")
    assert files._helper is not None
    files._helper.process.kill()
    files._helper.process.wait(10)
    with pytest.raises(NoAnswer):
        ask(files, root, "a")
    with pytest.raises(NotNow):  # one that ends at once is not started at every look
        ask(files, root, "a")
    clock.now += WAIT_SECONDS
    assert ask(files, root, "a") == sha(b"x")


def test_a_process_that_cannot_be_started_is_waited_for_too(
    root: Path, files: Reader, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a")
    monkeypatch.setattr(reader, "_command", lambda: [str(root / "no-such-program")])
    with pytest.raises(NoAnswer):
        ask(files, root, "a")
    with pytest.raises(NotNow):  # not once for each of a hundred files
        ask(files, root, "a")
    monkeypatch.undo()
    clock.now += WAIT_SECONDS
    assert ask(files, root, "a") == sha(b"x")


@posix
def test_the_process_gives_way_and_is_not_ended_by_an_interrupt(
    root: Path, files: Reader
) -> None:
    make(root, "a")
    ask(files, root, "a")
    own = os.getpriority(os.PRIO_PROCESS, 0)
    assert own >= 19 or os.getpriority(os.PRIO_PROCESS, pid(files)) > own
    first = pid(files)
    os.kill(first, signal.SIGINT)  # a terminal sends it to all that it started
    assert ask(files, root, "a") == sha(b"x") and pid(files) == first


def test_the_process_holds_none_of_the_services_folders(
    files: Reader, monkeypatch: pytest.MonkeyPatch
) -> None:
    command(
        monkeypatch,
        "import json, os, sys; sys.stdin.readline();"
        "print(json.dumps({'data': os.getcwd()}), flush=True)",
    )
    assert files.content("anything", 10) == os.path.abspath(os.sep).encode()


@posix
def test_the_process_inherits_no_descriptors(
    files: Reader, monkeypatch: pytest.MonkeyPatch
) -> None:
    ends = os.pipe()
    os.set_inheritable(ends[1], True)  # as one that would be passed on
    code = f"""
import json, os, sys
sys.stdin.readline()
try:
    os.fstat({ends[1]})
    got = "inherited"
except OSError:
    got = "closed"
print(json.dumps({{"data": got}}), flush=True)
"""
    command(monkeypatch, code)
    try:
        assert files.content("anything", 10) == b"closed"
    finally:
        for end in ends:
            os.close(end)


def test_it_says_that_it_goes_on_after_each_part(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a", text="abcde")
    monkeypatch.setattr(reading, "_BLOCK", 2)
    said: list[None] = []
    stamp = stamp_of(root / "a")
    reply = reading.answer(str(root), "a", 10, stamp, lambda: said.append(None))
    assert reply == {"sha256": sha(b"abcde")} and len(said) == 3


def test_a_file_that_takes_long_to_read_is_not_taken_for_a_hang(
    root: Path, files: Reader, monkeypatch: pytest.MonkeyPatch
) -> None:
    command(monkeypatch, SLOW)
    make(root, "a", text="x")
    make(root, "large", text="y" * 30)
    ask(files, root, "a")  # the process has started by now
    monkeypatch.setattr(reader, "ANSWER_SECONDS", 1.0)
    began = time.monotonic()
    assert ask(files, root, "large") == sha(b"y" * 30)
    assert time.monotonic() - began > 1.4


def test_the_process_is_an_isolated_interpreter_that_writes_no_bytecode() -> None:
    *interpreter, script = reader._command()
    assert script == reading.__file__
    probe = "import sys; print(sys.flags.isolated, sys.flags.no_site, sys.dont_write_bytecode)"
    done = subprocess.run(
        [*interpreter, "-c", probe],
        capture_output=True,
        env=reader._environment(),
        check=True,
        timeout=60,
    )
    assert done.stdout.split() == [b"1", b"1", b"True"]


def test_what_the_process_writes_to_stderr_goes_nowhere(
    root: Path,
    files: Reader,
    monkeypatch: pytest.MonkeyPatch,
    capfd: pytest.CaptureFixture[str],
) -> None:
    command(
        monkeypatch,
        "import json, sys; sys.stderr.write('ISD-NOT-SHOWN'); sys.stderr.flush();"
        "sys.stdin.readline(); print(json.dumps({'data': ''}), flush=True)",
    )
    assert files.content("anything", 10) == b""
    files.close()
    assert "ISD-NOT-SHOWN" not in capfd.readouterr().err


def test_the_process_gets_none_of_the_services_environment(
    root: Path, files: Reader, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_TEST_KEY", "not-for-a-child")
    command(
        monkeypatch,
        "import json, os, sys; sys.stdin.readline();"
        "print(json.dumps({'data': ' '.join(os.environ)}), flush=True)",
    )
    got = files.content("anything", 10)
    assert got is not None and b"ISD_TEST_KEY" not in got and b"HOME" not in got


def test_the_packaged_application_starts_itself(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setenv("_PYI_APPLICATION_HOME_DIR", "unpacked")
    monkeypatch.setenv("LD_LIBRARY_PATH", "unpacked")
    monkeypatch.setenv("ISD_TEST_KEY", "not-for-a-child")
    assert reader._command() == [sys.executable, "read-files"]
    kept = reader._environment()
    assert kept["_PYI_APPLICATION_HOME_DIR"] == kept["LD_LIBRARY_PATH"] == "unpacked"
    assert "ISD_TEST_KEY" not in kept


def test_the_packaged_applications_entry_reads(root: Path) -> None:
    make(root, "a")
    entry = Path(__file__).parents[1] / "packaging" / "service_entry.py"
    size, mtime_ns = stamp_of(root / "a")
    request = {"root": str(root), "path": "a", "limit": 10, "stamp": [size, mtime_ns]}
    with subprocess.Popen(
        [sys.executable, str(entry), "read-files"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        env={**os.environ, "PYTHONPATH": SOURCE},
    ) as process:
        assert process.stdin is not None and process.stdout is not None
        process.stdin.write(json.dumps(request).encode() + b"\n")
        process.stdin.flush()
        assert process.stdout.readline() == reading.GOING_ON
        assert json.loads(process.stdout.readline()) == {"sha256": sha(b"x")}
        process.stdin.close()
        assert process.wait(30) == 0


def test_the_process_imports_nothing_of_studios() -> None:
    done = subprocess.run(
        [sys.executable, "-I", "-S", "-X", "importtime", reading.__file__],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    )
    assert "hashlib" in done.stderr and "isd_studio" not in done.stderr


# A drive that does not answer ---------------------------------------------------------


@pytest.fixture
def hangs(
    monkeypatch: pytest.MonkeyPatch, files: Reader, root: Path
) -> Callable[..., None]:
    """Ask for a file that the process never gets back from, and give it little time."""
    command(monkeypatch, HANGING)
    make(root, "hang", "hang2", "a")

    def one(name: str = "hang") -> None:
        ask(files, root, "a")  # the process has started by now
        with monkeypatch.context() as patched:
            patched.setattr(reader, "ANSWER_SECONDS", 0.2)
            with pytest.raises(NoAnswer):
                ask(files, root, name)

    return one


def test_the_wait_grows_no_longer_than_ten_minutes(
    root: Path, files: Reader, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a")
    command(monkeypatch, "pass")  # it ends at once
    for number in range(9):
        with pytest.raises(NoAnswer):
            files.content("a", 1)
        clock.now += min(WAIT_SECONDS * 2**number, LONGEST_WAIT_SECONDS) - 1
        with pytest.raises(NotNow):
            files.content("a", 1)
        clock.now += 1
    monkeypatch.undo()
    assert files.content("a", 1) == b"x"


def test_a_process_that_does_not_answer_is_killed_and_the_folder_waits_longer(
    root: Path, files: Reader, clock: Clock, hangs: Callable[..., None]
) -> None:
    ask(files, root, "a")
    assert files._helper is not None
    process = files._helper.process
    hangs()
    assert process.poll() is not None and files._helper is None
    for wait in (WAIT_SECONDS, 2 * WAIT_SECONDS):
        clock.now += wait - 1
        with pytest.raises(NotNow):
            ask(files, root, "a")
        clock.now += 1
        if wait == WAIT_SECONDS:  # it hangs again at once
            with pytest.MonkeyPatch.context() as patched:
                patched.setattr(reader, "ANSWER_SECONDS", 2.0)
                with pytest.raises(NoAnswer):
                    ask(files, root, "hang")
    assert ask(files, root, "a") == sha(b"x")
    hangs("hang2")  # an answer in between: the wait is the first one again
    clock.now += WAIT_SECONDS
    assert ask(files, root, "a") == sha(b"x")


def test_a_file_that_never_gets_an_answer_is_given_up(
    root: Path, files: Reader, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    command(monkeypatch, HANGING)
    make(root, "hang")
    monkeypatch.setattr(reader, "ANSWER_SECONDS", 0.2)
    for text in ("x", "changed"):  # it gets as many tries again once it has changed
        make(root, "hang", text=text)
        for _ in range(GIVE_UP - 1):
            with pytest.raises(NoAnswer):
                ask(files, root, "hang")
            with pytest.raises(NotNow):  # which is no try
                ask(files, root, "hang")
            clock.now += 1000
        assert ask(files, root, "hang") is None and files.unheard("hang")
        clock.now += 1000


def test_requests_in_a_row_without_an_answer_make_the_folder_silent(
    root: Path, files: Reader, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a", "b", "c", "d")
    command(monkeypatch, "pass")  # it ends at once
    for name in "abc":
        assert not files.silent
        clock.now += 1000
        with pytest.raises(NoAnswer):
            ask(files, root, name)
    assert files.silent and not files.ready
    assert files.unheard("a") and not files.unheard("d")
    monkeypatch.undo()
    clock.now += 1000
    assert files.ready and ask(files, root, "d") == sha(b"x")
    assert not files.silent and files.unheard("a")
    assert ask(files, root, "a") and not files.unheard("a")


def test_a_process_that_cannot_be_had_is_not_held_against_the_file(
    root: Path, files: Reader, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a")
    monkeypatch.setattr(reader, "_command", lambda: [str(root / "no-such-program")])
    for _ in range(3):
        clock.now += 1000
        with pytest.raises(NotNow):
            ask(files, root, "a")
    assert files.silent and not files.unheard("a")


def test_an_answer_forgets_the_requests_that_had_none(
    root: Path, files: Reader, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a")
    for _ in range(2):
        command(monkeypatch, "pass")  # it ends at once
        for _ in range(GIVE_UP - 1):
            clock.now += 1000
            with pytest.raises(NoAnswer):
                ask(files, root, "a")
        monkeypatch.undo()
        clock.now += 1000
        assert ask(files, root, "a") == sha(b"x")
        files.close()
        files._closed = False


def test_no_other_process_is_started_beside_one_that_does_not_die(
    root: Path, files: Reader, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a")
    command(monkeypatch, "import time; time.sleep(60)")  # it reads no input either
    monkeypatch.setattr(reader, "ANSWER_SECONDS", 0.1)
    monkeypatch.setattr(reader, "_END_SECONDS", 0.05)
    stuck: list[Any] = []
    with monkeypatch.context() as patched:
        patched.setattr(subprocess.Popen, "kill", lambda self: stuck.append(self))
        with pytest.raises(NoAnswer):
            ask(files, root, "a")
    (process,) = stuck
    monkeypatch.undo()
    clock.now += 1000
    other = Reader(root, clock=clock)  # the project opened again
    for one in (files, other):
        with pytest.raises(NotNow):
            ask(one, root, "a")
    assert not files.silent
    clock.now += 1000
    with pytest.raises(NotNow):  # each wait that ends with it still there counts
        ask(files, root, "a")
    assert files.silent and not files.unheard("b")
    process.kill()
    process.wait(10)
    clock.now += 1000
    assert ask(files, root, "a") == sha(b"x")


def test_closing_ends_a_wait_for_an_answer(
    root: Path, files: Reader, monkeypatch: pytest.MonkeyPatch
) -> None:
    command(monkeypatch, HANGING)
    make(root, "hang")
    stopped: list[bool] = []

    def waits() -> None:
        try:
            ask(files, root, "hang")
        except Stopped:
            stopped.append(True)

    waiting = threading.Thread(target=waits, daemon=True)
    waiting.start()
    deadline = time.monotonic() + 30
    while files._helper is None and time.monotonic() < deadline:
        time.sleep(0.01)
    assert files._helper is not None
    process = files._helper.process
    files.close()
    waiting.join(10)
    assert stopped and not waiting.is_alive()
    assert process.poll() is not None


def test_closing_ends_a_wait_for_a_process_that_does_not_die(
    root: Path, files: Reader, monkeypatch: pytest.MonkeyPatch
) -> None:
    command(monkeypatch, "import time; time.sleep(60)")
    monkeypatch.setattr(reader, "_END_SECONDS", 0.05)
    make(root, "a")
    stopped: list[bool] = []

    def waits() -> None:
        try:
            ask(files, root, "a")  # its time is 20 seconds
        except Stopped:
            stopped.append(True)

    waiting = threading.Thread(target=waits, daemon=True)
    waiting.start()
    deadline = time.monotonic() + 30
    while files._helper is None and time.monotonic() < deadline:
        time.sleep(0.01)
    assert files._helper is not None
    process = files._helper.process
    try:
        with monkeypatch.context() as patched:
            patched.setattr(subprocess.Popen, "kill", lambda self: None)
            files.close()
            waiting.join(5)
        assert stopped and not waiting.is_alive()
    finally:
        process.kill()
        process.wait(10)
        waiting.join(30)


# The service ends ---------------------------------------------------------------------

# A service that has a reading process, idle or in the middle of a read, and then ends.
SERVICE = f"""
import os, sys, threading, time
sys.path.insert(0, {SOURCE!r})
from pathlib import Path
from isd_studio.workspace import reader
root, how, state, hanging = sys.argv[1:]
reader._command = lambda: [sys.executable, "-c", hanging]
files = reader.Reader(Path(root))
files.content("a", 10)
process = files._helper.process
if state == "reading":
    threading.Thread(target=files.content, args=("hang", 10), daemon=True).start()
print(process.pid, flush=True)
if how == "crash":
    os._exit(1)
time.sleep(60)
"""


def alive(process: int) -> bool:
    try:
        os.kill(process, 0)
    except ProcessLookupError:
        return False
    return True


@posix
@pytest.mark.parametrize("state", ["idle", "reading"])
@pytest.mark.parametrize("how", ["crash", "kill"])
def test_the_process_does_not_outlive_the_service(
    root: Path, how: str, state: str
) -> None:
    make(root, "a", "hang")
    with subprocess.Popen(
        [sys.executable, "-c", SERVICE, str(root), how, state, HANGING],
        stdout=subprocess.PIPE,
        text=True,
    ) as service:
        assert service.stdout is not None
        child = int(service.stdout.readline())
        if how == "kill":
            assert alive(child)
            service.kill()
        service.wait(30)
    deadline = time.monotonic() + 30
    while alive(child) and time.monotonic() < deadline:
        time.sleep(0.02)
    assert not alive(child)
