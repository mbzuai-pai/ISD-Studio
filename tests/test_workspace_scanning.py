"""Looking at a folder by polling: what is listed, and what is due."""

import builtins
import os
import socket
import stat
import sys
import tempfile
import time
from collections.abc import Callable, Iterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest

from isd_studio.workspace import reading, scanning
from isd_studio.workspace.reader import NoAnswer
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


def read_here(root: Path, asked: list[str] | None = None) -> scanning.Read:
    """What the reading process answers, asked in this one."""

    def read(path: str, limit: int) -> bytes | None:
        if asked is not None:
            asked.append(path)
        reply = reading.answer(str(root), path, limit, None)
        if "errno" in reply:
            raise OSError(reply["errno"], path)
        data = reply.get("data")
        return None if data is None else data.encode("latin-1")

    return read


def look(root: Path, before: Ignored | None = None, **options: Any) -> Listing | None:
    options.setdefault("read", read_here(root))
    return scan(root, before, **options)


def listed(root: Path, **options: Any) -> set[str]:
    listing = look(root, **options)
    assert listing is not None
    return set(listing.files)


def stamp_of(file: Path) -> Stamp:
    status = file.stat()
    return Stamp(status.st_size, status.st_mtime_ns)


# What is listed ----------------------------------------------------------------------


def test_files_are_listed_with_their_size_and_time(root: Path) -> None:
    make(root, "a.csv", "deep/down/b.txt", text="abc")
    listing = look(root)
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
        "env/bin/python",
        "env/lib/x.py",
        "win/pyvenv.cfg",
        "win/Scripts/python.exe",
        "keep.py",
    )
    assert listed(root) == {".ISD-is-not/kept.txt", "keep.py"}


def test_a_project_folder_that_is_an_environment_itself_is_watched(root: Path) -> None:
    make(root, "pyvenv.cfg", "bin/python", "a.py")
    assert listed(root) == {"pyvenv.cfg", "bin/python", "a.py"}


@pytest.mark.parametrize(
    "copied",
    [
        ["studio.sqlite3"],
        ["pyvenv.cfg"],
        ["pyvenv.cfg", "bin"],  # a file of that name
        ["studio.sqlite3", "project.json"],
        ["studio.sqlite3", "lock"],
        ["project.json", "lock"],
    ],
)
def test_a_folder_with_some_of_what_marks_one_is_watched(
    root: Path, copied: list[str]
) -> None:
    make(root, "results/fig.svg", *(f"results/{name}" for name in copied))
    expected = {name for name in copied if name != "studio.sqlite3"}
    assert listed(root) == {f"results/{name}" for name in ["fig.svg", *expected]}


def test_the_files_of_a_database_are_left_out_wherever_they_are(root: Path) -> None:
    names = ["studio.sqlite3", "studio.sqlite3-wal", "studio.sqlite3-shm"]
    names.append("studio.sqlite3-journal")
    make(root, *names, *(f"a/b/{name}" for name in names))
    make(root, "a/studio.sqlite3.bak", "a/my-studio.sqlite3")
    assert listed(root) == {"a/studio.sqlite3.bak", "a/my-studio.sqlite3"}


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
def test_a_look_says_what_it_did_not_look_at(root: Path, tmp_path: Path) -> None:
    make(tmp_path, "data/workspace.sqlite3", "store/a.csv")
    make(root, ".gitignore", text="*.log\nbuild/\n")
    make(root, "run.log", "build/out.o", "node_modules/x.js", "kept.txt")
    make(root, "env/pyvenv.cfg", "env/bin/python", "studio-data/w", "closed/a.txt")
    (root / "link.csv").symlink_to(tmp_path / "store" / "a.csv")
    (root / "linked").symlink_to(tmp_path / "store")
    os.mkfifo(root / "pipe")
    os.link(tmp_path / "data" / "workspace.sqlite3", root / "registry.db")
    (root / "closed").chmod(0)
    try:
        if os.access(root / "closed", os.R_OK):
            pytest.skip("this account reads every folder")
        listing = look(root, keep_out=(root / "studio-data", tmp_path / "data"))
    finally:
        (root / "closed").chmod(0o755)
    assert listing is not None
    assert set(listing.files) == {".gitignore", "kept.txt"}
    assert listing.left_out == {
        ".isd",
        "build",
        "closed",
        "env",
        "link.csv",
        "linked",
        "node_modules",
        "pipe",
        "registry.db",
        "run.log",
        "studio-data",
    }


@posix
def test_a_folder_that_cannot_be_read_is_named(root: Path) -> None:
    make(root, "closed/a.txt", "b.txt")
    (root / "closed").chmod(0)
    try:
        if os.access(root / "closed", os.R_OK):
            pytest.skip("this account reads every folder")
        listing = look(root)
    finally:
        (root / "closed").chmod(0o755)
    assert listing is not None
    assert set(listing.files) == {"b.txt"}
    assert listing.unreadable == {"closed"}


def test_the_look_counts_for_nothing_without_the_folder_or_its_isd(
    root: Path, tmp_path: Path
) -> None:
    make(root, "a.txt")
    assert look(tmp_path / "not-there") is None
    (root / ".isd").rename(root / "isd-away")
    assert look(root) is None
    make(root, ".isd")  # a file of that name
    assert look(root) is None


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
    assert look(root) is None


@posix
def test_a_folder_on_another_disk_is_marked(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "disk/a.txt", "plain/b.txt")
    on_another_disk(monkeypatch, "disk")
    listing = look(root)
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
    listing = look(root)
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
    assert look(root) is None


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
    listing = look(root)
    assert listing is not None
    assert listing.files == {}
    assert listing.unreadable == {"b.txt"}  # it is there, and what was known is kept


def test_a_look_can_be_stopped(root: Path) -> None:
    make(root, "a.txt")
    with pytest.raises(Stopped):
        look(root, stop=lambda: True)


def test_a_look_is_stopped_in_the_middle_of_a_large_folder(root: Path) -> None:
    make(root, "a", "b", "c")
    asked: list[bool] = []

    def after_two() -> bool:
        asked.append(True)
        return len(asked) > 2

    with pytest.raises(Stopped):
        look(root, stop=after_two)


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
    listing = look(root)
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
    listing = look(root)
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
    first = look(root)
    assert first is not None and "private/patients.csv" not in first.files
    unread(root)
    later = look(root, first.ignored)
    assert later is not None and "private/patients.csv" not in later.files
    assert "private/patients.csv" in listed(root)  # where none were ever read
    (root / ".gitignore").unlink()
    gone = look(root, first.ignored)
    assert gone is not None and "private/patients.csv" in gone.files


def test_a_folder_is_left_out_only_for_as_long_as_it_is_an_environment(
    root: Path,
) -> None:
    make(root, "env/pyvenv.cfg", "env/bin/python", "env/lib/a.py", "a.txt")
    first = look(root)
    assert first is not None and set(first.files) == {"a.txt"}
    assert first.ignored.path("env/lib/a.py")
    (root / "env/pyvenv.cfg").unlink()
    second = look(root, first.ignored)
    assert second is not None
    assert set(second.files) == {"a.txt", "env/bin/python", "env/lib/a.py"}
    assert not second.ignored.path("env/lib/a.py")


def test_whether_the_ignore_file_has_been_read_is_told(root: Path) -> None:
    def silent(path: str, limit: int) -> bytes | None:
        raise NoAnswer(path)

    def refused(path: str, limit: int) -> bytes | None:
        raise PermissionError(path)

    def known(before: Ignored | None = None, **options: Any) -> bool:
        listing = look(root, before, **options)
        assert listing is not None
        return listing.ignored.known

    assert known(read=silent)  # there is none
    (root / ".gitignore").write_text("x\n")
    assert not known(read=silent) and known(read=refused)
    first = look(root)
    assert first is not None and first.ignored.known
    (root / ".gitignore").write_text("y\n\n")
    assert known(first.ignored, read=silent)  # it was read once
    too_long(root)
    assert known()  # not one to be read


def test_of_the_lines_of_an_ignore_file_the_last_that_matches_decides() -> None:
    rules = "*.log\n!a.log\nb.log\nc*\n!*.log\nd.log\n!/e\ne\n"
    ignored = Ignored(parse_rules(rules))

    def left_out(name: str) -> bool:
        return ignored.name(name, folder=False, top=True)

    assert [
        name for name in ("a.log", "b.log", "c.log", "d.log") if left_out(name)
    ] == ["d.log"]
    assert left_out("cat") and left_out("e") and not left_out("f")


def test_the_ignore_file_is_read_again_only_once_it_differs(root: Path) -> None:
    make(root, "a.log", "b.txt")
    (root / ".gitignore").write_text("*.log\n")
    asked: list[str] = []
    read = read_here(root, asked)
    first = scan(root, read=read)
    assert first is not None and set(first.files) == {".gitignore", "b.txt"}
    second = scan(root, first.ignored, read=read)
    assert second is not None and asked == [".gitignore"]
    assert second.files == first.files and second.ignored == first.ignored
    (root / ".gitignore").write_text("*.txt\n")  # the same size
    third = scan(root, second.ignored, read=read)
    assert third is not None and set(third.files) == {".gitignore", "a.log"}
    assert asked == [".gitignore"] * 2


def test_an_ignore_file_with_a_coarse_time_just_past_is_read_at_every_look(
    root: Path,
) -> None:
    (root / ".gitignore").write_text("x\n")
    second = int(time.time())
    asked: list[str] = []
    before = Ignored()
    for when, reads in ((second, 2), (second - 60, 1)):
        os.utime(root / ".gitignore", (when, when))
        asked.clear()
        for _ in range(2):
            listing = scan(root, before, read=read_here(root, asked))
            assert listing is not None
            before = listing.ignored
        assert len(asked) == reads


@pytest.mark.parametrize("failure", [NoAnswer, PermissionError])
def test_an_ignore_file_that_got_no_answer_is_asked_for_again(
    root: Path, failure: type[Exception]
) -> None:
    make(root, "private/p", "a")
    (root / ".gitignore").write_text("private/\n")
    first = look(root)
    assert first is not None
    (root / ".gitignore").write_text("private/\n# more\n")

    def silent(path: str, limit: int) -> bytes | None:
        raise failure(path)

    second = scan(root, first.ignored, read=silent)
    assert second is not None and "private/p" not in second.files
    assert second.ignored.seen is None


def test_an_ignore_file_that_says_the_same_in_other_words_is_read_once(
    root: Path,
) -> None:
    (root / ".gitignore").write_text("*.log\n")
    asked: list[str] = []
    read = read_here(root, asked)
    tracker = Tracker(
        lambda before: scan(root, before, read=read),
        clock=time.monotonic,
        wall=time.time,
    )
    tracker.look()
    (root / ".gitignore").write_text("# the same rules\n*.log\n")
    for _ in range(4):
        tracker.settle(tracker.look())
    assert asked == [".gitignore"] * 2


def test_a_folder_that_was_a_projects_isd_is_not_looked_into(root: Path) -> None:
    make(root, "isd-old/studio.sqlite3", "isd-old/project.json", "isd-old/lock")
    make(root, "isd-old/runs/a/record.json", "a.txt")
    make(root, "inner/.isd/studio.sqlite3", "inner/b.txt")
    first = look(root)
    assert first is not None and set(first.files) == {"a.txt", "inner/b.txt"}
    (root / "isd-old/lock").unlink()
    second = look(root, first.ignored)
    assert second is not None
    assert set(second.files) == {
        "a.txt",
        "inner/b.txt",
        "isd-old/project.json",
        "isd-old/runs/a/record.json",
    }


# The walk ----------------------------------------------------------------------------


def opened_folders(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    opened: list[str] = []
    real = os.open

    def noted(path: Any, *args: Any, **options: Any) -> int:
        opened.append(Path(path).name)
        return real(path, *args, **options)

    monkeypatch.setattr(os, "open", noted)
    return opened


@posix
def test_each_folder_is_opened_once_from_the_one_above(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a/b/c/x", "a/b/d/x", "a/e/x", "f/x")
    opened = opened_folders(monkeypatch)
    assert listed(root) == {"a/b/c/x", "a/b/d/x", "a/e/x", "f/x"}
    assert sorted(opened) == sorted([root.name, "a", "b", "c", "d", "e", "f"])


@posix
def test_a_deep_tree_is_walked_with_few_descriptors(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    deep = "/".join(["d"] * (3 * scanning._OPEN_FOLDERS))
    make(root, f"{deep}/x", f"{deep}/y/x", "d/d/other/x")
    real_open, real_close = os.open, os.close
    held: set[int] = set()
    most: list[int] = []

    def noted(*args: Any, **options: Any) -> int:
        descriptor = real_open(*args, **options)
        held.add(descriptor)
        most.append(len(held))
        return descriptor

    def closed(descriptor: int) -> None:
        held.discard(descriptor)
        real_close(descriptor)

    monkeypatch.setattr(os, "open", noted)
    monkeypatch.setattr(os, "close", closed)
    assert listed(root) == {f"{deep}/x", f"{deep}/y/x", "d/d/other/x"}
    assert max(most) <= scanning._OPEN_FOLDERS + 1
    assert not held
    assert back_again(root, [f"{deep}/x", "d/d/other/x", f"{deep}/z"]) == {
        f"{deep}/x",
        "d/d/other/x",
    }
    assert not held


@posix
def test_a_folder_that_was_not_reached_is_not_taken_for_the_one_before(
    root: Path,
) -> None:
    make(root, "a/x/one", "a/z/two", "b/z/three")
    with closing(scanning._Walk(root)) as walk:
        walk.listing("a/x")
        with pytest.raises(FileNotFoundError):
            walk.listing("b/gone")  # it went away as the walk got to it
        entries, _status = walk.listing("a/z")
        assert [entry.name for entry in entries] == ["two"]


@posix
def test_no_regular_file_is_opened_by_a_look(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(root, "a", "b/c", ".isd/studio.sqlite3")
    os.link(root / ".isd/studio.sqlite3", root / "twin")
    real = os.open

    def only_folders(path: Any, flags: int, *args: Any, **options: Any) -> int:
        assert flags & os.O_DIRECTORY, path
        return real(path, flags, *args, **options)

    with monkeypatch.context() as patched:
        patched.setattr(os, "open", only_folders)
        patched.setattr(builtins, "open", lambda *a, **k: pytest.fail("a file"))
        assert listed(root, read=lambda path, limit: None) == {"a", "b/c"}
        assert back_again(root, ["a", "b/c"]) == {"a", "b/c"}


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


def test_what_stopped_being_left_out_is_told_apart_from_what_was_there_at_first() -> (
    None
):
    folder = Pretend()
    folder.write("a.txt", "data/seen.csv")
    folder.look()
    folder.ignored = Ignored(parse_rules("data/"), frozenset({"env"}))
    del folder.files["data/seen.csv"]
    folder.look()
    folder.ignored = Ignored()
    folder.write("data/seen.csv", "data/unseen.csv", "env/lib.py")
    assert folder.look() == {}
    had = folder.tracker.had
    assert not had("env/lib.py")
    # what the rules named was a file of the folder, seen or not
    assert had("data/unseen.csv") and had("data/seen.csv") and had("a.txt")
    folder.write("env/lib.py", size=2)  # it is seen to change
    assert folder.look() == {"env/lib.py": True}
    assert had("env/lib.py")
    folder.ignored = Ignored((), frozenset({"env"}))  # one again
    del folder.files["env/lib.py"]
    folder.look()
    folder.ignored = Ignored()
    folder.write("env/lib.py", size=2)
    folder.look()
    assert had("env/lib.py")  # it was listed in between
    del folder.files["env/lib.py"]
    folder.look()
    assert folder.look() == {"env/lib.py": False}
    assert not had("env/lib.py")


def test_a_file_of_a_folder_that_could_not_be_listed_at_first_counts_as_had() -> None:
    folder = Pretend()
    folder.unreadable = {"locked"}
    folder.look()
    folder.unreadable = set()
    folder.write("locked/a")
    assert folder.look() == {}  # it was there all along
    assert folder.tracker.had("locked/a")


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
    assert folder.tracker.observed == {}  # which is not a change seen anew
    assert folder.look(COARSE_REST_SECONDS) == {"log": True}
    assert folder.look() == {}


def test_it_says_what_it_saw_first_and_between_which_listings() -> None:
    folder = Pretend()
    folder.look()
    before = folder.wall()
    folder.write("a", age=0)
    folder.look()
    seen = (before, folder.wall())
    assert set(folder.tracker.observed) == {"a"}
    assert folder.tracker.seen_between("a") == seen
    assert (folder.tracker.listed, folder.tracker.blind) == (True, False)
    folder.look(0.1)  # still held, and as it was
    assert folder.tracker.observed == {}
    assert folder.tracker.seen_between("a") == seen
    before = folder.wall()
    folder.write("a", size=2, age=0)
    folder.look(0.1)
    assert set(folder.tracker.observed) == {"a"}
    assert folder.tracker.seen_between("a") == (before, folder.wall())
    assert folder.tracker.began == folder.wall()


def test_it_says_where_it_could_not_look_everywhere() -> None:
    folder = Pretend()
    folder.mounts = {"disk"}
    folder.look()
    folder.unreadable = {"sub"}
    folder.look()
    assert folder.tracker.blind
    folder.unreadable = set()
    folder.look()
    assert not folder.tracker.blind
    folder.mounts = set()  # the disk went away
    folder.look()
    assert folder.tracker.blind
    began = folder.tracker.began
    folder.there = False
    folder.look()
    assert (folder.tracker.listed, folder.tracker.began) == (False, began)


@pytest.mark.parametrize("coarse", [True, False])
def test_a_time_well_ahead_of_the_clock_holds_nothing_back(coarse: bool) -> None:
    folder = Pretend()
    folder.look()
    folder.write("a", age=-7200, coarse=coarse)
    assert folder.look() == {"a": True}
    for _ in range(20):
        assert folder.look() == {}
    assert folder.tracker.held == set()


def test_a_file_ahead_of_the_clock_that_is_still_written_is_not_due_for_ever() -> None:
    folder = Pretend()
    folder.look()
    for size in range(1, 12):  # written all the time
        folder.write("log", size=size, age=-7200, coarse=True)
        folder.look(2)
    assert folder.look(2) == {"log": True}  # written no more, it rests
    assert [folder.look() for _ in range(5)] == [{}] * 5
    assert folder.tracker.held == set()


def test_a_file_with_an_old_time_that_comes_due_while_written_is_due_once() -> None:
    folder = Pretend()
    folder.look()
    folder.write("log", age=3600, coarse=True)
    assert folder.look() == {"log": True}  # a new file with an old time
    for size in range(2, 20):
        folder.write("log", size=size, age=3600, coarse=True)
        if folder.look():
            break
    assert 5 < size < 19, "due after ten seconds, still being written"
    assert [folder.look() for _ in range(5)] == [{}] * 5
    assert folder.tracker.held == set()


def test_a_look_at_a_quick_folder_is_every_two_seconds_and_a_slow_one_rarer() -> None:
    assert pause_after(0.0) == 2.0
    assert pause_after(0.1) == 2.0
    assert pause_after(0.5) == 10.0
    assert pause_after(2.9) == 58.0
    assert pause_after(30.0) == 60.0
