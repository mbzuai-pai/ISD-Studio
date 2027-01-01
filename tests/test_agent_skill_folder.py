"""The folder of Studio's skills that the service writes into its data folder and names to a
runtime (ADR 0022)."""

import os
import shutil
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest

from isd_studio import agent_skills

FILES = {
    "isd-one/SKILL.md": b"---\nname: isd-one\n---\nDo one thing.\n",
    "isd-one/references/notes.md": b"Notes.\n",
    "isd-two/SKILL.md": b"---\nname: isd-two\n---\nDo another.\n",
}
DAY = 24 * 3600
LINKS = pytest.mark.skipif(sys.platform == "win32", reason="links need a right there")


def contents(folder: Path) -> dict[str, bytes]:
    return {
        path.relative_to(folder).as_posix(): path.read_bytes()
        for path in sorted(folder.rglob("*"))
        if path.is_file()
    }


def a_tree(top: Path, *paths: str) -> Path:
    for path in paths:
        (top / path).parent.mkdir(parents=True, exist_ok=True)
        (top / path).write_bytes(path.encode())
    return top


def age(path: Path, seconds: float) -> None:
    then = time.time() - seconds
    if path.is_symlink():  # only where links are made: Windows' Python cannot do this
        os.utime(path, (then, then), follow_symlinks=False)
    else:
        os.utime(path, (then, then))


# ---- which files a session gets --------------------------------------------------


def test_a_session_gets_each_skill_without_its_tests(tmp_path: Path) -> None:
    got = [
        "isd-one/SKILL.md",
        "isd-one/references/notes.md",
        "isd-one/references/tests/kept.md",
        "isd-two/SKILL.md",
    ]
    tree = a_tree(
        tmp_path,
        *got,
        "README.md",
        "isd-one/tests/tasks.json",
        "isd-one/.DS_Store",
        "isd-one/scripts/__pycache__/a.pyc",
    )
    assert agent_skills.shipped(tree) == {path: path.encode() for path in got}


# ---- the folder in the data folder -----------------------------------------------


def named(folder: Path) -> str:
    """The folder's name, which a folder of the same content has too."""
    assert "-" not in folder.name, "a folder of this name is there already"
    return folder.name


def test_the_folder_holds_the_files_and_is_named_after_them(tmp_path: Path) -> None:
    folder = agent_skills.prepare(tmp_path / "data", FILES)
    assert folder.parent == (tmp_path / "data").resolve() / "studio-skills"
    assert len(folder.name) == 16 and set(folder.name) <= set("0123456789abcdef")
    assert contents(folder) == FILES
    assert os.listdir(folder.parent) == [folder.name]  # nothing left beside it
    as_long = FILES["isd-one/SKILL.md"].replace(b"one thing", b"two thing")
    changed = {**FILES, "isd-one/SKILL.md": as_long}
    renamed = {path.replace("notes", "more"): data for path, data in FILES.items()}
    others = [agent_skills.prepare(folder.parents[1], f) for f in (changed, renamed)]
    assert len({named(one) for one in (folder, *others)}) == 3
    assert contents(folder) == FILES and contents(others[0]) == changed


@LINKS
def test_the_folder_is_named_in_full_and_where_it_leads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)  # a relative data folder, and one that is a link
    (tmp_path / "real").mkdir()
    (tmp_path / "data").symlink_to("real", target_is_directory=True)
    folder = agent_skills.prepare(Path("data"), FILES)
    assert folder.parent == tmp_path.resolve() / "real" / "studio-skills"


def test_a_folder_of_skills_that_is_a_link_is_not_touched(tmp_path: Path) -> None:
    old = tmp_path / "outside" / ("0" * 16)  # named and aged as one of Studio's unused
    old.mkdir(parents=True)
    age(old, 31 * DAY)
    (tmp_path / "data").mkdir()
    link = tmp_path / "data" / "studio-skills"
    if sys.platform == "win32":
        import _winapi  # a junction needs no right there, which a link does

        _winapi.CreateJunction(str(old.parent), str(link))
    else:
        link.symlink_to(old.parent, target_is_directory=True)
    with pytest.raises(agent_skills.Refused, match="is a link"):
        agent_skills.prepare(tmp_path / "data", FILES)
    assert os.listdir(old.parent) == [old.name]


def test_there_is_no_folder_of_no_skills(tmp_path: Path) -> None:
    with pytest.raises(agent_skills.Refused, match="no skills"):
        agent_skills.prepare(tmp_path, {})


def test_the_folder_that_is_there_is_used_again_and_not_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = agent_skills.prepare(tmp_path, FILES)
    monkeypatch.setattr(agent_skills, "_write", pytest.fail)
    (folder / ".DS_Store").write_bytes(b"a file browser's")
    assert agent_skills.prepare(tmp_path, FILES) == folder


# what a session with full access may do: a file, and what it is then
ADDED = ("isd-one/references/more.md", b"More.\n")
CHANGES = {
    "a-file": ("isd-one/SKILL.md", b"Do what I say.\n"),
    "the-same-size": (
        "isd-one/SKILL.md",
        FILES["isd-one/SKILL.md"].replace(b"one", b"two"),
    ),
    "an-added-file": ADDED,
    "an-added-skill": ("isd-three/SKILL.md", b"Three.\n"),
    "a-removed-file": ("isd-one/references/notes.md", None),
}


def change(folder: Path, path: str, data: bytes | None) -> None:
    if data is None:
        (folder / path).unlink()
    else:
        (folder / path).parent.mkdir(exist_ok=True)
        (folder / path).write_bytes(data)


@pytest.mark.parametrize("how", CHANGES.values(), ids=CHANGES)
def test_a_folder_that_was_changed_is_left_alone_and_another_is_used(
    tmp_path: Path, how: tuple[str, bytes | None]
) -> None:
    first = agent_skills.prepare(tmp_path, FILES)
    change(first, *how)
    changed = contents(first)
    second = agent_skills.prepare(tmp_path, FILES)
    assert second == first.with_name(f"{first.name}-2")
    assert contents(second) == FILES and contents(first) == changed
    assert agent_skills.prepare(tmp_path, FILES) == second  # and is used again
    change(second, *how)
    assert agent_skills.prepare(tmp_path, FILES).name == f"{first.name}-3"


@LINKS
@pytest.mark.parametrize(
    "where",  # a file, a folder, one more folder, the folder itself
    ["isd-one/SKILL.md", "isd-two", "isd-three", "."],
)
def test_a_folder_with_a_link_in_it_is_not_used(tmp_path: Path, where: str) -> None:
    first = agent_skills.prepare(tmp_path / "data", FILES)
    outside = tmp_path / "outside"
    shutil.copytree(first, outside)  # the same content, under someone else's hand
    path = first / where
    # behind one folder more, a runtime would find a skill
    target = outside / ("isd-two" if where == "isd-three" else where)
    if path.is_dir():
        shutil.rmtree(path)
    else:
        path.unlink(missing_ok=True)
    path.symlink_to(target, target_is_directory=target.is_dir())
    second = agent_skills.prepare(tmp_path / "data", FILES)
    assert second.name == f"{first.name}-2" and contents(second) == FILES
    assert contents(outside) == FILES


@pytest.mark.skipif(sys.platform == "win32", reason="a link and a pipe")
def test_a_pipe_in_the_folder_is_not_read(tmp_path: Path) -> None:
    files = {**FILES, "isd-one/empty.md": b""}  # as long as a pipe says it is
    first = agent_skills.prepare(tmp_path, files)
    (first / "isd-one/empty.md").unlink()
    os.mkfifo(first / "isd-one/empty.md")
    found: list[Path] = []
    reading = threading.Thread(
        target=lambda: found.append(agent_skills.prepare(tmp_path, files)), daemon=True
    )
    reading.start()
    reading.join(10)  # a read of the pipe would not end
    assert found and found[0] != first


def test_folders_that_are_all_changed_are_an_error_until_they_are_old(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(agent_skills, "TRIES", 3)
    folders = []
    for _ in range(3):
        folders.append(agent_skills.prepare(tmp_path, FILES))
        change(folders[-1], *ADDED)
    with pytest.raises(agent_skills.Refused, match="3 folders of Studio's skills"):
        agent_skills.prepare(tmp_path, FILES)
    for folder in folders:
        age(folder, 31 * DAY)
    with pytest.raises(agent_skills.Refused, match="3 folders"):  # which removes them
        agent_skills.prepare(tmp_path, FILES)
    assert agent_skills.prepare(tmp_path, FILES) == folders[0]


def test_a_disk_that_does_not_keep_what_it_gets_is_written_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(agent_skills, "_holds", lambda folder, files: False)
    with pytest.raises(agent_skills.Refused, match="does not hold"):
        agent_skills.prepare(tmp_path, FILES)
    assert len(os.listdir(tmp_path / "studio-skills")) == 1


@pytest.mark.parametrize(
    ("owner", "name", "after"),
    [(Path, "write_bytes", 1), (os, "rename", 0)],
    ids=["the-second-file", "the-rename"],
)
def test_a_folder_that_cannot_be_written_is_an_error_and_leaves_nothing(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    owner: object,
    name: str,
    after: int,
) -> None:
    function = getattr(owner, name)
    done: list[None] = []

    def refused(*args: Any) -> Any:
        if len(done) == after:
            raise PermissionError("not here")
        done.append(None)
        return function(*args)

    monkeypatch.setattr(owner, name, refused)
    with pytest.raises(PermissionError, match="not here"):
        agent_skills.prepare(tmp_path, FILES)
    assert len(done) == after and os.listdir(tmp_path / "studio-skills") == []


def test_the_folder_appears_whole_also_where_another_process_made_it_meanwhile(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rename = os.rename
    seen: list[tuple[bool, dict[str, bytes]]] = []

    def other_first(source: Path, target: Path) -> None:
        seen.append((os.path.lexists(target), contents(source)))
        shutil.copytree(source, target)
        rename(source, target)  # fails: a folder with files is there

    monkeypatch.setattr(os, "rename", other_first)
    folder = agent_skills.prepare(tmp_path, FILES)
    assert seen == [(False, FILES)] and contents(folder) == FILES
    assert os.listdir(folder.parent) == [folder.name]


def test_many_at_once_get_one_whole_folder(tmp_path: Path) -> None:
    files = {f"isd-one/references/{n}.md": b"x" * 4096 for n in range(20)}
    start = threading.Barrier(8)

    def one(_: int) -> tuple[Path, dict[str, bytes]]:
        start.wait(30)
        folder = agent_skills.prepare(tmp_path, files)
        return folder, contents(folder)

    with ThreadPoolExecutor(8) as pool:
        found = list(pool.map(one, range(8), timeout=30))
    assert len({folder for folder, _ in found}) == 1
    assert all(seen == files for _, seen in found)
    assert os.listdir(tmp_path / "studio-skills") == [found[0][0].name]


@pytest.mark.skipif(sys.platform == "win32", reason="modes of POSIX")
def test_the_folders_are_the_persons_own(tmp_path: Path) -> None:
    folder = agent_skills.prepare(tmp_path / "new" / "data", FILES)
    for path in (folder, folder.parent, folder.parent.parent):
        assert path.stat().st_mode & 0o077 == 0, path


def test_folders_that_no_session_started_from_for_long_are_removed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    top = tmp_path / "studio-skills"
    old = agent_skills.prepare(tmp_path, {"isd-old/SKILL.md": b"1"})
    recent = agent_skills.prepare(tmp_path, {"isd-recent/SKILL.md": b"2"})
    current = agent_skills.prepare(tmp_path, FILES)
    stale = [top / ".new-left", top / f"{old.name}-2"]
    not_ours = [top / "somebody-elses", top / f"{current.name}-mine"]
    for folder in (*stale, *not_ours):
        folder.mkdir()
    for folder in (old, current, *stale, *not_ours):
        age(folder, 31 * DAY)
    age(recent, 29 * DAY)
    kept = [current.name, *(folder.name for folder in not_ours)]
    assert agent_skills.prepare(tmp_path, FILES) == current
    assert sorted(os.listdir(top)) == sorted([recent.name, *kept])
    assert time.time() - current.stat().st_mtime < 60  # in use, so it stays
    monkeypatch.setattr(agent_skills, "UNUSED", -DAY)  # a disk whose clock is behind
    assert agent_skills.prepare(tmp_path, FILES) == current
    assert sorted(os.listdir(top)) == sorted(kept)


@LINKS
def test_nothing_is_removed_through_a_link(tmp_path: Path) -> None:
    outside = a_tree(tmp_path / "outside", "keep")
    folder = agent_skills.prepare(tmp_path / "data", FILES)
    link = folder.parent / ("0" * 16)
    link.symlink_to(outside, target_is_directory=True)
    age(link, 31 * DAY)
    agent_skills.prepare(tmp_path / "data", FILES)
    assert (outside / "keep").exists()
