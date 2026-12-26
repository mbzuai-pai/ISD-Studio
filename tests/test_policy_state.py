"""A project's permission settings on disk and the snapshot made from them (ADR 0006,
sections 5, 6 and 8)."""

import asyncio
import json
import os
import stat
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from isd_studio import service_secret
from isd_studio.policy.decide import decide
from isd_studio.policy.model import Allow, Ask, Call, Deny, Grant, SessionRecord
from isd_studio.policy.state import VIEW, Draft, SettingsRefused, SettingsStore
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


def refused(act: Callable[[], object]) -> str:
    with pytest.raises(SettingsRefused) as raised:
        act()
    return raised.value.code


def test_a_project_with_no_file_has_the_defaults_and_reading_writes_none(
    store: SettingsStore, file: Path
) -> None:
    read = store.read(PROJECT)
    assert (read.held.new_session_preset, read.held.full_allowed) == ("project", False)
    assert read.kept == read.held and read.held.sessions == {}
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
        "folder": str(store.read(PROJECT).entry.folder),
        "forgets": 0,
        "full_allowed": False,
        "sessions": {
            "s1": {
                "origin": "internal",
                "preset": "project",
                "grants": [{"operation": "workspace.view"}],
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
        {"operation": "jobs.submit", "scope": "models.predict"},
        {"operation": "workspace.view", "since": "then"},
    ]


DAMAGE: dict[str, Callable[[dict[str, Any]], object]] = {
    "not JSON": lambda d: b'{"schema": 1,',
    "not UTF-8": lambda d: b"\xff\xfe\x00",
    "nested too deeply": lambda d: b"[" * 100_000,
    "not an object": lambda d: [],
    "no schema": lambda d: {**d, "schema": None},
    "a schema that is text": lambda d: {**d, "schema": "1"},
    "schema nought": lambda d: {**d, "schema": 0},
    "no folder": lambda d: {**d, "folder": None},
    "forgets as text": lambda d: {**d, "forgets": "0"},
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
    "a hash that is a number": lambda d: {**d, "trust": {"files": {".mcp.json": 1}}},
}


def timed(document: dict[str, Any], made: object) -> dict[str, Any]:
    record = {"origin": "external", "preset": "ask", "grants": [], "made": made}
    return {**document, "sessions": {"s1": record}}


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
    read = store.read(PROJECT)
    assert read.kept.sessions["s1"].grants == {VIEW, JOB}  # not written yet
    assert read.held.sessions["s1"].grants == frozenset()
    assert read.held.new_session_preset == "ask"
    store.start_session(PROJECT, "s1")  # any write leaves them out for good
    assert written(file)["sessions"]["s1"]["grants"] == []
    assert written(file)["forgets"] == 1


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
    assert store.read(PROJECT).held.full_allowed is False
    assert store.read(PROJECT).kept.folder == str(was)
    store.change(PROJECT, lambda d: d.set_full_allowed(True))  # allowed here too
    held = session(store)
    assert held is not None and held.preset == "project"  # asked for again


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
    assert store.read(PROJECT).kept.folder == str(entry.folder)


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
    store.start_session(ANOTHER, "s1")
    store.start_session(ANOTHER, "far")
    assert set(store.snapshot().sessions) == {"far"}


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
