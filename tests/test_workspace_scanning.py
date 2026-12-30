"""Looking at a folder by polling: what is listed, what is read, and what is due."""

import hashlib
import os
import shutil
import socket
import stat
import sys
import tempfile
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest

from isd_studio.workspace import scanning
from isd_studio.workspace.scanning import (
    COARSE_REST_SECONDS,
    HOLD_SECONDS,
    IGNORE_LIMIT,
    RULE_LIMIT,
    Ignored,
    Listing,
    Stamp,
    Stopped,
    Tracker,
    back_again,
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
    on_another_disk(monkeypatch, "disk")
    listing = scan(root)
    assert listing is not None
    assert listing.mounts == {"disk"}


def on_another_disk(monkeypatch: pytest.MonkeyPatch, *names: str) -> list[bool]:
    """Make the folders of these names look mounted, until the returned list has an entry."""
    unmounted: list[bool] = []

    def elsewhere(real: Callable[..., os.stat_result]) -> Callable[..., os.stat_result]:
        def asked(path: Any, *args: Any, **options: Any) -> os.stat_result:
            status = real(path, *args, **options)
            if not unmounted and Path(path).name in names:
                return os.stat_result((*status[:2], status.st_dev + 1, *status[3:10]))
            return status

        return asked

    monkeypatch.setattr(os, "stat", elsewhere(os.stat))
    monkeypatch.setattr(os, "lstat", elsewhere(os.lstat))
    return unmounted


def test_what_is_below_a_disk_is_on_it_and_is_no_disk_of_its_own(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "disk/inner/a.txt")
    on_another_disk(monkeypatch, "disk", "inner")
    listing = scan(root)
    assert listing is not None
    assert listing.mounts == {"disk"}


def test_a_disk_that_is_pulled_during_a_look_makes_the_look_count_for_nothing(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "disk/a.txt", "disk/b.txt")
    unmounted = on_another_disk(monkeypatch, "disk")
    real = os.scandir
    listings: list[Any] = []

    def pulled(folder: Any) -> Any:
        listings.append(folder)
        if len(listings) == 2:  # the disk's folder: it is empty by now
            for file in (root / "disk").iterdir():
                file.unlink()
            unmounted.append(True)
        return real(folder)

    monkeypatch.setattr(os, "scandir", pulled)
    assert scan(root) is None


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


@posix
def test_a_folder_that_becomes_a_link_while_it_is_listed_gives_away_no_name(
    root: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(tmp_path, "outside/payslip.pdf")
    make(root, "z/in.txt")
    real = os.open

    def swapped(path: Any, *args: Any, **options: Any) -> int:
        if path == "z" and not (root / "z").is_symlink():
            (root / "z").rename(tmp_path / "aside")
            (root / "z").symlink_to(tmp_path / "outside")
        return real(path, *args, **options)

    monkeypatch.setattr(os, "open", swapped)
    listing = scan(root)
    assert listing is not None
    assert listing.files == {}
    assert listing.unreadable == {"z"}  # what was known of it is kept


@posix
def test_a_folder_that_becomes_a_link_after_it_is_opened_is_still_the_one_listed(
    root: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(tmp_path, "outside/payslip.pdf")
    make(root, "z/in.txt")
    real = os.scandir
    listings: list[Any] = []

    def swapped(folder: Any) -> Any:
        listings.append(folder)
        if len(listings) == 2:  # that of z, which is open by now
            (root / "z").rename(tmp_path / "aside")
            (root / "z").symlink_to(tmp_path / "outside")
        return real(folder)

    monkeypatch.setattr(os, "scandir", swapped)
    listing = scan(root)
    assert listing is not None
    assert set(listing.files) == {"z/in.txt"}


@posix
def test_what_is_back_is_a_file_under_that_name_with_no_link_on_the_way(
    root: Path, tmp_path: Path
) -> None:
    make(root, "a.txt", "data/b.txt", "folder/c")
    make(tmp_path, "outside/d.txt")
    (root / "linked").symlink_to(tmp_path / "outside")
    asked = ["a.txt", "A.txt", "data/b.txt", "folder", "linked/d.txt", "gone", "no/x"]
    assert back_again(root, asked) == {"a.txt", "data/b.txt"}


# Databases ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "name", ["a.sqlite3", "a.DB", "a-wal", "a.sqlite3-shm", "a.db-journal"]
)
def test_what_is_called_like_a_database_beside_a_store_is_not_read(
    root: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    # A copy of a project's ``.isd``: this process has none of it open.
    make(root, "aside/studio.sqlite3", f"aside/{name}", "aside/y.txt", f"other/{name}")
    opened = watch_opens(monkeypatch)
    assert digest(root, f"aside/{name}", stamp_of(root / "aside" / name)) is None
    assert name not in opened
    assert digest(root, "aside/y.txt", stamp_of(root / "aside/y.txt")) == sha(b"x")
    assert digest(root, f"other/{name}", stamp_of(root / "other" / name)) == sha(b"x")


@pytest.fixture
def held(root: Path) -> Iterator[int]:
    """A file in ``root`` that this process has open, as SQLite has a database."""
    make(root, "kept/x.sqlite3")
    descriptor = os.open(root / "kept/x.sqlite3", os.O_RDONLY)
    yield descriptor
    os.close(descriptor)


@posix
def test_a_file_that_the_process_has_open_is_not_opened_whatever_it_is_called(
    root: Path, held: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    (root / "kept/x.sqlite3").rename(root / "notes.txt")
    opened = watch_opens(monkeypatch)
    assert digest(root, "notes.txt", stamp_of(root / "notes.txt")) is None
    assert "notes.txt" not in opened


@posix
def test_a_held_file_that_takes_anothers_place_after_the_look_at_it_stays_open(
    root: Path, held: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a")
    stamp = stamp_of(root / "a")
    os.utime(root / "kept/x.sqlite3", ns=(stamp.mtime_ns, stamp.mtime_ns))
    real = os.open
    opened: list[int] = []

    def swapped(path: Any, *args: Any, **options: Any) -> int:
        if path != "a":
            return real(path, *args, **options)
        os.replace(root / "kept/x.sqlite3", root / "a")
        opened.append(real(path, *args, **options))
        return opened[0]

    monkeypatch.setattr(os, "open", swapped)
    monkeypatch.setattr(os, "read", lambda *_: pytest.fail("it was read"))
    assert digest(root, "a", stamp) is None
    assert os.fstat(opened[0]).st_size == 1  # closing it would drop SQLite's locks
    assert opened[0] not in scanning._READING


@posix
def test_where_it_cannot_be_asked_what_is_open_nothing_is_opened(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "secret/a", "b")
    (root / ".gitignore").write_text("secret/\n")
    first = scan(root)
    assert first is not None
    monkeypatch.setattr(scanning, "_DESCRIPTORS", str(root / "no-such-folder"))
    opened = watch_opens(monkeypatch)
    later = scan(root, first.ignored)
    assert later is not None and "secret/a" not in later.files
    assert digest(root, "b", stamp_of(root / "b")) is None
    assert not {".gitignore", "b"} & set(opened)


def test_a_file_that_is_read_is_closed_again(root: Path) -> None:
    make(root, "a")
    for _ in range(3):
        assert digest(root, "a", stamp_of(root / "a")) == sha(b"x")
    assert not scanning._READING


@posix
def test_what_another_watcher_is_reading_is_read_all_the_same(root: Path) -> None:
    make(root, "a")
    with scanning._opened(root, "a", 10) as first:
        assert first is not None
        assert digest(root, "a", stamp_of(root / "a")) == sha(b"x")


# What a look leaves for the next one -------------------------------------------------


def too_long(folder: Path) -> None:
    (folder / ".gitignore").write_text("#" + "x" * IGNORE_LIMIT)


def too_many(folder: Path) -> None:
    (folder / ".gitignore").write_text("x\n" * (RULE_LIMIT + 1))


def second_name(folder: Path) -> None:
    os.link(folder / ".gitignore", folder.parent / "copy-of-the-ignore-file")


@pytest.mark.parametrize("unread", [too_long, too_many, second_name])
def test_of_an_ignore_file_that_is_not_read_the_last_rules_are_kept(
    root: Path, unread: Callable[[Path], None]
) -> None:
    make(root, "private/patients.csv", "a.txt")
    (root / ".gitignore").write_text("private/\n")
    first = scan(root)
    assert first is not None and "private/patients.csv" not in first.files
    unread(root)
    later = scan(root, first.ignored)
    assert later is not None and "private/patients.csv" not in later.files
    assert "private/patients.csv" in listed(root)  # where none were ever read
    (root / ".gitignore").unlink()
    gone = scan(root, first.ignored)
    assert gone is not None and "private/patients.csv" in gone.files


def test_an_environment_stays_one_while_its_folder_is_there(root: Path) -> None:
    make(root, "env/pyvenv.cfg", "env/lib/a.py", "a.txt")
    first = scan(root)
    assert first is not None
    (root / "env/pyvenv.cfg").unlink()  # its removal has begun
    second = scan(root, first.ignored)
    assert second is not None and set(second.files) == {"a.txt"}
    shutil.rmtree(root / "env")
    third = scan(root, second.ignored)
    assert third is not None
    make(root, "env/lib/a.py")  # another folder of that name
    assert set(listed(root, before=third.ignored)) == {"a.txt", "env/lib/a.py"}


def test_of_the_lines_of_an_ignore_file_the_last_that_matches_decides() -> None:
    rules = "*.log\n!a.log\nb.log\nc*\n!*.log\nd.log\n!/e\ne\n"
    ignored = Ignored(parse_rules(rules))

    def left_out(name: str) -> bool:
        return ignored.name(name, folder=False, top=True)

    assert [
        name for name in ("a.log", "b.log", "c.log", "d.log") if left_out(name)
    ] == ["d.log"]
    assert left_out("cat") and left_out("e") and not left_out("f")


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
        self.written: dict[str, tuple[int, float, bool]] = {}
        self.tracker = Tracker(self.listing, clock=lambda: self.now, wall=self.wall)

    def listing(self, before: Ignored) -> Listing | None:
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

    def write(
        self, *paths: str, size: int = 1, age: float = 60.0, coarse: bool = False
    ) -> None:
        """Files that the next look finds modified ``age`` seconds before it. With
        ``coarse``, on a disk that keeps times in whole seconds."""
        for path in paths:
            self.written[path] = (size, age, coarse)

    def look(self, later: float = 2.0, *, settle: bool = True) -> dict[str, bool]:
        """Each path that is due, and whether its file is still there."""
        self.now += later
        for path, (size, age, coarse) in self.written.items():
            when = int((self.wall() - age) * 1e9)
            second = 1_000_000_000
            # Never whole seconds by chance, which would say something else.
            when = when // second * second if coarse else when // 10 * 10 + 7
            self.files[path] = Stamp(size, when)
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
    assert folder.look() == {}  # gone at one look only: the others wait with it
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
    folder.look()
    assert folder.look() == {"closeder": False}  # "closed" does not hold it
    folder.unreadable = set()
    folder.files = {path: before[path] for path in ("closed/a", "file")}
    folder.look()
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
    assert folder.look() == {}  # gone at one look only
    assert folder.look() == {"disk/written-meanwhile": False}
    del folder.files["disk/a"]
    assert folder.look() == {}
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
    assert folder.look() == {}
    assert folder.look() == {"data/x.csv": False}


def test_a_file_saved_by_moving_the_old_one_aside_is_changed_and_not_removed() -> None:
    folder = Pretend()
    folder.write("paper")
    folder.look()
    del folder.files["paper"]  # the look falls between the two steps of the save
    assert folder.look() == {}
    folder.write("paper", size=2)
    assert folder.look() == {}
    assert folder.look() == {"paper": True}


def test_a_file_that_is_gone_is_not_said_to_be_so_after_one_look_however_long_held() -> (
    None
):
    folder = Pretend()
    folder.write("a")
    folder.look()
    folder.write("a", size=2, age=0)
    assert folder.look(1) == {}
    del folder.files["a"]
    assert folder.look(HOLD_SECONDS) == {}
    assert folder.look() == {"a": False}


def test_a_file_whose_disk_keeps_whole_seconds_is_held_for_more_than_a_tick() -> None:
    folder = Pretend()
    folder.look()
    folder.write("a", age=2.0, coarse=True)
    assert folder.look() == {}  # it may be written again without the time changing
    assert folder.look() == {"a": True}
    folder.write("b", age=3.0, coarse=True)
    assert folder.look() == {"b": True}


def test_a_coarse_time_that_could_not_tell_yet_is_looked_at_once_more() -> None:
    folder = Pretend()
    folder.look()
    size = 0
    due: dict[str, bool] = {}
    while not due:  # written all the time: at ten seconds it comes out anyway
        size += 1
        folder.write("log", size=size, age=0, coarse=True)
        due = folder.look(2)
    assert size == 6
    # Size and time stay as they are, as with a write in the second that the time says.
    assert folder.look(0) == {}
    assert folder.tracker.held == {"log"}
    assert folder.look(COARSE_REST_SECONDS) == {"log": True}
    assert folder.look() == {}


def test_a_look_at_a_quick_folder_is_every_two_seconds_and_a_slow_one_rarer() -> None:
    assert pause_after(0.0) == 2.0
    assert pause_after(0.1) == 2.0
    assert pause_after(0.5) == 10.0
    assert pause_after(2.9) == 58.0
    assert pause_after(30.0) == 60.0
