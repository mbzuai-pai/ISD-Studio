"""A project's permission settings on disk and the snapshot made from them (ADR 0006,
sections 5, 6 and 8)."""

import asyncio
import json
import os
import stat
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Any

import pytest

from isd_studio import service_secret
from isd_studio.policy.decide import decide
from isd_studio.policy.model import Allow, Ask, Call, Deny, Grant, SessionRecord
from isd_studio.policy.state import (
    VIEW,
    Draft,
    Lapsed,
    Resumed,
    SettingsRefused,
    SettingsStore,
)
from isd_studio.session_tokens import TokenService
from isd_studio.workspace.registry import Registry
from isd_workspace_protocol import Actor, ResourceRef

PROJECT = "6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"
ANOTHER = "0b2c4d6e-8f10-4a19-9d7e-3c5b6f1e2a40"
JOB = Grant("jobs.submit", "models.predict")
POSIX = os.name != "nt"


@pytest.fixture
def registry(private_data_directory: Path, tmp_path: Path) -> Registry:
    registry = Registry(private_data_directory)
    for name, uuid in (("Thesis", PROJECT), ("Other", ANOTHER)):
        (tmp_path / name).mkdir()
        registry.new_project(name, uuid, tmp_path / name, "k7m2q9xd")
    return registry


@pytest.fixture
def store(registry: Registry) -> SettingsStore:
    return SettingsStore(registry)


@pytest.fixture
def file(private_data_directory: Path) -> Path:
    return private_data_directory / "permissions" / f"{PROJECT}.json"


def session(store: SettingsStore, session_id: str = "s1") -> SessionRecord | None:
    return store.snapshot().sessions.get(session_id)


def grant(store: SettingsStore, session_id: str = "s1", project: str = PROJECT) -> None:
    store.change(project, lambda d: d.set_grants(session_id, frozenset({VIEW, JOB})))


def written(file: Path) -> dict[str, Any]:
    document = json.loads(file.read_bytes())
    assert isinstance(document, dict)
    return document


def given(store: SettingsStore) -> dict[str, Any]:
    """What a grant that is given now is given for."""
    entry = store.read(PROJECT).entry
    return {"folder": str(entry.folder), "forgets": entry.forgets}


def refused(act: Callable[[], object]) -> str:
    with pytest.raises(SettingsRefused) as raised:
        act()
    return raised.value.code


def test_a_project_with_no_file_has_the_defaults_and_reading_writes_none(
    store: SettingsStore, file: Path
) -> None:
    read = store.read(PROJECT)
    assert (read.held.new_session_preset, read.held.full_allowed) == ("project", False)
    assert read.held.sessions == {}
    snapshot = store.snapshot()
    assert dict(snapshot.sessions) == {} and snapshot.unreadable == frozenset()
    assert not file.exists()


def test_a_session_started_inside_studio_may_see_the_view_and_nothing_more(
    store: SettingsStore, file: Path
) -> None:
    store.start_session(PROJECT, "s1")
    assert session(store) == SessionRecord(
        "s1", PROJECT, "project", frozenset({VIEW}), closed=False
    )
    assert written(file) == {
        "schema": 1,
        "full_allowed": False,
        "sessions": {
            "s1": {
                "origin": "internal",
                "preset": "project",
                "grants": [{"operation": "workspace.view", **given(store)}],
            }
        },
    }
    if POSIX:
        assert stat.S_IMODE(file.stat().st_mode) == 0o600
        assert stat.S_IMODE(file.parent.stat().st_mode) == 0o700
    assert [p.name for p in file.parent.iterdir() if p.suffix == ".tmp"] == []


def test_resuming_a_session_keeps_what_it_has(store: SettingsStore) -> None:
    store.change(PROJECT, lambda d: d.set_default_preset("ask"))
    store.start_session(PROJECT, "s1")
    store.change(PROJECT, lambda d: d.set_grants("s1", frozenset({JOB})))
    store.change(PROJECT, lambda d: d.set_default_preset(None))
    store.start_session(PROJECT, "s1")
    held = session(store)
    assert held is not None and (held.preset, held.grants) == ("ask", frozenset({JOB}))


def test_what_this_version_does_not_know_is_written_back(
    store: SettingsStore, file: Path
) -> None:
    store.start_session(PROJECT, "s1")
    document = written(file)
    document["later"] = {"a": [1]}
    document["sessions"]["s1"]["note"] = "kept"
    document["sessions"]["s1"]["grants"][0]["since"] = "then"
    file.write_text(json.dumps(document))
    grant(store)
    after = written(file)
    assert after["later"] == {"a": [1]} and after["sessions"]["s1"]["note"] == "kept"
    assert after["sessions"]["s1"]["grants"] == [
        {"operation": "jobs.submit", "scope": "models.predict", **given(store)},
        {"operation": "workspace.view", "since": "then", **given(store)},
    ]


DAMAGE: dict[str, Callable[[dict[str, Any]], object]] = {
    "not JSON": lambda d: b'{"schema": 1,',
    "not UTF-8": lambda d: b"\xff\xfe\x00",
    "nested too deeply": lambda d: b"[" * 100_000,
    "not an object": lambda d: [],
    "no schema": lambda d: {**d, "schema": None},
    "a schema that is text": lambda d: {**d, "schema": "1"},
    "schema nought": lambda d: {**d, "schema": 0},
    "full allowed for no folder": lambda d: {**d, "full_allowed": True},
    "full chosen for no folder": lambda d: recorded(d, preset="full"),
    "a grant for no folder": lambda d: recorded(
        d, grants=[{"operation": "x", "forgets": 0}]
    ),
    "a grant's forgets as text": lambda d: recorded(
        d, grants=[{"operation": "x", "folder": "/f", "forgets": "0"}]
    ),
    "trust for no folder": lambda d: {**d, "trust": {"files": {}}},
    "started again at no time": lambda d: {**d, "begun_again": "then"},
    "full_allowed as text": lambda d: {**d, "full_allowed": "yes"},
    "sessions as a list": lambda d: {**d, "sessions": []},
    "a session as text": lambda d: {**d, "sessions": {"s1": "project"}},
    "a session with no preset": lambda d: {**d, "sessions": {"s1": {"origin": "x"}}},
    "grants as text": lambda d: {
        **d,
        "sessions": {"s1": {"origin": "internal", "preset": "ask", "grants": "all"}},
    },
    "a grant with no operation": lambda d: {
        **d,
        "sessions": {"s1": {"origin": "internal", "preset": "ask", "grants": [{}]}},
    },
    "a time that is none": lambda d: timed(d, "yesterday"),
    "a time with no zone": lambda d: timed(d, "2026-06-01T12:00:00"),
    "a time that is a number": lambda d: timed(d, 1780315200),
    "trust as text": lambda d: {**d, "trust": "yes"},
    "trust with no files": lambda d: {**d, "trust": {}},
    "a hash that is a number": lambda d: {
        **d,
        "trust": {"files": {".mcp.json": 1}, "folder": "/f"},
    },
}


def recorded(document: dict[str, Any], **changed: object) -> dict[str, Any]:
    record = {"origin": "external", "preset": "ask", "grants": [], **changed}
    return {**document, "sessions": {"s1": record}}


def timed(document: dict[str, Any], made: object) -> dict[str, Any]:
    return recorded(document, made=made)


def assert_gives_nothing(store: SettingsStore, file: Path, code: str) -> None:
    """The project's file, as it is now, admits no session and is not written over."""
    before = file.read_bytes() if file.is_file() else None
    snapshot = store.snapshot()
    assert snapshot.unreadable == {PROJECT}
    assert "s1" not in snapshot.sessions and "far" in snapshot.sessions
    assert refused(lambda: store.read(PROJECT)) == code
    assert refused(lambda: store.start_session(PROJECT, "s2")) == code
    assert (
        refused(lambda: store.change(PROJECT, lambda d: d.set_full_allowed(False)))
        == code
    )
    if before is not None:
        assert file.read_bytes() == before


@pytest.mark.parametrize("damage", sorted(DAMAGE))
def test_a_damaged_file_admits_no_session_and_is_left_as_it_is(
    store: SettingsStore, file: Path, damage: str
) -> None:
    store.start_session(PROJECT, "s1")
    store.start_session(ANOTHER, "far")
    assert session(store) is not None
    changed = DAMAGE[damage](written(file))
    file.write_bytes(
        changed if isinstance(changed, bytes) else json.dumps(changed).encode()
    )
    assert_gives_nothing(store, file, "settings_damaged")


@pytest.mark.parametrize("schema", [2, 99])
def test_a_newer_studios_file_admits_no_session_and_is_left_as_it_is(
    store: SettingsStore, file: Path, schema: int
) -> None:
    store.start_session(PROJECT, "s1")
    store.start_session(ANOTHER, "far")
    file.write_text(json.dumps({"schema": schema, "sessions": "another shape"}))
    assert_gives_nothing(store, file, "settings_newer")


@pytest.mark.skipif(not POSIX, reason="links and pipes")
@pytest.mark.parametrize("kind", ["a link", "a pipe", "a folder", "too large"])
def test_only_a_file_of_a_sensible_size_is_read(
    store: SettingsStore, file: Path, tmp_path: Path, kind: str
) -> None:
    store.start_session(PROJECT, "s1")
    store.start_session(ANOTHER, "far")
    whole = file.read_bytes()
    assert session(store) is not None
    file.unlink()
    if kind == "a link":
        (tmp_path / "elsewhere.json").write_bytes(whole)
        file.symlink_to(tmp_path / "elsewhere.json")
    elif kind == "a pipe":
        os.mkfifo(file)  # opening it would wait for a writer
    elif kind == "a folder":
        file.mkdir()
    else:
        file.write_bytes(whole + b" " * (8 * 1024 * 1024))
    assert_gives_nothing(store, file, "settings_damaged")


def test_a_file_that_is_repaired_or_deleted_is_read_again(
    store: SettingsStore, file: Path
) -> None:
    store.start_session(PROJECT, "s1")
    whole = file.read_bytes()
    file.write_bytes(b"{")
    assert store.snapshot().unreadable == {PROJECT}
    file.write_bytes(whole)
    assert session(store) is not None and store.snapshot().unreadable == frozenset()
    file.unlink()
    assert session(store) is None and store.snapshot().unreadable == frozenset()


def test_a_change_in_one_service_is_in_the_others_next_snapshot(
    store: SettingsStore, registry: Registry, file: Path
) -> None:
    other = SettingsStore(Registry(registry.data_dir))
    other.start_session(PROJECT, "s1")
    assert session(store) is not None
    version = store.snapshot().version
    assert store.snapshot().version == version  # nothing changed, nothing new
    other.change(PROJECT, lambda d: d.set_preset("s1", "ask"))
    held = session(store)
    assert held is not None and held.preset == "ask"
    assert store.snapshot().version > version
    # written in place and of the same length, as no Studio does: the times tell
    text = file.read_text()
    status = file.stat()
    file.write_text(text.replace('"ask"', '"xyz"'))
    os.utime(file, ns=(status.st_atime_ns, status.st_mtime_ns + 1))
    held = session(store)
    assert held is not None and held.preset == "xyz"  # which ``decide`` refuses


def test_writers_at_the_same_moment_lose_nothing(registry: Registry) -> None:
    stores = [SettingsStore(Registry(registry.data_dir)) for _ in range(4)]

    def start(number: int) -> None:
        for one in range(8):
            stores[number].start_session(PROJECT, f"s{number}-{one}")

    with ThreadPoolExecutor(4) as pool:
        for done in [pool.submit(start, number) for number in range(4)]:
            done.result(timeout=30)  # a writer's error is raised here
    assert len(stores[0].snapshot().sessions) == 32


def test_a_change_that_fails_writes_nothing(store: SettingsStore, file: Path) -> None:
    store.start_session(PROJECT, "s1")
    before = file.read_bytes()

    def half(draft: Draft) -> None:
        draft.set_preset("s1", "read-only")
        raise KeyError("then something goes wrong")

    with pytest.raises(KeyError):
        store.change(PROJECT, half)
    assert file.read_bytes() == before
    held = session(store)
    assert held is not None and held.preset == "project"


def test_nothing_is_written_that_this_version_could_not_read(
    store: SettingsStore, file: Path
) -> None:
    store.start_session(PROJECT, "s1")
    before = file.read_bytes()
    with pytest.raises(Exception, match="full_allowed"):
        store.change(PROJECT, lambda d: d.set_full_allowed("yes"))  # type: ignore[arg-type]
    assert file.read_bytes() == before


@pytest.mark.skipif(not POSIX, reason="a full disk is made with a resource limit")
def test_a_write_that_the_disk_refuses_leaves_the_file_whole(
    store: SettingsStore, file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store.start_session(PROJECT, "s1")
    before = file.read_bytes()

    def full(*args: Any) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(service_secret._PosixFolder, "replace", full)
    assert (
        refused(lambda: store.change(PROJECT, lambda d: d.set_preset("s1", "ask")))
        == "settings_not_written"
    )
    assert file.read_bytes() == before
    assert [p.name for p in file.parent.iterdir() if p.suffix == ".tmp"] == []


def test_a_forget_takes_the_grants_at_once_and_keeps_the_presets(
    store: SettingsStore, registry: Registry, file: Path
) -> None:
    store.change(PROJECT, lambda d: d.set_default_preset("ask"))
    store.start_session(PROJECT, "s1")
    grant(store)
    entry = store.read(PROJECT).entry
    registry.forget(entry.project_id)
    assert session(store) is None
    assert refused(lambda: store.read(PROJECT)) == "project_unknown"
    assert refused(lambda: store.start_session(PROJECT, "s2")) == "project_unknown"
    registry.relocate(entry.project_id, entry.folder)  # opened again
    held = session(store)
    assert held is not None and (held.preset, held.grants) == ("ask", frozenset())
    read = store.read(PROJECT).held
    assert read.sessions["s1"].lapsed == (Lapsed(JOB, None), Lapsed(VIEW, None))
    assert read.new_session_preset == "ask"
    store.change(PROJECT, lambda d: d.set_default_preset("read-only"))  # any write
    assert len(written(file)["sessions"]["s1"]["grants"]) == 2  # erases nothing
    held = session(store)
    assert held is not None and held.grants == frozenset()
    grant(store)  # allowed again
    assert store.read(PROJECT).held.sessions["s1"].lapsed == ()
    held = session(store)
    assert held is not None and held.grants == {VIEW, JOB}


def loosened(store: SettingsStore) -> Path:
    """A session with ``full`` and two grants in a trusted folder; the folder."""
    store.change(PROJECT, lambda d: d.set_full_allowed(True))
    store.start_session(PROJECT, "s1")
    grant(store)
    store.change(PROJECT, lambda d: d.set_preset("s1", "full"))
    held = session(store)
    assert held is not None and (held.preset, held.grants) == (
        "full",
        frozenset({VIEW, JOB}),
    )
    return store.read(PROJECT).entry.folder


def test_what_loosens_holds_only_in_the_folder_it_was_given_for(
    store: SettingsStore, registry: Registry, tmp_path: Path
) -> None:
    was = loosened(store)
    (tmp_path / "moved").mkdir()
    registry.relocate(store.read(PROJECT).entry.project_id, tmp_path / "moved")
    held = session(store)
    assert held is not None and (held.preset, held.grants) == ("project", frozenset())
    read = store.read(PROJECT).held
    assert (read.full_allowed, read.full_was) == (False, str(was))
    assert read.sessions["s1"].full_was == str(was)
    assert read.sessions["s1"].lapsed == (
        Lapsed(JOB, str(was)),
        Lapsed(VIEW, str(was)),
    )
    store.change(PROJECT, lambda d: d.set_full_allowed(True))  # allowed here too
    held = session(store)
    assert held is not None and held.preset == "project"  # asked for again


def test_a_write_after_a_move_erases_nothing(
    store: SettingsStore, registry: Registry, tmp_path: Path
) -> None:
    was = loosened(store)
    project_id = store.read(PROJECT).entry.project_id
    (tmp_path / "moved").mkdir()
    registry.relocate(project_id, tmp_path / "moved")
    store.change(PROJECT, lambda d: d.set_default_preset("ask"))
    store.start_session(PROJECT, "s1")
    registry.relocate(project_id, was)  # back where it was given
    held = session(store)
    assert held is not None and (held.preset, held.grants) == (
        "full",
        frozenset({VIEW, JOB}),
    )


# what new sessions are set to start with, and what that is in force as
STARTS = [(None, "project"), ("ask", "ask"), ("read-only", "read-only")]


@pytest.mark.parametrize(("default", "start"), STARTS)
def test_turning_full_off_gives_its_sessions_what_new_ones_start_with(
    store: SettingsStore, default: str | None, start: str
) -> None:
    loosened(store)
    store.change(PROJECT, lambda d: d.set_default_preset(default))
    store.change(PROJECT, lambda d: d.set_full_allowed(False))
    assert store.read(PROJECT).held.sessions["s1"].preset == start
    # it is written for the session: a later default does not move it
    store.change(PROJECT, lambda d: d.set_default_preset(None))
    held = session(store)
    assert held is not None and held.preset == start


@pytest.mark.parametrize(("default", "start"), STARTS)
def test_full_chosen_for_another_folder_gives_what_new_sessions_start_with(
    store: SettingsStore,
    registry: Registry,
    tmp_path: Path,
    default: str | None,
    start: str,
) -> None:
    loosened(store)
    store.change(PROJECT, lambda d: d.set_default_preset(default))
    (tmp_path / "moved").mkdir()
    registry.relocate(store.read(PROJECT).entry.project_id, tmp_path / "moved")
    held = session(store)
    assert held is not None and held.preset == start
    read = store.read(PROJECT).held
    assert (read.sessions["s1"].preset, read.preset_of("s1")) == ("full", start)


def test_locate_by_the_person_takes_what_was_given_to_the_new_folder(
    store: SettingsStore, registry: Registry, tmp_path: Path
) -> None:
    was = loosened(store)
    (tmp_path / "moved").mkdir()
    entry = registry.relocate(store.read(PROJECT).entry.project_id, tmp_path / "moved")
    store.carry(PROJECT, was)
    held = session(store)
    assert held is not None and (held.preset, held.grants) == (
        "full",
        frozenset({VIEW, JOB}),
    )
    read = store.read(PROJECT).held
    assert (read.full_was, read.sessions["s1"].full_was) == (None, None)
    assert read.sessions["s1"].lapsed == ()
    assert read.full_allowed and entry.folder != was


def test_locate_carries_only_what_held_where_the_project_was_listed(
    store: SettingsStore, registry: Registry, tmp_path: Path
) -> None:
    loosened(store)
    project_id = store.read(PROJECT).entry.project_id
    for name in ("elsewhere", "again"):
        (tmp_path / name).mkdir()
    # the list followed a folder that nobody pointed at; the person locates it after that
    between = registry.relocate(project_id, tmp_path / "elsewhere").folder
    registry.relocate(project_id, tmp_path / "again")
    store.carry(PROJECT, between)
    held = session(store)
    assert held is not None and (held.preset, held.grants) == ("project", frozenset())


def test_full_holds_only_while_the_project_allows_it(
    store: SettingsStore, file: Path
) -> None:
    store.start_session(PROJECT, "s1")
    store.change(PROJECT, lambda d: d.set_preset("s1", "full"))
    held = session(store)
    assert held is not None and held.preset == "project"
    store.change(PROJECT, lambda d: d.set_full_allowed(True))
    held = session(store)
    assert held is not None and held.preset == "full"
    store.change(PROJECT, lambda d: d.set_full_allowed(False))
    assert written(file)["sessions"]["s1"]["preset"] == "project"
    store.change(PROJECT, lambda d: d.set_full_allowed(True))
    held = session(store)
    assert held is not None and held.preset == "project"  # it does not come back


@pytest.mark.parametrize(
    ("said", "starts_with"),
    [
        (None, "project"),
        ("project", "project"),
        ("ask", "ask"),
        ("read-only", "read-only"),
        ("full", "read-only"),
        ("stricter-than-that", "read-only"),
    ],
)
def test_a_default_that_is_not_known_starts_sessions_read_only(
    store: SettingsStore, file: Path, said: str | None, starts_with: str
) -> None:
    store.change(PROJECT, lambda d: d.set_default_preset(said))
    store.start_session(PROJECT, "s1")
    held = session(store)
    assert held is not None and held.preset == starts_with


def test_an_id_in_two_projects_files_is_neither(store: SettingsStore) -> None:
    store.start_session(PROJECT, "s1")
    store.change(  # as a file put there by hand would have it
        ANOTHER,
        lambda d: d.add_session(
            "s1", origin="internal", preset="ask", grants=frozenset()
        ),
    )
    store.start_session(ANOTHER, "far")
    assert set(store.snapshot().sessions) == {"far"}


def test_an_id_that_another_project_holds_is_not_taken_over(
    store: SettingsStore,
) -> None:
    store.start_session(PROJECT, "s1")
    assert refused(partial(store.start_session, ANOTHER, "s1")) == "session_id_taken"
    held = session(store)
    assert held is not None and (held.project, held.closed) == (PROJECT, False)
    assert store.read(ANOTHER).held.sessions == {}


def conversation(store: SettingsStore, project: str = PROJECT) -> None:
    """A session ``s1`` whose conversation is ``n1``, held back to ``ask`` with no view."""
    store.start_session(project, "s1")
    store.note_native(project, "s1", "n1")
    store.change(project, lambda d: d.set_preset("s1", "ask"))
    store.change(project, lambda d: d.set_grants("s1", frozenset()))


def test_a_conversation_with_a_record_goes_on_with_what_it_holds(
    store: SettingsStore,
) -> None:
    conversation(store)
    assert store.resume_session(PROJECT, "n1") == Resumed("s1", fork=False)
    held = session(store)
    assert held is not None and (held.preset, held.grants) == ("ask", frozenset())
    store.change(PROJECT, lambda d: d.revoke("s1"))
    assert store.resume_session(PROJECT, "n1") == Resumed("s1", fork=False)
    held = session(store)
    assert held is not None and held.closed


def test_each_name_that_a_conversation_has_had_finds_its_record(
    store: SettingsStore,
) -> None:
    conversation(store)
    store.note_native(PROJECT, "s1", "n2")  # the runtime put another in its place
    store.note_native(PROJECT, "s1", "n2")
    assert store.read(PROJECT).held.sessions["s1"].native == ("n1", "n2")
    for native in ("n1", "n2"):
        assert store.resume_session(PROJECT, native) == Resumed("s1", fork=False)


def test_a_resume_in_a_copy_has_an_id_of_its_own_the_defaults_and_a_fork(
    store: SettingsStore,
) -> None:
    conversation(store)
    before = session(store)
    resumed = store.resume_session(ANOTHER, "n1")
    assert resumed.fork and resumed.new and resumed.session_id != "s1"
    copy = session(store, resumed.session_id)
    assert copy is not None
    assert (copy.project, copy.preset, copy.grants) == (
        ANOTHER,
        "project",
        frozenset({VIEW}),
    )
    assert session(store) == before  # the original keeps its ID and what it holds
    # the fork is not recorded as the original's conversation, only under its own name
    assert store.read(ANOTHER).held.sessions[resumed.session_id].native == ()
    store.note_native(ANOTHER, resumed.session_id, "n1-forked")
    again = store.resume_session(ANOTHER, "n1-forked")
    assert again == Resumed(resumed.session_id, fork=False)
    assert store.resume_session(PROJECT, "n1") == Resumed("s1", fork=False)


def test_two_projects_that_resume_one_conversation_at_once_do_not_both_go_on_in_it(
    registry: Registry, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, second = (SettingsStore(Registry(registry.data_dir)) for _ in range(2))
    looked = threading.Event()
    real = first._elsewhere

    def slow(project: str) -> tuple[list[tuple[str, Any]], bool]:
        found = real(project)
        looked.set()
        time.sleep(0.3)  # the other service resumes meanwhile
        return found

    monkeypatch.setattr(first, "_elsewhere", slow)
    with ThreadPoolExecutor(2) as pool:
        one = pool.submit(first.resume_session, PROJECT, "n1")
        assert looked.wait(30)
        two = pool.submit(second.resume_session, ANOTHER, "n1")
        forks = [one.result(timeout=30).fork, two.result(timeout=30).fork]
    assert forks == [False, True]


@pytest.mark.parametrize(
    "spell",
    [
        str.upper,
        lambda one: one.replace("-", ""),
        "{{{}}}".format,
        "urn:uuid:{}".format,
    ],
)
def test_a_conversation_is_found_however_its_id_is_spelled(
    store: SettingsStore, spell: Callable[[str], str]
) -> None:
    named = "01999a3c-7b2e-7c41-9f0d-2a6b8c4d1e5f"
    store.start_session(PROJECT, "s1")
    store.note_native(PROJECT, "s1", named)
    store.change(PROJECT, lambda d: d.revoke("s1"))
    assert store.resume_session(PROJECT, spell(named)) == Resumed("s1", fork=False)
    assert store.resume_session(ANOTHER, spell(named)).fork


def test_a_conversation_from_elsewhere_that_nothing_holds_is_not_forked(
    store: SettingsStore,
) -> None:
    resumed = store.resume_session(PROJECT, "from-a-terminal")
    assert resumed.new and not resumed.fork
    held = session(store, resumed.session_id)
    assert held is not None and (held.preset, held.grants) == (
        "project",
        frozenset({VIEW}),
    )
    again = store.resume_session(PROJECT, "from-a-terminal")
    assert again == Resumed(resumed.session_id, fork=False, new=False)


def test_a_conversation_is_forked_where_another_project_cannot_be_read(
    store: SettingsStore, file: Path
) -> None:
    file.with_name(f"{ANOTHER}.json").parent.mkdir(exist_ok=True)
    store.start_session(PROJECT, "s1")
    file.with_name(f"{ANOTHER}.json").write_bytes(b"{")
    assert store.resume_session(PROJECT, "from-a-terminal").fork


def test_a_conversation_is_forked_where_another_project_s_records_were_set_aside(
    store: SettingsStore, file: Path
) -> None:
    store.start_session(ANOTHER, "s1")
    store.note_native(ANOTHER, "s1", "n1")
    file.with_name(f"{ANOTHER}.json").write_bytes(b"{")
    store.start_again(ANOTHER)
    assert store.resume_session(PROJECT, "n1").fork


@pytest.mark.parametrize("project", [PROJECT, ANOTHER])
def test_a_conversation_that_another_session_has_is_not_given_to_a_second(
    store: SettingsStore, project: str
) -> None:
    conversation(store)
    store.start_session(project, "s2")
    note = partial(store.note_native, project, "s2", "n1")
    assert refused(note) == "conversation_taken"  # a fork that came back unforked
    assert store.read(project).held.sessions["s2"].native == ()
    assert refused(partial(store.note_native, project, "gone", "n3")) == (
        "session_unknown"
    )


@pytest.mark.parametrize("native", ["", "x" * 257])
def test_a_conversation_has_a_name_of_a_sensible_length(
    store: SettingsStore, native: str
) -> None:
    store.start_session(PROJECT, "s1")
    with pytest.raises(ValueError, match="between 1 and 256"):
        store.note_native(PROJECT, "s1", native)
    assert store.read(PROJECT).held.sessions["s1"].native == ()


def test_a_leftover_of_a_crash_goes_with_a_later_write(
    store: SettingsStore, file: Path
) -> None:
    store.start_session(PROJECT, "s1")
    old = file.parent / f".settings-{'0' * 16}.tmp"
    new = file.parent / f".settings-{'1' * 16}.tmp"
    for leftover in (old, new):
        leftover.write_bytes(b"{")
    os.utime(old, ns=(0, 0))
    store.change(PROJECT, lambda d: d.set_preset("s1", "ask"))
    assert not old.exists() and new.exists()
    assert session(store) is not None


def test_a_folder_that_cannot_keep_the_files_private_is_not_an_empty_snapshot(
    store: SettingsStore, private_data_directory: Path
) -> None:
    (private_data_directory / "permissions").write_text("not a folder")
    with pytest.raises(service_secret.UnsafeLocation):
        store.snapshot()
    assert refused(lambda: store.read(PROJECT)) == "settings_not_private"
    assert refused(lambda: store.start_session(PROJECT, "s1")) == "settings_not_private"


# -- what the policy and the token service do with it


def asked(operation: str, project: str = PROJECT, session_id: str = "s1") -> Call:
    return Call(
        Actor(kind="agent", session=session_id),
        operation,
        project=project,
        project_known=True,
        scope="models.predict",
    )


def test_decide_reads_the_settings_as_they_are_now(store: SettingsStore) -> None:
    store.start_session(PROJECT, "s1")
    submit = asked("jobs.submit")
    assert isinstance(decide(submit, store.snapshot()), Ask)
    grant(store)
    assert decide(submit, store.snapshot()) == Allow()
    store.change(PROJECT, lambda d: d.set_preset("s1", "read-only"))
    assert decide(submit, store.snapshot()) == Deny("session_read_only")


def test_an_unreadable_project_is_not_said_to_have_ended_its_sessions(
    store: SettingsStore, file: Path
) -> None:
    store.start_session(PROJECT, "s1")
    file.write_bytes(b"{")
    snapshot = store.snapshot()
    assert decide(asked("workspace.state"), snapshot) == Deny("settings_unreadable")
    assert decide(asked("workspace.state", ANOTHER), snapshot) == Deny("session_closed")
    person = Call(
        Actor(kind="person"), "jobs.submit", project=PROJECT, project_known=True
    )
    assert decide(person, snapshot) == Allow()


def test_an_external_sessions_token_is_kept_while_the_file_cannot_be_read(
    store: SettingsStore, registry: Registry, file: Path, private_data_directory: Path
) -> None:
    store.change(
        PROJECT,
        lambda d: d.add_session(
            "outside",
            origin="external",
            preset="ask",
            grants=frozenset(),
            made=datetime.now(UTC),
        ),
    )
    tokens = TokenService(
        "http://127.0.0.1:4100",
        store.snapshot,
        lambda uuid: 0,
    )
    made = tokens.serve_external("outside", PROJECT)
    token = made.token.get_secret_value()
    content = made.file.read_bytes()
    whole = file.read_bytes()
    assert tokens.check(token) is not None
    file.write_bytes(b"{")
    assert tokens.check(token) is None
    assert made.file.read_bytes() == content
    file.write_bytes(whole)
    assert tokens.check(token) is not None
    store.change(PROJECT, lambda d: d.remove_session("outside"))  # revoked
    assert tokens.check(token) is None
    assert not made.file.exists()


def test_an_outside_session_that_does_not_say_when_it_was_made_has_ended(
    store: SettingsStore,
) -> None:
    store.change(
        PROJECT,
        lambda d: d.add_session(
            "outside", origin="external", preset="ask", grants=frozenset()
        ),
    )
    assert store.snapshot().sessions["outside"].closed
    assert store.standing_externals(PROJECT) == []


def test_an_internal_token_stands_for_the_settings_of_now(
    store: SettingsStore, file: Path
) -> None:
    store.start_session(PROJECT, "s1")
    tokens = TokenService("http://127.0.0.1:4100", store.snapshot, lambda uuid: 0)
    made = asyncio.run(tokens.mint("s1", ResourceRef(uri=f"isd://{PROJECT}/")))
    token = made.token.get_secret_value()
    assert tokens.check(token) is not None
    store.change(PROJECT, lambda d: d.remove_session("s1"))
    assert tokens.check(token) is None


AT = datetime(2026, 6, 1, 12, tzinfo=UTC)
SECOND = timedelta(seconds=1)


def clocked(registry: Registry) -> SettingsStore:
    return SettingsStore(registry, now=lambda: AT)


def beside(file: Path) -> list[str]:
    return sorted(p.name for p in file.parent.iterdir() if p.suffix != ".lock")


def test_damaged_settings_start_again_and_bring_nothing_back(
    registry: Registry, file: Path
) -> None:
    store = clocked(registry)
    loosened(store)
    store.change(PROJECT, lambda d: d.set_default_preset("read-only"))
    file.write_bytes(b"{")
    aside = store.start_again(PROJECT)
    assert aside.parent == file.parent and aside.read_bytes() == b"{"
    assert aside.name.startswith(f"{PROJECT}.damaged-")
    assert beside(file) == sorted([file.name, aside.name])
    held = store.read(PROJECT).held
    assert (held.sessions, held.full_allowed, held.default_preset) == ({}, False, None)
    assert held.trust is None and held.begun_again == AT
    assert session(store) is None and store.snapshot().unreadable == frozenset()
    # no conversation without a record can be resumed, whenever it was made
    resume = partial(store.resume_session, PROJECT, "from-before")
    assert refused(resume) == "session_before_start_again"
    assert store.read(PROJECT).held.sessions == {}
    store.start_session(PROJECT, "s2")
    held_now = session(store, "s2")
    assert held_now is not None and held_now.grants == {VIEW}
    # the mark stays through later writes, and a resume of a new one works
    store.note_native(PROJECT, "s2", "made-after")
    assert store.resume_session(PROJECT, "made-after") == Resumed("s2", fork=False)
    assert refused(resume) == "session_before_start_again"
    assert store.read(PROJECT).held.begun_again == AT
    assert aside.read_bytes() == b"{"


@pytest.mark.parametrize("state", ["no file", "a good file", "a newer file"])
def test_only_damaged_settings_start_again(
    store: SettingsStore, file: Path, state: str
) -> None:
    code = "settings_readable"
    if state != "no file":
        store.start_session(PROJECT, "s1")
    else:
        store.read(PROJECT)
    if state == "a newer file":
        file.write_text(json.dumps({"schema": 2}))
        code = "settings_newer"
    before = file.read_bytes() if file.exists() else None
    assert refused(lambda: store.start_again(PROJECT)) == code
    assert (file.read_bytes() if file.exists() else None) == before
    assert not list(file.parent.glob("*damaged*"))


@pytest.mark.skipif(not POSIX, reason="links")
def test_a_link_in_the_files_place_is_moved_and_its_target_left(
    store: SettingsStore, file: Path, tmp_path: Path
) -> None:
    store.start_session(PROJECT, "s1")
    (tmp_path / "elsewhere").write_text("mine")
    file.unlink()
    file.symlink_to(tmp_path / "elsewhere")
    aside = store.start_again(PROJECT)
    assert aside.is_symlink() and (tmp_path / "elsewhere").read_text() == "mine"
    assert file.is_file() and not file.is_symlink()


def test_a_good_file_that_only_cannot_be_opened_is_left_where_it_is(
    store: SettingsStore, file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store.start_session(ANOTHER, "far")
    store.start_session(PROJECT, "s1")  # last, so that the store has not read it since
    before = file.read_bytes()
    kind = service_secret._PosixFolder if POSIX else service_secret._WindowsFolder
    real = kind.read

    def closed(folder: Any, name: str, *args: Any) -> bytes | None:
        return None if name == file.name else real(folder, name, *args)

    with monkeypatch.context() as patch:
        patch.setattr(kind, "read", closed)
        assert_gives_nothing(store, file, "settings_not_opened")
        assert refused(lambda: store.start_again(PROJECT)) == "settings_not_opened"
        assert file.read_bytes() == before
        assert not list(file.parent.glob("*damaged*"))
    assert session(store) is not None


def test_a_folder_in_the_files_place_is_moved(store: SettingsStore, file: Path) -> None:
    store.start_session(PROJECT, "s1")
    file.unlink()
    (file / "inside").mkdir(parents=True)
    aside = store.start_again(PROJECT)
    assert (aside / "inside").is_dir() and file.is_file()


@pytest.mark.skipif(not POSIX, reason="patches the POSIX folder")
@pytest.mark.parametrize("fails", ["create", "replace"])
def test_a_start_again_that_the_disk_refuses_moves_nothing(
    store: SettingsStore, file: Path, monkeypatch: pytest.MonkeyPatch, fails: str
) -> None:
    store.start_session(PROJECT, "s1")
    file.write_bytes(b"{")
    real = getattr(service_secret._PosixFolder, fails)

    def refuse(folder: Any, name: str, *args: Any, **kwargs: Any) -> Any:
        if name.startswith(".settings-"):  # the new file, and nothing else
            raise OSError(28, "No space left on device")
        return real(folder, name, *args, **kwargs)

    monkeypatch.setattr(service_secret._PosixFolder, fails, refuse)
    assert refused(lambda: store.start_again(PROJECT)) == "settings_not_written"
    assert beside(file) == [file.name] and file.read_bytes() == b"{"


def test_a_file_without_sessions_still_takes_every_change(
    store: SettingsStore, file: Path
) -> None:
    store.change(PROJECT, lambda draft: draft.set_full_allowed(True))
    file.write_text('{"schema": 1}')
    store.change(PROJECT, lambda draft: draft.set_full_allowed(False))
    file.write_text('{"schema": 1}')
    store.start_session(PROJECT, "s1")
    assert session(store) is not None


@pytest.mark.parametrize("name", ["a.b", "", "x" * 65, "../x"])
def test_a_session_id_that_studio_cannot_have_written_is_damage(
    store: SettingsStore, file: Path, name: str
) -> None:
    store.change(PROJECT, lambda draft: draft.set_full_allowed(False))
    document = written(file)
    document["sessions"] = {name: {"preset": "ask", "origin": "external"}}
    file.write_text(json.dumps(document))
    with pytest.raises(SettingsRefused) as refused:
        store.read(PROJECT)
    assert refused.value.code == "settings_damaged"
    assert PROJECT in store.snapshot().unreadable
    store.start_again(PROJECT)
    assert store.read(PROJECT).held.sessions == {}
