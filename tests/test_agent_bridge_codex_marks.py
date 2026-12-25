"""The marks of Codex threads that have had no turn (review of pull request 174, N1).

``tests/test_agent_bridge_codex_threads.py`` has the behaviour through the adapter. These are
the store's own rules: which names a mark may have, what a mark must hold to be believed, and
what the service removes when it starts.
"""

import os
import sys
import time
from pathlib import Path

import pytest
from agent_bridge_codex_support import FakeCodex, cleanup
from agent_bridge_contract import secrets, spec
from agent_bridge_process_support import scenario

from isd_agent_bridge.codex.unused import KEEP, MAX_NAME, UnusedThreads

ID = "019a1b2c-3d4e-7f50-8a9b-0c1d2e3f4a5b"


def test_a_mark_is_written_read_and_removed(tmp_path: Path) -> None:
    marks = UnusedThreads(tmp_path)
    assert not marks.is_marked(ID)
    assert marks.mark(ID)
    assert marks.is_marked(ID)
    assert not marks.is_marked(ID + "x")  # a mark is for one thread
    marks.clear(ID)
    assert not marks.is_marked(ID)
    marks.clear(ID)  # nothing to remove: no error


@pytest.mark.parametrize("native_id", ["", "x" * (MAX_NAME + 1), "a\ud800b"])
def test_an_id_that_cannot_name_a_file_has_no_mark(
    tmp_path: Path, native_id: str
) -> None:
    marks = UnusedThreads(tmp_path)
    assert marks.path(native_id) is None
    assert not marks.mark(native_id)
    assert not marks.is_marked(native_id)
    marks.clear(native_id)


@pytest.mark.parametrize(
    "native_id", ["../escape", "a/b", "a\\b", "..", ".", "é", "a b", "A"]
)
def test_an_id_never_names_a_file_outside_the_folder(
    tmp_path: Path, native_id: str
) -> None:
    marks = UnusedThreads(tmp_path)
    path = marks.path(native_id)
    assert path is not None
    assert path.parent == marks.directory
    assert path.name not in ("", ".", "..")
    assert not path.name.startswith(".")  # a leading dot is a temporary's
    assert marks.mark(native_id)
    assert marks.is_marked(native_id)
    assert not (tmp_path / "escape").exists()


def test_two_ids_never_share_a_file(tmp_path: Path) -> None:
    marks = UnusedThreads(tmp_path)
    assert marks.path("a%2fb") != marks.path("a/b")
    assert marks.path("a.b") != marks.path("a_b")


def test_the_sweep_removes_what_is_older_than_the_keep(tmp_path: Path) -> None:
    now = time.time()
    clock = [now]
    marks = UnusedThreads(tmp_path, clock=lambda: clock[0])
    assert marks.mark("old")
    assert marks.mark("new")
    old = marks.path("old")
    assert old is not None
    os.utime(old, (now - KEEP - 60, now - KEEP - 60))
    assert marks.sweep() == 1
    assert not marks.is_marked("old")
    assert marks.is_marked("new")
    assert marks.sweep() == 0
    clock[0] = now + KEEP + 60
    assert marks.sweep() == 1  # the other one has grown old too


def test_a_sweep_of_a_folder_that_is_not_there_is_nothing(tmp_path: Path) -> None:
    assert UnusedThreads(tmp_path / "nowhere").sweep() == 0


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX file modes")
def test_a_mark_that_is_not_the_owners_or_is_open_to_others_is_not_believed(
    tmp_path: Path,
) -> None:
    marks = UnusedThreads(tmp_path)
    assert marks.mark(ID)
    path = marks.path(ID)
    assert path is not None
    path.chmod(0o666)
    assert not marks.is_marked(ID)
    path.chmod(0o600)
    assert marks.is_marked(ID)


@scenario
async def test_a_thread_that_is_not_stored_is_given_no_mark(tmp_path: Path) -> None:
    # an ephemeral thread is never resumed, so a mark would never be asked for
    fake = FakeCodex(tmp_path, environment={"FAKE_CODEX_EPHEMERAL": "1"})
    info = await fake.adapter.start(spec(tmp_path), secrets())
    try:
        assert info.resumable is False
        assert not fake.adapter.threads.directory.exists() or not any(
            fake.adapter.threads.directory.iterdir()
        )
    finally:
        await fake.adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_the_service_removes_marks_past_their_keep_when_it_starts(
    tmp_path: Path,
) -> None:
    fake = FakeCodex(tmp_path)
    first = await fake.adapter.start(spec(tmp_path), secrets())
    await fake.adapter.close(first.session_id)
    mark = fake.adapter.threads.path(first.native_id)
    assert mark is not None
    old = time.time() - KEEP - 3600
    os.utime(mark, (old, old))
    later = FakeCodex(tmp_path)
    try:
        second = await later.adapter.start(spec(tmp_path), secrets())  # recovers first
        assert not mark.exists()
        assert later.adapter.threads.is_marked(second.native_id)
        await later.adapter.close(second.session_id)
    finally:
        cleanup(later)
        cleanup(fake)
