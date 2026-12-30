"""Looking at a folder by polling: what is listed, what is read, and what is due."""

import hashlib
import os
import socket
import stat
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from isd_studio.workspace import scanning
from isd_studio.workspace.scanning import (
    HOLD_SECONDS,
    Ignored,
    Listing,
    Stamp,
    Stopped,
    Tracker,
    digest,
    parse_rules,
    pause_after,
    scan,
)

posix = pytest.mark.skipif(sys.platform == "win32", reason="POSIX files and links")


def make(root: Path, *paths: str, text: str = "x") -> None:
    for path in paths:
        file = root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)


@pytest.fixture
def root(tmp_path: Path) -> Path:
    folder = tmp_path / "project"
    (folder / ".isd").mkdir(parents=True)
    return folder


def listed(root: Path, **options: Any) -> set[str]:
    listing = scan(root, **options)
    assert listing is not None
    return set(listing.files)


def stamp_of(file: Path) -> Stamp:
    status = file.stat()
    return Stamp(status.st_size, status.st_mtime_ns)


def sha(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


# What is listed ----------------------------------------------------------------------


def test_files_are_listed_with_their_size_and_time(root: Path) -> None:
    make(root, "a.csv", "deep/down/b.txt", text="abc")
    listing = scan(root)
    assert listing is not None
    assert listing.files == {
        "a.csv": stamp_of(root / "a.csv"),
        "deep/down/b.txt": stamp_of(root / "deep/down/b.txt"),
    }
    assert listing.files["a.csv"].size == 3


def test_folders_and_files_that_are_left_out(root: Path) -> None:
    make(
        root,
        ".isd/studio.sqlite3",
        "sub/.isd/other.sqlite3",
        ".ISD-is-not/kept.txt",
        ".git/index",
        "sub/.git",  # a worktree's
        "node_modules/a/b.js",
        "src/__pycache__/m.pyc",
        ".DS_Store",
        "sub/.DS_Store",
        "env/pyvenv.cfg",
        "env/lib/x.py",
        "keep.py",
    )
    assert listed(root) == {".ISD-is-not/kept.txt", "keep.py"}


def test_a_project_folder_that_is_an_environment_itself_is_watched(root: Path) -> None:
    make(root, "pyvenv.cfg", "a.py")
    assert listed(root) == {"pyvenv.cfg", "a.py"}


@pytest.mark.parametrize(
    "name",
    [
        ".0123456789ab.tmp",  # datafiles.py
        ".results.json-0123456789abcdef.tmp",  # runs.py
        "results.csv.part",  # migrate.py
        "notes.txt~",
        ".notes.txt.swp",
        ".notes.txt.swx",
        "#notes.txt#",
        ".#notes.txt",
        ".~lock.sheet.ods#",
        "~$report.docx",
        ".goutputstream-AB12",
        "a.py___jb_tmp___",
        "a.py___jb_old___",
    ],
)
def test_temporary_files_are_left_out(root: Path, name: str) -> None:
    make(root, name, f"sub/{name}", "real.txt")
    assert listed(root) == {"real.txt"}


def test_a_folder_named_like_a_temporary_file_is_looked_into(root: Path) -> None:
    make(root, "run.tmp/out.csv")
    assert listed(root) == {"run.tmp/out.csv"}


def test_the_top_gitignore_is_followed_in_its_common_patterns(root: Path) -> None:
    (root / ".gitignore").write_text(
        "\ufeff# a comment\n\nsecret.txt\n*.log\n!keep.log\nbuild/\n/only-top\n"
        "cache*   \nshard?.bin\nweek[12].txt\n"
    )
    make(
        root,
        "secret.txt",
        "a/secret.txt",
        "x.log",
        "a/y.log",
        "keep.log",
        "a/keep.log",
        "a/build/out.o",
        "sub/build",  # a file of that name is not a folder
        "only-top",
        "a/only-top",
        "cache.db",
        "shard1.bin",
        "shard12.bin",
        "week1.txt",
        "week3.txt",
    )
    assert listed(root) == {
        ".gitignore",
        "keep.log",
        "a/keep.log",
        "sub/build",
        "a/only-top",
        "shard12.bin",
        "week3.txt",
    }


def test_a_folder_that_is_ignored_is_not_opened_again_by_a_negation(root: Path) -> None:
    (root / ".gitignore").write_text("out/\n!out/kept\n!kept\n")
    make(root, "out/kept")
    assert listed(root) == {".gitignore"}


def test_the_patterns_that_are_not_read_ignore_nothing(root: Path) -> None:
    (root / ".gitignore").write_text("docs/*.log\n**/deep\n\\#hash\n")
    make(root, "docs/a.log", "deep", "#hash")
    assert listed(root) == {".gitignore", "docs/a.log", "deep", "#hash"}
    assert parse_rules("docs/*.log\n**/x\n\\!y\n/\n!\n\n# c\n") == ()


def test_a_gitignore_below_the_top_is_not_read(root: Path) -> None:
    make(root, "sub/a.log")
    (root / "sub/.gitignore").write_text("*.log\n")
    assert listed(root) == {"sub/.gitignore", "sub/a.log"}


@posix
def test_no_link_is_followed(root: Path, tmp_path: Path) -> None:
    make(tmp_path, "outside/secret.txt")
    make(root, "real/a.txt")
    (root / "to-folder").symlink_to(tmp_path / "outside")
    (root / "to-file").symlink_to(tmp_path / "outside/secret.txt")
    (root / "to-isd").symlink_to(root / ".isd")
    (root / "round").symlink_to(root)
    (root / "nowhere").symlink_to(root / "gone")
    assert listed(root) == {"real/a.txt"}


@posix
def test_a_linked_gitignore_is_not_read(root: Path, tmp_path: Path) -> None:
    (tmp_path / "rules").write_text("a.txt\n")
    (root / ".gitignore").symlink_to(tmp_path / "rules")
    make(root, "a.txt")
    assert listed(root) == {"a.txt"}


@posix
def test_only_regular_files_are_listed(root: Path) -> None:
    os.mkfifo(root / "pipe")
    # A socket's path has to be short, so it is bound elsewhere and moved in.
    with tempfile.TemporaryDirectory(dir="/tmp") as short:
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(f"{short}/s")
        os.rename(f"{short}/s", root / "socket")
    assert stat.S_ISSOCK(os.lstat(root / "socket").st_mode)
    assert listed(root) == set()


@posix
def test_another_name_of_a_studio_database_is_not_listed(
    root: Path, tmp_path: Path
) -> None:
    data = tmp_path / "data"
    make(tmp_path, "data/workspace.sqlite3")
    make(root, ".isd/studio.sqlite3", ".isd/studio.sqlite3-wal", "a/b.txt")
    os.link(root / ".isd/studio.sqlite3", root / "copy.db")
    os.link(root / ".isd/studio.sqlite3-wal", root / "a/copy.db-wal")
    os.link(data / "workspace.sqlite3", root / "registry.db")
    os.link(root / "a/b.txt", root / "a/twin.txt")
    assert listed(root, keep_out=(data,)) == {"a/b.txt", "a/twin.txt"}


def test_the_folders_kept_out_are_not_looked_into(root: Path) -> None:
    make(root, "studio-data/workspace.sqlite3", "a.txt")
    assert listed(root, keep_out=(root / "studio-data", root / "not-there")) == {
        "a.txt"
    }


@posix
def test_a_folder_that_cannot_be_read_is_named(root: Path) -> None:
    make(root, "closed/a.txt", "b.txt")
    (root / "closed").chmod(0)
    try:
        if os.access(root / "closed", os.R_OK):
            pytest.skip("this account reads every folder")
        listing = scan(root)
    finally:
        (root / "closed").chmod(0o755)
    assert listing is not None
    assert set(listing.files) == {"b.txt"}
    assert listing.unreadable == {"closed"}


def test_the_look_counts_for_nothing_without_the_folder_or_its_isd(
    root: Path, tmp_path: Path
) -> None:
    make(root, "a.txt")
    assert scan(tmp_path / "not-there") is None
    (root / ".isd").rename(root / "isd-away")
    assert scan(root) is None
    make(root, ".isd")  # a file of that name
    assert scan(root) is None


def test_a_folder_that_goes_away_while_it_is_listed_counts_for_nothing(
    root: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a/one.txt", "b/two.txt")
    real = os.scandir
    calls = []

    def unplugged(path: Any) -> Any:
        calls.append(path)
        if len(calls) == 2:
            root.rename(tmp_path / "away")
        return real(path)

    monkeypatch.setattr(os, "scandir", unplugged)
    assert scan(root) is None


@posix
def test_a_folder_on_another_disk_is_marked(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "disk/a.txt", "plain/b.txt")
    real = os.lstat

    def other_disk(path: Any, *args: Any, **options: Any) -> Any:
        status = real(path, *args, **options)
        if str(path).endswith("disk"):
            return os.stat_result((*status[:2], status.st_dev + 1, *status[3:10]))
        return status

    monkeypatch.setattr(os, "lstat", other_disk)
    listing = scan(root)
    assert listing is not None
    assert listing.mounts == {"disk"}


def test_a_file_that_goes_away_between_the_listing_and_its_stat(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a.txt", "b.txt")
    real = os.scandir

    class Gone:
        def __init__(self, entry: os.DirEntry[str]) -> None:
            self.entry, self.name, self.path = entry, entry.name, entry.path

        def is_dir(self, **options: Any) -> bool:
            return self.entry.is_dir(**options)

        def is_file(self, **options: Any) -> bool:
            return self.entry.is_file(**options)

        def stat(self, **options: Any) -> os.stat_result:
            if self.name == "a.txt":
                raise FileNotFoundError(self.path)
            raise PermissionError(self.path)

    class Listed:
        def __init__(self, path: Any) -> None:
            with real(path) as entries:
                self.entries = [Gone(entry) for entry in entries]

        def __enter__(self) -> Iterator[Gone]:
            return iter(self.entries)

        def __exit__(self, *args: object) -> None:
            pass

    monkeypatch.setattr(os, "scandir", Listed)
    listing = scan(root)
    assert listing is not None
    assert listing.files == {}
    assert listing.unreadable == {"b.txt"}  # it is there, and what was known is kept


def test_a_look_can_be_stopped(root: Path) -> None:
    make(root, "a.txt")
    with pytest.raises(Stopped):
        scan(root, stop=lambda: True)


def test_a_look_is_stopped_in_the_middle_of_a_large_folder(root: Path) -> None:
    make(root, "a", "b", "c")
    asked: list[bool] = []

    def after_two() -> bool:
        asked.append(True)
        return len(asked) > 2

    with pytest.raises(Stopped):
        scan(root, stop=after_two)


# What is read ------------------------------------------------------------------------


def test_the_digest_is_of_the_files_bytes(root: Path) -> None:
    data = os.urandom(3 * (1 << 20) + 5)
    make(root, "a/b.bin")
    (root / "a/b.bin").write_bytes(data)
    assert digest(root, "a/b.bin", stamp_of(root / "a/b.bin")) == sha(data)
    make(root, "empty", text="")
    assert digest(root, "empty", stamp_of(root / "empty")) == sha(b"")


def test_a_file_that_is_too_large_is_not_read(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a", text="12345")
    monkeypatch.setattr(scanning, "HASH_LIMIT", 4)
    opened = watch_opens(monkeypatch)
    assert digest(root, "a", stamp_of(root / "a")) is None
    assert "a" not in opened


def watch_opens(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The names that :mod:`scanning` opens from here on."""
    opened: list[str] = []
    real = os.open

    def noted(path: Any, *args: Any, **options: Any) -> int:
        opened.append(Path(path).name)
        return real(path, *args, **options)

    monkeypatch.setattr(os, "open", noted)
    return opened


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
def test_a_file_that_is_not_on_this_disk_is_listed_and_never_opened(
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
    assert "cloud.csv" in listed(root)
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
def test_digest_follows_no_link(root: Path, tmp_path: Path) -> None:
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
    assert digest(root, "pipe", Stamp(0, 0)) is None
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
            os.utime(root / "a", ns=(stamp.mtime_ns, stamp.mtime_ns))
            assert flags & os.O_NONBLOCK, "the open would wait for a writer"
        return real(path, flags, *args, **options)

    monkeypatch.setattr(os, "open", swapped)
    assert digest(root, "a", stamp) is None


@posix
def test_a_file_that_gets_a_second_name_while_it_is_opened_stays_open(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, ".isd/studio.sqlite3", "a")
    stamp = stamp_of(root / "a")
    real = os.open
    descriptors: list[int] = []

    def swapped(path: Any, flags: int, *args: Any, **options: Any) -> int:
        if Path(path).name != "a":
            return real(path, flags, *args, **options)
        (root / "a").unlink()
        os.link(root / ".isd/studio.sqlite3", root / "a")
        descriptors.append(real(path, flags, *args, **options))
        return descriptors[-1]

    monkeypatch.setattr(os, "open", swapped)
    assert digest(root, "a", stamp) is None
    (held,) = descriptors
    os.fstat(held)  # not closed
    scanning._NEVER_CLOSED.remove(held)
    os.close(held)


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
        digest(root, "gone", Stamp(0, 0))


def test_reading_can_be_stopped(root: Path) -> None:
    make(root, "a")
    with pytest.raises(Stopped):
        digest(root, "a", stamp_of(root / "a"), stop=lambda: True)


# What is due -------------------------------------------------------------------------


class Pretend:
    """A folder as a look would find it, and the two clocks."""

    def __init__(self) -> None:
        self.files: dict[str, Stamp] = {}
        self.unreadable: set[str] = set()
        self.mounts: set[str] = set()
        self.ignored = Ignored()
        self.there = True
        self.now = 100.0
        self.written: dict[str, tuple[int, float]] = {}
        self.tracker = Tracker(self.listing, clock=lambda: self.now, wall=self.wall)

    def listing(self) -> Listing | None:
        if not self.there:
            return None
        return Listing(
            dict(self.files),
            frozenset(self.unreadable),
            frozenset(self.mounts),
            self.ignored,
        )

    def wall(self) -> float:
        return self.now + 5000.0

    def write(self, *paths: str, size: int = 1, age: float = 60.0) -> None:
        """Files that the next look finds modified ``age`` seconds before it."""
        for path in paths:
            self.written[path] = (size, age)

    def look(self, later: float = 2.0, *, settle: bool = True) -> dict[str, bool]:
        """Each path that is due, and whether its file is still there."""
        self.now += later
        for path, (size, age) in self.written.items():
            self.files[path] = Stamp(size, int((self.wall() - age) * 1e9))
        self.written.clear()
        due = self.tracker.look()
        if settle and due:
            self.tracker.settle(due)
        return {path: stamp is not None for path, stamp in due.items()}


def test_the_first_look_is_the_baseline() -> None:
    folder = Pretend()
    folder.write("a", "b")
    assert folder.look() == {}
    assert folder.look() == {}


def test_what_is_made_changed_and_removed_is_due_once() -> None:
    folder = Pretend()
    folder.write("changed", "removed", "same")
    folder.look()
    folder.write("changed", size=2)
    folder.write("made")
    del folder.files["removed"]
    assert folder.look() == {"changed": True, "made": True, "removed": False}
    assert folder.look() == {}


def test_a_change_of_the_time_alone_is_due() -> None:
    folder = Pretend()
    folder.write("a", age=60)
    folder.look()
    folder.write("a", age=30)
    assert folder.look() == {"a": True}


def test_a_file_that_was_just_written_is_held_until_it_rests() -> None:
    folder = Pretend()
    folder.look()
    folder.write("a", age=0.4)
    assert folder.look() == {}
    assert folder.tracker.held == {"a"}
    assert folder.look() == {"a": True}
    folder.write("b", age=0.6)
    assert folder.look() == {"b": True}


def test_a_file_that_still_changes_is_held_and_no_longer_than_ten_seconds() -> None:
    folder = Pretend()
    folder.look()
    folder.write("a", age=0)
    assert folder.look(0.1) == {}
    for size in range(2, 6):  # written between two looks, each time a while ago
        folder.write("a", size=size, age=1.0)
        assert folder.look(2) == {}
    folder.write("a", size=6, age=1.0)
    assert folder.look(HOLD_SECONDS - 8) == {"a": True}


def test_a_file_that_is_written_again_and_again_is_not_due_at_every_look() -> None:
    folder = Pretend()
    folder.look()
    due = 0
    for size in range(1, 31):
        folder.write("log", size=size, age=1.0)
        due += bool(folder.look(2))
    assert 4 <= due <= 6  # about once in ten seconds, not thirty times


def test_what_changes_together_is_due_together() -> None:
    folder = Pretend()
    folder.look()
    folder.write("a")
    folder.write("b", age=0.1)
    assert folder.look() == {}
    folder.write("c", age=0.1)
    assert folder.look(0.1) == {}
    assert folder.look() == {"a": True, "b": True, "c": True}


def test_at_ten_seconds_what_rests_comes_out_and_the_rest_stays() -> None:
    folder = Pretend()
    folder.look()
    folder.write("a")
    folder.write("slow", age=0)
    assert folder.look(1) == {}
    for size in range(2, 6):
        folder.write("slow", size=size, age=1)
        assert folder.look(2) == {}
    folder.write("slow", size=9, age=1)
    folder.write("new", age=0)
    assert folder.look(2) == {"a": True, "slow": True}
    assert folder.tracker.held == {"new"}


def test_a_file_that_comes_and_goes_within_a_window_is_nothing() -> None:
    folder = Pretend()
    folder.write("a")
    folder.look()
    before = folder.files["a"]
    folder.write("temp", age=0)
    folder.write("a", size=2, age=0)
    assert folder.look(0.1) == {}
    assert folder.tracker.held == {"a", "temp"}
    del folder.files["temp"]
    folder.files["a"] = before
    assert folder.look() == {}
    assert folder.tracker.held == set()


def test_what_is_not_settled_stays_due() -> None:
    folder = Pretend()
    folder.look()
    folder.write("a")
    assert folder.look(settle=False) == {"a": True}
    assert folder.look() == {"a": True}
    assert folder.look() == {}


def test_a_folder_that_is_not_there_changes_nothing() -> None:
    folder = Pretend()
    folder.there = False
    assert folder.look() == {}
    folder.there = True
    folder.write("a")
    assert folder.look() == {}  # the baseline
    folder.there = False
    assert folder.look() == {}
    folder.there = True
    assert folder.look() == {}


def test_what_cannot_be_looked_at_is_not_taken_for_removed() -> None:
    folder = Pretend()
    folder.write("closed/a", "closed/b", "file", "closeder")
    folder.look()
    before = dict(folder.files)
    folder.files = {}
    folder.unreadable = {"closed", "file"}
    assert folder.look() == {"closeder": False}  # "closed" does not hold it
    folder.unreadable = set()
    folder.files = {path: before[path] for path in ("closed/a", "file")}
    assert folder.look() == {"closed/b": False}


def test_what_was_in_a_folder_that_could_not_be_listed_at_first_is_not_new() -> None:
    folder = Pretend()
    folder.unreadable = {"closed"}
    folder.look()
    assert folder.look() == {}
    folder.unreadable = set()
    folder.write("closed/a", "closed/b")
    assert folder.look() == {}
    folder.write("closed/c")
    assert folder.look() == {"closed/c": True}


def test_a_disk_that_goes_away_removes_nothing() -> None:
    folder = Pretend()
    folder.write("disk/a", "disk/b")
    folder.mounts = {"disk"}
    folder.look()
    there = dict(folder.files)
    folder.files, folder.mounts = {}, set()
    assert folder.look() == {}
    assert folder.look() == {}
    folder.write("disk/written-meanwhile")
    assert folder.look() == {"disk/written-meanwhile": True}
    folder.files, folder.mounts = there, {"disk"}
    assert folder.look() == {}  # it was written at the last look: held for one more
    assert folder.look() == {"disk/written-meanwhile": False}
    del folder.files["disk/a"]
    assert folder.look() == {"disk/a": False}


def test_a_change_of_what_is_left_out_makes_and_removes_nothing() -> None:
    folder = Pretend()
    folder.ignored = Ignored(parse_rules("*.log"))
    folder.write("a.log.not", "data/x.csv")
    folder.look()

    folder.ignored = Ignored(parse_rules("data/"))  # logs show, data/ does not
    del folder.files["data/x.csv"]
    folder.write("old.log", "a/old.log")
    assert folder.look() == {}

    folder.ignored = Ignored(parse_rules("data/"), frozenset({"a"}))  # an environment
    del folder.files["a/old.log"]
    assert folder.look() == {}

    folder.ignored = Ignored()
    folder.write("data/x.csv", "a/old.log")
    assert folder.look() == {}
    del folder.files["data/x.csv"]
    assert folder.look() == {"data/x.csv": False}


def test_a_look_at_a_quick_folder_is_every_two_seconds_and_a_slow_one_rarer() -> None:
    assert pause_after(0.0) == 2.0
    assert pause_after(0.1) == 2.0
    assert pause_after(0.5) == 10.0
    assert pause_after(2.9) == 58.0
    assert pause_after(30.0) == 60.0
