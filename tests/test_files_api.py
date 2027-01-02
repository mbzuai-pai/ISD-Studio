"""``GET /workspace/projects/{project}/files``: one folder of a project, or the files that a
search of it finds. Every file here is invented."""

import asyncio
import builtins
import errno
import io
import itertools
import os
import random
import shutil
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import test_structures_api
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_structures_api import LOCAL, PERSON, Lab

from isd_studio import files_api
from isd_studio.changes_api import Reader
from isd_studio.files_api import files_router
from isd_studio.workspace import (
    answering,
    arrayfiles,
    browse,
    figurefiles,
    modelfiles,
    scanning,
    sequencefiles,
    structurefiles,
    tablefiles,
    viewers,
)
from isd_studio.workspace import watcher as watcher_module
from isd_studio.workspace.content import Content
from isd_studio.workspace.reader import Stopped
from isd_studio.workspace.store import STORE_FILE
from isd_workspace_protocol.files import FileList, FileMatches
from isd_workspace_protocol.refs import parse_ref

lab = test_structures_api.lab  # the fixture: a project with records

posix = pytest.mark.skipif(os.name == "nt", reason="needs POSIX names and links")


def client_of(lab: Lab) -> TestClient:
    """One service: what it remembers of a folder lasts as long as this."""
    app = FastAPI()
    app.include_router(files_router(lab.projects, lambda: Reader(PERSON)))
    return TestClient(app)


def ask(lab: Lab, client: TestClient | None = None, **query: Any) -> Any:
    path = f"/workspace/projects/{lab.number}/files"
    reply = (client or client_of(lab)).get(path, params=query)
    assert str(lab.tmp.parent) not in reply.text, "a path of this computer"
    return reply


def listed(lab: Lab, client: TestClient | None = None, **query: Any) -> FileList:
    reply = ask(lab, client, **query)
    assert reply.status_code == 200, reply.text
    return FileList.model_validate(reply.json())


def found(lab: Lab, words: str, **query: Any) -> FileMatches:
    reply = ask(lab, find=words, **query)
    assert reply.status_code == 200, reply.text
    return FileMatches.model_validate(reply.json())


def names(answer: FileList | FileMatches) -> list[str]:
    return [item.name for item in answer.items]


def work(lab: Lab, *files: str, folders: tuple[str, ...] = ()) -> Path:
    """A folder ``w`` of the project that holds just what is named."""
    top: Path = lab.project.folder / "w"
    top.mkdir(exist_ok=True)
    for name in folders:
        (top / name).mkdir(parents=True, exist_ok=True)
    for name in files:
        file = top / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(name)
    return top


def pages(lab: Lab, limit: int, client: TestClient, **query: Any) -> Iterator[FileList]:
    after: dict[str, str] = {}
    while True:
        page = listed(lab, client, limit=limit, **query, **after)
        yield page
        if page.next is None:
            return
        after = {"after": page.next}


def walked(lab: Lab, client: TestClient, folder: str = "") -> Iterator[str]:
    """The paths of all files that the list shows, folder by folder."""
    for page in pages(lab, 3, client, folder=folder):
        for item in page.items:
            path = f"{folder}/{item.name}" if folder else item.name
            if item.kind == "file":
                yield path
            elif item.kind == "folder":
                yield from walked(lab, client, path)


# The list ---------------------------------------------------------------------------


def test_folders_come_first_and_names_as_a_person_sorts_them(lab: Lab) -> None:
    files = [
        "b",
        "eb",
        "A",
        "a",
        "fig10",
        "fig2",
        "fig02",
        "Fig3",
        "_x",
        "z",
        "10",
        "9",
        "e\u0301a",  # é in two characters, as macOS writes it
    ]
    work(lab, *files, folders=("zeta", "Alpha", "x10", "x9"))
    if len(os.listdir(lab.project.folder / "w")) != len(files) + 4:
        files.remove("a")  # a disk that does not tell "a" from "A"
    wanted = ["9", "10", "_x", "A", "a", "b", "e\u0301a", "eb"]
    wanted += ["fig02", "fig2", "Fig3", "fig10", "z"]
    wanted = [name for name in wanted if name in files]

    assert names(listed(lab, folder="w")) == ["Alpha", "x9", "x10", "zeta", *wanted]


def test_both_spellings_of_an_accented_letter_sort_alike() -> None:
    composed, decomposed = "\u00e9clair", "e\u0301clair"
    assert browse.sort_key(composed).split("\0")[0] == "eclair"
    assert browse.sort_key(decomposed).split("\0")[0] == "eclair"
    assert sorted(["ez", decomposed, "ea"], key=browse.sort_key)[1] == decomposed
    assert sorted(["a10", "a9", "a09"], key=browse.sort_key) == ["a09", "a9", "a10"]


def test_an_item_says_what_it_is(lab: Lab) -> None:
    top = work(lab, "r#1 %.csv", ".hidden.PY", "n.bin", folders=("sub",))
    os.utime(top / "n.bin", ns=(0, 1_600_000_000_123_456_789))

    answer = listed(lab, folder="w")

    sub, hidden, binary, table = answer.items
    assert (sub.kind, sub.size, sub.changed_at, sub.viewer) == (
        "folder",
        None,
        None,
        None,
    )
    assert (hidden.hidden, hidden.viewer) == (True, "text")
    assert (binary.hidden, binary.viewer, binary.size) == (False, None, 5)
    assert binary.changed_at == "2020-09-13T12:26:40.123+00:00"
    assert table.viewer == "table" and table.kind == "file"
    assert table.ref is not None
    assert table.ref.uri == f"isd://{lab.uuid}/file/w%2Fr%231%20%25.csv"
    assert table.ref.label == "r#1 %.csv"
    assert parse_ref(table.ref.uri).path[0].id == "w/r#1 %.csv"
    assert (answer.folder, answer.total, answer.left_out, answer.next) == (
        "w",
        4,
        0,
        None,
    )
    with lab.project.store.read() as db:
        assert answer.rev == db.execute("SELECT MAX(rev) FROM revisions").fetchone()[0]


def test_a_name_keeps_the_spelling_of_the_disk(lab: Lab) -> None:
    decomposed = "cafe\u0301.txt"
    work(lab, decomposed)
    (item,) = listed(lab, folder="w").items
    on_disk = os.listdir(lab.project.folder / "w")[0]
    assert item.name == on_disk
    assert item.ref is not None
    assert parse_ref(item.ref.uri).path[0].id == f"w/{on_disk}"


@posix
def test_a_link_is_named_and_not_followed(lab: Lab, tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.csv").write_text("x")
    top = work(lab, "real/one.txt")
    os.symlink(outside, top / "to-folder")
    os.symlink(outside / "secret.csv", top / "to-file.csv")
    os.symlink(top / "real", top / "to-inside")
    os.symlink(top / "nothing", top / "dangling")
    os.mkfifo(top / "pipe")

    items = {item.name: item for item in listed(lab, folder="w").items}

    for name in ("to-folder", "to-file.csv", "to-inside", "dangling"):
        item = items[name]
        assert (item.kind, item.size, item.viewer) == ("link", None, None), name
    assert items["pipe"].kind == "other"
    for name in ("to-folder", "to-inside", "to-inside/x"):
        reply = ask(lab, folder=f"w/{name}")
        assert reply.status_code == 404, name
    assert found(lab, "secret").items == []
    assert names(found(lab, "one")) == ["one.txt"]  # once: not also through the link


def test_a_name_that_no_reference_can_hold_has_none() -> None:
    for name in ("a\udcff.csv", "a\\b.csv", "c:d"):
        entry = browse.Entry(name, "file", 1, 0)
        item = files_api._item("6f1e0000-0000-4000-8000-000000000000", "", entry, {})
        assert item.ref is None, name
    assert item.name == "c:d"
    entry = browse.Entry("a\udcff.csv", "file", 1, 0)
    item = files_api._item("6f1e0000-0000-4000-8000-000000000000", "d", entry, {})
    assert item.name.encode()  # it is text, which an answer can hold
    assert item.name.startswith("a\ufffd") and item.viewer == "table"
    # a page that ends at it goes on from it
    assert browse._read_cursor(browse._cursor(False, entry.name)) == (False, entry.name)
    item = files_api._item(
        "6f1e0000-0000-4000-8000-000000000000",
        "d",
        browse.Entry("c:d", "file", 1, 0),
        {},
    )
    assert item.ref is not None  # a drive is one only at the start of a path


@pytest.mark.skipif(
    sys.platform in ("darwin", "win32"), reason="names are text on these systems"
)
def test_a_name_of_any_bytes_is_listed_and_paged_over(lab: Lab) -> None:
    top = work(lab, "b")
    with open(os.fsencode(top) + b"/a\xff", "wb"):
        pass
    first, second = pages(lab, 1, client_of(lab), folder="w")
    assert [len(first.items), len(second.items)] == [1, 1]
    assert {first.items[0].name, second.items[0].name} == {"a\ufffd", "b"}


def test_a_time_that_no_date_holds_is_left_out() -> None:
    assert files_api._time(10**30) is None
    assert files_api._time(0) == "1970-01-01T00:00:00.000+00:00"
    assert files_api._time(-1_000_000_000) == "1969-12-31T23:59:59.000+00:00"


def test_the_artifact_at_a_path_is_named_and_the_newest_of_two(lab: Lab) -> None:
    _, file = lab.add("t.csv", b"a\n")
    _, (again,) = lab.content.save_experiment(
        lab.number, 1, "again", [("Second look", "report", file)], actor=LOCAL
    )
    work(lab, "other.csv")

    (item,) = listed(lab, folder="files1").items

    assert item.artifact is not None
    assert item.artifact.label == "Second look"
    assert parse_ref(item.artifact.uri).path[0].id == str(again)
    assert parse_ref(item.artifact.uri).version is not None  # pinned
    assert listed(lab, folder="w").items[0].artifact is None
    assert found(lab, "t.csv").items[0].artifact == item.artifact


def test_every_suffix_of_a_reader_has_its_viewer() -> None:
    for viewer, suffixes in (
        ("table", tablefiles.SUFFIXES),
        ("figure", figurefiles.SUFFIXES),
        ("arrays", arrayfiles.SUFFIXES),
        ("structure", structurefiles.SUFFIXES),
        ("structure", modelfiles.SUFFIXES),
        ("sequences", sequencefiles.SUFFIXES),
    ):
        for suffix in suffixes:
            assert viewers.viewer_of(f"x{suffix}") == viewer, suffix
            assert viewers.viewer_of(f"x{suffix.upper()}") == viewer, suffix
    assert viewers.viewer_of("notes.md") == "document"
    assert viewers.viewer_of("run.log") == "text"
    for name in ("x", ".csv", "x.pdf", "x.parquet", "x.pt", "csv"):
        assert viewers.viewer_of(name) is None, name


# What is left out -------------------------------------------------------------------


def a_tree(lab: Lab) -> Path:
    """Of each rule, something that it leaves out and something like it that it keeps."""
    folder: Path = lab.project.folder
    files = [
        "kept.txt",
        "x.tmp",
        ".#lock",
        "#x#",
        "x~",
        ".DS_Store",
        "studio.sqlite3-wal",
        "sub/.git",
        ".git/config",
        "node_modules/m.js",
        "__pycache__/c.pyc",
        "a/Node_Modules/m.js",
        "a/kept.txt",
        "a/top-only.txt",
        "top-only.txt",
        "build/out",
        "a/build/out",
        "file-called/build",
        "x.secret",
        "keep.secret",
        "env/pyvenv.cfg",
        "env/bin/python",
        "half/pyvenv.cfg",
        "a/venv/pyvenv.cfg",
        "a/venv/Scripts/python.exe",
        "moved/studio.sqlite3",
        "moved/project.json",
        "moved/lock",
        "partly/project.json",
    ]
    for name in files:
        file = folder / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(name)
    (folder / ".gitignore").write_text(
        "*.secret\n!keep.secret\nbuild/\n/top-only.txt\n"
    )
    return folder


def test_a_reference_is_the_one_that_the_watchers_revisions_name(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(watcher_module, "REST_SECONDS", 0.01)
    watcher = watcher_module.Watcher(
        lab.project.store, lab.project.uuid, keep_out=(lab.projects.data_dir,)
    )
    written = ["plain.txt", "sp ace & 50%.csv", "#'=[x].txt", "\u00e9.txt"]
    written += ["sub/e\u0301 decomposed.fa", "sub/\u03b1\u4e00\U0001f9ec.md"]
    try:
        watcher.look()  # the baseline
        for path in written:
            (lab.project.folder / path).parent.mkdir(exist_ok=True)
            (lab.project.folder / path).write_text(path, encoding="utf-8")
        watcher.look()
        said = {
            ref["uri"].split("?")[0]
            for revision in lab.project.store.revisions(0)
            if revision.op == "files.changed"
            for ref in revision.refs
        }
    finally:
        watcher.stop()
    shown = {
        item.ref.uri
        for folder in ("", "sub")
        for item in listed(lab, folder=folder).items
        if item.kind == "file" and item.ref is not None
    }
    assert len(shown) == len(written)
    assert shown == said


def test_what_the_watcher_does_not_look_at_is_left_out(lab: Lab) -> None:
    folder = a_tree(lab)
    shown = set(walked(lab, client_of(lab)))

    assert {
        "kept.txt",
        ".gitignore",
        "a/kept.txt",
        "a/top-only.txt",
        "keep.secret",
        "file-called/build",
        "half/pyvenv.cfg",
        "partly/project.json",
    } <= shown
    assert not shown & {"x.secret", "top-only.txt", "build/out", "a/build/out"}
    looked = scanning.scan(
        folder,
        read=lambda name, limit: (folder / name).read_bytes(),
        keep_out=(lab.projects.data_dir,),
    )
    assert looked is not None
    assert shown == set(looked.files), "the list and the changes differ"
    top = listed(lab, limit=1000)
    hidden = [".isd", ".git", "node_modules", "__pycache__", "build", "env", "moved"]
    hidden += ["x.tmp", ".#lock", "#x#", "x~", ".DS_Store", "studio.sqlite3-wal"]
    hidden += ["x.secret", "top-only.txt"]
    assert not set(names(top)) & set(hidden)
    assert top.left_out == len(hidden)
    assert top.total + top.left_out == len(os.listdir(folder))


@pytest.mark.parametrize(
    "asked",
    [".isd", ".ISD", ".git", "node_modules", "a/Node_Modules", "build", "a/build"]
    + ["env", "env/bin", "a/venv", "moved"],
)
def test_a_folder_that_is_left_out_is_not_listed(lab: Lab, asked: str) -> None:
    a_tree(lab)
    reply = ask(lab, folder=asked)
    assert reply.status_code == 404
    assert reply.json() == {"detail": files_api._NOT_THERE}


def test_the_rules_of_the_ignore_file_are_those_of_now(lab: Lab) -> None:
    top = work(lab, "a.x", "b.y")
    ignore = lab.project.folder / ".gitignore"
    client = client_of(lab)
    assert names(listed(lab, client, folder="w")) == ["a.x", "b.y"]
    ignore.write_text("*.x\n")
    assert names(listed(lab, client, folder="w")) == ["b.y"]
    ignore.write_text("*.y\n*.other\n")
    assert names(listed(lab, client, folder="w")) == ["a.x"]
    ignore.unlink()
    assert names(listed(lab, client, folder="w")) == ["a.x", "b.y"]
    assert top.is_dir()


@posix
def test_a_database_by_another_name_and_the_data_folder_are_left_out(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    top = work(lab, "kept", folders=("data-of-studio",))
    os.link(lab.project.folder / ".isd" / STORE_FILE, top / "twin")
    os.link(top / "kept", top / "kept-too")
    (top / "data-of-studio" / "x").write_text("x")
    monkeypatch.setattr(lab.projects, "data_dir", top / "data-of-studio")

    answer = listed(lab, folder="w")

    assert names(answer) == ["kept", "kept-too"]
    assert answer.left_out == 2
    assert ask(lab, folder="w/data-of-studio").status_code == 404
    assert names(found(lab, "w/")) == ["kept", "kept-too"]


# Refusals ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "asked",
    ["..", "../x", "w/..", "w/../w", "./w", "w/.", "/w", "w/", "w//x", "w\\x", "C:"]
    + ["c:/x", "w\0", "a" * 2001],
)
def test_what_is_no_path_of_the_project_is_refused(lab: Lab, asked: str) -> None:
    work(lab, "x")
    reply = ask(lab, folder=asked)
    assert reply.status_code == 422
    assert reply.json() == {"detail": files_api._NOT_A_FOLDER}


def test_a_folder_is_asked_for_by_its_own_spelling(lab: Lab) -> None:
    work(lab, "x", folders=("Data", "cafe\u0301"))
    assert listed(lab, folder="w/Data").items == []
    assert listed(lab, folder="w/cafe\u0301").items == []
    for asked in ("w/data", "w/DATA", "W", "w/caf\u00e9", "w/nothing", "w/x", "w/x/y"):
        reply = ask(lab, folder=asked)
        assert reply.status_code == 404, asked
        assert reply.json() == {"detail": files_api._NOT_THERE}


@pytest.mark.parametrize("limit", ["0", "1001", "-1", "1.5", "ten", "", "1" * 30, "١"])
def test_a_limit_is_1_to_1000(lab: Lab, limit: str) -> None:
    reply = ask(lab, limit=limit)
    assert reply.status_code == 422
    assert reply.json() == {"detail": files_api._BAD_LIMIT}


def test_a_page_has_200_entries_unless_more_are_asked_for(lab: Lab) -> None:
    work(lab, *(f"f{n}" for n in range(201)))
    first = listed(lab, folder="w")
    assert (len(first.items), first.total) == (200, 201)
    assert first.next is not None
    assert len(listed(lab, folder="w", limit=1000).items) == 201


@pytest.mark.parametrize("after", ["", "!", "a", "AA", "Ag", "x" * 2001])
def test_a_place_that_no_page_gave_is_refused(lab: Lab, after: str) -> None:
    reply = ask(lab, after=after)
    assert reply.status_code == 422, after
    assert reply.json() == {"detail": files_api._BAD_AFTER}


def test_a_project_that_studio_does_not_have_is_not_found(lab: Lab) -> None:
    reply = client_of(lab).get("/workspace/projects/999/files")
    assert reply.status_code == 404
    assert isinstance(reply.json()["detail"], str)


@posix
def test_a_folder_that_may_not_be_read_is_said_so(lab: Lab) -> None:
    top = work(lab, "locked/x", "open/y")
    (top / "locked").chmod(0)
    try:
        if os.access(top / "locked", os.R_OK):
            pytest.skip("this account reads everything")
        reply = ask(lab, folder="w/locked")
        assert reply.status_code == 503
        assert reply.json() == {"detail": files_api._UNREADABLE}
        assert names(listed(lab, folder="w")) == ["locked", "open"]
        answer = found(lab, "w/")
        assert (names(answer), answer.whole) == (["y"], False)
    finally:
        (top / "locked").chmod(0o700)


@posix
def test_a_search_says_so_where_a_folder_could_not_be_looked_into(lab: Lab) -> None:
    top = work(lab, "shut/in/deep.txt")
    (top / "shut").chmod(0o444)  # its names can be read, and nothing of what they are
    try:
        if os.access(top / "shut", os.X_OK):
            pytest.skip("this account reads everything")
        answer = found(lab, "deep")
        assert (names(answer), answer.whole) == ([], False)
    finally:
        (top / "shut").chmod(0o700)


# Nothing outside the folder ----------------------------------------------------------


def _swapping(
    monkeypatch: pytest.MonkeyPatch,
    at: int,
    swap: Callable[[], None],
    calls: tuple[str, ...],
) -> list[int]:
    """``swap`` before the ``at``-th of the ``calls`` that the walk makes."""
    made = [0]

    def counted(real: Callable[..., Any], *args: Any, **options: Any) -> Any:
        if made[0] == at:
            swap()
        made[0] += 1
        return real(*args, **options)

    for name in calls:
        monkeypatch.setattr(os, name, partial(counted, getattr(os, name)))
    return made


@posix
@pytest.mark.parametrize("walks", [True, False])
@pytest.mark.parametrize("what", ["w/inner/deep", "w/inner", "w"])
def test_a_folder_swapped_for_a_link_shows_nothing_outside(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, what: str, walks: bool
) -> None:
    if walks and not scanning._WALKS:
        pytest.skip("no folder is opened from another here")
    monkeypatch.setattr(scanning, "_WALKS", walks)
    work(lab, "inner/deep/inside.txt", "inner/near.txt")
    folder = lab.project.folder
    outside = tmp_path / "outside"
    for name in (
        "w/inner/deep/OUT",
        "w/inner/OUT",
        "inner/deep/OUT",
        "deep/OUT",
        "OUT",
    ):
        (outside / name).mkdir(parents=True, exist_ok=True)
    (outside / ".isd").mkdir()
    victim, target = folder / what, outside / what
    stash = tmp_path / "stash"

    def swap() -> None:
        victim.rename(stash)
        os.symlink(target, victim)

    for at in range(500):
        client = client_of(lab)
        client.get(f"/workspace/projects/{lab.number}/files")  # the project is open
        with monkeypatch.context() as patched:
            made = _swapping(patched, at, swap, ("scandir", "lstat", "open"))
            reply = client.get(
                f"/workspace/projects/{lab.number}/files",
                params={"folder": "w/inner/deep"},
            )
        if victim.is_symlink():
            victim.unlink()
            stash.rename(victim)
        assert "OUT" not in reply.text, at
        assert reply.status_code in (200, 404, 503), reply.text
        if reply.status_code == 200:
            assert [i["name"] for i in reply.json()["items"]] == ["inside.txt"]
        if made[0] <= at:
            break
    else:
        pytest.fail("more calls than were swapped at")
    assert at > 3


@posix
@pytest.mark.parametrize("walks", [True, False])
@pytest.mark.parametrize("asked", ["list", "search"])
def test_a_project_folder_swapped_as_it_is_opened_gives_no_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, asked: str, walks: bool
) -> None:
    if walks and not scanning._WALKS:
        pytest.skip("no folder is opened from another here")
    monkeypatch.setattr(scanning, "_WALKS", walks)
    root, outside = tmp_path / "project", tmp_path / "outside"
    (root / "w").mkdir(parents=True)
    (outside / "w" / "OUT").mkdir(parents=True)
    (outside / "w" / "OUT" / "w.txt").write_text("x")
    call = "open" if walks else "scandir"
    real = getattr(os, call)

    def swapping(path: Any, *args: Any, **options: Any) -> Any:
        if path in (root, root / "w", root / "") and not root.is_symlink():
            root.rename(tmp_path / "stash")
            os.symlink(outside, root)
        return real(path, *args, **options)

    monkeypatch.setattr(os, call, swapping)
    options: dict[str, Any] = {
        "limit": 9,
        "ignored": scanning.Ignored(),
        "keep_out": (),
        "going": browse.Going(),
    }
    with pytest.raises(browse.Unreadable):
        if asked == "list":
            browse.list_folder(
                root, [], after=None, orders=browse.Orders(), revision=0, **options
            )
        else:
            browse.search(root, "w", **options)
    assert root.is_symlink()


@posix
@pytest.mark.parametrize("asked", ["list", "search"])
def test_a_link_in_the_project_folders_place_for_a_moment_shows_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, asked: str
) -> None:
    if not scanning._WALKS:
        pytest.skip("no folder is opened from another here")
    root, outside, stash = (tmp_path / n for n in ("project", "outside", "stash"))
    root.mkdir()
    outside.mkdir()
    (outside / "OUT").write_text("x")
    real = os.open

    def opening(path: Any, *args: Any, **options: Any) -> int:
        if path != root:
            return real(path, *args, **options)
        root.rename(stash)
        os.symlink(outside, root)
        try:
            return real(path, *args, **options)
        finally:  # and all is as it was before anybody looks again
            root.unlink()
            stash.rename(root)

    monkeypatch.setattr(os, "open", opening)
    options: dict[str, Any] = {
        "limit": 9,
        "ignored": scanning.Ignored(),
        "keep_out": (),
        "going": browse.Going(),
    }
    with pytest.raises(browse.Unreadable):
        if asked == "list":
            browse.list_folder(
                root, [], after=None, orders=browse.Orders(), revision=0, **options
            )
        else:
            browse.search(root, "out", **options)


def test_no_file_is_opened(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    work(lab, "a.csv", "sub/b.csv")
    os.link(lab.project.folder / ".isd" / STORE_FILE, lab.project.folder / "w" / "twin")
    folder, real = lab.project.folder, os.open

    def only_folders(path: Any, flags: int, *args: Any, **options: Any) -> int:
        assert flags & getattr(os, "O_DIRECTORY", 0), path
        return real(path, flags, *args, **options)

    options: dict[str, Any] = {
        "ignored": scanning.Ignored(),
        "keep_out": (),
        "going": browse.Going(),
    }
    with monkeypatch.context() as patched:
        patched.setattr(os, "open", only_folders)
        patched.setattr(builtins, "open", lambda *a, **k: pytest.fail("a file"))
        patched.setattr(io, "open", lambda *a, **k: pytest.fail("a file"))
        page = browse.list_folder(
            folder,
            ["w"],
            after=None,
            limit=9,
            orders=browse.Orders(),
            revision=0,
            **options,
        )
        matches = browse.search(folder, "w/ csv", limit=9, **options)
    assert [e.name for e in page.entries][:2] == ["sub", "a.csv"]
    assert [m.entry.name for m in matches.matches] == ["a.csv", "b.csv"]


# Pages -------------------------------------------------------------------------------


def test_pages_go_on_where_they_ended_when_the_folder_changes(lab: Lab) -> None:
    chance = random.Random(7)
    top = work(lab)
    every = [f"{kind}{n}" for kind in ("f", "d") for n in range(40)]
    present: set[str] = set()

    def add(name: str) -> None:
        if name.startswith("d"):
            (top / name).mkdir()
        else:
            (top / name).write_text(name)
        present.add(name)

    for name in chance.sample(every, 40):
        add(name)
    client = client_of(lab)
    throughout, seen = set(present), []
    for page in pages(lab, 3, client, folder="w"):
        seen += names(page)
        # what was shown last, one before and one after it, and one anywhere
        for name in [*seen[-2:], *chance.sample(every, 3)]:
            if name in present:
                if chance.random() < 0.5:
                    shutil.rmtree(top / name) if name[0] == "d" else (
                        top / name
                    ).unlink()
                    present.discard(name)
                    throughout.discard(name)
            elif name not in seen:
                add(name)
    assert len(seen) == len(set(seen)), "something came twice"
    assert throughout <= set(seen), "something was skipped"


@pytest.mark.parametrize("limit", [1, 2, 3, 4, 5, 6, 7])
def test_pages_of_every_size_give_the_whole(lab: Lab, limit: int) -> None:
    work(lab, "b", "c", "a", folders=("z", "y", "x"))
    client = client_of(lab)
    whole = [
        name for page in pages(lab, limit, client, folder="w") for name in names(page)
    ]
    assert whole == ["x", "y", "z", "a", "b", "c"]
    for page in pages(lab, limit, client, folder="w"):
        assert (page.total, len(page.items) <= limit) == (6, True)


def test_a_page_goes_on_after_a_name_that_went_away(lab: Lab) -> None:
    top = work(lab, "a", "b", "c", "d")
    client = client_of(lab)
    first = listed(lab, client, folder="w", limit=2)
    (top / "b").unlink()
    assert names(listed(lab, client, folder="w", after=first.next)) == ["c", "d"]


# The order of a large folder is kept ---------------------------------------------------


@pytest.fixture
def kept(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Every folder is large and settled; each look through one is counted."""
    monkeypatch.setattr(browse, "KEPT_FROM", 1)
    monkeypatch.setattr(browse, "COARSE_REST_SECONDS", -60.0)
    looks: list[int] = []
    order = browse._order

    def counted(*args: Any, **options: Any) -> Any:
        looks.append(1)
        return order(*args, **options)

    monkeypatch.setattr(browse, "_order", counted)
    return looks


def test_the_order_of_a_folder_is_made_once_while_nothing_changes(
    lab: Lab, kept: list[int]
) -> None:
    top = work(lab, "a", "b", "c", folders=("env",))
    client = client_of(lab)
    first = listed(lab, client, folder="w", limit=2)
    assert names(listed(lab, client, folder="w", after=first.next)) == ["b", "c"]
    assert len(kept) == 1
    listed(lab, client)  # another folder
    listed(lab, client, folder="w")
    assert len(kept) == 3

    (top / "d").write_text("d")
    assert names(listed(lab, client, folder="w"))[-1] == "d"
    assert len(kept) == 4

    (lab.project.folder / ".gitignore").write_text("a\n")
    assert "a" not in names(listed(lab, client, folder="w"))
    assert len(kept) == 5

    lab.content.create_project("Elsewhere", actor=LOCAL)
    listed(lab, client, folder="w")
    assert len(kept) == 5  # another project's revisions are not this one's
    lab.content.save_experiment(lab.number, 1, "more", [], actor=LOCAL)
    listed(lab, client, folder="w")
    assert len(kept) == 6

    # a folder becomes an environment without its own folder changing
    (top / "env" / "bin").mkdir()
    (top / "env" / "pyvenv.cfg").write_text("")
    answer = listed(lab, client, folder="w")
    assert ("env" not in names(answer), answer.left_out) == (True, 2)
    assert (answer.total, len(kept)) == (3, 6)

    # and one that was one when the order was made is counted as left out, once
    (lab.project.folder / ".gitignore").write_text("b\n")
    for _ in range(2):
        answer = listed(lab, client, folder="w")
        assert (names(answer), answer.total, answer.left_out) == (
            ["a", "c", "d"],
            3,
            2,
        )
    assert len(kept) == 7


@posix
def test_a_file_added_without_its_time_showing_is_seen(
    lab: Lab, kept: list[int]
) -> None:
    top = work(lab, "a")
    client = client_of(lab)
    listed(lab, client, folder="w")
    before = os.stat(top)
    (top / "b").write_text("b")
    os.utime(top, ns=(before.st_atime_ns, before.st_mtime_ns))
    assert names(listed(lab, client, folder="w")) == ["a", "b"]


def test_a_folder_written_lately_is_looked_through_each_time(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(browse, "KEPT_FROM", 1)
    work(lab, "a")
    orders = browse.Orders()
    going = browse.Going()
    for _ in range(2):
        browse.list_folder(
            lab.project.folder,
            ["w"],
            after=None,
            limit=1,
            ignored=scanning.Ignored(),
            keep_out=(),
            going=going,
            orders=orders,
            revision=0,
        )
        assert orders._kept is None


def test_a_folder_that_changed_while_it_was_read_is_not_kept(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(browse, "KEPT_FROM", 1)
    monkeypatch.setattr(browse, "COARSE_REST_SECONDS", -60.0)
    top = work(lab, "a")
    before, real = os.stat(top), browse._order

    def and_then(*args: Any, **options: Any) -> Any:
        order = real(*args, **options)
        (top / "b").write_text("b")
        os.utime(top, ns=(0, before.st_mtime_ns + 1_000_000_000))
        return order

    monkeypatch.setattr(browse, "_order", and_then)
    orders = browse.Orders()
    browse.list_folder(
        lab.project.folder,
        ["w"],
        after=None,
        limit=1,
        ignored=scanning.Ignored(),
        keep_out=(),
        going=browse.Going(),
        orders=orders,
        revision=0,
    )
    assert orders._kept is None


def test_a_folder_rests_once_neither_of_its_times_is_new() -> None:
    now, old = time.time_ns(), time.time_ns() - 3600 * 10**9
    for written, changed, rests in ((old, old, True), (old, now, False)):
        times: Any = SimpleNamespace(st_mtime_ns=written, st_ctime_ns=changed)
        assert browse._settled(times) is rests


@posix
def test_an_entry_that_the_disk_says_nothing_of_is_not_lost(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    work(lab, "bad.csv", "ok.csv", folders=("bad",))
    real = os.stat

    def failing(path: Any, *args: Any, **options: Any) -> os.stat_result:
        if path in ("bad", "bad.csv"):
            raise OSError(errno.EIO, "I/O")
        return real(path, *args, **options)

    monkeypatch.setattr(os, "stat", failing)
    answer = listed(lab, folder="w")
    assert [(i.name, i.kind, i.size is None) for i in answer.items] == [
        ("bad.csv", "file", True),
        ("ok.csv", "file", False),
    ]
    assert answer.left_out == 1  # the folder: the watcher does not look into it either


def test_a_small_folder_is_not_kept(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(browse, "COARSE_REST_SECONDS", -60.0)
    monkeypatch.setattr(browse, "KEPT_FROM", 3)
    work(lab, "a", "b")
    orders, going = browse.Orders(), browse.Going()
    options: dict[str, Any] = {
        "after": None,
        "limit": 9,
        "ignored": scanning.Ignored(),
        "keep_out": (),
        "going": going,
        "orders": orders,
        "revision": 0,
    }
    browse.list_folder(lab.project.folder, ["w"], **options)
    assert orders._kept is None
    work(lab, "c")
    browse.list_folder(lab.project.folder, ["w"], **options)
    assert orders._kept is not None


def test_a_folder_of_many_folders_is_kept(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each of them is opened to see whether it is left out, which costs more than files."""
    monkeypatch.setattr(browse, "COARSE_REST_SECONDS", -60.0)
    monkeypatch.setattr(browse, "FOLDERS_KEPT_FROM", 3)
    orders = browse.Orders()
    options: dict[str, Any] = {
        "after": None,
        "limit": 9,
        "ignored": scanning.Ignored(),
        "keep_out": (),
        "going": browse.Going(),
        "orders": orders,
        "revision": 0,
    }
    work(lab, "a", "b", "c", folders=("one", "two"))
    browse.list_folder(lab.project.folder, ["w"], **options)
    assert orders._kept is None
    work(lab, folders=("three",))
    browse.list_folder(lab.project.folder, ["w"], **options)
    assert orders._kept is not None


# The search ---------------------------------------------------------------------------


def test_a_search_has_the_words_in_any_order_and_case(lab: Lab) -> None:
    work(lab, "Results/Fold_Change.csv", "results/other.txt", "fold/x", "cafe\u0301.md")

    (item,) = found(lab, "CHANGE fold results").items

    assert (item.name, item.folder, item.viewer) == (
        "Fold_Change.csv",
        "w/Results",
        "table",
    )
    assert item.ref is not None
    assert parse_ref(item.ref.uri).path[0].id == "w/Results/Fold_Change.csv"
    assert item.size == len("Results/Fold_Change.csv")
    assert names(found(lab, "caf\u00e9")) == ["cafe\u0301.md"]
    assert names(found(lab, "CAFE\u0301")) == ["cafe\u0301.md"]
    assert found(lab, "results zzz").items == []


def test_the_best_matches_come_first(lab: Lab) -> None:
    work(
        lab,
        "map/long/way/to/other",  # the folders have the word
        "the-map.txt",  # the name has it
        "deeper/map.txt",  # the name begins with it
        "map.csv",  # and the path is shorter
    )
    assert names(found(lab, "map")) == ["map.csv", "map.txt", "the-map.txt", "other"]
    answer = found(lab, "map", limit=2)
    assert (names(answer), answer.total, answer.whole) == (
        ["map.csv", "map.txt"],
        4,
        True,
    )


def test_a_search_keeps_the_best_of_many(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(browse, "_BATCH", 2)
    work(lab, *(f"deep/er/m{n}" for n in range(30)), "m-short")
    answer = found(lab, "m", limit=3, folder="")
    assert answer.total >= 31
    assert names(answer) == ["m-short", "m0", "m1"]


def test_a_search_finds_what_the_watcher_looks_at(lab: Lab) -> None:
    folder = a_tree(lab)
    looked = scanning.scan(
        folder,
        read=lambda name, limit: (folder / name).read_bytes(),
        keep_out=(lab.projects.data_dir,),
    )
    assert looked is not None
    answer = found(lab, "e", limit=1000)
    paths = {f"{i.folder}/{i.name}" if i.folder else i.name for i in answer.items}
    assert paths == {path for path in looked.files if "e" in path.casefold()}


def test_a_search_ends_in_the_middle_of_a_folder_when_its_time_is_over(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    top = work(lab, *(f"m{n}" for n in range(50)))
    clock = itertools.count(0, 0.1)
    with monkeypatch.context() as patched:
        patched.setattr(time, "monotonic", lambda: next(clock))
        answer = browse.search(
            top,
            "m",
            limit=9,
            ignored=scanning.Ignored(),
            keep_out=(),
            going=browse.Going(),
        )
    assert 0 < answer.total < 50
    assert not answer.whole


def test_a_search_says_when_it_did_not_see_all(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    work(lab, *(f"a/b/c/m{n}" for n in range(5)), "m-top")
    assert found(lab, "w/ m").whole
    monkeypatch.setattr(browse, "FIND_ENTRIES", 0)
    answer = found(lab, "m")
    assert (answer.items, answer.total, answer.whole) == ([], 0, False)
    # the top is looked through first, so what is not seen lies deepest
    top = sum(1 for _ in os.scandir(lab.project.folder))
    monkeypatch.setattr(browse, "FIND_ENTRIES", top + 1)
    assert not found(lab, "m").whole
    monkeypatch.setattr(browse, "FIND_ENTRIES", 10**6)
    monkeypatch.setattr(browse, "FIND_SECONDS", 0.0)
    assert not found(lab, "m").whole


@pytest.mark.parametrize(
    "query",
    [{"find": "a", "folder": "w"}, {"find": "a", "after": "AGE"}],
)
def test_a_search_goes_through_the_whole_project(
    lab: Lab, query: dict[str, Any]
) -> None:
    work(lab, "a")
    reply = ask(lab, **query)
    assert (reply.status_code, reply.json()) == (422, {"detail": files_api._BOTH})


@pytest.mark.parametrize("words", ["", "   ", "x" * 201])
def test_a_search_needs_words(lab: Lab, words: str) -> None:
    reply = ask(lab, find=words)
    assert (reply.status_code, reply.json()) == (422, {"detail": files_api._NO_WORDS})


# Nothing else is held up ------------------------------------------------------------


@contextmanager
def held(
    monkeypatch: pytest.MonkeyPatch, folder: Path
) -> Iterator[tuple[threading.Event, list[browse.Going]]]:
    """The listing of the project at ``folder`` does not come back until the event is
    set, as with a disk that does not answer."""
    release, began = threading.Event(), []
    real = browse.list_folder

    def holding(root: Path, *args: Any, going: browse.Going, **options: Any) -> Any:
        if root == folder:
            began.append(going)
            release.wait(30)
        return real(root, *args, going=going, **options)

    monkeypatch.setattr(browse, "list_folder", holding)
    try:
        yield release, began
    finally:
        release.set()


def test_a_folder_that_does_not_answer_holds_up_only_itself(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = Content(lab.projects).create_project("Other", actor=LOCAL)["id"]
    work(lab, "x")
    statuses: list[int] = []
    with (
        client_of(lab) as client,
        held(monkeypatch, lab.project.folder) as (release, began),
    ):
        path = f"/workspace/projects/{lab.number}/files"
        threads = [
            threading.Thread(
                target=lambda: statuses.append(client.get(path).status_code)
            )
            for _ in range(20)
        ]
        for thread in threads:
            thread.start()
        deadline = time.monotonic() + 30
        while len(began) < files_api.AT_ONCE and time.monotonic() < deadline:
            time.sleep(0.01)
        assert client.get(f"/workspace/projects/{other}/files").status_code == 200
        time.sleep(0.2)
        assert len(began) == files_api.AT_ONCE  # the others wait with no thread
        release.set()
        for thread in threads:
            thread.join(30)
    assert statuses == [200] * 20


@posix
def test_a_drive_within_that_does_not_answer_holds_up_nothing_else(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    work(lab, "x", folders=("drive",))
    monkeypatch.setattr(files_api, "STALLED", 2.0)
    release, real = threading.Event(), os.open

    def opening(path: Any, *args: Any, **options: Any) -> int:
        if path == "drive":
            release.wait(60)
        return real(path, *args, **options)

    with client_of(lab) as client:
        assert client.get(f"/workspace/projects/{lab.number}/files").status_code == 200
        monkeypatch.setattr(os, "open", opening)
        try:
            assert ask(lab, client, folder="w").status_code == 503
            # any call that is noted would now have all else in the project refused
            monkeypatch.setattr(answering, "STUCK", -1.0)
            lab.content.save_experiment(lab.number, 1, "goes on", [], actor=LOCAL)
            assert lab.project.store.rev > 0
        finally:
            release.set()


def test_no_more_threads_are_left_behind_than_answers_are_made(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(files_api, "STALLED", 2.0)
    with (
        client_of(lab) as client,
        held(monkeypatch, lab.project.folder) as (release, began),
    ):
        for _ in range(files_api.AT_ONCE + 2):
            reply = ask(lab, client)
            assert reply.status_code == 503
            assert reply.json() == {"detail": files_api._NOT_ANSWERING}
        assert len(began) == files_api.AT_ONCE
        release.set()  # the disk answers again, and the turns are free
        assert ask(lab, client).status_code == 200


def test_a_folder_that_is_opened_does_not_wait_for_searches(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    work(lab, "x")
    release, began, statuses = threading.Event(), threading.Semaphore(0), []
    real = browse.search

    def holding(*args: Any, **options: Any) -> Any:
        began.release()
        release.wait(60)
        return real(*args, **options)

    monkeypatch.setattr(browse, "search", holding)
    with client_of(lab) as client:
        threads = [
            threading.Thread(
                target=lambda: statuses.append(ask(lab, client, find="x").status_code)
            )
            for _ in range(files_api.AT_ONCE + 1)
        ]
        for thread in threads:
            thread.start()
        try:
            for _ in range(files_api.AT_ONCE):
                assert began.acquire(timeout=60)
            assert names(listed(lab, client, folder="w")) == ["x"]
            assert not statuses
        finally:
            release.set()
            for thread in threads:
                thread.join(60)
    assert statuses == [200] * len(threads)


@posix
def test_a_folder_by_path_is_looked_at_before_it_is_listed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "outside" / "deep").mkdir(parents=True)
    (tmp_path / "project").mkdir()
    os.symlink(tmp_path / "outside", tmp_path / "project" / "w")
    monkeypatch.setattr(scanning, "_WALKS", False)  # as on Windows
    monkeypatch.setattr(os, "scandir", lambda *_: pytest.fail("listed"))
    for folder in ("w", "w/deep"):
        walk = scanning.Walk(tmp_path / "project", strict=True)
        with pytest.raises(OSError) as raised, walk.entries(folder):
            pytest.fail("opened")
        assert raised.value.errno == errno.ELOOP


@pytest.mark.parametrize("find", [None, "x"])
def test_the_revision_said_is_one_that_the_answer_is_no_older_than(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, find: str | None
) -> None:
    work(lab, "x")
    params: dict[str, Any] = {} if find is None else {"find": find}
    before = ask(lab, **params).json()["rev"]
    name = "list_folder" if find is None else "search"
    real = getattr(browse, name)

    def and_then(*args: Any, **options: Any) -> Any:
        answer = real(*args, **options)
        lab.content.save_experiment(lab.number, 1, "meanwhile", [], actor=LOCAL)
        return answer

    monkeypatch.setattr(browse, name, and_then)
    assert ask(lab, **params).json()["rev"] == before
    monkeypatch.setattr(browse, name, real)
    assert ask(lab, **params).json()["rev"] > before


def test_a_folder_already_known_not_to_answer_is_not_asked(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = client_of(lab)
    path = f"/workspace/projects/{lab.number}/files"
    assert client.get(path).status_code == 200
    monkeypatch.setattr(answering, "STUCK", -1.0)  # any call that is under way
    monkeypatch.setattr(browse, "ignored_in", lambda *_: pytest.fail("asked"))
    with answering.folder_of(lab.project.folder).call():  # on another thread than its
        reply = client.get(path)
    assert (reply.status_code, reply.headers["retry-after"]) == (503, "15")


def test_an_answer_that_comes_no_further_is_given_up(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(files_api, "STALLED", 2.0)  # what is before takes far less
    with held(monkeypatch, lab.project.folder) as (_, began):
        reply = ask(lab)
        assert reply.status_code == 503
        assert reply.json() == {"detail": files_api._NOT_ANSWERING}
        assert reply.headers["retry-after"] == "15"
        assert began[0].stop.is_set()


def test_a_cancelled_request_stops_its_thread() -> None:
    going = browse.Going()
    threads: list[threading.Thread] = []

    def answer() -> Any:
        threads.append(threading.current_thread())
        going.stop.wait(30)

    async def run() -> None:
        task = asyncio.create_task(files_api._on_a_thread(answer, going))
        while not threads:
            await asyncio.sleep(0.01)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
    assert going.stop.is_set()
    assert threads[0].daemon, "the service could not end while a disk hangs"


def test_who_hangs_up_while_waiting_takes_no_turn() -> None:
    async def hung_up() -> bool:
        return True

    async def run() -> None:
        turns = files_api._Turns()
        before = [browse.Going() for _ in range(files_api.AT_ONCE)]
        for going in before:
            assert await turns.take(going, hung_up)  # it did not have to wait
        assert not await turns.take(browse.Going(), hung_up)
        turns.give_back(before[0])
        assert await turns.take(browse.Going(), hung_up)

    asyncio.run(run())


def test_an_answer_that_nobody_waits_for_is_stopped() -> None:
    going, ended = browse.Going(), threading.Event()

    def answer() -> Any:
        going.stop.wait(60)
        raise Stopped

    async def hung_up() -> bool:
        return True

    async def run() -> int:
        reply = await files_api._on_a_thread(answer, going, hung_up, ended.set)
        while not ended.is_set():  # the turn is given back once the thread has ended
            await asyncio.sleep(0.01)
        return reply.status_code

    assert asyncio.run(run()) == 204
    assert going.stop.is_set()


def test_a_look_that_is_no_longer_wanted_stops_between_batches(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(browse, "_BATCH", 2)
    top = work(lab, *(f"f{n}" for n in range(9)))
    going = browse.Going()
    taken: list[str] = []
    with os.scandir(top) as entries, pytest.raises(Stopped):
        for entry in browse._each(entries, going):
            taken.append(entry.name)
            going.stop.set()
    assert len(taken) == 2


def test_a_long_look_comes_further_with_each_batch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(browse, "_BATCH", 2)
    going, beats = browse.Going(), []
    clock = itertools.count(100)
    monkeypatch.setattr(time, "monotonic", lambda: next(clock))
    for _ in browse._each(iter([None] * 5), going):  # type: ignore[list-item]
        beats.append(going.beat)
    assert beats == [100, 100, 101, 101, 102]


def test_every_spelling_of_a_project_shares_its_two_threads(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(files_api, "STALLED", 2.0)
    number = str(lab.number)
    spellings = (number, f"0{number}", f"00{number}", lab.project.uuid)
    with (
        client_of(lab) as client,
        held(monkeypatch, lab.project.folder) as (release, began),
    ):
        for spelled in spellings:
            reply = client.get(f"/workspace/projects/{spelled}/files")
            assert reply.status_code == 503
        assert len(began) == files_api.AT_ONCE
        release.set()
