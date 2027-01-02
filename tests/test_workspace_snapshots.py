"""The copies of earlier versions in ``.isd/snapshots/`` and what reads them (ADR 0024).
Every file here is made by the test."""

import contextlib
import errno
import hashlib
import os
import shutil
import sqlite3
import stat
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
import test_arrays_api
import test_figures_api
import test_sequences_api
import test_structures_api
import test_tables_api
import test_text_api
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_structures_api import AGENT, LOCAL, MISSING, PERSON, Lab, sha256
from test_workspace_watcher import Clock

from isd_studio.changes_api import Reader as Asker
from isd_studio.reads_api import reads_router
from isd_studio.workspace import reader as reader_module
from isd_studio.workspace import reading, snapshots, textfiles
from isd_studio.workspace.reader import Reader
from isd_studio.workspace.snapshots import Lost, Snapshots, job_outputs
from isd_studio.workspace.versions import file_contents
from isd_studio.workspace.watcher import Watcher
from isd_studio.workspace.words import say
from isd_workspace_protocol.reads import VersionList
from isd_workspace_protocol.state import Actor

lab = test_structures_api.lab  # the fixture: a project with records
posix = pytest.mark.skipif(sys.platform == "win32", reason="POSIX files and links")

FIRST = b">hairpin\nGGGAAACCC\n(((...)))\n"
SECOND = b">hairpin\nGGGAAACCC\n((.....))\n"
THIRD = b">hairpin\nGGGAAACCC\n(.......)\n"


@contextmanager
def watching(lab: Lab) -> Iterator[Watcher]:
    """The project's watcher, which has its baseline; the test says when it looks."""
    project, clock = lab.project, Clock()
    watcher = Watcher(
        project.store,
        project.uuid,
        keep_out=(lab.projects.data_dir,),
        kept=project.kept,
        jobs=job_outputs(lab.projects.data_dir, lab.number),
        clock=clock,
        wall=clock.wall,
    )
    try:
        watcher.look()
        yield watcher
    finally:
        watcher.stop()


def looked(watcher: Watcher) -> None:
    """A look, and the names of the copies that it made, as the watcher's thread does."""
    watcher.look()
    watcher.name_copies()


def rewrite(watcher: Watcher, file: Path, data: bytes) -> None:
    file.write_bytes(data)
    looked(watcher)


def copy_at(lab: Lab, data: bytes) -> Path:
    """Where the copy of ``data`` lies, if there is one."""
    name = hashlib.sha256(data).hexdigest()
    folder: Path = lab.project.folder
    return folder / ".isd" / "snapshots" / name[:2] / name[2:]


def copies(lab: Lab) -> set[str]:
    """Every file under ``.isd/snapshots/``."""
    top = lab.project.folder / ".isd" / "snapshots"
    return {
        file.relative_to(top).as_posix() for file in top.rglob("*") if file.is_file()
    }


def asked(lab: Lab, route: str, ref: str, actor: Actor = PERSON) -> Any:
    app = FastAPI()
    app.include_router(reads_router(lab.projects, lambda: Asker(actor)))
    with TestClient(app) as client:
        path = f"/workspace/projects/{lab.number}/{route}"
        reply = client.get(path, params={"q" if route == "resolve" else "ref": ref})
    assert str(lab.tmp.parent) not in reply.text, "a path of this computer"
    return reply


def versions(lab: Lab, ref: str, actor: Actor = PERSON) -> VersionList:
    reply = asked(lab, "versions", ref, actor)
    assert reply.status_code == 200, reply.text
    return VersionList.model_validate(reply.json())


def kept(lab: Lab, ref: str) -> list[tuple[str | None, bool, str | None]]:
    """Of each version of the artifact, newest first: which, kept or not, and why not."""
    return [(v.content, v.kept, v.why_not) for v in versions(lab, ref).versions]


def state(lab: Lab, ref: str) -> str:
    reply = asked(lab, "resolve", ref)
    assert reply.status_code == 200, reply.text
    return str(reply.json()["matches"][0]["state"])


def shown(lab: Lab, ref: str) -> tuple[str, str, str]:
    """What the structure route says of ``ref``: the state, the version that was read and
    its dot-bracket, as the pairs tell it."""
    reply = lab.ask(ref)
    assert reply.status_code == 200, reply.text
    body = reply.json()
    pairs = str(body["pairs"])
    return body["state"], body["ref"]["uri"].partition("?v=")[2], pairs


def pairs_of(data: bytes) -> str:
    dots = data.split()[-1].decode()
    left = [n for n, mark in enumerate(dots, 1) if mark == "("]
    right = [n for n, mark in enumerate(dots, 1) if mark == ")"]
    return str([list(pair) for pair in zip(left, reversed(right), strict=True)])


# What is kept ------------------------------------------------------------------------


def test_a_registered_file_is_copied_as_it_is(lab: Lab) -> None:
    ref, _ = lab.add("h.dbn", FIRST)
    assert copy_at(lab, FIRST).read_bytes() == FIRST
    (version,) = versions(lab, ref).versions
    assert (version.content, version.size) == (sha256(FIRST), len(FIRST))
    assert version.kept and version.why_not is None and version.note is None
    assert version.ref is not None and version.ref.uri.endswith(f"?v={sha256(FIRST)}")
    assert version.recorded_by is not None and version.recorded_by.actor.kind == "local"
    assert version.time is not None
    assert not [name for name in copies(lab) if name.endswith(".part")]


def test_each_version_that_the_watcher_records_is_copied(lab: Lab) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        rewrite(watcher, file, THIRD)
    for data in (FIRST, SECOND, THIRD):
        assert copy_at(lab, data).read_bytes() == data
    assert kept(lab, ref) == [
        (sha256(THIRD), True, None),
        (sha256(SECOND), True, None),
        (sha256(FIRST), True, None),
    ]
    found = versions(lab, ref)
    assert found.more == 0
    assert [v.recorded_by.actor.kind for v in found.versions if v.recorded_by] == [
        "unknown",
        "unknown",
        "local",
    ]


def test_a_file_that_nothing_registered_is_not_copied(lab: Lab) -> None:
    lab.add("h.dbn", FIRST)
    before = copies(lab)
    with watching(lab) as watcher:
        (lab.project.folder / "note.txt").write_bytes(b"an unregistered note")
        looked(watcher)
    assert copies(lab) == before


def test_a_long_list_says_how_many_versions_it_leaves_out(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(snapshots, "LISTED", 2)
    ref, file = lab.add("h.dbn", FIRST)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        rewrite(watcher, file, THIRD)
    found = versions(lab, ref)
    assert [v.content for v in found.versions] == [sha256(THIRD), sha256(SECOND)]
    assert found.more == 1


def test_only_an_artifact_has_versions(lab: Lab) -> None:
    assert asked(lab, "versions", lab.record("hp")).status_code == 404


def test_an_agent_is_not_told_of_an_outside_files_versions(lab: Lab) -> None:
    ref, _ = lab.add("h.dbn", FIRST, outside=True)
    assert asked(lab, "versions", ref, AGENT).status_code == 404
    assert kept(lab, ref) == [(sha256(FIRST), False, "outside")]
    assert not copy_at(lab, FIRST).exists()
    (version,) = versions(lab, ref).versions
    assert version.note == say("kept_outside")


def test_what_a_job_wrote_outside_the_folder_is_copied(lab: Lab) -> None:
    folder = job_outputs(lab.projects.data_dir, lab.number) / "7"
    folder.mkdir(parents=True)
    (folder / "made.dbn").write_bytes(FIRST)
    _, (number,) = lab.content.save_experiment(
        lab.number,
        1,
        "made",
        [("made.dbn", "report", folder / "made.dbn")],
        actor=LOCAL,
    )
    ref = f"isd://{lab.uuid}/artifact/{number}"
    assert copy_at(lab, FIRST).read_bytes() == FIRST
    assert kept(lab, ref) == [(sha256(FIRST), True, None)]


def test_the_files_of_one_registration_are_read_by_one_process(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    started: list[Path] = []

    class Counted(Reader):
        def __init__(self, root: Path) -> None:
            super().__init__(root)
            started.append(root)

    monkeypatch.setattr(snapshots, "Reader", Counted)
    files = []
    for name, data in (("a.dbn", FIRST), ("b.dbn", SECOND), ("c.dbn", THIRD)):
        files.append((name, "report", lab.project.folder / name))
        (lab.project.folder / name).write_bytes(data)
    lab.content.save_experiment(lab.number, 1, "three", files, actor=LOCAL)
    assert started == [lab.project.folder]
    for data in (FIRST, SECOND, THIRD):
        assert copy_at(lab, data).read_bytes() == data


def imports(lab: Lab, dataset: Any) -> tuple[str | None, int | None, str | None]:
    """What the row of an import's original says: which content, how large, why not."""
    with lab.project.store.read() as db:
        row = db.execute(
            "SELECT content, size, why_not FROM versions "
            "WHERE storage = 'import' AND path = ?",
            (f"dataset/{dataset['id']}",),
        ).fetchone()
    return row["content"], row["size"], row["why_not"]


def test_an_imported_file_of_the_folder_is_copied(lab: Lab) -> None:
    source = lab.project.folder / "more.csv"
    data = b"id,sequence\nq,GGGAAACCC\n"
    source.write_bytes(data)
    of_a_file = lab.content.import_dataset(lab.number, path=source, actor=LOCAL)
    assert copy_at(lab, data).read_bytes() == data
    assert imports(lab, of_a_file) == (sha256(data), len(data), None)


def test_of_sent_text_no_copy_is_kept(lab: Lab) -> None:
    text = "id,sequence,patient\nr,GGGAAACC,somebody\n"
    before = copies(lab)
    sent = lab.content.import_dataset(
        lab.number, filename="p.csv", text=text, actor=LOCAL
    )
    assert imports(lab, sent) == (sha256(text.encode()), len(text), "outside")
    assert copies(lab) == before


def test_of_a_file_outside_the_project_nothing_is_copied(lab: Lab) -> None:
    source = lab.tmp / "cohort.csv"
    data = b"id,sequence,patient\nq,GGGAAACCC,somebody\n"
    source.write_bytes(data)
    before = copies(lab)
    imported = lab.content.import_dataset(lab.number, path=source, actor=LOCAL)
    records = lab.content.records(lab.number, int(str(imported["id"])))
    assert [record["id"] for record in records] == ["q"]
    assert imports(lab, imported) == (None, len(data), "outside")
    assert copies(lab) == before
    for file in (lab.project.folder / "data").iterdir():
        assert b"somebody" not in file.read_bytes()


def test_the_records_of_an_import_are_those_of_the_copy(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = lab.project.folder / "more.csv"
    data = b"id,sequence\nq,GGGAAACCC\n"
    source.write_bytes(data)
    real = Snapshots.copy_once

    def written_anew(self: Snapshots, *args: Any) -> snapshots.Copy:
        copy = real(self, *args)
        source.write_bytes(data.replace(b"q,", b"z,"))
        return copy

    monkeypatch.setattr(Snapshots, "copy_once", written_anew)
    imported = lab.content.import_dataset(lab.number, path=source, actor=LOCAL)
    records = lab.content.records(lab.number, int(str(imported["id"])))
    assert [record["id"] for record in records] == ["q"]
    assert imports(lab, imported) == (sha256(data), len(data), None)


@pytest.mark.parametrize("planted", ["other bytes", "link", "hard link"])
def test_an_import_reads_the_copy_that_was_hashed_and_no_other(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, planted: str
) -> None:
    if planted != "other bytes" and sys.platform == "win32":
        pytest.skip("POSIX links")
    source = lab.project.folder / "more.csv"
    data = b"id,sequence\nq,GGGAAACCC\n"
    source.write_bytes(data)
    other = lab.tmp / "other.csv"
    other.write_bytes(data.replace(b"q,", b"z,"))
    real = Snapshots.copy_once

    def swapped(self: Snapshots, *args: Any) -> snapshots.Copy:
        copy = real(self, *args)
        assert copy.staged is not None
        staged = self.project / ".isd" / "snapshots" / copy.staged
        staged.unlink()
        if planted == "link":
            staged.symlink_to(other)
        elif planted == "hard link":
            os.link(other, staged)
        else:
            staged.write_bytes(other.read_bytes())
        return copy

    monkeypatch.setattr(Snapshots, "copy_once", swapped)
    imported = lab.content.import_dataset(lab.number, path=source, actor=LOCAL)
    records = lab.content.records(lab.number, int(str(imported["id"])))
    assert [record["id"] for record in records] == ["q"]  # of the file itself
    assert imports(lab, imported) == (sha256(data), len(data), "failed")
    assert not copy_at(lab, data).exists()
    assert other.read_bytes() == data.replace(b"q,", b"z,")


# Reading an earlier one ---------------------------------------------------------------


def test_the_earlier_version_is_shown_after_the_file_is_written_anew(lab: Lab) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    old, new = f"{ref}?v={sha256(FIRST)}", f"{ref}?v={sha256(SECOND)}"
    assert shown(lab, old) == ("current", sha256(FIRST), pairs_of(FIRST))
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
    assert shown(lab, old) == ("stale", sha256(FIRST), pairs_of(FIRST))
    assert lab.ask(old).json()["notes"] == []
    assert shown(lab, new) == ("current", sha256(SECOND), pairs_of(SECOND))
    assert shown(lab, ref) == ("current", sha256(SECOND), pairs_of(SECOND))
    assert (state(lab, old), state(lab, new)) == ("stale", "current")
    resource = asked(lab, "resource", old).json()
    assert resource["info"]["content"] == sha256(SECOND)
    assert resource["info"]["content_made_by"]["actor"]["kind"] == "unknown"
    with watching(lab) as watcher:
        rewrite(watcher, file, THIRD)
    # An earlier version is not said to have changed since it was added.
    assert shown(lab, new) == ("stale", sha256(SECOND), pairs_of(SECOND))
    assert lab.ask(new).json()["notes"] == []


def test_an_earlier_version_is_shown_of_a_file_that_is_gone(lab: Lab) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    old, last = f"{ref}?v={sha256(FIRST)}", f"{ref}?v={sha256(SECOND)}"
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        file.unlink()
        looked(watcher)
    assert shown(lab, old) == ("stale", sha256(FIRST), pairs_of(FIRST))
    assert state(lab, old) == "stale"
    # Of the latest there is nothing to show, though there is a copy of it to restore.
    for asked_for_latest in (ref, last):
        assert state(lab, asked_for_latest) == "missing"
        assert lab.ask(asked_for_latest).json() == MISSING
    assert kept(lab, ref)[0] == (sha256(SECOND), True, None)
    assert asked(lab, "resource", ref).json()["info"]["content"] == sha256(SECOND)


def test_a_file_written_while_studio_was_closed_does_not_pass_for_the_pinned(
    lab: Lab,
) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    file.write_bytes(SECOND)  # and nothing looked
    old = f"{ref}?v={sha256(FIRST)}"
    assert shown(lab, old) == ("stale", sha256(FIRST), pairs_of(FIRST))
    assert shown(lab, ref) == ("current", sha256(SECOND), pairs_of(SECOND))


@posix
def test_the_kept_version_is_shown_of_a_file_that_cannot_be_read(lab: Lab) -> None:
    if os.geteuid() == 0:
        pytest.skip("root reads every file")
    ref, file = lab.add("h.dbn", FIRST)
    old = f"{ref}?v={sha256(FIRST)}"
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
    file.chmod(0)
    try:
        assert shown(lab, old) == ("stale", sha256(FIRST), pairs_of(FIRST))
        assert lab.ask(f"{ref}?v={sha256(SECOND)}").status_code == 404
        assert lab.ask(ref).status_code == 404
    finally:
        file.chmod(0o644)


def test_a_version_that_was_not_kept_is_gone(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    monkeypatch.setattr(snapshots, "FILE_CAP", len(FIRST))
    large = FIRST + b"\n"
    with watching(lab) as watcher:
        rewrite(watcher, file, large)
        rewrite(watcher, file, SECOND)
    assert kept(lab, ref)[1] == (sha256(large), False, "too_large")
    assert "256 MiB" in say("kept_too_large") and reader_module.HASH_LIMIT == 2**28
    assert not copy_at(lab, large).exists()
    assert shown(lab, f"{ref}?v={sha256(large)}")[:2] == ("gone", sha256(SECOND))
    assert state(lab, f"{ref}?v={sha256(large)}") == "gone"
    assert shown(lab, f"{ref}?v={sha256(FIRST)}")[:2] == ("stale", sha256(FIRST))


def test_a_file_of_the_largest_size_is_kept(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(snapshots, "FILE_CAP", len(FIRST))
    ref, _ = lab.add("h.dbn", FIRST)
    assert kept(lab, ref) == [(sha256(FIRST), True, None)]


def test_a_damaged_copy_is_never_served(lab: Lab) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    old = f"{ref}?v={sha256(FIRST)}"
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
    copy = copy_at(lab, FIRST)
    copy.write_bytes(THIRD)  # another structure of the same size
    assert len(THIRD) == len(FIRST)
    assert shown(lab, old) == ("gone", sha256(SECOND), pairs_of(SECOND))
    assert kept(lab, ref)[1] == (sha256(FIRST), False, "lost")
    assert state(lab, old) == "gone"


def test_a_copy_of_another_length_is_not_taken_for_one(lab: Lab) -> None:
    ref, _ = lab.add("h.dbn", FIRST)
    copy_at(lab, FIRST).write_bytes(FIRST + b"more")
    assert kept(lab, ref) == [(sha256(FIRST), False, "lost")]


def test_a_deleted_store_reads_as_not_kept_and_is_copied_again(lab: Lab) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    old = f"{ref}?v={sha256(FIRST)}"
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
    shutil.rmtree(lab.project.folder / ".isd" / "snapshots")
    assert shown(lab, old)[:2] == ("gone", sha256(SECOND))
    assert [k[1:] for k in kept(lab, ref)] == [(False, "lost"), (False, "lost")]
    with watching(lab) as watcher:
        watcher.catch_up()
    assert kept(lab, ref) == [
        (sha256(SECOND), True, None),
        (sha256(FIRST), False, "lost"),  # no file holds it any more
    ]
    assert copy_at(lab, SECOND).read_bytes() == SECOND


def test_what_found_no_room_is_copied_when_there_is(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = copies(lab)
    with monkeypatch.context() as full:
        full.setattr(snapshots, "FREE_FLOOR", 2**62)
        ref, _ = lab.add("h.dbn", FIRST)
        assert kept(lab, ref) == [(sha256(FIRST), False, "no_room")]
        assert versions(lab, ref).versions[0].note == say("kept_no_room")
        assert copies(lab) == before
    with watching(lab) as watcher:
        watcher.catch_up()
    assert kept(lab, ref) == [(sha256(FIRST), True, None)]


def test_a_store_that_cannot_be_used_fails_no_change(lab: Lab) -> None:
    top = lab.project.folder / ".isd" / "snapshots"
    shutil.rmtree(top, ignore_errors=True)
    top.write_bytes(b"not a folder")
    ref, file = lab.add("h.dbn", FIRST)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
    assert kept(lab, ref) == [
        (sha256(SECOND), False, "failed"),
        (sha256(FIRST), False, "failed"),
    ]
    assert top.read_bytes() == b"not a folder"


def test_every_route_of_a_files_content_shows_the_earlier_version(lab: Lab) -> None:
    npy = test_arrays_api.npy
    cases: list[tuple[str, bytes, bytes, Any]] = [
        ("f.png", test_figures_api.png(4, 3), test_figures_api.png(8, 6), _figure),
        ("t.csv", b"id,score\nRNA-1,1\n", b"id,other\nRNA-1,1\n", _table),
        ("run.log", b"one\n", b"two\n", _text),
        ("a.npy", npy("<u1", (2,), b"ab"), npy("<u1", (3,), b"abc"), _arrays),
        ("b.npy", npy("<u1", (2,), b"ab"), npy("<u1", (3,), b"abc"), _array),
        ("a.fa", b">one\nACGT\n", b">two\nTTTT\n", _sequences),
        ("b.fa", b">one\nACGGT\n", b">two\nGGTTT\n", _motif),
    ]
    added = [(lab.add(name, old), old, new, ask) for name, old, new, ask in cases]
    with watching(lab) as watcher:
        for (_, file), _, new, _ in added:
            file.write_bytes(new)
        looked(watcher)
    for (ref, _), old, new, ask in added:
        for data, said in ((old, "stale"), (new, "current")):
            body = ask(lab, f"{ref}?v={sha256(data)}")
            assert (body["state"], body["ref"]["uri"]) == (
                said,
                f"{ref}?v={sha256(data)}",
            )
            assert body["notes"] == [] if said == "stale" else True


def _answer(reply: Any) -> Any:
    assert reply.status_code == 200, reply.text
    return reply.json()


def _figure(lab: Lab, ref: str) -> Any:
    return _answer(test_figures_api.ask(lab, ref))


def _table(lab: Lab, ref: str) -> Any:
    body = _answer(test_tables_api.ask(lab, ref))
    named = body["columns"][1]["name"]
    assert named == ("score" if body["state"] == "stale" else "other")
    return body


def _text(lab: Lab, ref: str) -> Any:
    body = _answer(test_text_api.ask(lab, ref))
    (line,) = body["lines"]
    assert line["text"] == ("one" if body["state"] == "stale" else "two")
    return body


def _arrays(lab: Lab, ref: str) -> Any:
    return _answer(test_arrays_api.ask(lab, ref, "arrays"))


def _array(lab: Lab, ref: str) -> Any:
    return _answer(test_arrays_api.ask(lab, ref, "array", name=""))


def _sequences(lab: Lab, ref: str) -> Any:
    body = _answer(test_sequences_api.ask(lab, ref, across=9))
    (row,) = body["rows"]
    assert row["name"] == ("one" if body["state"] == "stale" else "two")
    return body


def _motif(lab: Lab, ref: str) -> Any:
    body = _answer(test_sequences_api.ask(lab, ref, "sequences/find", what="GG"))
    (hit,) = body["hits"]
    assert hit["from"] == (3 if body["state"] == "stale" else 1)
    return body


def test_a_log_that_was_started_again_is_read_on_from_the_copy(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textfiles, "_PIECE", 16)
    head = b"lr 0.1\nbatch 32\n" * 3
    ref, file = lab.add("run.log", head + b"error: no space\n")
    client = test_text_api.client_of(lab)
    first = _answer(test_text_api.ask(lab, ref, client=client))
    pinned = str(first["ref"]["uri"])
    assert _answer(test_text_api.ask(lab, pinned, client=client))["state"] == "current"
    # the same first lines, written over what was there, with nothing watching
    file.write_bytes(head + b"step 1 fine\nstep 2 fine\n")
    body = _answer(test_text_api.ask(lab, pinned, client=client))
    assert (body["state"], body["ref"]["uri"]) == ("stale", pinned)
    assert body["lines"][-1]["text"] == "error: no space"
    assert body["lines_in_file"] == 7


def test_a_log_that_grew_says_that_there_is_more(lab: Lab) -> None:
    ref, file = lab.add("run.log", b"one\n")
    old = f"{ref}?v={sha256(b'one' + bytes([10]))}"
    with watching(lab) as watcher:
        rewrite(watcher, file, b"one\ntwo\n")
    body = _answer(test_text_api.ask(lab, old))
    assert body["state"] == "stale" and body["more"] is True
    assert [line["text"] for line in body["lines"]] == ["one"]


def test_a_version_comes_from_its_own_files_history(lab: Lab) -> None:
    ref, _ = lab.add("h.dbn", FIRST)
    lab.add("other.dbn", SECOND)  # a copy of which is there
    assert shown(lab, f"{ref}?v={sha256(SECOND)}")[:2] == ("gone", sha256(FIRST))
    assert state(lab, f"{ref}?v={sha256(SECOND)}") == "gone"


def test_a_copy_is_held_to_the_routes_limit(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = b"one\n" * 10
    ref, file = lab.add("run.log", first)
    with watching(lab) as watcher:
        rewrite(watcher, file, b"two\n")
    monkeypatch.setattr(textfiles, "MAX_BYTES", len(first) - 1)
    assert test_text_api.ask(lab, f"{ref}?v={sha256(first)}").status_code == 422
    assert test_text_api.ask(lab, ref).status_code == 200


def test_a_version_of_which_there_was_no_room_is_copied_when_the_file_is_read_again(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    with monkeypatch.context() as full:
        full.setattr(snapshots, "FREE_FLOOR", 2**62)
        ref, file = lab.add("h.dbn", FIRST)
    with watching(lab) as watcher:
        later = file.stat().st_mtime_ns + 5 * 10**9
        os.utime(file, ns=(later, later))  # the same bytes, so no revision
        rev = lab.project.store.rev
        looked(watcher)
    assert lab.project.store.rev == rev
    assert kept(lab, ref) == [(sha256(FIRST), True, None)]


# Room ----------------------------------------------------------------------------------


def test_a_full_store_drops_the_oldest_and_says_so(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    source, data = lab.project.folder / "more.csv", b"id,sequence\nq,GGGAAACCC\n"
    source.write_bytes(data)
    imported = lab.content.import_dataset(lab.number, path=source, actor=LOCAL)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        monkeypatch.setattr(snapshots, "STORE_LIMIT", 0)
        rewrite(watcher, file, THIRD)
    assert kept(lab, ref) == [
        (sha256(THIRD), True, None),  # the newest
        (sha256(SECOND), False, "dropped"),
        (sha256(FIRST), True, None),  # what was registered
    ]
    assert not copy_at(lab, SECOND).exists()
    assert copy_at(lab, FIRST).exists() and copy_at(lab, THIRD).exists()
    assert versions(lab, ref).versions[1].note == say("kept_dropped")
    assert state(lab, f"{ref}?v={sha256(SECOND)}") == "gone"
    # and an import's original
    assert imports(lab, imported) == (sha256(data), len(data), None)
    assert copy_at(lab, data).read_bytes() == data


def test_the_oldest_goes_first_and_no_more_than_needed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    fourth = b">hairpin\nGGGAAACCC\n.........\n"
    monkeypatch.setattr(snapshots, "STORE_LIMIT", len(THIRD) + 1)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        rewrite(watcher, file, THIRD)
        assert [k[1] for k in kept(lab, ref)] == [True, True, True]
        rewrite(watcher, file, fourth)
    assert [k[1] for k in kept(lab, ref)] == [True, True, False, True]


def rows_of(lab: Lab, ref: str) -> list[int]:
    """Of each version of the artifact, oldest first, 1 where it is kept."""
    return [int(k[1]) for k in reversed(kept(lab, ref))]


def sized(letter: str, n: int, length: int) -> bytes:
    return (f"{letter}{n} " * length).encode()[:length]


def test_a_large_file_loses_its_own_history_and_not_that_of_small_ones(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    small = [lab.add(f"{name}.txt", sized(name, 0, 20)) for name in "abc"]
    large, array = lab.add("x.txt", sized("x", 0, 1000))
    with watching(lab) as watcher:
        # The small files' versions are the older ones, so that age alone would take them.
        for name, (_, file) in zip("abc", small, strict=True):
            for n in (1, 2, 3):
                rewrite(watcher, file, sized(name, n, 20))
        monkeypatch.setattr(snapshots, "STORE_LIMIT", 2 * 1000 + 3 * 40 + 10)
        for n in (1, 2, 3):
            rewrite(watcher, array, sized("x", n, 1000))
        assert rows_of(lab, large) == [1, 1, 1, 1]
        rewrite(watcher, array, sized("x", 4, 1000))
        assert rows_of(lab, large) == [1, 0, 1, 1, 1]  # its oldest
        rewrite(watcher, array, sized("x", 5, 1000))
        assert rows_of(lab, large) == [1, 0, 0, 1, 1, 1]
        monkeypatch.setattr(snapshots, "STORE_LIMIT", 1000 + 3 * 40 + 10)
        rewrite(watcher, array, sized("x", 6, 1000))
        assert rows_of(lab, large) == [1, 0, 0, 0, 0, 1, 1]  # two at once
    for ref, _ in small:
        assert rows_of(lab, ref) == [1, 1, 1, 1]


def test_of_two_files_that_take_as_much_the_older_copy_goes(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Registered and named so that neither order of rows would give the answer.
    later, q = lab.add("q.txt", sized("q", 0, 30))
    sooner, p = lab.add("p.txt", sized("p", 0, 30))
    with watching(lab) as watcher:
        rewrite(watcher, p, sized("p", 1, 30))
        rewrite(watcher, q, sized("q", 1, 30))
        rewrite(watcher, p, sized("p", 2, 30))
        monkeypatch.setattr(snapshots, "STORE_LIMIT", 40)
        rewrite(watcher, q, sized("q", 2, 30))
    assert (rows_of(lab, sooner), rows_of(lab, later)) == ([1, 0, 1], [1, 1, 1])


def test_what_is_never_dropped_takes_nothing_from_the_limit(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab.add("big.txt", sized("b", 0, 4000))
    ref, file = lab.add("h.dbn", FIRST)
    monkeypatch.setattr(snapshots, "STORE_LIMIT", len(SECOND))
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        rewrite(watcher, file, THIRD)
    assert rows_of(lab, ref) == [1, 1, 1]


def test_a_copy_that_is_not_there_takes_no_room_and_keeps_its_row(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    other, second = lab.add("i.txt", sized("i", 0, len(SECOND)))
    monkeypatch.setattr(snapshots, "STORE_LIMIT", len(SECOND))
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        rewrite(watcher, file, THIRD)
        aside = lab.tmp / "put aside"
        copy_at(lab, SECOND).rename(aside)
        rewrite(watcher, second, sized("i", 1, len(SECOND)))
        rewrite(watcher, second, sized("i", 2, len(SECOND)))
    assert rows_of(lab, other) == [1, 1, 1]  # there was room
    assert kept(lab, ref)[1] == (sha256(SECOND), False, "lost")
    aside.rename(copy_at(lab, SECOND))  # the store is put back
    assert shown(lab, f"{ref}?v={sha256(SECOND)}")[0] == "stale"


def test_bytes_that_another_version_has_are_not_removed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, file = lab.add("h.dbn", FIRST)
    other, second = lab.add("i.dbn", THIRD)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        rewrite(watcher, second, SECOND)  # the newest of the other file
        monkeypatch.setattr(snapshots, "STORE_LIMIT", 0)
        rewrite(watcher, file, THIRD)
    assert kept(lab, other)[0] == (sha256(SECOND), True, None)
    assert copy_at(lab, SECOND).read_bytes() == SECOND


# Hostile folders ------------------------------------------------------------------------


@posix
def test_a_linked_store_is_not_written_through(lab: Lab) -> None:
    outside = lab.tmp / "elsewhere"
    outside.mkdir()
    top = lab.project.folder / ".isd" / "snapshots"
    shutil.rmtree(top, ignore_errors=True)
    top.symlink_to(outside, target_is_directory=True)
    ref, file = lab.add("h.dbn", FIRST)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        watcher.catch_up()
    assert list(outside.iterdir()) == []
    assert kept(lab, ref) == [
        (sha256(SECOND), False, "failed"),
        (sha256(FIRST), False, "changed"),  # tried again, and no file holds it
    ]


@posix
@pytest.mark.parametrize("planted", ["link", "hard link", "pipe"])
def test_a_copy_that_is_no_plain_file_is_not_opened(lab: Lab, planted: str) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
    copy = copy_at(lab, FIRST)
    copy.unlink()
    other = lab.tmp / "same.dbn"
    other.write_bytes(FIRST)
    if planted == "link":
        copy.symlink_to(other)
    elif planted == "hard link":
        os.link(other, copy)
    else:
        os.mkfifo(copy)
    copied = snapshots.opened(lab.project.folder, sha256(FIRST), len(FIRST))
    with pytest.raises(Lost), copied:
        pass
    assert shown(lab, f"{ref}?v={sha256(FIRST)}")[:2] == ("gone", sha256(SECOND))


def test_a_row_that_names_no_hash_names_no_file(lab: Lab) -> None:
    lab.add("h.dbn", FIRST)
    # a forged row, which would name the file beside the store
    content = "sha256:..project.json"
    size = (lab.project.folder / ".isd" / "project.json").stat().st_size
    assert not snapshots.present(lab.project.folder, content, size)
    with pytest.raises(Lost), snapshots.opened(lab.project.folder, content, size):
        pass


def test_a_file_that_holds_something_else_is_not_copied_as_that_version(
    lab: Lab,
) -> None:
    file = lab.project.folder / "f.bin"
    file.write_bytes(SECOND)
    before = copies(lab)
    copy = lab.project.kept.copy_once(lab.project.folder, "f.bin", sha256(FIRST))
    assert (copy.content, copy.staged, copy.why_not) == (sha256(FIRST), None, "changed")
    assert copies(lab) == before


def test_what_changes_before_it_is_copied_is_copied_later(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = Snapshots.copy_of

    def written_first(
        store: Snapshots, reader: Reader, root: Path, path: str, expected: str
    ) -> Any:
        (root / path).write_bytes(SECOND)
        return real(store, reader, root, path, expected)

    monkeypatch.setattr(Snapshots, "copy_of", written_first)
    ref, _ = lab.add("h.dbn", FIRST)
    # Registered as what it held by the transaction, of which there is no copy yet.
    assert kept(lab, ref) == [(sha256(SECOND), False, "changed")]
    assert not copy_at(lab, FIRST).exists() and not copy_at(lab, SECOND).exists()
    with watching(lab) as watcher:
        watcher.catch_up()
    assert kept(lab, ref) == [(sha256(SECOND), True, None)]
    assert copy_at(lab, SECOND).read_bytes() == SECOND


@pytest.mark.parametrize("how", ["grows", "is written over", "is cut"])
def test_a_file_that_is_written_while_it_is_read_leaves_no_copy(
    tmp_path: Path, how: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / ".isd" / "snapshots").mkdir(parents=True)
    file = tmp_path / "f.bin"
    file.write_bytes(b"a" * 30)
    monkeypatch.setattr(reading, "_BLOCK", 10)

    def write() -> None:
        with open(file, "r+b") as written:
            if how == "grows":
                written.seek(0, os.SEEK_END)
                written.write(b"b")
            elif how == "is cut":
                written.truncate(10)
            else:
                written.write(b"b" * 30)
        os.utime(file, ns=(0, 10**18))

    descriptor = os.open(file, os.O_RDONLY | getattr(os, "O_BINARY", 0))
    try:
        status = os.fstat(descriptor)
        stamp = (status.st_size, status.st_mtime_ns)
        reply = reading._copy(descriptor, stamp, write, str(tmp_path), "0.part")
    finally:
        os.close(descriptor)
    assert "sha256" not in reply
    assert list((tmp_path / ".isd" / "snapshots").iterdir()) == []


def test_a_write_that_fails_ends_the_writing_and_not_the_hash(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / ".isd" / "snapshots").mkdir(parents=True)
    file = tmp_path / "f.bin"
    file.write_bytes(b"a" * 30)

    def full(descriptor: int, data: bytes) -> int:
        raise OSError(errno.ENOSPC, "No space left on device")

    descriptor = os.open(file, os.O_RDONLY | getattr(os, "O_BINARY", 0))
    try:
        status = os.fstat(descriptor)
        stamp = (status.st_size, status.st_mtime_ns)
        monkeypatch.setattr(os, "write", full)
        reply = reading._copy(descriptor, stamp, lambda: None, str(tmp_path), "0.part")
    finally:
        os.close(descriptor)
    assert reply == {"sha256": sha256(b"a" * 30), "unkept": errno.ENOSPC}
    assert list((tmp_path / ".isd" / "snapshots").iterdir()) == []


def test_a_file_that_differs_from_the_stamp_leaves_nothing_behind(lab: Lab) -> None:
    store = lab.project.kept
    file = lab.project.folder / "f.bin"
    file.write_bytes(FIRST)
    before = copies(lab)
    reader = Reader(lab.project.folder)
    try:
        copy = store.copy(reader, "f.bin", (len(FIRST), file.stat().st_mtime_ns - 1))
    finally:
        reader.close()
    assert (copy.content, copy.staged, copy.why_not) == (None, None, "not_read")
    assert copies(lab) == before


def test_what_nothing_names_is_removed_once_it_is_old(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab.add("h.dbn", FIRST)
    top = lab.project.folder / ".isd" / "snapshots"
    old, new = copy_at(lab, SECOND), copy_at(lab, THIRD)
    for file, data in ((old, SECOND), (new, THIRD)):
        file.parent.mkdir(exist_ok=True)
        file.write_bytes(data)
    long_ago = time.time() - snapshots.ORPHAN_SECONDS - 60
    os.utime(old, (long_ago, long_ago))
    os.utime(copy_at(lab, FIRST), (long_ago, long_ago))
    unfinished = top / ("0" * 24 + ".part")
    unfinished.write_bytes(b"half")
    (top / "a note of somebody's").write_bytes(b"left alone")
    with watching(lab) as watcher:
        watcher.catch_up()
    assert not old.exists() and not unfinished.exists()
    assert new.exists() and (top / "a note of somebody's").exists()
    assert copy_at(lab, FIRST).exists()


# What a review found ------------------------------------------------------------------------


def test_a_copy_is_not_removed_before_it_is_named(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("g.dbn", FIRST)
    floor = snapshots.FREE_FLOOR
    monkeypatch.setattr(snapshots, "FREE_FLOOR", 1 << 62)  # once, no room
    other_bytes = b">hairpin\nGGGAAACCC\n((.....)).\n"
    _, other = lab.add("h.dbn", other_bytes)
    monkeypatch.setattr(snapshots, "FREE_FLOOR", floor)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        rewrite(watcher, file, THIRD)
        monkeypatch.setattr(snapshots, "STORE_LIMIT", 0)
        file.write_bytes(SECOND)  # back to an earlier content, and in the same look
        os.utime(other, ns=(1, time.time_ns() + 5_000_000_000))  # a copy made late
        looked(watcher)
    assert kept(lab, ref)[0] == (sha256(SECOND), True, None)
    assert copy_at(lab, SECOND).read_bytes() == SECOND


@pytest.mark.parametrize("ends", [True, False])
def test_a_long_flush_goes_on_and_one_that_never_ends_is_given_up(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ends: bool
) -> None:
    top = tmp_path / ".isd" / "snapshots"
    top.mkdir(parents=True)
    name = "0" * 24 + ".part"
    (top / name).write_bytes(FIRST)
    release = threading.Event()
    said: list[int] = []
    flushed: list[int] = []

    def going_on() -> None:
        said.append(1)
        if ends and len(said) > 4:
            release.set()

    def slow(descriptor: int) -> None:
        release.wait(20)
        flushed.append(os.fstat(descriptor).st_size)

    monkeypatch.setattr(reading, "_sync", slow)
    monkeypatch.setattr(reading, "_FLUSH_STEP", 0.01)
    monkeypatch.setattr(reading, "_FLUSH_SECONDS", 60.0 if ends else 0.05)
    reply = reading.flush(str(tmp_path), name, len(FIRST), going_on)
    release.set()
    assert reply == ({"flushed": True} if ends else {"errno": errno.ETIMEDOUT})
    assert len(said) > 4
    if ends:
        assert flushed == [len(FIRST)]


@pytest.mark.parametrize("planted", ["nothing", "link", "hard link", "another size"])
def test_only_the_copy_that_was_written_is_flushed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, planted: str
) -> None:
    if planted in ("link", "hard link") and sys.platform == "win32":
        pytest.skip("POSIX links")
    top = tmp_path / ".isd" / "snapshots"
    top.mkdir(parents=True)
    name = "0" * 24 + ".part"
    other = tmp_path / "other"
    other.write_bytes(FIRST)
    if planted == "link":
        (top / name).symlink_to(other)
    elif planted == "hard link":
        os.link(other, top / name)
    elif planted == "another size":
        (top / name).write_bytes(FIRST + b"x")
    monkeypatch.setattr(reading, "_sync", lambda _: pytest.fail("flushed"))
    assert "errno" in reading.flush(str(tmp_path), name, len(FIRST))


def test_the_answer_with_the_hash_does_not_wait_for_a_flush(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / ".isd" / "snapshots").mkdir(parents=True)
    (tmp_path / "a").write_bytes(FIRST)
    status = (tmp_path / "a").stat()
    stamp = (status.st_size, status.st_mtime_ns)
    monkeypatch.setattr(reading, "_sync", lambda _: pytest.fail("flushed"))
    into = (str(tmp_path), "0" * 24 + ".part")
    reply = reading.answer(str(tmp_path), "a", 1 << 20, stamp, into=into)
    assert reply == {"sha256": sha256(FIRST)}


@pytest.mark.parametrize("close", ["ends", "never ends", "fails"])
def test_a_slow_close_of_a_copy_does_not_cost_the_hash(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, close: str
) -> None:
    (tmp_path / ".isd" / "snapshots").mkdir(parents=True)
    (tmp_path / "a").write_bytes(FIRST)
    status = (tmp_path / "a").stat()
    stamp = (status.st_size, status.st_mtime_ns)
    copy = tmp_path / ".isd" / "snapshots" / ("0" * 24 + ".part")
    release, closing = threading.Event(), threading.Event()
    said: list[int] = []
    made: set[int] = set()

    class OnANetworkDrive:
        """``os``, where the close of a new file writes it out, which takes until
        ``release`` and can fail."""

        def __getattr__(self, name: str) -> Any:
            return getattr(os, name)

        def open(self, path: str, flags: int, *args: Any, **more: Any) -> int:
            descriptor = os.open(path, flags, *args, **more)
            if flags & os.O_EXCL:
                made.add(descriptor)
            return descriptor

        def close(self, descriptor: int) -> None:
            new = descriptor in made
            if new:
                made.discard(descriptor)
                closing.set()
                release.wait(5)
            os.close(descriptor)
            if new and close == "fails":
                raise OSError(errno.ENOSPC, "no room")

    def going_on() -> None:
        if closing.is_set():
            said.append(1)
            if close != "never ends" and len(said) > 3:
                release.set()

    monkeypatch.setattr(reading, "os", OnANetworkDrive())
    monkeypatch.setattr(reading, "_FLUSH_STEP", 0.01)
    limit = 0.05 if close == "never ends" else 60.0
    monkeypatch.setattr(reading, "_FLUSH_SECONDS", limit)
    into = (str(tmp_path), copy.name)
    reply = reading.answer(str(tmp_path), "a", 1 << 20, stamp, going_on, into)
    release.set()
    assert len(said) > 3  # it was said that the answer was coming
    unkept = {"ends": None, "never ends": errno.ETIMEDOUT, "fails": errno.ENOSPC}[close]
    assert reply == {"sha256": sha256(FIRST), **({"unkept": unkept} if unkept else {})}
    if unkept is None:
        assert copy.read_bytes() == FIRST
    elif sys.platform != "win32":  # which keeps a file that is open
        assert not copy.exists()


def test_what_fails_where_the_copy_goes_is_not_told_as_the_files(
    tmp_path: Path,
) -> None:
    (tmp_path / "a").write_bytes(FIRST)  # and no .isd/snapshots/
    status = (tmp_path / "a").stat()
    stamp = (status.st_size, status.st_mtime_ns)
    into = (str(tmp_path), "0" * 24 + ".part")
    reply = reading.answer(str(tmp_path), "a", 1 << 20, stamp, into=into)
    assert reply == {"sha256": sha256(FIRST), "unkept": errno.ENOENT}


def test_a_store_that_goes_while_a_file_is_read_does_not_make_the_file_gone(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    real = Snapshots._name

    def then_gone(self: Snapshots) -> str | None:
        name = real(self)
        shutil.rmtree(self.project / ".isd" / "snapshots")
        return name

    with watching(lab) as watcher:
        monkeypatch.setattr(Snapshots, "_name", then_gone)
        rewrite(watcher, file, SECOND)
        assert kept(lab, ref)[0] == (sha256(SECOND), False, "failed")
    assert state(lab, f"{ref}?v={sha256(SECOND)}") == "current"


def test_a_change_is_recorded_before_its_copy_is_flushed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    real = Reader.flush
    seen: list[object] = []

    def flush(self: Reader, *args: Any) -> None:
        seen.append((state(lab, f"{ref}?v={sha256(SECOND)}"), kept(lab, ref)[0]))
        real(self, *args)

    with watching(lab) as watcher:
        monkeypatch.setattr(Reader, "flush", flush)
        rewrite(watcher, file, SECOND)
    assert seen == [("current", (sha256(SECOND), False, "copying"))]
    assert kept(lab, ref)[0] == (sha256(SECOND), True, None)


@pytest.mark.parametrize(
    ("failure", "why"),
    [
        (reader_module.NoAnswer("no answer"), "failed"),
        (OSError(errno.EIO, "unreadable"), "failed"),
        (OSError(errno.ENOSPC, "full"), "no_room"),
        (OSError(errno.ENOENT, "gone"), "failed"),
    ],
)
def test_a_copy_that_cannot_be_flushed_costs_the_copy_alone(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, failure: Exception, why: str
) -> None:
    ref, file = lab.add("h.dbn", FIRST)

    def flush(self: Reader, *args: Any) -> None:
        raise failure

    with watching(lab) as watcher:
        monkeypatch.setattr(Reader, "flush", flush)
        rewrite(watcher, file, SECOND)
    assert kept(lab, ref)[0] == (sha256(SECOND), False, why)
    assert state(lab, f"{ref}?v={sha256(SECOND)}") == "current"
    assert not copy_at(lab, SECOND).exists()
    assert not [name for name in copies(lab) if name.endswith(".part")]


def test_a_copy_that_waits_for_a_process_is_flushed_later(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    real = Reader.flush
    calls: list[int] = []

    def once_not_now(self: Reader, *args: Any) -> None:
        calls.append(1)
        if len(calls) == 1:
            raise reader_module.NotNow("not yet")
        real(self, *args)

    with watching(lab) as watcher:
        monkeypatch.setattr(Reader, "flush", once_not_now)
        rewrite(watcher, file, SECOND)
        assert kept(lab, ref)[0] == (sha256(SECOND), False, "copying")
        file.write_bytes(THIRD)  # the copy that waits holds what is gone from the file
        looked(watcher)
    assert [k[1] for k in kept(lab, ref)] == [True, True, True]
    assert copy_at(lab, SECOND).read_bytes() == SECOND


def test_a_version_left_copying_is_copied_when_next_opened(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", FIRST)

    def not_now(self: Reader, *args: Any) -> None:
        raise reader_module.NotNow("not yet")

    with monkeypatch.context() as patch, watching(lab) as watcher:
        patch.setattr(Reader, "flush", not_now)
        rewrite(watcher, file, SECOND)
    assert kept(lab, ref)[0] == (sha256(SECOND), False, "copying")
    assert not [name for name in copies(lab) if name.endswith(".part")]
    with watching(lab) as watcher:
        watcher.catch_up()
    assert kept(lab, ref)[0] == (sha256(SECOND), True, None)


def test_no_turn_waits_for_a_flush(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    real = Reader.flush
    release = threading.Event()

    def flush(self: Reader, *args: Any) -> None:
        release.wait(60)
        real(self, *args)

    with watching(lab) as watcher:
        monkeypatch.setattr(Reader, "flush", flush)
        try:
            period = watcher.begin()
            file.write_bytes(SECOND)
            watcher.end(period)
            changes = watcher.finish_later(period).result(timeout=30)
            assert [path for path, _ in changes.files] == ["files1/h.dbn"]
            assert kept(lab, ref)[0] == (sha256(SECOND), False, "copying")
        finally:
            release.set()
        looked(watcher)  # which waits for the names
    assert kept(lab, ref)[0] == (sha256(SECOND), True, None)


def test_what_is_kept_already_is_not_flushed_again(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = Reader.flush
    flushed: list[int] = []

    def flush(self: Reader, *args: Any) -> None:
        flushed.append(1)
        real(self, *args)

    monkeypatch.setattr(Reader, "flush", flush)
    ref, file = lab.add("h.dbn", FIRST)
    assert len(flushed) == 1
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        assert len(flushed) == 2
        rewrite(watcher, file, FIRST)  # back to what is kept
        os.utime(file, ns=(1, time.time_ns() + 5_000_000_000))
        looked(watcher)  # touched
    lab.add("again.dbn", SECOND)  # the bytes of another file's version
    assert len(flushed) == 2
    assert kept(lab, ref)[0] == (sha256(FIRST), True, None)


def test_nothing_that_was_not_flushed_is_put_in_place(lab: Lab) -> None:
    store = Snapshots(lab.project.folder)
    name = store._name()
    assert name is not None
    (lab.project.folder / ".isd" / "snapshots" / name).write_bytes(FIRST)
    copy = store.put(snapshots.Copy(sha256(FIRST), len(FIRST), name))
    assert copy.why_not == "failed" and not copy_at(lab, FIRST).exists()


@pytest.mark.parametrize("storage", ["project", "external"])
def test_a_rows_path_does_not_lead_out_of_its_folder(lab: Lab, storage: str) -> None:
    lab.add("h.dbn", FIRST)
    data = b"not the project's\n"
    if storage == "project":
        (lab.project.folder.parent / "away.txt").write_bytes(data)
        path = "../away.txt"
    else:
        jobs = job_outputs(lab.projects.data_dir, lab.number).resolve()
        jobs.mkdir(parents=True, exist_ok=True)
        away = lab.tmp.resolve() / "away.txt"
        away.write_bytes(data)
        path = f"{jobs}/{os.path.relpath(away, jobs)}"
    with lab.project.store.transaction({"kind": "studio"}, "test") as tx:
        tx.db.execute(
            "INSERT INTO artifacts"
            "(experiment_id, name, kind, path, storage, state, hash, created) "
            "SELECT MAX(id), 'x', 'report', ?, ?, 'present', ?, '' FROM experiments",
            (path, storage, sha256(data)),
        )
        tx.changed(f"isd://{lab.uuid}/dataset/1", "x")
    with watching(lab) as watcher:
        watcher.catch_up()
    assert not copy_at(lab, data).exists()


def test_what_is_owed_waits_while_no_process_is_asked(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab.add("h.dbn", FIRST)
    lab.add("i.dbn", SECOND)
    shutil.rmtree(lab.project.folder / ".isd" / "snapshots")
    real = Snapshots.copy_of
    calls: list[str] = []

    def once_not_now(self: Snapshots, *args: Any) -> Any:
        calls.append(args[2])
        if len(calls) == 1:
            raise reader_module.NotNow("not yet")
        return real(self, *args)

    monkeypatch.setattr(Snapshots, "copy_of", once_not_now)
    with watching(lab) as watcher:
        watcher.catch_up()
        watcher.catch_up()
    assert copy_at(lab, FIRST).exists() and copy_at(lab, SECOND).exists()


@posix
def test_a_copy_is_no_more_open_than_its_file(lab: Lab) -> None:
    secret = lab.project.folder / "private.dbn"
    secret.write_bytes(FIRST)
    secret.chmod(0o600)
    lab.content.save_experiment(
        lab.number, 1, "p", [("p", "report", secret)], actor=LOCAL
    )
    assert stat.S_IMODE(copy_at(lab, FIRST).stat().st_mode) == 0o600


@pytest.mark.parametrize("now", [b"x\n", b"six\nten\n"])
def test_an_earlier_text_of_a_file_no_longer_has_no_more(lab: Lab, now: bytes) -> None:
    before = b"one\ntwo\n"
    ref, file = lab.add("run.log", before)
    with watching(lab) as watcher:
        rewrite(watcher, file, now)
    body = _answer(test_text_api.ask(lab, f"{ref}?v={sha256(before)}"))
    assert body["state"] == "stale" and "more" not in body


def test_a_copy_that_is_being_written_is_not_swept(lab: Lab) -> None:
    store = Snapshots(lab.project.folder)
    name = store._name()
    assert name is not None
    unfinished = lab.project.folder / ".isd" / "snapshots" / name
    unfinished.write_bytes(b"half")
    store.sweep(set())
    assert unfinished.exists()


def test_a_copy_is_put_in_place_with_the_lock_held(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = Snapshots.put
    held: list[bool] = []

    def put(self: Snapshots, copy: snapshots.Copy) -> snapshots.Copy:
        held.append(self.lock._is_owned())  # type: ignore[attr-defined]
        return real(self, copy)

    monkeypatch.setattr(Snapshots, "put", put)
    _, file = lab.add("h.dbn", FIRST)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
    assert len(held) >= 2 and all(held)


def test_a_dropped_copy_is_removed_only_once_the_drop_is_committed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, file = lab.add("h.dbn", FIRST)
    database = lab.project.folder / ".isd" / "studio.sqlite3"
    real = Snapshots.remove
    rows: list[bool] = []

    def remove(self: Snapshots, content: str) -> None:
        with contextlib.closing(
            sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)
        ) as other:  # what is committed, as another connection sees it
            found = other.execute("SELECT 1 FROM kept WHERE content=?", (content,))
            rows.append(found.fetchone() is not None)
        real(self, content)

    monkeypatch.setattr(Snapshots, "remove", remove)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
        monkeypatch.setattr(snapshots, "STORE_LIMIT", 0)
        rewrite(watcher, file, THIRD)
    assert rows == [False]


class _InTheCloud:
    """What ``stat`` says of a file whose content is not on this computer."""

    def __init__(self, status: os.stat_result, flags: int, attributes: int) -> None:
        self._status = status
        self.st_flags, self.st_file_attributes = flags, attributes

    def __getattr__(self, name: str) -> Any:
        return getattr(self._status, name)


@pytest.mark.parametrize(
    ("flags", "attributes"), [(0x40000000, 0), (0, 0x1000), (0, 0x400000)]
)
def test_a_copy_that_is_only_in_the_cloud_is_not_opened(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, flags: int, attributes: int
) -> None:
    lab.add("h.dbn", FIRST)
    folder, real = lab.project.folder, snapshots._status

    def elsewhere(*args: Any) -> Any:
        return _InTheCloud(real(*args), flags, attributes)

    assert snapshots.present(folder, sha256(FIRST), len(FIRST))
    monkeypatch.setattr(snapshots, "_status", elsewhere)
    monkeypatch.setattr(os, "open", _not_the_copy(os.open, sha256(FIRST)[9:]))
    assert not snapshots.present(folder, sha256(FIRST), len(FIRST))
    with pytest.raises(Lost), snapshots.opened(folder, sha256(FIRST), len(FIRST)):
        pass


def _not_the_copy(real: Any, rest: str) -> Any:
    def opening(path: Any, *args: Any, **kwargs: Any) -> Any:
        assert not str(path).endswith(rest), "a file in the cloud was opened"
        return real(path, *args, **kwargs)

    return opening


@pytest.mark.parametrize(
    ("on_disk", "asked_for"),
    [
        ("figures/a.dbn", "Figures/A.dbn"),
        ("figures/\u00e9t\u00e9.dbn", "figures/e\u0301te\u0301.dbn"),
        ("figures/e\u0301te\u0301.dbn", "figures/\u00e9t\u00e9.dbn"),
    ],
)
def test_a_file_is_registered_under_the_name_that_the_disk_has(
    lab: Lab, on_disk: str, asked_for: str
) -> None:
    file = lab.project.folder / on_disk
    file.parent.mkdir()
    file.write_bytes(FIRST)
    given = lab.project.folder / asked_for
    if not given.is_file():
        pytest.skip("this disk tells the two spellings apart")
    _, (number,) = lab.content.save_experiment(
        lab.number, 1, "c", [("a", "report", given)], actor=LOCAL
    )
    ref = f"isd://{lab.uuid}/artifact/{number}"
    assert lab.content.artifact(lab.number, number)["path"] == str(file)
    with watching(lab) as watcher:
        rewrite(watcher, file, SECOND)
    assert rows_of(lab, ref) == [1, 1]


def test_room_is_made_without_asking_the_disk_where_the_rows_say_enough(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab.add("h.dbn", FIRST)
    asked_of: list[str] = []

    def asks(_: Path, content: str) -> bool:
        asked_of.append(content)
        return False

    monkeypatch.setattr(snapshots, "_there", asks)
    monkeypatch.setattr(snapshots, "STORE_LIMIT", 1)  # the kept copies pass it
    with lab.project.store.read() as db:
        assert snapshots.make_room(db, lab.project.folder) == []
    assert asked_of == []


def test_what_is_owed_is_told_without_opening_the_folders_of_each_copy(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab.add("h.dbn", FIRST)
    monkeypatch.setattr(snapshots, "_folder", None)  # to call it fails
    with lab.project.store.read() as db:
        assert snapshots.owed(db, lab.project.folder, lab.uuid) == []


def test_nothing_stays_copying_after_the_watcher_that_was_to_copy_it(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    with monkeypatch.context() as patch:
        patch.setattr(Watcher, "name_copies", lambda self: None)
        with watching(lab) as watcher:
            file.write_bytes(SECOND)
            watcher.look()
            file.write_bytes(THIRD)
            watcher.look()
    with watching(lab) as watcher:
        watcher.catch_up()
    assert kept(lab, ref) == [
        (sha256(THIRD), True, None),
        (sha256(SECOND), False, "failed"),
        (sha256(FIRST), True, None),
    ]


def test_nothing_stays_copying_where_naming_fails(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    with watching(lab) as watcher:
        real = Watcher._name

        def fails(self: Watcher, flushed: Any) -> None:
            monkeypatch.setattr(Watcher, "_name", real)
            raise sqlite3.OperationalError("database or disk is full")

        monkeypatch.setattr(Watcher, "_name", fails)
        rewrite(watcher, file, SECOND)
    assert kept(lab, ref)[0] == (sha256(SECOND), False, "failed")


@posix
def test_an_import_does_not_copy_through_a_folder_swapped_for_a_link(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    inside = lab.project.folder / "tables"
    outside = lab.tmp / "private"
    for folder, value in ((inside, "GGGAAACCC"), (outside, "GGGAAACCG")):
        folder.mkdir()
        (folder / "t.csv").write_text(f"id,sequence,other\nq,{value},x\n")
    private = (outside / "t.csv").read_bytes()
    real: Callable[..., snapshots.Copy] = lab.project.kept.copy_once

    def swapped(*args: Any) -> snapshots.Copy:
        inside.rename(lab.tmp / "moved")
        inside.symlink_to(outside)
        return real(*args)

    monkeypatch.setattr(lab.project.kept, "copy_once", swapped)
    lab.content.import_dataset(lab.number, path=inside / "t.csv", actor=LOCAL)
    assert not copy_at(lab, private).exists()


def test_a_store_that_cannot_be_written_leaves_no_unfinished_copy(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, file = lab.add("h.dbn", FIRST)
    with monkeypatch.context() as patch:
        patch.setattr(Watcher, "name_copies", lambda self: None)
        with watching(lab) as watcher:
            file.write_bytes(SECOND)
            watcher.look()
    part = lab.project.folder / ".isd" / "snapshots" / ("a" * 24 + ".part")
    part.write_bytes(b"half")

    def full(*_: object, **__: object) -> object:
        raise sqlite3.OperationalError("database or disk is full")

    monkeypatch.setattr(lab.project.store, "writing_versions", full)
    with watching(lab) as watcher:
        watcher.catch_up()
    assert not part.exists()


def test_a_copy_found_damaged_is_made_again_at_the_next_opening(lab: Lab) -> None:
    ref, file = lab.add("h.dbn", FIRST)
    copy_at(lab, FIRST).write_bytes(b"x" * len(FIRST))
    file.write_bytes(SECOND)
    assert shown(lab, f"{ref}?v={sha256(FIRST)}")[0] == "gone"  # found by a read
    file.write_bytes(FIRST)
    with watching(lab) as watcher:
        watcher.catch_up()
    assert copy_at(lab, FIRST).read_bytes() == FIRST


def test_the_contents_of_few_files_and_of_many_are_told_alike(lab: Lab) -> None:
    files = [lab.add(f"{n}.dbn", data)[1] for n, data in enumerate((FIRST, SECOND))]
    paths = [file.relative_to(lab.project.folder).as_posix() for file in files]
    others = [f"not/{n}.dbn" for n in range(600)]
    with lab.project.store.read() as db:
        few = file_contents(db, lab.uuid, paths)
        assert file_contents(db, lab.uuid, [*others, *paths]) == few
        assert file_contents(db, lab.uuid, paths[1:]) == {paths[1]: few[paths[1]]}
    assert [few[path].content for path in paths] == [sha256(FIRST), sha256(SECOND)]
