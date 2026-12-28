"""The project store, studio.sqlite3 (ADR 0003, sections 2, 3 and 5)."""

import errno
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import warnings
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any
from urllib.parse import quote

import pytest

from isd_studio.workspace import store as store_module
from isd_studio.workspace.lock import OwnerLock
from isd_studio.workspace.projectfile import create_layout
from isd_studio.workspace.store import (
    APPLICATION_ID,
    REVISION_REF_CAP,
    CommandExists,
    Migration,
    NeedsMigration,
    NotAStore,
    ProjectStore,
    StoreError,
    StoreHasOtherNames,
    StoreInterrupted,
    StoreLeftHalfClosed,
    StoreReadOnly,
    how_to_make_a_real_copy,
    peek,
    schema_version,
)

STUDIO = {"kind": "studio"}
PERSON = {"kind": "person"}
NEXT = schema_version() + 1  # a schema a newer Studio could have made
LINEAGE = re.compile(r"[0-9a-hjkmnp-tv-z]{8}")
ULID = "01JF5ABCDEFGHJKMNPQRSTVWXY"
OTHER_ULID = "01JF5ZZZZZZZZZZZZZZZZZZZZZ"
PROJECT = "isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"


_PAUSE_BETWEEN_LOOKS = store_module._LOOK_PAUSE


@pytest.fixture(autouse=True)
def looks_without_a_pause(monkeypatch: pytest.MonkeyPatch) -> None:
    """A close that cannot read its file waits between its looks; the tests of what it finds
    do not need the second, and the test of the second puts it back."""
    monkeypatch.setattr(store_module, "_LOOK_PAUSE", 0)


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    path = tmp_path / "project"
    path.mkdir()
    create_layout(path)
    return path


@pytest.fixture
def lock(folder: Path) -> Iterator[OwnerLock]:
    held = OwnerLock(folder)
    held.acquire(port=4000)
    yield held
    held.release()


@pytest.fixture
def store(folder: Path, lock: OwnerLock) -> Iterator[ProjectStore]:
    owned = ProjectStore.open_owner(folder, lock)
    yield owned
    owned.close()


def state_of(store: ProjectStore) -> tuple[int, dict[str, Any]]:
    """``state_rev`` and the workspace state, from one snapshot (which names its lineage)."""
    snap = store.snapshot()
    return snap.state_rev, snap.state


def db_path(folder: Path) -> Path:
    return folder / ".isd" / "studio.sqlite3"


def raw(folder: Path) -> sqlite3.Connection:
    db = sqlite3.connect(db_path(folder), isolation_level=None)
    db.row_factory = sqlite3.Row
    return db


def digest(folder: Path) -> str:
    return hashlib.sha256(db_path(folder).read_bytes()).hexdigest()


def dump(folder: Path) -> str:
    """Everything the store holds, as SQL, whatever its journal mode."""
    with closing(
        sqlite3.connect(f"{db_path(folder).as_uri()}?mode=ro", uri=True)
    ) as db:
        return "\n".join(db.iterdump())


def make_wal(folder: Path) -> None:
    """A store that is in WAL mode while no one has it open, as a crashed owner leaves it."""
    with closing(raw(folder)) as db:
        assert db.execute("PRAGMA journal_mode = WAL").fetchone()[0] == "wal"


def commit_one(store: ProjectStore, op: str = "files.changed") -> None:
    with store.transaction(STUDIO, op):
        pass


def test_a_new_store_has_its_schema_a_lineage_and_no_revision(
    folder: Path, store: ProjectStore
) -> None:
    assert store.owner and store.read_only_reason is None
    assert LINEAGE.fullmatch(store.lineage) and store.rev == 0 and store.state_rev == 0
    assert store.version is None  # a version needs a revision, and there is none yet
    assert store.journal_mode == "wal"
    with closing(raw(folder)) as db:
        assert db.execute("PRAGMA application_id").fetchone()[0] == APPLICATION_ID
        assert db.execute("PRAGMA user_version").fetchone()[0] == schema_version()
        tables = {
            r[0]
            for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
    assert {"meta", "revisions", "commands", "state"} <= tables
    assert {"datasets", "records", "experiments", "artifacts"} <= tables
    info = peek(folder)
    assert info is not None
    assert (info.lineage, info.rev, info.schema_version) == (
        store.lineage,
        0,
        schema_version(),
    )


def test_a_transaction_appends_one_revision_after_the_commit(
    folder: Path, lock: OwnerLock
) -> None:
    seen: list[store_module.StoredRevision] = []
    store = ProjectStore.open_owner(folder, lock, on_commit=seen.append)
    uri = f"{PROJECT}/artifact/31?v=r1.k7m2q9xd"
    with store.transaction(PERSON, "workspace.label", command=ULID) as tx:
        tx.db.execute("INSERT INTO state(key, value) VALUES ('label', '1')")
        tx.changed(uri, "Figure-2")
        assert tx.revision is None and seen == []
    assert tx.revision is not None and seen == [tx.revision]
    rev = tx.revision
    assert (rev.rev, rev.lineage, rev.actor, rev.command, rev.op) == (
        1,
        store.lineage,
        PERSON,
        ULID,
        "workspace.label",
    )
    assert rev.refs == [{"uri": uri, "label": "Figure-2"}]
    assert rev.more == 0 and rev.observed_actor is None
    assert rev.version == f"r1.{store.lineage}"
    assert store.revisions() == [rev] and store.rev == 1
    assert rev.as_protocol().version == rev.version
    store.close()


def test_a_commit_that_is_not_reported_still_stands(
    folder: Path, lock: OwnerLock, caplog: pytest.LogCaptureFixture
) -> None:
    def fail(revision: store_module.StoredRevision) -> None:
        raise RuntimeError("the registry is busy")

    store = ProjectStore.open_owner(folder, lock, on_commit=fail)
    commit_one(store)
    assert store.rev == 1 and "was not reported" in caplog.text
    store.close()


def test_a_block_that_fails_makes_nothing(store: ProjectStore) -> None:
    with (
        pytest.raises(RuntimeError, match="boom"),
        store.transaction(STUDIO, "files.changed") as tx,
    ):
        tx.db.execute("INSERT INTO state(key, value) VALUES ('x', '1')")
        raise RuntimeError("boom")
    assert store.rev == 0 and state_of(store) == (0, {})
    commit_one(store)
    assert store.rev == 1  # the failed attempt used no number


def test_references_beyond_the_cap_are_counted_not_listed(store: ProjectStore) -> None:
    with store.transaction(STUDIO, "datasets.import") as tx:
        for number in range(REVISION_REF_CAP + 7):
            tx.changed(f"{PROJECT}/dataset/{number}")
    revision = store.revisions()[0]
    assert len(revision.refs) == REVISION_REF_CAP and revision.more == 7


def test_an_actor_needs_a_kind(store: ProjectStore) -> None:
    with pytest.raises(ValueError, match="kind"), store.transaction({}, "x"):
        pass
    assert store.rev == 0


def test_revisions_are_listed_after_a_number(store: ProjectStore) -> None:
    for name in ("a.one", "a.two", "a.three"):
        commit_one(store, name)
    assert [r.op for r in store.revisions()] == ["a.one", "a.two", "a.three"]
    assert [r.op for r in store.revisions(after=1)] == ["a.two", "a.three"]
    assert [r.op for r in store.revisions(after=1, limit=1)] == ["a.two"]
    assert store.revisions(after=3) == []


def test_the_log_is_never_changed_or_shortened_even_by_raw_sql(
    folder: Path, store: ProjectStore
) -> None:
    commit_one(store)
    with closing(raw(folder)) as db:
        for statement in ("UPDATE revisions SET op = 'x'", "DELETE FROM revisions"):
            with pytest.raises(sqlite3.DatabaseError, match="revision"):
                db.execute(statement)
    assert [r.op for r in store.revisions()] == ["files.changed"]
    assert store.check() is None  # a refused statement committed nothing


def test_a_stored_result_is_replayed_as_stored(store: ProjectStore) -> None:
    result = {"command": ULID, "status": "applied", "rev": 1, "refs": [], "error": None}
    with store.transaction(PERSON, "workspace.label", command=ULID) as tx:
        tx.save_command(ULID, "digest-1", "applied", result)
    stored = store.command(ULID)
    assert stored is not None
    assert (stored.id, stored.digest, stored.status, stored.rev) == (
        ULID,
        "digest-1",
        "applied",
        1,
    )
    assert stored.result == result
    assert store.command(OTHER_ULID) is None
    with pytest.raises(sqlite3.DatabaseError, match="replayed as stored"):
        store.decide_command(ULID, "rejected", {"status": "rejected"})
    with pytest.raises(CommandExists) as again:
        store.record_command(ULID, "digest-2", "applied", {})
    assert (again.value.status, again.value.same_digest) == ("applied", False)
    assert store.command(ULID) == stored


def test_a_command_waiting_for_approval_is_decided_once(store: ProjectStore) -> None:
    store.record_command(ULID, "d", "pending_approval", {"status": "pending_approval"})
    pending = store.command(ULID)
    assert pending is not None and pending.rev is None and store.rev == 0
    error = {"status": "rejected", "error": {"code": "denied"}}
    store.decide_command(ULID, "rejected", error)
    decided = store.command(ULID)
    assert decided is not None and decided.status == "rejected"
    assert decided.result == error
    with pytest.raises(sqlite3.DatabaseError):
        store.decide_command(ULID, "rejected", {"status": "rejected", "again": True})
    with pytest.raises(KeyError):
        store.decide_command(OTHER_ULID, "rejected", {})


def test_a_command_waiting_for_approval_is_applied_in_one_transaction(
    store: ProjectStore,
) -> None:
    store.record_command(ULID, "d", "pending_approval", {"status": "pending_approval"})
    applied = {
        "command": ULID,
        "status": "applied",
        "rev": 1,
        "refs": [],
        "error": None,
    }
    with store.transaction(PERSON, "workspace.label", command=ULID) as tx:
        tx.save_command(ULID, "d", "applied", applied)
    stored = store.command(ULID)
    assert stored is not None
    assert (stored.status, stored.rev, stored.result) == ("applied", 1, applied)
    assert store.rev == 1 and [r.command for r in store.revisions()] == [ULID]
    with (  # a second approval changes nothing
        pytest.raises(CommandExists),
        store.transaction(PERSON, "workspace.label", command=ULID) as tx,
    ):
        tx.save_command(ULID, "d", "applied", applied)
    assert store.rev == 1 and store.command(ULID) == stored


def test_a_block_that_fails_leaves_the_waiting_command_waiting(
    store: ProjectStore,
) -> None:
    store.record_command(ULID, "d", "pending_approval", {"status": "pending_approval"})
    with (
        pytest.raises(RuntimeError, match="cannot apply"),
        store.transaction(PERSON, "workspace.label", command=ULID) as tx,
    ):
        tx.save_command(ULID, "d", "applied", {"status": "applied"})
        raise RuntimeError("cannot apply")
    waiting = store.command(ULID)
    assert waiting is not None and waiting.status == "pending_approval"
    assert waiting.rev is None and store.rev == 0


def test_a_command_with_another_digest_is_not_applied_over_a_stored_one(
    store: ProjectStore,
) -> None:
    store.record_command(ULID, "d", "pending_approval", {"status": "pending_approval"})
    with (
        pytest.raises(CommandExists) as taken,
        store.transaction(PERSON, "workspace.label", command=ULID) as tx,
    ):
        tx.save_command(ULID, "another", "applied", {"status": "applied"})
    assert (taken.value.status, taken.value.same_digest) == ("pending_approval", False)
    waiting = store.command(ULID)
    assert waiting is not None and waiting.status == "pending_approval"
    assert store.rev == 0 and store.revisions() == []


def test_only_a_rejection_is_decided_without_a_revision(store: ProjectStore) -> None:
    """An outcome that makes a revision is stored in the transaction that makes it."""
    store.record_command(ULID, "d", "pending_approval", {"status": "pending_approval"})
    with pytest.raises(ValueError, match="applied"):
        store.decide_command(ULID, "applied", {"status": "applied"})
    waiting = store.command(ULID)
    assert waiting is not None and waiting.status == "pending_approval"
    expired = {"status": "rejected", "error": {"code": "expired"}}
    store.decide_command(ULID, "rejected", expired)
    decided = store.command(ULID)
    assert decided is not None and decided.result == expired and store.rev == 0


def test_two_threads_applying_one_command_id_make_one_revision(
    store: ProjectStore,
) -> None:
    outcomes: list[str] = []
    gate = threading.Barrier(2)

    def apply() -> None:
        gate.wait()
        try:
            with store.transaction(PERSON, "workspace.label", command=ULID) as tx:
                tx.save_command(ULID, "d", "applied", {"status": "applied"})
            outcomes.append("applied")
        except CommandExists as exc:
            outcomes.append(f"exists:{exc.status}:{exc.same_digest}")

    threads = [threading.Thread(target=apply) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert sorted(outcomes) == ["applied", "exists:applied:True"]
    assert store.rev == 1


def test_the_state_changes_by_key_and_leaves_the_others_byte_for_byte(
    folder: Path, store: ProjectStore
) -> None:
    # A state a newer Studio wrote: a key this Studio does not know, a field on a tab and
    # a mark, an unknown kind, an unknown actor kind and an unknown selection shape.
    selection = {
        "id": "current",
        "source": {"uri": "isd:cell/9", "color": "red"},
        "items": [],
        "shape": {"type": "polygon", "axes": ["x"], "coords": [1, [2, 3]]},
        "summary": "é — a selection",
    }
    marks = [{"id": ULID, "actor": {"kind": "robot"}, "note": "from the future"}]
    opened = [{"ref": {"uri": "isd:cell/9"}, "viewer": "figure", "split": {"at": 0.5}}]
    with store.change_state() as change:
        change.put("selection", selection)
        change.put("marks", marks)
        change.put("open", opened)
        change.put("layout", {"panes": [1, 2]})
        change.put("focus", {"uri": "isd:cell/9"})
    assert store.state_rev == 1

    def rows() -> dict[str, str]:
        with closing(raw(folder)) as db:
            return {
                r["key"]: r["value"] for r in db.execute("SELECT key, value FROM state")
            }

    before = rows()
    with store.change_state() as change:
        change.put("focus", {"uri": "isd:cell/10"})
        change.edit("open", lambda tabs: [{**tabs[0], "viewer": "table"}])
    after = rows()
    assert store.state_rev == 2
    assert after["selection"] == before["selection"]  # byte for byte
    assert after["marks"] == before["marks"]
    assert after["layout"] == before["layout"]
    assert json.loads(after["focus"]) == {"uri": "isd:cell/10"}
    assert json.loads(after["open"]) == [{**opened[0], "viewer": "table"}]  # split kept
    assert store.rev == 0  # a view operation makes no revision
    counter, parsed = state_of(store)
    assert (
        counter == 2 and parsed["selection"] == selection and parsed["marks"] == marks
    )


def test_a_state_change_that_changes_nothing_does_not_count(
    store: ProjectStore,
) -> None:
    with store.change_state() as change:
        change.put("focus", {"uri": "x"})
    with store.change_state() as change:
        change.put("focus", {"uri": "x"})
        assert change.keys() == ["focus"] and change.get("missing") is None
    assert store.state_rev == 1


def test_a_failed_state_change_leaves_the_counter(store: ProjectStore) -> None:
    with pytest.raises(RuntimeError), store.change_state() as change:
        change.put("focus", 1)
        raise RuntimeError("no")
    assert state_of(store) == (0, {})


def test_the_state_methods_work_on_any_json(store: ProjectStore) -> None:
    values: dict[str, Any] = {"a": None, "b": 1.5, "c": "é ", "d": [[]], "e": {"": {}}}
    with store.change_state() as change:
        for key, value in values.items():
            change.put(key, value)
    assert state_of(store) == (1, values)


def test_a_reader_sees_what_the_owner_committed_and_writes_nothing(
    folder: Path, store: ProjectStore
) -> None:
    reader = ProjectStore.open_reader(folder)
    assert not reader.owner and reader.read_only_reason == "not_owner"
    commit_one(store)
    with store.change_state() as change:
        change.put("focus", {"uri": "x"})
    assert reader.rev == 1 and reader.lineage == store.lineage
    assert state_of(reader) == (1, {"focus": {"uri": "x"}})
    assert [r.op for r in reader.revisions()] == ["files.changed"]
    attempts: list[Callable[[], object]] = [
        lambda: reader.transaction(STUDIO, "files.changed").__enter__(),
        lambda: reader.change_state().__enter__(),
        lambda: reader.record_command(ULID, "d", "applied", {}),
        lambda: reader.set_lineage("k7m2q9xd"),
    ]
    for attempt in attempts:
        with pytest.raises(StoreReadOnly) as refused:
            attempt()
        assert refused.value.reason == "not_owner"
    with closing(raw(folder)) as db:
        assert db.execute("SELECT COUNT(*) FROM revisions").fetchone()[0] == 1


def test_a_store_with_no_file_cannot_be_read(folder: Path) -> None:
    with pytest.raises(StoreError, match="no project store"):
        ProjectStore.open_reader(folder)
    assert peek(folder) is None


def test_the_owner_must_hold_the_lock(folder: Path) -> None:
    with pytest.raises(StoreError, match="not held"):
        ProjectStore.open_owner(folder, OwnerLock(folder))
    assert not db_path(folder).exists()


def test_a_second_connection_that_writes_stops_the_owner(
    folder: Path, store: ProjectStore
) -> None:
    commit_one(store)
    assert store.check() is None  # the owner's own commits are not a change behind it
    with closing(raw(folder)) as db:
        db.execute("INSERT INTO state(key, value) VALUES ('sneaked', '1')")
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.reason == "modified" and store.read_only_reason == "modified"
    assert store.rev == 1  # still readable, and nothing more was written
    with pytest.raises(StoreReadOnly), store.change_state():  # and it stays read-only
        pass


def test_a_replaced_file_stops_the_owner(
    folder: Path, tmp_path: Path, lock: OwnerLock
) -> None:
    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    # Another file, a copy of the store, is moved over it.
    copy = tmp_path / "copy.sqlite3"
    with closing(raw(folder)) as source, closing(sqlite3.connect(copy)) as target:
        source.backup(target)
    os.replace(copy, db_path(folder))
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.reason == "replaced" and store.check() == "replaced"
    assert store.rev == 1
    store.close()


def test_a_deleted_file_stops_the_owner(folder: Path, store: ProjectStore) -> None:
    commit_one(store)
    for name in ("studio.sqlite3", "studio.sqlite3-wal", "studio.sqlite3-shm"):
        (folder / ".isd" / name).unlink(missing_ok=True)
    with pytest.raises(StoreReadOnly) as refused, store.change_state():
        pass
    assert refused.value.reason == "replaced"


def test_closing_leaves_the_project_as_studio_sqlite3_alone(
    folder: Path, lock: OwnerLock
) -> None:
    store = ProjectStore.open_owner(folder, lock)
    for number in range(20):
        commit_one(store, f"files.changed{number}")
    assert (folder / ".isd" / "studio.sqlite3-wal").exists()
    store.close()
    left = sorted(
        p.name for p in (folder / ".isd").iterdir() if p.name.startswith("studio")
    )
    assert left == ["studio.sqlite3"]
    with closing(raw(folder)) as db:  # whole, without its WAL
        assert db.execute("SELECT COUNT(*) FROM revisions").fetchone()[0] == 20
    store.close()  # twice is fine


def test_a_network_folder_uses_a_rollback_journal(
    folder: Path, lock: OwnerLock
) -> None:
    store = ProjectStore.open_owner(folder, lock, network=True)
    assert store.journal_mode == "delete"
    commit_one(store)
    assert not (folder / ".isd" / "studio.sqlite3-wal").exists()
    assert store.synchronous == 2  # FULL, where a crash or a sync client may follow
    store.close()
    assert store.synchronous is None
    # A project that was in WAL, opened from a network folder, changes its journal.
    wal = ProjectStore.open_owner(folder, lock)
    assert wal.journal_mode == "wal"
    wal.close()
    again = ProjectStore.open_owner(folder, lock, network=True)
    assert again.journal_mode == "delete" and again.rev == 1
    again.close()


def test_a_commit_that_gives_up_leaves_the_owner_able_to_write_again(
    folder: Path, lock: OwnerLock
) -> None:
    """With a rollback journal a COMMIT needs the file to itself; a reader that holds a read
    transaction makes it wait and give up with "database is locked". The write must then be
    rolled back: the connection is not left inside a transaction, which would make every later
    write fail with "cannot start a transaction within a transaction"."""
    store = ProjectStore.open_owner(folder, lock, network=True)
    commit_one(store)
    assert store._db is not None
    store._db.execute("PRAGMA busy_timeout = 200")
    reader = raw(folder)
    reader.execute("BEGIN")
    reader.execute("SELECT COUNT(*) FROM revisions").fetchone()
    try:
        with pytest.raises(sqlite3.OperationalError, match="database is locked"):
            commit_one(store)
        assert not store._db.in_transaction
    finally:
        reader.close()
    assert store.check() is None
    commit_one(store)  # the reader has left
    assert store.rev == 2 and len(store.revisions()) == 2
    assert store.check() is None
    store.close()


@pytest.mark.parametrize(
    "content",
    [b"this is not a database at all, not even close", b"x" * 100],
)
def test_a_file_that_is_not_a_store_is_refused_and_left_alone(
    folder: Path, lock: OwnerLock, content: bytes
) -> None:
    db_path(folder).write_bytes(content)
    with pytest.raises(NotAStore):
        ProjectStore.open_owner(folder, lock)
    with pytest.raises(NotAStore):
        ProjectStore.open_reader(folder)
    assert db_path(folder).read_bytes() == content


def test_another_programs_database_is_refused_and_left_alone(
    folder: Path, lock: OwnerLock
) -> None:
    with closing(sqlite3.connect(db_path(folder))) as db, db:
        db.execute("CREATE TABLE people (name TEXT)")
        db.execute("INSERT INTO people VALUES ('someone else''s data')")
    before = digest(folder)
    with pytest.raises(NotAStore, match="not a Studio project store"):
        ProjectStore.open_owner(folder, lock)
    assert digest(folder) == before


def test_an_empty_file_a_crash_left_is_filled_in(folder: Path, lock: OwnerLock) -> None:
    db_path(folder).write_bytes(b"")
    store = ProjectStore.open_owner(folder, lock)
    assert LINEAGE.fullmatch(store.lineage)
    store.close()


def test_a_store_keeps_its_lineage_and_can_start_another(
    folder: Path, lock: OwnerLock
) -> None:
    first = ProjectStore.open_owner(folder, lock)
    lineage = first.lineage
    commit_one(first)
    first.close()
    second = ProjectStore.open_owner(folder, lock)
    assert (second.lineage, second.rev) == (lineage, 1)
    second.set_lineage("k7m2q9xd")
    assert second.version == "r1.k7m2q9xd"
    with pytest.raises(ValueError, match="not a lineage"):
        second.set_lineage("NOPE")
    second.close()


def test_a_newer_schema_that_older_writers_may_not_write_is_read_only(
    folder: Path, lock: OwnerLock
) -> None:
    ProjectStore.open_owner(folder, lock).close()
    with closing(raw(folder)) as db:
        db.execute(f"PRAGMA user_version = {NEXT}")
        db.execute(f"UPDATE meta SET value = '{NEXT}' WHERE key = 'writers_from'")
        db.execute("CREATE TABLE future (x TEXT)")
        db.execute("INSERT INTO future VALUES ('a newer Studio wrote this')")
    before = digest(folder)
    store = ProjectStore.open_owner(folder, lock)
    assert store.read_only_reason == "newer" and not store.owner
    assert store.rev == 0  # it can still read
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.reason == "newer"
    store.close()
    assert digest(folder) == before


def test_a_newer_schema_that_only_added_things_is_written_and_kept(
    folder: Path, lock: OwnerLock
) -> None:
    ProjectStore.open_owner(folder, lock).close()
    with closing(raw(folder)) as db:
        db.execute(f"PRAGMA user_version = {NEXT}")  # writers_from stays
        db.execute("ALTER TABLE state ADD COLUMN note TEXT")
        db.execute("CREATE TABLE future (x TEXT)")
        db.execute("INSERT INTO future VALUES ('kept')")
        db.execute(
            "INSERT INTO state(key, value, note) VALUES ('layout', '[1]', 'kept too')"
        )
    store = ProjectStore.open_owner(folder, lock)
    assert store.owner
    commit_one(store)
    with store.change_state() as change:
        change.put("focus", {"uri": "x"})
        change.put("layout", [1, 2])
    store.close()
    with closing(raw(folder)) as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == NEXT  # not lowered
        assert db.execute("SELECT x FROM future").fetchall()[0][0] == "kept"
        notes = dict(db.execute("SELECT key, note FROM state").fetchall())
    assert notes == {"focus": None, "layout": "kept too"}


def test_an_older_schema_is_upgraded_by_its_owner_and_refused_to_a_reader(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    ProjectStore.open_owner(folder, lock).close()
    step = Migration(
        NEXT, "CREATE TABLE pins (name TEXT PRIMARY KEY, ref TEXT NOT NULL);", 1
    )
    monkeypatch.setattr(store_module, "MIGRATIONS", (*store_module.MIGRATIONS, step))
    with pytest.raises(NeedsMigration):
        ProjectStore.open_reader(folder)
    store = ProjectStore.open_owner(folder, lock)
    with store.transaction(STUDIO, "workspace.label") as tx:
        tx.db.execute("INSERT INTO pins VALUES ('Figure-2', 'x')")
    store.close()
    info = peek(folder)
    assert info is not None and info.schema_version == NEXT and info.rev == 1
    ProjectStore.open_reader(folder)  # now it reads


def test_a_failed_upgrade_changes_nothing(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    ProjectStore.open_owner(folder, lock).close()
    before = dump(folder)
    step = Migration(NEXT, "CREATE TABLE a (x);\nCREATE TABLE a (x);", 1)
    monkeypatch.setattr(store_module, "MIGRATIONS", (*store_module.MIGRATIONS, step))
    with pytest.raises(sqlite3.OperationalError):
        ProjectStore.open_owner(folder, lock)
    assert (
        dump(folder) == before
    )  # opening asks for WAL again, which is not the content


def test_a_script_must_end_with_a_complete_statement() -> None:
    assert list(store_module._statements("A;\nB;")) == ["A;", "B;"]
    with pytest.raises(ValueError, match="ends inside"):
        list(store_module._statements("A;\nB"))


def test_another_process_reads_what_the_owner_wrote(
    folder: Path, store: ProjectStore
) -> None:
    commit_one(store)
    script = (
        "import sys, json\n"
        "from pathlib import Path\n"
        "from isd_studio.workspace.store import ProjectStore\n"
        "reader = ProjectStore.open_reader(Path(sys.argv[1]))\n"
        "print(json.dumps([reader.rev, reader.lineage, reader.read_only_reason]))\n"
    )
    out = subprocess.run(
        [sys.executable, "-c", script, str(folder)],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    ).stdout
    assert json.loads(out) == [1, store.lineage, "not_owner"]


def test_a_copy_of_a_closed_project_is_a_whole_project(
    folder: Path, tmp_path: Path, lock: OwnerLock
) -> None:
    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    with store.change_state() as change:
        change.put("focus", {"uri": "x"})
    store.close()
    copy = tmp_path / "copy"
    shutil.copytree(folder, copy)
    reader = ProjectStore.open_reader(copy)
    assert reader.rev == 1 and state_of(reader) == (1, {"focus": {"uri": "x"}})
    original = peek(folder)
    assert original is not None and reader.lineage == original.lineage


def test_a_snapshot_hands_the_lineage_out_with_the_state(
    folder: Path, store: ProjectStore
) -> None:
    empty = store.snapshot()
    assert (empty.lineage, empty.rev, empty.state_rev, empty.state, empty.version) == (
        store.lineage,
        0,
        0,
        {},
        None,
    )
    commit_one(store)
    with store.change_state() as change:
        change.put("focus", {"uri": "x"})
    snapshot = store.snapshot()
    assert snapshot.rev == 1 and snapshot.state_rev == 1
    assert snapshot.state == {"focus": {"uri": "x"}}
    assert snapshot.version == f"r1.{store.lineage}"
    store.set_lineage("k7m2q9xd")  # a restore: the same revision now names another log
    after = store.snapshot()
    assert (after.rev, after.lineage, after.state) == (1, "k7m2q9xd", snapshot.state)
    assert after.version == "r1.k7m2q9xd" != snapshot.version
    reader = ProjectStore.open_reader(folder)
    assert reader.snapshot() == after


def test_a_schema_1_store_is_upgraded_to_the_content_tables_and_keeps_what_it_held(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    with monkeypatch.context() as old:
        old.setattr(store_module, "MIGRATIONS", store_module.MIGRATIONS[:1])
        first = ProjectStore.open_owner(folder, lock)
        commit_one(first)
        with first.change_state() as change:
            change.put("layout", {"panes": [1]})
        lineage = first.lineage
        first.close()
    info = peek(folder)
    assert info is not None and info.schema_version == 1
    with pytest.raises(NeedsMigration):
        ProjectStore.open_reader(folder)
    upgraded = ProjectStore.open_owner(folder, lock)
    assert upgraded.lineage == lineage and upgraded.rev == 1
    assert state_of(upgraded) == (1, {"layout": {"panes": [1]}})
    with upgraded.transaction(STUDIO, "datasets.import") as tx:
        tx.db.execute(
            "INSERT INTO datasets(name, source, version) VALUES ('a', 'a', 'v')"
        )
    upgraded.close()
    info = peek(folder)
    assert info is not None and info.schema_version == schema_version() >= 2


def test_ids_of_the_content_tables_are_never_issued_twice(store: ProjectStore) -> None:
    with store.transaction(STUDIO, "datasets.import") as tx:
        tx.db.execute(
            "INSERT INTO datasets(id, name, source, version) VALUES (7, 'a', 'a', 'v')"
        )
        tx.db.execute(
            "INSERT INTO datasets(name, source, version) VALUES ('b', 'b', 'v')"
        )
    with store.transaction(STUDIO, "datasets.delete") as tx:
        tx.db.execute("DELETE FROM datasets WHERE id = 8")
        tx.db.execute(
            "INSERT INTO datasets(name, source, version) VALUES ('c', 'c', 'v')"
        )
    with closing(raw(store.folder)) as db:
        ids = [r[0] for r in db.execute("SELECT id FROM datasets ORDER BY id")]
    assert ids == [7, 9]  # a migrated ID is kept, and 8 is not reused


def test_an_artifact_is_in_the_project_or_external_and_present_or_missing(
    store: ProjectStore,
) -> None:
    with store.transaction(STUDIO, "datasets.import") as tx:
        tx.db.execute(
            "INSERT INTO datasets(name, source, version) VALUES ('a', 'a', 'v')"
        )
        tx.db.execute("INSERT INTO experiments(dataset_id, name) VALUES (1, 'e')")
        for storage, state in (("project", "present"), ("external", "missing")):
            tx.db.execute(
                "INSERT INTO artifacts(experiment_id, name, kind, path, storage, state) "
                "VALUES (1, 'x', 'file', 'p', ?, ?)",
                (storage, state),
            )
        for storage, state in (("elsewhere", "present"), ("project", "gone")):
            with pytest.raises(sqlite3.IntegrityError):
                tx.db.execute(
                    "INSERT INTO artifacts(experiment_id, name, kind, path, storage, state) "
                    "VALUES (1, 'x', 'file', 'p', ?, ?)",
                    (storage, state),
                )
        with pytest.raises(
            sqlite3.IntegrityError
        ):  # an artifact belongs to an experiment
            tx.db.execute(
                "INSERT INTO artifacts(experiment_id, name, kind, path, storage, state) "
                "VALUES (9, 'x', 'file', 'p', 'project', 'present')"
            )


# Findings of the review of part 2 ------------------------------------------------------------


@pytest.mark.skipif(os.name == "nt" or os.geteuid() == 0, reason="needs permissions")
def test_a_store_that_cannot_be_read_is_not_called_a_foreign_file(
    folder: Path, lock: OwnerLock
) -> None:
    ProjectStore.open_owner(folder, lock).close()
    db_path(folder).chmod(0)
    try:
        with pytest.raises(StoreError) as refused:
            peek(folder)
        assert not isinstance(refused.value, NotAStore)
        assert "unable to open database file" in str(refused.value)
    finally:
        db_path(folder).chmod(0o600)


def test_a_store_that_is_locked_is_not_called_a_foreign_file(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    ProjectStore.open_owner(folder, lock, network=True).close()
    real = store_module._read_connection

    def impatient(path: Path) -> sqlite3.Connection:
        db = sqlite3.connect(
            store_module._uri(path, "ro"), uri=True, timeout=0.05, isolation_level=None
        )
        db.row_factory = sqlite3.Row
        return db

    monkeypatch.setattr(store_module, "_read_connection", impatient)
    with closing(raw(folder)) as holder:
        holder.execute("BEGIN EXCLUSIVE")  # a rollback-journal writer
        with pytest.raises(StoreError) as refused:
            peek(folder)
        holder.execute("ROLLBACK")
    assert not isinstance(refused.value, NotAStore)
    assert "locked" in str(refused.value)
    monkeypatch.setattr(store_module, "_read_connection", real)
    assert peek(folder) is not None


def test_a_file_that_is_damaged_is_still_not_a_store(folder: Path) -> None:
    db_path(folder).write_bytes(b"SQLite format 3\x00" + os.urandom(4096))
    with pytest.raises(NotAStore):
        peek(folder)


KILLED_IN_A_WRITE = r"""
import os, signal, sys
from pathlib import Path
from isd_studio.workspace.lock import OwnerLock
from isd_studio.workspace.store import ProjectStore
folder = Path(sys.argv[1]); lock = OwnerLock(folder); lock.acquire(port=1)
store = ProjectStore.open_owner(folder, lock, network=sys.argv[2] == "network")
with store.transaction({"kind": "studio"}, "first"):
    pass
with store.change_state() as change:
    change._db.execute("PRAGMA cache_size = 2")  # so that pages spill to the disk
    for number in range(300):
        change.put(f"k{number}", {"v": "x" * 500})
    os.kill(os.getpid(), signal.SIGKILL)
"""


@pytest.mark.skipif(os.name == "nt", reason="POSIX signals")
def test_an_owner_killed_in_a_write_on_a_network_folder_does_not_lock_the_project_out(
    folder: Path,
) -> None:
    killed = subprocess.run(
        [sys.executable, "-c", KILLED_IN_A_WRITE, str(folder), "network"], check=False
    )
    assert killed.returncode == -9
    journal = db_path(folder).with_name("studio.sqlite3-journal")
    assert journal.exists()  # a hot journal: the write was half done
    # A reader cannot roll it back, and says what is wrong and who can fix it.
    for ask in (lambda: peek(folder), lambda: ProjectStore.open_reader(folder)):
        with pytest.raises(StoreInterrupted, match="owner"):
            ask()
    # The next owner holds the lock, so it may: the half-done write is undone.
    lock = OwnerLock(folder)
    lock.acquire(port=2)
    try:
        store = ProjectStore.open_owner(folder, lock, network=True)
        assert store.rev == 1 and state_of(store)[1] == {}
        assert not journal.exists()
        assert peek(folder) is not None
        store.close()
    finally:
        lock.release()


@pytest.mark.skipif(os.name == "nt", reason="POSIX signals")
def test_an_owner_killed_in_a_write_with_a_wal_leaves_every_commit_readable(
    folder: Path,
) -> None:
    killed = subprocess.run(
        [sys.executable, "-c", KILLED_IN_A_WRITE, str(folder), "wal"], check=False
    )
    assert killed.returncode == -9
    info = peek(folder)
    assert info is not None and info.rev == 1
    reader = ProjectStore.open_reader(folder)
    assert reader.rev == 1 and state_of(reader)[1] == {}


@pytest.mark.skipif(
    os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="needs an account that file permissions apply to",
)
@pytest.mark.parametrize("where", ["file", "folder"])
def test_an_interrupted_write_that_cannot_be_undone_says_so_and_is_undone_later(
    folder: Path, where: str
) -> None:
    killed = subprocess.run(
        [sys.executable, "-c", KILLED_IN_A_WRITE, str(folder), "network"], check=False
    )
    assert killed.returncode == -9
    journal = db_path(folder).with_name("studio.sqlite3-journal")
    assert journal.exists()
    before = digest(folder)
    lock = OwnerLock(folder)
    lock.acquire(port=2)
    # A read-only file: nothing is written. A read-only folder: SQLite writes the file back
    # and cannot delete the journal, so the file has changed, and the next owner finishes.
    target = db_path(folder) if where == "file" else folder / ".isd"
    target.chmod(0o444 if where == "file" else 0o555)
    try:
        with pytest.raises(StoreError, match="could not be undone") as refused:
            ProjectStore.open_owner(folder, lock, network=True)
        assert not isinstance(refused.value, StoreInterrupted)
        assert isinstance(refused.value.__cause__, sqlite3.OperationalError)
        assert "may be partly undone" in str(refused.value)
        assert "finishes it" in str(refused.value)
        assert journal.exists()
        if where == "file":
            assert digest(folder) == before  # nothing was changed
        target.chmod(0o644 if where == "file" else 0o755)  # the account can write again
        store = ProjectStore.open_owner(folder, lock, network=True)
        assert store.rev == 1 and state_of(store)[1] == {}
        assert not journal.exists()
        store.close()
    finally:
        target.chmod(0o644 if where == "file" else 0o755)
        lock.release()


# A store file with other names on the disk ---------------------------------------------------


def give_the_store_another_name(folder: Path, where: Path, *names: str) -> list[Path]:
    """Hard links to ``studio.sqlite3``, as a copy of the folder made with ``cp -l`` leaves."""
    made = []
    for name in names:
        other = where / name
        try:
            os.link(db_path(folder), other)
        except OSError as exc:  # a file system without hard links
            pytest.skip(f"no hard links here: {exc}")
        made.append(other)
    return made


def everything_about(*paths: Path) -> list[tuple[str, int, int, int]]:
    return [
        (
            hashlib.sha256(p.read_bytes()).hexdigest(),
            p.stat().st_mtime_ns,
            p.stat().st_size,
            p.stat().st_nlink,
        )
        for p in paths
    ]


@pytest.mark.parametrize("others", [1, 2])
def test_a_store_file_with_other_names_is_refused_to_the_owner_and_to_readers(
    folder: Path, lock: OwnerLock, tmp_path: Path, others: int
) -> None:
    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    store.close()
    copies = give_the_store_another_name(
        folder, tmp_path, *[f"copy-{n}.sqlite3" for n in range(others)]
    )
    before = everything_about(db_path(folder), *copies)
    folder_before = sorted(p.name for p in (folder / ".isd").iterdir())
    attempts: list[Callable[[], object]] = [
        lambda: peek(folder),
        lambda: ProjectStore.open_reader(folder),
        lambda: ProjectStore.open_owner(folder, lock),
        lambda: ProjectStore.open_owner(folder, lock, network=True),
    ]
    for attempt in attempts:
        with pytest.raises(StoreHasOtherNames) as refused:
            attempt()
        message = str(refused.value)
        assert isinstance(refused.value, StoreError)
        assert not isinstance(refused.value, NotAStore)
        assert (
            f"has {others} other {'name' if others == 1 else 'names'} on this disk"
            in message
        )
        assert "hard links" in message and "damage" in message
        assert (  # the advice, as one sentence, and not a word of it asked for
            f"Make a real copy of the folder ({how_to_make_a_real_copy()}) and open "
            "that, or remove the other copy."
        ) in message
        assert not re.search(  # nothing here is to be deleted, removed or erased
            r"delet|erase|remove (this|the folder|it)", message, re.IGNORECASE
        )
    assert (
        everything_about(db_path(folder), *copies) == before
    )  # nothing written, anywhere
    assert sorted(p.name for p in (folder / ".isd").iterdir()) == folder_before
    for other in copies:  # and the way out is the one the message gives
        other.unlink()
    reopened = ProjectStore.open_owner(folder, lock)
    assert reopened.rev == 1 and reopened.owner
    reopened.close()
    assert peek(folder) is not None


@pytest.mark.parametrize(
    ("platform", "names", "does_not_name"),
    [
        ("darwin", ["Finder", "cp -R"], ["File Explorer", "robocopy"]),
        ("linux", ["file manager", "cp -R"], ["Finder", "Explorer", "robocopy"]),
        ("win32", ["File Explorer", "robocopy"], ["Finder", "cp -R", "cp "]),
    ],
)
def test_the_way_to_make_a_real_copy_names_what_the_system_has(
    platform: str, names: list[str], does_not_name: list[str]
) -> None:
    """The advice named Finder and ``cp -R`` on Windows too."""
    advice = how_to_make_a_real_copy(platform)
    for name in names:
        assert name in advice
    for name in does_not_name:
        assert name not in advice
    assert how_to_make_a_real_copy() == how_to_make_a_real_copy(sys.platform)


def test_a_store_with_other_names_and_a_journal_is_refused_before_the_journal_is_rolled_back(
    folder: Path, tmp_path: Path
) -> None:
    killed = subprocess.run(
        [sys.executable, "-c", KILLED_IN_A_WRITE, str(folder), "network"], check=False
    )
    assert killed.returncode == -9
    journal = db_path(folder).with_name("studio.sqlite3-journal")
    assert journal.exists()
    (copy,) = give_the_store_another_name(folder, tmp_path, "copy.sqlite3")
    before = everything_about(db_path(folder), copy, journal)
    lock = OwnerLock(folder)
    lock.acquire(port=2)
    try:
        for attempt in (
            lambda: peek(folder),
            lambda: ProjectStore.open_reader(folder),
            lambda: ProjectStore.open_owner(folder, lock, network=True),
        ):
            with pytest.raises(StoreHasOtherNames):  # and not StoreInterrupted
                attempt()
        assert everything_about(db_path(folder), copy, journal) == before
        copy.unlink()
        store = ProjectStore.open_owner(
            folder, lock, network=True
        )  # now it is rolled back
        assert store.rev == 1 and not journal.exists()
        store.close()
    finally:
        lock.release()


def test_a_store_file_that_is_not_a_regular_file_is_not_taken_for_one_with_other_names(
    folder: Path,
) -> None:
    """A folder has a link count above one, and is some other kind of wrong."""
    db_path(folder).mkdir()
    (db_path(folder) / "inner").mkdir()
    assert db_path(folder).stat().st_nlink > 1 or os.name == "nt"
    with pytest.raises(StoreError) as refused:
        peek(folder)
    assert not isinstance(refused.value, StoreHasOtherNames)


def test_a_file_with_a_damaged_page_is_not_a_store_with_a_good_header(
    folder: Path, lock: OwnerLock
) -> None:
    """``SQLITE_CORRUPT`` (a good header, a bad page) is what the reviewer saw for a copy
    that a sync client cut short; it maps to ``NotAStore`` as ``SQLITE_NOTADB`` does."""
    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    store.close()
    content = bytearray(db_path(folder).read_bytes())
    assert content[:16] == b"SQLite format 3\x00"
    content[100:200] = b"\xff" * 100  # the first page's b-tree header
    db_path(folder).write_bytes(bytes(content))
    with pytest.raises(NotAStore, match="malformed") as refused:
        peek(folder)
    assert (
        getattr(refused.value.__cause__, "sqlite_errorname", None) == "SQLITE_CORRUPT"
    )
    with pytest.raises(NotAStore):
        ProjectStore.open_reader(folder)
    with pytest.raises(NotAStore):
        ProjectStore.open_owner(folder, lock)
    assert db_path(folder).read_bytes() == bytes(content)  # left as it is


def an_error_named(name: str) -> sqlite3.OperationalError:
    error = sqlite3.OperationalError("attempt to write a readonly database")
    error.sqlite_errorname = name
    return error


@pytest.mark.parametrize(
    "name", ["SQLITE_READONLY_ROLLBACK", "SQLITE_READONLY_RECOVERY"]
)
def test_a_store_that_needs_recovery_nobody_here_may_do_is_interrupted_not_unreadable(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """A WAL whose ``-shm`` needs recovery, read from a folder that cannot be written, gives
    ``SQLITE_READONLY_RECOVERY`` (the reviewer's case; this SQLite recovers such a file in
    memory, so the error is made here): like a hot journal it means "the owner can fix it"."""
    ProjectStore.open_owner(folder, lock).close()
    real = store_module._read_connection
    calls: list[int] = []

    def refuse(path: Path) -> sqlite3.Connection:
        calls.append(1)
        if len(calls) <= 2:  # the reads of the two ``ask`` calls below
            raise an_error_named(name)
        return real(path)

    monkeypatch.setattr(store_module, "_read_connection", refuse)
    for ask in (lambda: peek(folder), lambda: ProjectStore.open_reader(folder)):
        with pytest.raises(StoreInterrupted, match="owner"):
            ask()
    # The owner, which holds the lock and may write, rolls it back and goes on.
    rolled: list[Path] = []
    monkeypatch.setattr(store_module, "_roll_back", rolled.append)
    calls.clear()
    calls.append(0)  # the next read is the owner's first, and is refused once
    store = ProjectStore.open_owner(folder, lock)
    assert rolled == [db_path(folder)]
    store.close()


def test_a_journal_mode_that_cannot_be_changed_yet_is_waited_for_then_given_up(
    folder: Path, lock: OwnerLock, caplog: pytest.LogCaptureFixture
) -> None:
    ProjectStore.open_owner(folder, lock).close()
    make_wal(folder)
    reader = sqlite3.connect(
        store_module._uri(db_path(folder), "ro"), uri=True, isolation_level=None
    )
    reader.execute("SELECT COUNT(*) FROM sqlite_master").fetchone()  # idle, but open
    try:
        with caplog.at_level("WARNING"):
            store = ProjectStore.open_owner(folder, lock, network=True)
        try:
            # Studio does not refuse the folder: it goes on in the mode the file has, and
            # says so, with the stronger setting that a rollback journal would have had.
            assert store.journal_mode == "wal" and store.synchronous == 2
            assert "journal mode" in caplog.text
            commit_one(store)
        finally:
            store.close()
    finally:
        reader.close()


def test_a_journal_mode_change_that_waits_a_moment_for_a_reader_still_happens(
    folder: Path, lock: OwnerLock
) -> None:
    import threading

    ProjectStore.open_owner(folder, lock).close()
    make_wal(folder)
    reader = sqlite3.connect(
        store_module._uri(db_path(folder), "ro"),
        uri=True,
        isolation_level=None,
        check_same_thread=False,
    )
    reader.execute("SELECT COUNT(*) FROM sqlite_master").fetchone()
    timer = threading.Timer(0.25, reader.close)
    timer.start()
    try:
        store = ProjectStore.open_owner(folder, lock, network=True)
        assert store.journal_mode == "delete"
        store.close()
    finally:
        timer.join()


def test_a_file_system_that_keeps_the_old_journal_mode_is_noticed_not_trusted(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """SQLite answers with the mode in effect; on a file system without shared memory a
    request for WAL can be answered ``delete``."""

    class Answer:
        def __init__(self, value: object) -> None:
            self.value = value

        def fetchone(self) -> tuple[object]:
            return (self.value,)

    class Refuses:
        def execute(self, sql: str) -> Answer:
            return Answer("delete" if "journal_mode" in sql else 0)

    with caplog.at_level("WARNING"):
        ProjectStore._configure(Refuses(), network=False)  # type: ignore[arg-type]
    assert "journal mode" in caplog.text and "delete" in caplog.text


class Racing:
    """The owner's connection, with another connection's commit slipped in just before the
    owner's ``BEGIN IMMEDIATE``: the moment between a check made first and the write lock."""

    def __init__(self, db: sqlite3.Connection, race: Callable[[], None]) -> None:
        self._db = db
        self._race = race
        self._done = False

    def execute(self, sql: str, *args: Any) -> sqlite3.Cursor:
        if sql == "BEGIN IMMEDIATE" and not self._done:
            self._done = True
            self._race()
        return self._db.execute(sql, *args)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._db, name)


def test_a_commit_by_another_connection_just_before_the_write_lock_is_not_built_upon(
    folder: Path, store: ProjectStore
) -> None:
    commit_one(store)

    def foreign_commit() -> None:
        with closing(raw(folder)) as db:
            db.execute("INSERT INTO state(key, value) VALUES ('sneaked', '1')")

    store._db = Racing(store._db, foreign_commit)  # type: ignore[assignment, arg-type]
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.reason == "modified"
    store._db = store._db._db  # type: ignore[union-attr]
    assert store.rev == 1  # the owner wrote nothing on top of the foreign commit


def test_a_store_whose_lock_was_released_writes_nothing_more(
    folder: Path, lock: OwnerLock
) -> None:
    first = ProjectStore.open_owner(folder, lock)
    commit_one(first)
    lock.release()  # misuse: the store is still open
    second_lock = OwnerLock(folder)
    second_lock.acquire(port=2)
    second = ProjectStore.open_owner(folder, second_lock)
    try:
        with pytest.raises(StoreReadOnly) as refused:
            commit_one(first)
        assert refused.value.reason == "not_owner"
        commit_one(second)  # the legitimate owner is not refused as "modified"
        assert second.rev == 2 and second.read_only_reason is None
    finally:
        first.close()
        second.close()
        second_lock.release()


@pytest.mark.parametrize("how", ["the lock released", "the store closed"])
def test_a_store_that_may_not_write_holds_no_write_beside_it(
    folder: Path, lock: OwnerLock, how: str
) -> None:
    """A run record is written beside the database. Its writer looked before it asked for
    the store, and the project may have been given up in between."""
    store = ProjectStore.open_owner(folder, lock)
    with store.writing_beside():
        pass
    if how == "the store closed":
        store.close()
    else:
        lock.release()
    try:
        with pytest.raises(StoreReadOnly) as refused, store.writing_beside():
            pytest.fail("a write was let through")
        assert refused.value.reason == (
            "closed" if how == "the store closed" else "not_owner"
        )
    finally:
        store.close()


def test_a_file_overwritten_in_place_stops_the_owner(
    folder: Path, tmp_path: Path, lock: OwnerLock
) -> None:
    """``cp`` and ``rsync --inplace`` keep the inode, so the identity does not change."""
    other = tmp_path / "other"
    other.mkdir()
    create_layout(other)
    other_lock = OwnerLock(other)
    other_lock.acquire()
    other_store = ProjectStore.open_owner(other, other_lock)
    for number in range(40):
        with other_store.change_state() as change:
            change.put(f"k{number}", {"v": "o" * 300})
    other_store.close()
    other_lock.release()
    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    inode = db_path(folder).stat().st_ino
    with db_path(other).open("rb") as source, db_path(folder).open("r+b") as target:
        target.write(source.read())
    assert db_path(folder).stat().st_ino == inode
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.reason == "replaced"
    assert store.check() == "replaced"
    store.close()


def set_an_attribute(path: Path) -> None:
    """Change the file's change time and nothing else: an extended attribute, as Finder and
    sync clients write them. Skipped where the file system refuses attributes."""
    try:
        if sys.platform == "darwin":
            subprocess.run(
                [
                    "/usr/bin/xattr",
                    "-w",
                    "com.example.sync-state",
                    "uploaded",
                    str(path),
                ],
                check=True,
                capture_output=True,
            )
        else:
            os.setxattr(path, "user.sync-state", b"uploaded")  # type: ignore[attr-defined,unused-ignore]
    except (OSError, subprocess.CalledProcessError, AttributeError) as exc:
        pytest.skip(f"extended attributes are not available here: {exc}")


@pytest.mark.parametrize("how", ["touch", "attribute", "touch_and_attribute"])
def test_a_touch_or_an_attribute_does_not_stop_the_owner_or_cost_it_a_commit(
    folder: Path, lock: OwnerLock, how: str
) -> None:
    """Sync clients and backup tools touch the file and write attributes on it. The bytes
    are the owner's own, so nothing is replaced: it goes on writing, and a close that follows
    keeps every revision (a replaced file's log is set aside, and its commits with it)."""
    store = ProjectStore.open_owner(folder, lock)
    for _ in range(5):
        commit_one(store)
    path = db_path(folder)
    before = path.stat()
    if "attribute" in how:
        time.sleep(
            0.01
        )  # a coarse clock (Linux before 6.13) must tick between the writes
        set_an_attribute(path)
        assert path.stat().st_ctime_ns != before.st_ctime_ns  # the case is real
    if "touch" in how:
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns + 5_000_000_000))
        assert path.stat().st_mtime_ns != before.st_mtime_ns
    assert store.check() is None
    for _ in range(3):
        commit_one(store)  # writes go on
    assert store.check() is None and store.rev == 8
    store.close()
    lock.release()
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    again = OwnerLock(folder)
    again.acquire()
    reopened = ProjectStore.open_owner(folder, again)
    assert reopened.rev == 8 and len(reopened.revisions()) == 8
    reopened.close()
    again.release()


@pytest.mark.parametrize("network", [False, True])
def test_an_overwrite_that_keeps_the_size_and_puts_the_time_back_is_seen(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch, network: bool
) -> None:
    """No program can set the change time, so a change in it is a reason to compare the
    bytes even when the size and the modification time are what the owner kept."""
    monkeypatch.setattr(store_module, "_CHECKPOINT_PAGES", 4)
    store = ProjectStore.open_owner(folder, lock, network=network)
    checkpoints = count_checkpoints(store)
    path = db_path(folder)
    number = 0
    while len(checkpoints) < 3 if not network else number < 6:  # the file has its pages
        number += 1
        put_a_value(store, number)
    older = path.read_bytes()
    for _ in range(40):  # and then the same pages again, many times
        number += 1
        put_a_value(store, number)
    stamp = path.stat()
    assert stamp.st_size == len(older)  # the case is real: the same size
    time.sleep(0.01)  # a coarse clock must tick between the owner's write and this one
    with path.open("r+b") as target:
        target.write(older)
    os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))  # the time put back
    assert (path.stat().st_size, path.stat().st_mtime_ns) == (
        stamp.st_size,
        stamp.st_mtime_ns,
    )
    assert store.check() == "replaced"
    store.close()


def test_a_touch_is_taken_in_and_not_looked_at_again(
    folder: Path, store: ProjectStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    commit_one(store)
    hashes = count_hashes(monkeypatch)
    path = db_path(folder)
    before = path.stat()
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns + 5_000_000_000))
    assert store.check() is None
    assert len(hashes) == 1  # the same bytes: a touch
    assert store._stamp == store._stat_stamp()  # and the stamp is the file's again
    assert store.check() is None
    commit_one(store)
    assert len(hashes) == 1  # nothing more to compare


def test_a_file_changed_after_a_touch_is_still_taken_for_an_overwrite(
    folder: Path, tmp_path: Path, lock: OwnerLock
) -> None:
    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    path = db_path(folder)
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 5_000_000_000))
    commit_one(store)  # the touch is taken in: new stamp, same bytes
    other = tmp_path / "other"
    other.mkdir()
    create_layout(other)
    other_lock = OwnerLock(other)
    other_lock.acquire()
    other_store = ProjectStore.open_owner(other, other_lock)
    commit_one(other_store)
    other_store.close()
    other_lock.release()
    with db_path(other).open("rb") as source, path.open("r+b") as target:
        target.write(source.read())
        target.truncate()
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.reason == "replaced"
    store.close()


class Around:
    """The owner's connection, with a function that runs each statement: it can look at the
    file before and after, or do something to it in between."""

    def __init__(
        self,
        db: sqlite3.Connection,
        around: Callable[[str, Callable[[], sqlite3.Cursor]], sqlite3.Cursor],
    ) -> None:
        self._db = db
        self._around = around

    def execute(self, sql: str, *args: Any) -> sqlite3.Cursor:
        return self._around(sql, lambda: self._db.execute(sql, *args))

    def __getattr__(self, name: str) -> Any:
        return getattr(self._db, name)


def count_checkpoints(store: ProjectStore) -> list[str]:
    """Each checkpoint the owner asks for, from now on."""
    asked: list[str] = []

    def around(sql: str, run: Callable[[], sqlite3.Cursor]) -> sqlite3.Cursor:
        if "wal_checkpoint" in sql:
            asked.append(sql)
        return run()

    store._db = Around(store._db, around)  # type: ignore[assignment, arg-type]
    return asked


def count_hashes(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Each read of a whole file for its hash that the store makes, from now on."""
    real = store_module._sha256
    made: list[int] = []

    def counting(descriptor: int) -> str:
        made.append(descriptor)
        return real(descriptor)

    monkeypatch.setattr(store_module, "_sha256", counting)
    return made


def put_a_value(store: ProjectStore, number: int) -> None:
    """A commit that rewrites the same pages with the same number of bytes."""
    with store.change_state() as change:
        change.put("k", {"v": f"{number:06}" * 50})


def test_the_owners_own_checkpoints_are_not_taken_for_an_overwrite(
    folder: Path, store: ProjectStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(store_module, "_CHECKPOINT_PAGES", 4)
    checkpoints = count_checkpoints(store)
    for number in range(30):
        with store.change_state() as change:
            change.put(f"k{number}", {"v": "x" * 2000})
        commit_one(store)
    assert len(checkpoints) > 5  # the case is real: the file was written many times
    assert store.check() is None and store.rev == 30


def test_the_file_is_written_when_and_only_when_the_owner_checkpoints(
    folder: Path, store: ProjectStore
) -> None:
    """SQLite's own checkpoint at 1,000 pages would write the file when the owner does not
    know of it, so the connection has none (``wal_autocheckpoint`` is 0)."""
    assert store._db is not None
    assert store._db.execute("PRAGMA wal_autocheckpoint").fetchone()[0] == 0
    store._db.execute("PRAGMA synchronous = OFF")  # the writes are tested, not the sync
    checkpoints = count_checkpoints(store)
    path = db_path(folder)
    last = path.stat().st_mtime_ns
    for number in range(700):  # about 1,400 pages of log
        asked = len(checkpoints)
        put_a_value(store, number)
        now = path.stat().st_mtime_ns
        assert (now != last) == (len(checkpoints) > asked)
        last = now
    assert checkpoints  # and it did, once the log passed 1,000 pages


def test_a_checkpoint_that_does_not_move_the_stamp_is_still_known_to_the_owner(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Where times count whole seconds (HFS+, FAT, and Linux's coarse clock) a checkpoint
    that rewrites the same pages leaves the size and the modification time as they were.
    The owner then still takes the digest again, so that a touch after it is a touch and
    the commits that follow it are not set aside as an overwrite's."""
    monkeypatch.setattr(store_module, "_CHECKPOINT_PAGES", 4)
    store = ProjectStore.open_owner(folder, lock)
    path = db_path(folder)

    def frozen_clock(sql: str, run: Callable[[], sqlite3.Cursor]) -> sqlite3.Cursor:
        if "wal_checkpoint" not in sql:
            return run()
        before = path.stat()
        cursor = run()
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        return cursor

    store._db = Around(store._db, frozen_clock)  # type: ignore[assignment, arg-type]
    checkpoints = count_checkpoints(store)
    number = 0
    while (
        len(checkpoints) < 4
    ):  # the first gives the file its pages, the rest rewrite them
        number += 1
        put_a_value(store, number)
    stamp = path.stat()
    before = len(checkpoints)
    while len(checkpoints) == before:
        number += 1
        put_a_value(store, number)
    assert (path.stat().st_size, path.stat().st_mtime_ns) == (
        stamp.st_size,
        stamp.st_mtime_ns,
    )  # the stamp did not move, though the file was written
    os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns + 5_000_000_000))  # a touch
    number += 1
    put_a_value(store, number)  # the commit after the touch is not refused
    assert store.check() is None
    store.close()
    lock.release()
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    again = OwnerLock(folder)
    again.acquire()
    reopened = ProjectStore.open_owner(folder, again)
    kept = reopened.snapshot()
    assert kept.state_rev == number and kept.state["k"]["v"].startswith(f"{number:06}")
    reopened.close()
    again.release()


def test_ten_thousand_small_commits_keep_the_log_short_and_read_the_file_once_a_checkpoint(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(store_module, "_CHECKPOINT_PAGES", 50)
    hashes = count_hashes(monkeypatch)
    store = ProjectStore.open_owner(folder, lock)
    assert store._db is not None
    store._db.execute("PRAGMA synchronous = OFF")  # the count is tested, not the sync
    checkpoints = count_checkpoints(store)
    wal = folder / ".isd" / "studio.sqlite3-wal"
    # what the schema's steps left in the log: the growth is counted from there
    opened = wal.stat().st_size
    longest = 0
    for number in range(10_000):
        put_a_value(store, number)
        longest = max(longest, wal.stat().st_size)
    frame = 4096 + 24
    assert (
        longest <= opened + (50 + 20) * frame
    )  # the threshold and one commit's frames
    assert len(checkpoints) > 100
    assert len(hashes) == 1 + len(checkpoints)  # at open, and one for each checkpoint
    assert store.check() is None
    store.close()


def test_a_reader_that_holds_a_snapshot_does_not_cost_a_checkpoint_at_every_commit(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A reader's snapshot keeps the log from being truncated. The owner then waits until the
    log has grown by another threshold, and takes the digest again only if a try moved
    frames that an earlier one had not."""
    monkeypatch.setattr(store_module, "_CHECKPOINT_PAGES", 6)
    hashes = count_hashes(monkeypatch)
    store = ProjectStore.open_owner(folder, lock)
    put_a_value(store, 0)
    wal = folder / ".isd" / "studio.sqlite3-wal"
    reader = sqlite3.connect(
        store_module._uri(db_path(folder), "ro"), uri=True, isolation_level=None
    )
    try:
        reader.execute("BEGIN")
        reader.execute("SELECT COUNT(*) FROM state").fetchone()
        checkpoints = count_checkpoints(store)
        start = wal.stat().st_size
        started = time.monotonic()
        for number in range(1, 51):
            put_a_value(store, number)
        assert (
            time.monotonic() - started < 5
        )  # a try does not wait for the reader (10 s)
        assert store._db is not None
        assert store._db.execute("PRAGMA busy_timeout").fetchone()[0] == 10_000
        grown = (wal.stat().st_size - start) / (4096 + 24)
        assert grown > 60  # the case is real: far more than six pages
        assert len(checkpoints) <= grown / 6 + 1  # one try for each six pages, no more
        assert len(hashes) <= 2  # at open, and when the first try moved frames
        assert store.check() is None
    finally:
        reader.close()
    before = len(hashes)
    for number in range(51, 101):
        put_a_value(store, number)
    assert len(hashes) > before  # the reader is gone: a try moves the rest
    assert wal.stat().st_size < 30 * (4096 + 24)  # and the log is short again
    assert store.check() is None and store.state_rev == 101
    store.close()


def a_reader_that_stays_a_moment(
    folder: Path, inside: threading.Event, stay: float
) -> threading.Thread:
    """A reader in its own thread that is inside a read transaction (so inside the log) when
    ``inside`` is set, and leaves ``stay`` seconds later."""

    def read() -> None:
        reader = sqlite3.connect(
            store_module._uri(db_path(folder), "ro"), uri=True, isolation_level=None
        )
        try:
            reader.execute("BEGIN")
            reader.execute("SELECT COUNT(*) FROM state").fetchone()
            inside.set()
            time.sleep(stay)
            reader.execute("COMMIT")
        finally:
            reader.close()

    thread = threading.Thread(target=read)
    thread.start()
    return thread


def test_a_checkpoint_waits_a_moment_for_a_reader_that_is_inside_the_log(
    folder: Path, lock: OwnerLock
) -> None:
    """R4-1. A truncating checkpoint with no wait is busy whenever a reader is inside a read
    transaction, even at the latest snapshot: it moves every frame and cannot start the log
    again, and the log keeps its length."""
    store = ProjectStore.open_owner(folder, lock)
    for number in range(20):
        put_a_value(store, number)
    wal = folder / ".isd" / "studio.sqlite3-wal"
    assert wal.stat().st_size > 20 * (4096 + 24)  # the case is real: a log to truncate
    inside = threading.Event()
    reader = a_reader_that_stays_a_moment(folder, inside, 0.01)
    assert inside.wait(5)
    assert store._db is not None
    moved = store._checkpoint(store._db)  # the reader is in the log as it starts
    reader.join()
    assert moved is True
    assert wal.stat().st_size == 0  # and it is empty: the checkpoint truncated it
    assert store._db.execute("PRAGMA busy_timeout").fetchone()[0] == 10_000
    store._remember_the_file()  # what the owner does after a checkpoint that moved frames
    assert store.check() is None
    store.close()


def test_a_checkpoint_does_not_wait_longer_than_a_moment_for_a_reader_that_stays(
    folder: Path, lock: OwnerLock
) -> None:
    """A reader on an older snapshot keeps the log, and the wait is the short one, not the
    connection's ten seconds."""
    store = ProjectStore.open_owner(folder, lock)
    for number in range(20):
        put_a_value(store, number)
    inside = threading.Event()
    reader = a_reader_that_stays_a_moment(folder, inside, 1.5)
    assert inside.wait(5)
    put_a_value(store, 21)  # a snapshot older than the log's end
    assert store._db is not None
    started = time.monotonic()
    store._checkpoint(store._db)
    waited = time.monotonic() - started
    reader.join()
    assert store._wal_size() > 0  # the reader kept the log
    assert waited < 1.0  # about 50 ms, and nothing like ten seconds
    assert store._db.execute("PRAGMA busy_timeout").fetchone()[0] == 10_000
    store.close()


def test_a_reader_that_polls_does_not_make_the_log_grow_by_a_threshold_at_each_checkpoint(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R4-1. A client that polls the service has a reader inside the log much of the time. Each
    checkpoint that it caught added the threshold to the next interval: 66 MB over 8,000
    commits, with the real threshold. Here the threshold is 40 pages, and the log must stay
    within a few of them through thousands of commits."""
    monkeypatch.setattr(store_module, "_CHECKPOINT_PAGES", 40)
    store = ProjectStore.open_owner(folder, lock)
    assert store._db is not None
    store._db.execute("PRAGMA synchronous = OFF")  # the log is tested, not the sync
    checkpoints = count_checkpoints(store)
    stop = threading.Event()
    reads: list[int] = []
    failures: list[BaseException] = []

    def poll() -> None:
        try:
            while not stop.is_set():
                reader = sqlite3.connect(
                    store_module._uri(db_path(folder), "ro"),
                    uri=True,
                    isolation_level=None,
                )
                try:
                    reader.execute("BEGIN")
                    reader.execute("SELECT COUNT(*) FROM state").fetchone()
                    time.sleep(0.002)  # a read transaction of a few milliseconds
                    reader.execute("COMMIT")
                finally:
                    reader.close()
                reads.append(1)
                time.sleep(0.001)
        except BaseException as exc:  # noqa: BLE001 - reported below, from the main thread
            failures.append(exc)

    poller = threading.Thread(target=poll)
    poller.start()
    wal = folder / ".isd" / "studio.sqlite3-wal"
    frame = 4096 + 24
    longest = 0
    try:
        number = 0
        # 4,000 commits at least, and for as long as it takes the reader to have read 300 times:
        # the commits are quicker than the reads on a fast machine, and the reader is then
        # hardly there at all.
        while (number < 4_000 or len(reads) < 300) and number < 100_000:
            put_a_value(store, number)
            longest = max(longest, wal.stat().st_size)
            number += 1
    finally:
        stop.set()
        poller.join()
    assert not failures
    assert len(reads) >= 300 and len(checkpoints) > 100  # the case is real
    assert (
        longest <= 32 + (3 * 40 + 20) * frame
    )  # the threshold, a few caught, one commit
    assert store.check() is None
    store.close()


def test_frames_moved_are_counted_afresh_when_the_log_starts_again(
    folder: Path, lock: OwnerLock
) -> None:
    """A busy checkpoint says how many frames of the log's whole life are in the file. The
    same count is nothing new in the same log, and something new in a log that SQLite has
    started again (its salts change), whatever the number."""
    store = ProjectStore.open_owner(folder, lock)
    put_a_value(store, 1)
    real = store._db
    assert real is not None

    def busy_with_seven(sql: str, run: Callable[[], sqlite3.Cursor]) -> sqlite3.Cursor:
        if "wal_checkpoint" in sql:
            return real.execute("SELECT 1, 10, 7")  # busy, 10 frames, 7 of them moved
        return run()

    faked: Any = Around(real, busy_with_seven)
    assert store._checkpoint(faked) is True  # 7 frames the file had not got
    assert store._checkpoint(faked) is False  # the same 7: nothing new
    wal = folder / ".isd" / "studio.sqlite3-wal"
    with wal.open("r+b") as log_file:
        log_file.seek(16)
        log_file.write(b"\x01" * 8)  # new salts: a log that was started again
    assert store._checkpoint(faked) is True  # seven in a new log are new
    assert store._checkpoint(faked) is False


def test_a_checkpoint_that_fails_may_have_moved_frames_and_the_wait_is_put_back(
    folder: Path, lock: OwnerLock
) -> None:
    store = ProjectStore.open_owner(folder, lock)
    put_a_value(store, 1)
    real = store._db
    assert real is not None

    def fails(sql: str, run: Callable[[], sqlite3.Cursor]) -> sqlite3.Cursor:
        if "wal_checkpoint" in sql:
            raise sqlite3.OperationalError("disk I/O error")
        return run()

    faked: Any = Around(real, fails)
    assert store._checkpoint(faked) is True  # how far it got is not known
    assert real.execute("PRAGMA busy_timeout").fetchone()[0] == 10_000


def test_a_log_that_is_shorter_than_it_was_is_counted_from_where_it_is(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The log is started again, or removed: its size must not be read against the size it
    had, or no checkpoint would be made until it grew past that again."""
    monkeypatch.setattr(store_module, "_CHECKPOINT_PAGES", 4)
    store = ProjectStore.open_owner(folder, lock)
    checkpoints = count_checkpoints(store)
    store._wal_floor = 10**9
    for number in range(20):
        put_a_value(store, number)
    assert checkpoints
    store.close()


# On a rollback journal the owner keeps the header's fingerprint, not a hash of the file ------


@pytest.fixture
def network_store(folder: Path, lock: OwnerLock) -> Iterator[ProjectStore]:
    """A store in a folder that is recognised as a network share: a rollback journal."""
    owned = ProjectStore.open_owner(folder, lock, network=True)
    assert owned.journal_mode == "delete"
    yield owned
    owned.close()


def test_a_rollback_journal_reads_a_page_at_a_commit_and_never_the_whole_file(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every commit writes the file there, so a hash of it at every commit read the whole
    store each time: 426 ms at 1 GB on an internal drive, and seconds on a share."""
    hashes = count_hashes(monkeypatch)
    store = ProjectStore.open_owner(folder, lock, network=True)
    for number in range(30):
        put_a_value(store, number)
        commit_one(store)
    assert hashes == []  # not at open, and not at a commit
    assert store._file is not None
    assert store._seal == store_module._header_fingerprint(store._file)
    assert store._stamp == store._stat_stamp()
    assert store.check() is None and store.rev == 30
    store.close()


def test_a_commit_that_does_not_move_the_stamp_is_still_known_to_a_rollback_journal_owner(
    folder: Path, lock: OwnerLock
) -> None:
    """The fingerprint is taken after every commit, not only after one that moved the stamp:
    where times count whole seconds a commit that rewrites the same pages leaves the size
    and the time as they were."""
    store = ProjectStore.open_owner(folder, lock, network=True)
    path = db_path(folder)

    def frozen_clock(sql: str, run: Callable[[], sqlite3.Cursor]) -> sqlite3.Cursor:
        if sql != "COMMIT":
            return run()
        before = path.stat()
        cursor = run()
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        return cursor

    store._db = Around(store._db, frozen_clock)  # type: ignore[assignment, arg-type]
    for number in range(1, 6):
        put_a_value(store, number)
    stamp = path.stat()
    os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns + 5_000_000_000))  # a touch
    put_a_value(store, 6)  # the commit after the touch is not refused
    assert store.check() is None
    store.close()
    lock.release()
    again = OwnerLock(folder)
    again.acquire()
    reopened = ProjectStore.open_owner(folder, again, network=True)
    assert reopened.state_rev == 6
    reopened.close()
    again.release()


@pytest.mark.parametrize("how", ["touch", "attribute", "touch_and_attribute"])
def test_a_touch_or_an_attribute_does_not_stop_a_rollback_journal_owner(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    hashes = count_hashes(monkeypatch)
    store = ProjectStore.open_owner(folder, lock, network=True)
    for _ in range(5):
        commit_one(store)
    path = db_path(folder)
    before = path.stat()
    if "attribute" in how:
        set_an_attribute(path)
    if "touch" in how:
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns + 5_000_000_000))
    assert store.check() is None
    for _ in range(3):
        commit_one(store)
    assert store.check() is None and store.rev == 8
    assert hashes == []
    store.close()


def test_an_older_copy_written_over_a_rollback_journal_store_stops_the_owner(
    folder: Path, lock: OwnerLock
) -> None:
    """Another copy of the store differs in the change counter, which SQLite raises at each
    commit."""
    store = ProjectStore.open_owner(folder, lock, network=True)
    for _ in range(3):
        commit_one(store)
    path = db_path(folder)
    older = path.read_bytes()
    for _ in range(3):
        commit_one(store)
    with path.open("r+b") as target:
        target.write(older)
        target.truncate()
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.reason == "replaced"
    store.close()
    assert path.read_bytes() == older  # and the owner wrote nothing into it


def test_another_project_written_over_a_rollback_journal_store_stops_the_owner(
    folder: Path, lock: OwnerLock, tmp_path: Path
) -> None:
    store = ProjectStore.open_owner(folder, lock, network=True)
    commit_one(store)
    other = tmp_path / "other"
    other.mkdir()
    create_layout(other)
    other_lock = OwnerLock(other)
    other_lock.acquire()
    other_store = ProjectStore.open_owner(other, other_lock, network=True)
    for _ in range(4):  # a project with as many commits as this one is not told apart
        commit_one(other_store)
    other_store.close()
    other_lock.release()
    with db_path(other).open("rb") as source, db_path(folder).open("r+b") as target:
        target.write(source.read())
        target.truncate()
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.reason == "replaced"
    store.close()


def a_rollback_journal_owner_with_pages(folder: Path, lock: OwnerLock) -> ProjectStore:
    store = ProjectStore.open_owner(folder, lock, network=True)
    for number in range(30):
        with store.change_state() as change:
            change.put(f"k{number}", {"v": "x" * 1500})
    assert db_path(folder).stat().st_size > 8 * 4096
    return store


@pytest.mark.parametrize(
    "how", ["a page cut off", "the file cut to its first page", "a page added"]
)
def test_a_file_cut_or_extended_under_a_rollback_journal_owner_is_replaced_and_can_be_closed(
    folder: Path, lock: OwnerLock, how: str
) -> None:
    """R4-2. The fingerprint (the counter, the page count, page 1) is the same for a file
    that another process cut or extended, so the change was taken for a touch, and then
    ``PRAGMA data_version`` raised SQLite's own "malformed" out of ``check``, out of every
    write and out of ``close``, which never closed."""
    store = a_rollback_journal_owner_with_pages(folder, lock)
    connection = store._db
    path = db_path(folder)
    size = path.stat().st_size
    with path.open("r+b") as file:
        file.truncate(
            {"a page cut off": size - 4096, "a page added": size + 4096}.get(how, 4096)
        )
    changed = path.read_bytes()
    assert store.check() == "replaced"  # and not an exception from SQLite
    assert store._reason is not None and "overwritten in place" in store._reason
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.reason == "replaced"
    store.close()
    store.close()  # a second close is nothing, and not another exception
    assert store._db is None and connection is not None
    with pytest.raises(sqlite3.ProgrammingError):
        connection.execute("SELECT 1")  # the connection is closed
    assert path.read_bytes() == changed  # and the owner wrote nothing into the file


def test_a_data_version_that_cannot_be_read_is_a_file_that_cannot_be_read(
    folder: Path, store: ProjectStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R4-2, second part: whatever left the size and the fingerprint as they were, a file
    that SQLite then cannot read is a reason to stop writing, and not an exception."""
    commit_one(store)
    assert store.check() is None

    def malformed() -> int:
        raise sqlite3.DatabaseError("database disk image is malformed")

    monkeypatch.setattr(store, "_read_data_version", malformed)
    assert store.check() == "replaced"
    assert store._reason == "replaced: the file cannot be read"
    with pytest.raises(StoreReadOnly):
        commit_one(store)
    monkeypatch.undo()
    store.close()


CHECKS_THAT_RAISE = [
    pytest.param(
        sqlite3.DatabaseError("database disk image is malformed"), id="DatabaseError"
    ),
    pytest.param(sqlite3.OperationalError("database is locked"), id="OperationalError"),
    pytest.param(sqlite3.ProgrammingError("a closed database"), id="ProgrammingError"),
    pytest.param(OSError(errno.EIO, "Input/output error"), id="OSError"),
    pytest.param(
        PermissionError(errno.EACCES, "Permission denied"), id="PermissionError"
    ),
    pytest.param(RuntimeError("something else"), id="RuntimeError"),
    pytest.param(ValueError("not a number"), id="ValueError"),
    pytest.param(MemoryError(), id="MemoryError"),
]
"""What a look at the file can raise, as far as an ``Exception`` goes: SQLite's own errors
(one of them a ``DatabaseError`` and not the others), the operating system's, and whatever
else. ``close`` must close the connection for each."""


@pytest.mark.parametrize("failure", CHECKS_THAT_RAISE)
def test_close_closes_the_connection_whatever_the_check_raises(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch, failure: Exception
) -> None:
    """R4-2, third part: ``close`` ran the check before its ``try``, so an exception from it
    left the connection open, and every later ``close`` raised again. Round 5, break 6: the
    test raised only ``DatabaseError``, and a catch narrowed to it passed; so each of the
    exceptions that a look can raise is tried, and a check that always raises leaves the
    owner's log kept apart, as a file that cannot be read has it."""
    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    connection = store._db
    path = db_path(folder)
    before = hashlib.sha256(path.read_bytes()).hexdigest()
    owners_log = the_log(folder).read_bytes()

    def broken() -> str:
        raise failure

    monkeypatch.setattr(store, "_find_replacement", broken)
    store.close()  # does not raise
    store.close()
    assert store._db is None and connection is not None
    with pytest.raises(sqlite3.ProgrammingError):
        connection.execute("SELECT 1")
    assert (
        hashlib.sha256(path.read_bytes()).hexdigest() == before
    )  # nothing was written
    kept = list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert len(kept) == 1 and kept[0].read_bytes() == owners_log
    assert not the_log(folder).exists()


def fingerprint_of(path: Path) -> str:
    """The fingerprint of a file that no connection has open: it is opened and closed here,
    which an owner must not do to its own database."""
    with path.open("rb") as file:
        return store_module._header_fingerprint(file.fileno())


def test_the_header_fingerprint_is_the_counter_the_page_count_and_the_hash_of_page_1(
    tmp_path: Path,
) -> None:
    page = 4096
    header = bytearray(page * 3)
    header[16:18] = page.to_bytes(2, "big")
    header[24:28] = (7).to_bytes(4, "big")
    header[28:32] = (3).to_bytes(4, "big")
    path = tmp_path / "file"
    path.write_bytes(header)
    fingerprint = fingerprint_of(path)
    assert fingerprint == (
        f"7:3:{page * 3}:{hashlib.sha256(bytes(header[:page])).hexdigest()}"
    )
    counter = bytearray(header)
    counter[27] = 8  # the counter alone
    path.write_bytes(counter)
    assert fingerprint_of(path) != fingerprint
    pages = bytearray(header)
    pages[31] = 4  # the page count alone
    path.write_bytes(pages)
    assert fingerprint_of(path) != fingerprint
    first = bytearray(header)
    first[page - 1] = 1  # the last byte of page 1
    path.write_bytes(first)
    assert fingerprint_of(path) != fingerprint
    second = bytearray(header)
    second[page] = 1  # page 2: not read, and the limit that the docstring names
    path.write_bytes(second)
    assert fingerprint_of(path) == fingerprint
    cut = header[: page * 2]  # the same pages, one fewer
    path.write_bytes(cut)
    assert fingerprint_of(path) != fingerprint
    extended = header + bytes(page)  # and one more, of zeros
    path.write_bytes(extended)
    assert fingerprint_of(path) != fingerprint


def test_the_header_fingerprint_reads_a_page_of_65536_bytes_when_the_header_says_1(
    tmp_path: Path,
) -> None:
    header = bytearray(70_000)
    header[16:18] = (1).to_bytes(2, "big")  # SQLite writes 65536 as 1
    path = tmp_path / "file"
    path.write_bytes(header)
    fingerprint = fingerprint_of(path)
    inside = bytearray(header)
    inside[65_000] = 1
    path.write_bytes(inside)
    assert fingerprint_of(path) != fingerprint
    beyond = bytearray(header)
    beyond[66_000] = 1
    path.write_bytes(beyond)
    assert fingerprint_of(path) == fingerprint


# The retry that reads the file again, and the file that cannot be read -----------------------


def test_the_file_is_read_again_when_the_stamp_moves_while_it_is_read(
    folder: Path, store: ProjectStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = db_path(folder)
    real = store._read_seal
    calls: list[int] = []

    def moving() -> str:
        calls.append(1)
        if len(calls) == 1:
            stat = path.stat()
            os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 5_000_000_000))
        return real()

    monkeypatch.setattr(store, "_read_seal", moving)
    store._remember_the_file()
    assert len(calls) == 2  # the second read saw a stamp that stood still
    assert store._stamp == store._stat_stamp()


def test_a_file_that_moves_under_all_three_reads_keeps_the_stamp_from_before_the_last(
    folder: Path, store: ProjectStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = db_path(folder)
    real = store._read_seal
    calls: list[int] = []

    def moving() -> str:
        calls.append(1)
        stat = path.stat()
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 5_000_000_000))
        return real()

    monkeypatch.setattr(store, "_read_seal", moving)
    store._remember_the_file()
    assert len(calls) == 3  # it gives up
    assert (
        store._stamp != store._stat_stamp()
    )  # older than the file: a later look compares
    monkeypatch.undo()
    assert store.check() is None  # and the bytes were the same: a touch


def test_a_file_that_cannot_be_read_is_taken_for_a_replaced_one(
    folder: Path, store: ProjectStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    commit_one(store)
    path = db_path(folder)
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 5_000_000_000))

    def unreadable(descriptor: int) -> str:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(store_module, "_sha256", unreadable)
    assert store.check() == "replaced"
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.code == "unreadable_now"


@pytest.mark.parametrize("gone", ["at_the_identity", "at_the_stamp"])
def test_a_file_that_is_gone_is_taken_for_a_replaced_one(
    folder: Path, store: ProjectStore, monkeypatch: pytest.MonkeyPatch, gone: str
) -> None:
    commit_one(store)
    if gone == "at_the_identity":
        db_path(folder).unlink()
    else:  # it is there for the identity and gone when the stamp is taken
        monkeypatch.setattr(
            store, "_stat_stamp", lambda: (_ for _ in ()).throw(FileNotFoundError())
        )
    assert store.check() == "replaced"
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(store)
    assert refused.value.code == "changed_underneath"
    assert "the file is gone" in (refused.value.detail or "")


# Notes: what is synced, in what order, and the extended Windows forms ---------------------


def test_the_folder_is_synced_after_the_log_is_set_aside(
    folder: Path, lock: OwnerLock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Or a power cut can lose the new name, and the next owner finds the old log beside the
    restored file."""
    backup, _, _ = make_backup(tmp_path, "B")
    owner = live_owner(folder, lock, checkpoint_midway=False)
    restore_by_rename(backup, folder, tmp_path)
    events: list[str] = []
    real_unlink = Path.unlink

    def unlink(self: Path, missing_ok: bool = False) -> None:
        if self.name == "studio.sqlite3-wal":
            events.append("the log's name removed")
        real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", unlink)
    monkeypatch.setattr(store_module, "sync_folder", lambda f: events.append(f.name))
    owner.close()
    # The copy is made safe first, then the old name goes, and the folder is synced after it.
    assert events == [".isd", "the log's name removed", ".isd"]


def test_the_kept_log_is_synced_before_the_open_one_is_emptied(
    folder: Path, lock: OwnerLock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    backup, _, _ = make_backup(tmp_path, "B")
    owner = owner_whose_log_has_no_page_1(folder, lock)
    restore_in_place(backup, folder)
    events: list[str] = []
    real_truncate = os.truncate

    def truncate(path: Any, length: int) -> None:
        events.append("truncate")
        real_truncate(path, length)

    monkeypatch.setattr(os, "truncate", truncate)
    monkeypatch.setattr(
        store_module, "sync_file", lambda descriptor: events.append("file")
    )
    monkeypatch.setattr(store_module, "sync_folder", lambda f: events.append("folder"))
    owner.close()
    assert events == ["file", "folder", "truncate", "folder"]


def test_the_full_flush_is_asked_for_before_the_switch_to_wal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The switch writes the file's header, and that is synced as the rest is."""
    monkeypatch.setattr(store_module, "_MACOS", True)
    seen: list[str] = []
    with closing(sqlite3.connect(tmp_path / "x.sqlite3", isolation_level=None)) as db:
        db.set_trace_callback(seen.append)
        ProjectStore._configure(db, network=False)
    assert seen.index("PRAGMA fullfsync = ON") < seen.index("PRAGMA journal_mode = wal")


def test_the_extended_unc_prefix_is_read_in_any_case() -> None:
    plain = store_module._file_uri(PureWindowsPath(r"\\server\share\x\y.db"))
    for prefix in (r"\\?\UNC", r"\\?\unc", r"\\?\Unc"):
        path = PureWindowsPath(prefix + r"\server\share\x\y.db")
        assert store_module._file_uri(path) == plain


def test_a_file_overwritten_after_the_commit_is_not_checkpointed_into(
    folder: Path, lock: OwnerLock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The check just before a checkpoint: pages moved into a file that is a restored backup
    would mix the owner's log into it."""
    backup, lineage, rev = make_backup(tmp_path, "B")
    monkeypatch.setattr(store_module, "_CHECKPOINT_PAGES", 1)  # every commit is due
    store = ProjectStore.open_owner(folder, lock)
    put_a_value(store, 1)
    armed: list[bool] = [True]

    def restore_after_the_commit(
        sql: str, run: Callable[[], sqlite3.Cursor]
    ) -> sqlite3.Cursor:
        cursor = run()
        if sql == "COMMIT" and armed:
            armed.clear()
            restore_in_place(backup, folder)
        return cursor

    store._db = Around(store._db, restore_after_the_commit)  # type: ignore[assignment, arg-type]
    checkpoints = count_checkpoints(store)
    put_a_value(
        store, 2
    )  # its commit stands, and the file under it is then overwritten
    assert not checkpoints  # no checkpoint was asked for
    assert db_path(folder).read_bytes() == backup.read_bytes()  # the backup, as it was
    assert store.read_only_reason == "replaced"
    store.close()
    info = peek(folder)
    assert info is not None and (info.lineage, info.rev) == (lineage, rev)
    assert values(folder) == {"B": 200}


def test_a_file_that_cannot_be_read_after_a_checkpoint_stops_the_owner(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """What the owner knows of the file would be older than the file: it writes nothing more
    until it is opened again. The commit that was made stands."""
    monkeypatch.setattr(store_module, "_CHECKPOINT_PAGES", 1)
    store = ProjectStore.open_owner(folder, lock)
    put_a_value(store, 1)

    def unreadable(descriptor: int) -> str:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(store_module, "_sha256", unreadable)
    put_a_value(store, 2)
    assert store.read_only_reason == "replaced"
    with pytest.raises(StoreReadOnly):
        put_a_value(store, 3)
    assert store.state_rev == 2  # the second commit stands
    store.close()


def test_closing_does_not_wait_for_a_reader_and_says_when_the_wal_stayed(
    folder: Path, lock: OwnerLock, caplog: pytest.LogCaptureFixture
) -> None:
    import threading
    import time

    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    reader = sqlite3.connect(
        store_module._uri(db_path(folder), "ro"), uri=True, isolation_level=None
    )
    reader.execute("BEGIN")
    reader.execute("SELECT COUNT(*) FROM revisions").fetchone()  # an older snapshot
    commit_one(store)  # so the checkpoint has frames the reader's snapshot blocks
    started = time.monotonic()
    closer = threading.Thread(target=store.close, daemon=True)
    with caplog.at_level("WARNING"):
        closer.start()
        closer.join(10)
    try:
        assert not closer.is_alive(), "close() waited for the reader (about 200 s)"
        assert time.monotonic() - started < 5
        assert "could not be truncated" in caplog.text
    finally:
        reader.close()


# A restored backup is not undone or mixed by the owner's write-ahead log --------------------


def make_backup(tmp_path: Path, tag: str) -> tuple[Path, str, int]:
    """A closed project whose 200 keys all say ``tag``: its file, its lineage, its rev."""
    where = tmp_path / f"backup-{tag}"
    where.mkdir()
    create_layout(where)
    held = OwnerLock(where)
    held.acquire()
    made = ProjectStore.open_owner(where, held)
    with made.change_state() as change:
        for number in range(200):
            change.put(f"k{number:03}", {"v": tag * 300})
    commit_one(made, f"backup.{tag}")
    lineage, rev = made.lineage, made.rev
    made.close()
    held.release()
    return db_path(where), lineage, rev


def live_owner(
    folder: Path, lock: OwnerLock, *, checkpoint_midway: bool
) -> ProjectStore:
    owner = ProjectStore.open_owner(folder, lock)
    with owner.change_state() as change:
        for number in range(200):
            change.put(f"k{number:03}", {"v": "L" * 300})
    if checkpoint_midway:
        assert owner._db is not None
        owner._db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        owner._remember_the_file()  # a checkpoint outside a commit, as a test
    with owner.change_state() as change:
        for number in range(0, 200, 40):
            change.put(f"k{number:03}", {"v": "W" * 300})
    commit_one(owner, "live.op")
    return owner


def values(folder: Path) -> dict[str, int]:
    seen: dict[str, int] = {}
    for value in state_of(ProjectStore.open_reader(folder))[1].values():
        seen[value["v"][0]] = seen.get(value["v"][0], 0) + 1
    return seen


def restore_by_rename(backup: Path, folder: Path, tmp_path: Path) -> None:
    copy = tmp_path / "restoring.sqlite3"
    shutil.copy2(backup, copy)
    os.replace(copy, db_path(folder))


def restore_in_place(backup: Path, folder: Path) -> None:
    with backup.open("rb") as source, db_path(folder).open("r+b") as target:
        target.write(source.read())
        target.truncate()


@pytest.mark.skipif(
    os.name == "nt", reason="Windows does not remove a file that is open"
)
@pytest.mark.parametrize("larger", ["the_backup", "the_owners_file"])
@pytest.mark.parametrize("how", ["removed", "another_in_its_place"])
def test_a_database_restored_after_the_log_was_found_lost_is_not_written_into(
    folder: Path, lock: OwnerLock, tmp_path: Path, how: str, larger: str
) -> None:
    """Round 2, F2. Removing the log before copying a backup over is what people are often
    told to do. An owner that had seen its log go did not look again, and its close wrote
    the log that it still had open into the restored file."""
    backup, lineage, rev = make_backup(tmp_path, "B")
    owner = ProjectStore.open_owner(folder, lock)
    with owner.change_state() as change:
        for number in range(600 if larger == "the_owners_file" else 3):
            change.put(f"own{number:03}", {"v": "x" * 300})
    commit_one(owner)
    log_file = the_log(folder)
    if how == "removed":
        log_file.unlink()
    else:
        other = folder / "other-log"
        other.write_bytes(log_file.read_bytes())
        os.replace(other, log_file)
    assert owner.check() == "replaced"  # found, and remembered
    restore_in_place(backup, folder)
    owner.close()
    assert db_path(folder).read_bytes() == backup.read_bytes()
    # A log that is not the owner's stays where it is (the person may have restored it
    # with the file), and whoever reads next reads it with the file.
    if how == "removed":
        info = peek(folder)
        assert info is not None and (info.lineage, info.rev) == (lineage, rev)


@pytest.mark.parametrize("checkpoint_midway", [False, True])
@pytest.mark.parametrize("how", ["rename", "in_place"])
def test_a_restored_backup_is_not_undone_or_mixed_by_the_owners_leftover_wal(
    folder: Path,
    lock: OwnerLock,
    tmp_path: Path,
    how: str,
    checkpoint_midway: bool,
) -> None:
    backup, lineage, rev = make_backup(tmp_path, "B")
    owner = live_owner(folder, lock, checkpoint_midway=checkpoint_midway)
    if how == "rename":
        restore_by_rename(backup, folder, tmp_path)
    else:
        restore_in_place(backup, folder)
    assert owner.check() == "replaced"
    owner.close()
    names = sorted(p.name for p in (folder / ".isd").iterdir())
    assert "studio.sqlite3-wal" not in names and "studio.sqlite3-shm" not in names
    kept = [n for n in names if n.startswith("studio.sqlite3-wal.replaced-")]
    assert len(kept) == 1  # what the owner had not yet written is kept, out of the way
    info = peek(folder)
    assert info is not None and (info.lineage, info.rev) == (lineage, rev)
    assert values(folder) == {"B": 200}
    again = ProjectStore.open_owner(
        folder, lock
    )  # the next owner sees the backup, whole
    assert again.lineage == lineage and state_of(again)[1]["k000"]["v"][0] == "B"
    again.close()


def test_a_wal_that_is_not_the_owners_is_left_where_it_is(
    folder: Path, lock: OwnerLock, tmp_path: Path
) -> None:
    """When the person restores both files, the WAL at the path belongs to the backup."""
    backup, _, _ = make_backup(tmp_path, "B")
    owner = live_owner(folder, lock, checkpoint_midway=False)
    wal = folder / ".isd" / "studio.sqlite3-wal"
    wal_copy = tmp_path / "restoring-wal"
    shutil.copy2(wal, wal_copy)
    restore_by_rename(backup, folder, tmp_path)
    os.replace(wal_copy, wal)  # a different file at the path
    expected = wal.read_bytes()
    owner.close()
    assert wal.read_bytes() == expected
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))


def owner_whose_log_has_no_page_1(folder: Path, lock: OwnerLock) -> ProjectStore:
    """An owner whose file was checkpointed and whose log holds only rewrites of pages the
    file already has: the file did not grow, so the header on page 1 was not written again."""
    owner = ProjectStore.open_owner(folder, lock)
    with owner.change_state() as change:
        change.put("k", {"v": "a" * 100})
    assert owner._db is not None
    owner._db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
    owner._remember_the_file()  # a checkpoint outside a commit, as a test
    with owner.change_state() as change:
        change.put("k", {"v": "b" * 100})
    return owner


def test_a_larger_backup_restored_over_the_file_is_not_written_into_when_the_owner_closes(
    folder: Path, lock: OwnerLock, tmp_path: Path
) -> None:
    """SQLite checkpoints the log into the file when the last connection closes, and a
    snapshot is held so that this is not the last. Where the log has no copy of page 1 (no
    commit since the last checkpoint grew the file) and the restored file has more pages
    than the owner's, no snapshot can be read ("malformed"), and the close would write the
    owner's pages into the backup and cut it to the owner's size."""
    backup, lineage, rev = make_backup(tmp_path, "B")
    owner = owner_whose_log_has_no_page_1(folder, lock)
    assert backup.stat().st_size > db_path(folder).stat().st_size
    restore_in_place(backup, folder)
    wal = folder / ".isd" / "studio.sqlite3-wal"
    owners_log = wal.read_bytes()
    assert owner.check() == "replaced"
    owner.close()
    assert db_path(folder).read_bytes() == backup.read_bytes()  # the backup, as it was
    kept = list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert (
        len(kept) == 1 and kept[0].read_bytes() == owners_log
    )  # the owner's log is kept
    assert not wal.exists()
    info = peek(folder)
    assert info is not None and (info.lineage, info.rev) == (lineage, rev)
    assert values(folder) == {"B": 200}


def test_a_log_that_is_not_the_owners_is_left_alone_when_no_snapshot_can_be_held(
    folder: Path, lock: OwnerLock, tmp_path: Path
) -> None:
    """The person restored the log with a larger file: it is theirs, and is not emptied."""
    backup, _, _ = make_backup(tmp_path, "B")
    owner = owner_whose_log_has_no_page_1(folder, lock)
    wal = folder / ".isd" / "studio.sqlite3-wal"
    wal_copy = tmp_path / "restoring-wal"
    shutil.copy2(wal, wal_copy)
    restore_by_rename(backup, folder, tmp_path)
    os.replace(wal_copy, wal)  # a different file at the path
    expected = wal.read_bytes()
    assert expected
    owner.close()
    assert wal.read_bytes() == expected
    assert db_path(folder).read_bytes() == backup.read_bytes()
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))


# R4-3: a file with no content under an owner ---------------------------------------------


def the_log(folder: Path) -> Path:
    return folder / ".isd" / "studio.sqlite3-wal"


def make_the_file_empty(folder: Path, tmp_path: Path, how: str) -> None:
    """What an interrupted copy over it leaves: in place, or a new empty file at the path."""
    if how == "in_place":
        os.truncate(db_path(folder), 0)
    else:
        empty = tmp_path / "empty"
        empty.write_bytes(b"")
        os.replace(empty, db_path(folder))


@pytest.mark.parametrize("read_first", [False, True])
@pytest.mark.parametrize("how", ["in_place", "rename"])
def test_a_file_emptied_under_the_owner_does_not_cost_it_its_log(
    folder: Path, lock: OwnerLock, tmp_path: Path, how: str, read_first: bool
) -> None:
    """R4-3. When a connection begins its first read of a database with no pages, SQLite
    deletes the ``-wal`` beside it, even from a read-only connection. A read through the
    owner (a GET of the service) did, and the close then had nothing to keep: the commits
    that were acknowledged and were only in the log were gone, and nothing said so."""
    owner = live_owner(folder, lock, checkpoint_midway=False)
    wal = the_log(folder)
    owners_log = wal.read_bytes()
    assert owners_log
    make_the_file_empty(folder, tmp_path, how)
    if read_first:
        with pytest.raises(StoreError, match="has no content"):
            _ = owner.rev  # as a GET of the service reads it
        assert wal.read_bytes() == owners_log  # the read did not delete it
    assert owner.check() == "replaced"
    owner.close()
    kept = list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert len(kept) == 1 and kept[0].read_bytes() == owners_log  # what it had, whole
    assert not wal.exists()
    assert db_path(folder).stat().st_size == 0  # and the file is as the person left it


@pytest.mark.parametrize(
    "read",
    [
        lambda s: s.rev,
        lambda s: s.lineage,
        lambda s: s.state_rev,
        lambda s: s.revisions(),
        lambda s: s.snapshot(),
        lambda s: s.command("x"),
        lambda s: s.journal_mode,
    ],
)
def test_no_read_through_an_owner_connects_to_an_empty_file(
    folder: Path,
    lock: OwnerLock,
    read: Callable[[ProjectStore], object],
) -> None:
    owner = live_owner(folder, lock, checkpoint_midway=False)
    wal = the_log(folder)
    owners_log = wal.read_bytes()
    os.truncate(db_path(folder), 0)
    with pytest.raises(StoreError, match="has no content"):
        read(owner)
    assert wal.read_bytes() == owners_log
    owner.close()


def test_a_file_that_is_not_empty_is_read_through_an_owner_as_before(
    folder: Path, lock: OwnerLock
) -> None:
    """The guard is for a file with no bytes, and for an owner. A reader has no log of its own."""
    owner = live_owner(folder, lock, checkpoint_midway=False)
    assert owner.rev == 1 and owner.check() is None
    reader = ProjectStore.open_reader(folder)
    assert reader.rev == 1
    owner.close()


def test_the_close_copies_the_log_before_any_read_connection_is_made(
    folder: Path, lock: OwnerLock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The guard leaves a gap between its look at the size and the connection. The copy is
    what keeps the commits whatever deletes the log after it, as a connection that SQLite
    finds a database of no pages at does."""
    owner = live_owner(folder, lock, checkpoint_midway=False)
    wal = the_log(folder)
    owners_log = wal.read_bytes()
    restore_by_rename(make_backup(tmp_path, "B")[0], folder, tmp_path)

    def holding_it_deletes_the_log(self: ProjectStore) -> None:
        wal.unlink()  # what SQLite does to it

    monkeypatch.setattr(ProjectStore, "_hold_a_snapshot", holding_it_deletes_the_log)
    owner.close()
    kept = list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert len(kept) == 1 and kept[0].read_bytes() == owners_log


# R4-4: a file that cannot be read for a moment is not a replaced one -----------------------


def an_owner_whose_file_could_not_be_read(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> tuple[ProjectStore, dict[str, bool]]:
    """Five acknowledged commits, all in the log. The file is touched, so that the owner
    reads it, and the read fails: the write is refused."""
    owner = ProjectStore.open_owner(folder, lock)
    for _ in range(5):
        commit_one(owner)
    path = db_path(folder)
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 5_000_000_000))
    real = store_module._sha256
    state = {"fail": True}

    def unreadable(descriptor: int) -> str:
        if state["fail"]:
            raise PermissionError(13, "Permission denied")
        return real(descriptor)

    monkeypatch.setattr(store_module, "_sha256", unreadable)
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(owner)
    assert refused.value.code == "unreadable_now"
    assert refused.value.reason == "replaced"
    return owner, state


def test_a_file_that_could_be_read_again_by_the_close_is_closed_as_normal(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R4-4. "Cannot be read" is a reason to stop writing and not proof of a replacement.
    The close set the log aside for it, and the five acknowledged commits were outside the
    project."""
    owner, state = an_owner_whose_file_could_not_be_read(folder, lock, monkeypatch)
    state["fail"] = False
    assert owner.check() == "replaced"  # the first reason is kept: it writes no more
    owner.close()
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert store_files(folder) == [
        "studio.sqlite3"
    ]  # checkpointed, and out of WAL mode
    reopened = ProjectStore.open_owner(folder, lock)
    assert reopened.rev == 5  # every one
    reopened.close()


def test_a_file_that_still_cannot_be_read_at_the_close_is_set_aside_as_before(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner, _ = an_owner_whose_file_could_not_be_read(folder, lock, monkeypatch)
    owners_log = the_log(folder).read_bytes()
    owner.close()
    kept = list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert len(kept) == 1 and kept[0].read_bytes() == owners_log
    assert not the_log(folder).exists()


def test_a_file_found_replaced_at_the_close_is_set_aside_though_it_could_be_read(
    folder: Path, lock: OwnerLock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    backup, lineage, rev = make_backup(tmp_path, "B")
    owner, state = an_owner_whose_file_could_not_be_read(folder, lock, monkeypatch)
    owners_log = the_log(folder).read_bytes()
    restore_in_place(backup, folder)
    state["fail"] = False
    owner.close()
    kept = list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert len(kept) == 1 and kept[0].read_bytes() == owners_log
    assert db_path(folder).read_bytes() == backup.read_bytes()  # the backup, as it was
    info = peek(folder)
    assert info is not None and (info.lineage, info.rev) == (lineage, rev)


@pytest.mark.skipif(
    os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="needs an account that permissions bind",
)
def test_a_file_that_is_unreadable_by_permission_for_a_moment_costs_nothing(
    folder: Path, lock: OwnerLock
) -> None:
    """The reviewer's case: ``chmod 000``, a write, ``chmod 644``, close. The owner reads its
    file through the descriptor it opened, so what the account may open meanwhile does not
    matter to it: the write is made and the close is as normal."""
    owner = ProjectStore.open_owner(folder, lock)
    for _ in range(5):
        commit_one(owner)
    path = db_path(folder)
    path.chmod(0o000)
    try:
        commit_one(owner)
        assert owner.check() is None
    finally:
        path.chmod(0o644)
    owner.close()
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    reopened = ProjectStore.open_owner(folder, lock)
    assert reopened.rev == 6
    reopened.close()


# Round 5, note 2: a check that raises is looked at again at close -------------------------


def the_close_warning(caplog: pytest.LogCaptureFixture) -> str:
    messages = [
        r.getMessage()
        for r in caplog.records
        if r.getMessage().startswith("The store of")
    ]
    assert len(messages) == 1, messages
    return messages[0]


@pytest.mark.parametrize("failure", CHECKS_THAT_RAISE)
def test_a_look_at_the_close_that_raises_once_is_made_again(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch, failure: Exception
) -> None:
    """Round 5, note 2. A look at the file that raises was taken for a replacement, and the
    log was set aside with a warning that the store was replaced, though nothing was: R4-4's
    class, by way of an exception and not of a file that cannot be read. The look is made
    again, for any exception, and the close is as normal when it then finds the file the
    owner's."""
    owner = ProjectStore.open_owner(folder, lock)
    for _ in range(5):
        commit_one(owner)
    real = owner._find_replacement
    looks: list[None] = []

    def once() -> str | None:
        looks.append(None)
        if len(looks) == 1:
            raise failure
        return real()

    monkeypatch.setattr(owner, "_find_replacement", once)
    owner.close()
    assert len(looks) == 2
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert store_files(folder) == [
        "studio.sqlite3"
    ]  # checkpointed, and out of WAL mode
    reopened = ProjectStore.open_owner(folder, lock)
    assert reopened.rev == 5  # every one
    reopened.close()


@pytest.mark.parametrize(
    "failure",
    [
        pytest.param(sqlite3.OperationalError("database is locked"), id="locked"),
        pytest.param(sqlite3.OperationalError("disk I/O error"), id="io"),
        pytest.param(
            sqlite3.DatabaseError("database disk image is malformed"), id="malformed"
        ),
    ],
)
def test_a_data_version_that_fails_once_at_the_close_is_read_again(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch, failure: Exception
) -> None:
    """The way in that the review named: ``PRAGMA data_version`` raising an
    ``OperationalError`` ("database is locked", "disk I/O error") is "cannot be read" for
    ``_find_replacement``, which returns and does not raise, and the close then set the log
    aside on its first look."""
    owner = ProjectStore.open_owner(folder, lock)
    for _ in range(5):
        commit_one(owner)
    real = owner._read_data_version
    reads: list[None] = []

    def once() -> int:
        reads.append(None)
        if len(reads) == 1:
            raise failure
        return real()

    monkeypatch.setattr(owner, "_read_data_version", once)
    owner.close()
    assert len(reads) == 2
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    reopened = ProjectStore.open_owner(folder, lock)
    assert reopened.rev == 5
    reopened.close()


def test_a_file_whose_data_version_could_not_be_read_is_closed_as_normal_when_it_can_be(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The owner stopped on a data version that raised; at the close the version reads, and
    the file is the owner's: the log is not set aside."""
    owner = ProjectStore.open_owner(folder, lock)
    for _ in range(5):
        commit_one(owner)

    def locked() -> int:
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(owner, "_read_data_version", locked)
    assert owner.check() == "replaced"
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(owner)
    assert refused.value.code == "unreadable_now"
    monkeypatch.undo()
    owner.close()
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    reopened = ProjectStore.open_owner(folder, lock)
    assert reopened.rev == 5
    reopened.close()


@pytest.mark.parametrize("failure", CHECKS_THAT_RAISE)
def test_a_file_that_cannot_be_looked_at_three_times_is_set_aside_and_the_warning_says_so(
    folder: Path,
    lock: OwnerLock,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    failure: Exception,
) -> None:
    """Three looks, and no more. What was found is that the file could not be read, and the
    warning said "was replaced while it was open" though nothing was."""
    owner = ProjectStore.open_owner(folder, lock)
    for _ in range(5):
        commit_one(owner)
    owners_log = the_log(folder).read_bytes()
    looks: list[None] = []

    def always() -> str:
        looks.append(None)
        raise failure

    monkeypatch.setattr(owner, "_find_replacement", always)
    with caplog.at_level("WARNING"):
        owner.close()
    assert len(looks) == 3
    kept = list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert len(kept) == 1 and kept[0].read_bytes() == owners_log
    warning = the_close_warning(caplog)
    assert "could not be read when it was closed" in warning
    assert "was replaced while it was open" not in warning
    assert kept[0].name in warning


def test_a_file_found_replaced_at_the_close_says_it_was_replaced(
    folder: Path,
    lock: OwnerLock,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    backup, _, _ = make_backup(tmp_path, "B")
    owner = ProjectStore.open_owner(folder, lock)
    for _ in range(5):
        commit_one(owner)
    restore_in_place(backup, folder)
    with caplog.at_level("WARNING"):
        owner.close()
    warning = the_close_warning(caplog)
    assert "was replaced while it was open" in warning
    assert "could not be read" not in warning


# Note 3: a log that could not be copied -------------------------------------------------


def a_copy_that_runs_out_of_room(src: Any, dst: Any, *args: Any, **kwargs: Any) -> None:
    Path(dst).write_bytes(b"a part of it")  # what a full disk leaves
    raise OSError(errno.ENOSPC, "No space left on device")


def test_a_log_that_cannot_be_copied_for_want_of_room_is_said_to_be_lost(
    folder: Path,
    lock: OwnerLock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The warning said what the owner had not written "is kept in" a file that was empty,
    or a part of the copy. It says the commits could not be kept, and leaves no file that
    looks like a copy."""
    backup, _, _ = make_backup(tmp_path, "B")
    owner = owner_whose_log_has_no_page_1(folder, lock)
    restore_in_place(backup, folder)  # larger: no snapshot can be held
    monkeypatch.setattr(shutil, "copyfile", a_copy_that_runs_out_of_room)
    with caplog.at_level("WARNING"):
        owner.close()
    warning = [
        r.getMessage() for r in caplog.records if "was replaced" in r.getMessage()
    ]
    assert len(warning) == 1
    assert "could not be kept" in warning[0] and "in no file" in warning[0]
    assert "is kept in" not in warning[0]
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert not the_log(folder).exists()
    assert db_path(folder).read_bytes() == backup.read_bytes()


def test_a_log_that_cannot_be_copied_is_kept_whole_when_a_snapshot_can_be_held(
    folder: Path,
    lock: OwnerLock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Nothing was emptied, so the log is moved aside whole, and "is kept in" is true."""
    owner = live_owner(folder, lock, checkpoint_midway=False)
    owners_log = the_log(folder).read_bytes()
    restore_by_rename(make_backup(tmp_path, "B")[0], folder, tmp_path)
    monkeypatch.setattr(shutil, "copyfile", a_copy_that_runs_out_of_room)
    with caplog.at_level("WARNING"):
        owner.close()
    kept = list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert len(kept) == 1 and kept[0].read_bytes() == owners_log
    assert "is kept in" in caplog.text and "could not be kept" not in caplog.text


def test_a_read_connection_that_fails_on_its_first_read_is_closed(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A database that SQLite finds damaged ("malformed") raised a ``DatabaseError`` that is
    not an ``OperationalError``, and the handle was left open until the garbage collector
    came: the owner's switch to WAL, in the same process, then failed with "database is
    locked". Found by the case of note 4."""
    ProjectStore.open_owner(folder, lock).close()
    opened: list[sqlite3.Connection] = []

    class Failing(sqlite3.Connection):
        def execute(self, sql: str, *args: Any) -> sqlite3.Cursor:
            if sql == "PRAGMA schema_version":
                raise sqlite3.DatabaseError("database disk image is malformed")
            return super().execute(sql, *args)

    def connect(uri: str) -> sqlite3.Connection:
        db = sqlite3.connect(
            uri, uri=True, timeout=10, isolation_level=None, factory=Failing
        )
        opened.append(db)
        return db

    monkeypatch.setattr(store_module, "_connect_read", connect)
    with pytest.raises(sqlite3.DatabaseError):
        store_module._read_connection(db_path(folder))
    assert len(opened) == 1
    with pytest.raises(sqlite3.ProgrammingError, match="closed"):
        opened[0].cursor()


# Note 4: killed after the copy and before the emptying ----------------------------------

KILLED_AFTER_THE_COPY = r"""
import os, signal, sys
from pathlib import Path
from isd_studio.workspace.lock import OwnerLock
from isd_studio.workspace.store import ProjectStore
folder, backup = Path(sys.argv[1]), Path(sys.argv[2])
lock = OwnerLock(folder); lock.acquire(port=1)
owner = ProjectStore.open_owner(folder, lock)
with owner.change_state() as change:
    change.put("k", {"v": "a" * 100})
owner._db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
owner._remember_the_file()
with owner.change_state() as change:
    change.put("k", {"v": "b" * 100})
with backup.open("rb") as source, (folder / ".isd" / "studio.sqlite3").open("r+b") as target:
    target.write(source.read())
    target.truncate()
os.truncate = lambda *a, **k: os.kill(os.getpid(), signal.SIGKILL)
owner.close()
"""


@pytest.mark.skipif(os.name == "nt", reason="needs SIGKILL")
def test_a_log_left_by_a_close_that_was_killed_after_the_copy_is_set_aside_by_the_next_owner(
    folder: Path, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """The restored file is intact. The owner's log and ``-shm`` stay beside it with the kept
    copy, and the next open refused the folder as "not a Studio project store"."""
    backup, lineage, rev = make_backup(tmp_path, "B")
    killed = subprocess.run(
        [sys.executable, "-c", KILLED_AFTER_THE_COPY, str(folder), str(backup)],
        check=False,
    )
    assert killed.returncode == -9
    wal = the_log(folder)
    (kept,) = (folder / ".isd").glob("studio.sqlite3-wal.replaced-*")
    left = wal.read_bytes()
    assert (
        left and kept.read_bytes() == left
    )  # the copy was made, and the log is still there
    assert db_path(folder).read_bytes() == backup.read_bytes()
    for read in (lambda: peek(folder), lambda: ProjectStore.open_reader(folder)):
        with pytest.raises(StoreLeftHalfClosed) as refused:
            read()
        assert not isinstance(refused.value, NotAStore)
        assert kept.name in str(refused.value)
        assert "next owner" in str(refused.value)
    assert wal.read_bytes() == left  # a reader changed nothing
    lock = OwnerLock(folder)
    lock.acquire(port=2)
    try:
        with caplog.at_level("WARNING"):
            owner = ProjectStore.open_owner(folder, lock)
        assert "was left beside a file that was restored" in caplog.text
        assert (owner.lineage, owner.rev) == (lineage, rev)
        assert values(folder) == {"B": 200}  # the backup, whole
        owner.close()
    finally:
        lock.release()
    assert store_files(folder) == ["studio.sqlite3", kept.name]
    assert kept.read_bytes() == left  # and the copy still has what the log held


@pytest.mark.skipif(os.name == "nt", reason="needs SIGKILL")
def test_a_log_that_is_not_the_same_as_a_kept_copy_is_not_removed(
    folder: Path, tmp_path: Path
) -> None:
    backup, _, _ = make_backup(tmp_path, "B")
    subprocess.run(
        [sys.executable, "-c", KILLED_AFTER_THE_COPY, str(folder), str(backup)],
        check=False,
    )
    (kept,) = (folder / ".isd").glob("studio.sqlite3-wal.replaced-*")
    changed = bytearray(kept.read_bytes())
    changed[-1] ^= 1  # one byte
    kept.write_bytes(bytes(changed))
    left = the_log(folder).read_bytes()
    lock = OwnerLock(folder)
    lock.acquire(port=2)
    try:
        with pytest.raises(NotAStore):  # as before: the log is not one a copy keeps
            ProjectStore.open_owner(folder, lock)
    finally:
        lock.release()
    assert the_log(folder).read_bytes() == left  # and nothing was removed


def test_a_commit_is_synced_before_it_is_acknowledged_in_either_journal_mode(
    folder: Path, tmp_path: Path, lock: OwnerLock
) -> None:
    """With ``NORMAL`` under WAL a power cut can drop the last commits, and their revision
    numbers are then issued again under the same lineage."""
    store = ProjectStore.open_owner(folder, lock)
    assert store.journal_mode == "wal" and store.synchronous == 2
    store.close()
    other = tmp_path / "net"
    other.mkdir()
    create_layout(other)
    held = OwnerLock(other)
    held.acquire()
    network = ProjectStore.open_owner(other, held, network=True)
    assert network.journal_mode == "delete" and network.synchronous == 2
    network.close()
    held.release()


def store_files(folder: Path) -> list[str]:
    return sorted(
        p.name for p in (folder / ".isd").iterdir() if p.name.startswith("studio")
    )


def test_reading_a_closed_project_leaves_nothing_behind(
    folder: Path, lock: OwnerLock
) -> None:
    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    store.close()
    before = db_path(folder).read_bytes()
    for _ in range(2):
        assert peek(folder) is not None
        reader = ProjectStore.open_reader(folder)
        assert reader.rev == 1 and state_of(reader)[0] == 0
    # A cloud client syncs these files and a copy carries them: a closed project's state
    # is studio.sqlite3 alone, whoever has looked at it.
    assert store_files(folder) == ["studio.sqlite3"]
    assert db_path(folder).read_bytes() == before
    again = ProjectStore.open_owner(folder, lock)  # and the next owner has WAL again
    assert again.journal_mode == "wal" and again.rev == 1
    commit_one(again)
    again.close()
    assert store_files(folder) == ["studio.sqlite3"]


def test_a_reader_that_is_open_keeps_the_log_and_the_next_close_cleans_up(
    folder: Path, lock: OwnerLock
) -> None:
    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    reader = sqlite3.connect(
        store_module._uri(db_path(folder), "ro"), uri=True, isolation_level=None
    )
    reader.execute("SELECT COUNT(*) FROM revisions").fetchone()
    store.close()  # still a reader: the journal mode cannot change, and nothing fails
    reader.close()
    again = ProjectStore.open_owner(folder, lock)
    again.close()
    assert store_files(folder) == ["studio.sqlite3"]


def writers_from(folder: Path) -> str:
    with closing(raw(folder)) as db:
        return str(
            db.execute("SELECT value FROM meta WHERE key = 'writers_from'").fetchone()[
                0
            ]
        )


def test_a_later_additive_step_does_not_lower_the_lowest_writer(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A step makes a NOT NULL column, so only its own schema may write; the next step only
    adds a table."""
    ProjectStore.open_owner(folder, lock).close()
    step_2 = Migration(
        NEXT, "ALTER TABLE state ADD COLUMN stamp TEXT NOT NULL DEFAULT 'x';", NEXT
    )
    step_3 = Migration(NEXT + 1, "CREATE TABLE extra (x TEXT);", 1)
    monkeypatch.setattr(
        store_module, "MIGRATIONS", (*store_module.MIGRATIONS, step_2, step_3)
    )
    ProjectStore.open_owner(folder, lock).close()
    assert writers_from(folder) == str(
        NEXT
    )  # not 1: a Studio of schema 1 may not write it


def test_the_lowest_writer_never_falls_and_never_passes_the_schema() -> None:
    steps = store_module.MIGRATIONS
    assert [s.version for s in steps] == list(range(1, len(steps) + 1))
    lowest = 0
    for step in steps:
        assert 1 <= step.writers_from <= step.version
        lowest = max(lowest, step.writers_from)  # what the store records
    assert lowest <= steps[-1].version


def test_a_store_that_does_not_say_who_may_write_is_read_only_to_an_older_studio(
    folder: Path, lock: OwnerLock
) -> None:
    ProjectStore.open_owner(folder, lock).close()
    with closing(raw(folder)) as db:
        db.execute(f"PRAGMA user_version = {NEXT}")
        db.execute("DELETE FROM meta WHERE key = 'writers_from'")
    info = peek(folder)
    assert info is not None and info.writers_from == NEXT  # not 1
    store = ProjectStore.open_owner(folder, lock)
    assert store.read_only_reason == "newer"
    store.close()


def test_a_network_share_gets_a_uri_without_an_authority() -> None:
    unc = PureWindowsPath(r"\\server\share\My Project\.isd\studio.sqlite3")
    assert (
        store_module._file_uri(unc)
        == "file:////server/share/My%20Project/.isd/studio.sqlite3"
    )
    drive = PureWindowsPath(r"C:\Projects\a b\.isd\studio.sqlite3")
    assert (
        store_module._file_uri(drive) == "file:///C:/Projects/a%20b/.isd/studio.sqlite3"
    )
    posix = PurePosixPath("/Network/data/a#b%/.isd/studio.sqlite3")
    assert (
        store_module._file_uri(posix)
        == "file:///Network/data/a%23b%25/.isd/studio.sqlite3"
    )


def flush_pragmas(db: sqlite3.Connection) -> tuple[int, int]:
    return (
        db.execute("PRAGMA fullfsync").fetchone()[0],
        db.execute("PRAGMA checkpoint_fullfsync").fetchone()[0],
    )


@pytest.mark.parametrize("network", [False, True])
def test_on_macos_the_owners_connection_asks_the_drive_to_flush(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch, network: bool
) -> None:
    """``fsync`` on macOS leaves the drive's cache alone: a power cut can lose a commit that
    was reported as made. SQLite's ``fullfsync`` and ``checkpoint_fullfsync`` ask for more."""
    assert store_module.FULL_FLUSH is True  # on by default
    monkeypatch.setattr(store_module, "_MACOS", True)
    store = ProjectStore.open_owner(folder, lock, network=network)
    assert store._db is not None
    assert flush_pragmas(store._db) == (1, 1)
    commit_one(store)
    store.close()


def test_the_full_flush_is_asked_for_on_macos_only_and_can_be_turned_off(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(store_module, "_MACOS", False)
    elsewhere = ProjectStore.open_owner(folder, lock)
    assert elsewhere._db is not None and flush_pragmas(elsewhere._db) == (0, 0)
    elsewhere.close()
    monkeypatch.setattr(store_module, "_MACOS", True)
    monkeypatch.setattr(store_module, "FULL_FLUSH", False)
    off = ProjectStore.open_owner(folder, lock)
    assert off._db is not None and flush_pragmas(off._db) == (0, 0)
    off.close()


@pytest.mark.skipif(os.name == "nt", reason="POSIX signals")
def test_the_connection_that_rolls_a_journal_back_asks_the_drive_to_flush_too(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    killed = subprocess.run(
        [sys.executable, "-c", KILLED_IN_A_WRITE, str(folder), "network"], check=False
    )
    assert killed.returncode == -9
    assert db_path(folder).with_name("studio.sqlite3-journal").exists()
    monkeypatch.setattr(store_module, "_MACOS", True)
    seen: list[tuple[int, int]] = []
    real = store_module._full_flush

    def record(db: sqlite3.Connection) -> None:
        real(db)
        seen.append(flush_pragmas(db))

    monkeypatch.setattr(store_module, "_full_flush", record)
    lock = OwnerLock(folder)
    lock.acquire(port=2)
    try:
        ProjectStore.open_owner(folder, lock, network=True).close()
    finally:
        lock.release()
    # The roll-back connection first, the owner's own after it: both asked, both set.
    assert seen == [(1, 1), (1, 1)]


def test_a_path_in_the_extended_form_gets_the_same_uri_as_the_plain_one() -> None:
    """``Path.resolve`` can return ``\\\\?\\UNC\\...`` or ``\\\\?\\C:\\...``, and ``as_uri`` turns the
    ``?`` into a host name: ``file://%3F/UNC/...``, which is no file."""
    unc = PureWindowsPath(r"\\?\UNC\server\share\My Project\.isd\studio.sqlite3")
    assert (
        store_module._file_uri(unc)
        == "file:////server/share/My%20Project/.isd/studio.sqlite3"
    )
    plain = PureWindowsPath(r"\\server\share\x\y.db")
    extended = PureWindowsPath(r"\\?\UNC\server\share\x\y.db")
    assert store_module._file_uri(extended) == store_module._file_uri(plain)
    drive = PureWindowsPath(r"\\?\C:\Projects\a b\.isd\studio.sqlite3")
    assert (
        store_module._file_uri(drive) == "file:///C:/Projects/a%20b/.isd/studio.sqlite3"
    )
    assert store_module._file_uri(PureWindowsPath(r"\\?\c:\x.db")) == "file:///c:/x.db"


def test_a_uri_is_what_path_as_uri_gives_and_nothing_warns(tmp_path: Path) -> None:
    """Put together by hand, so that no pure path is asked for its URI (deprecated in 3.14)."""
    with warnings.catch_warnings():
        warnings.simplefilter("error", DeprecationWarning)
        for name in ("a b", "100% #1", "what?", "[x]&=;", "Caf\u00e9 \u8c03"):
            path = tmp_path / name / "studio.sqlite3"
            assert store_module._file_uri(path) == path.as_uri()
        store_module._file_uri(PureWindowsPath(r"\\?\C:\a b\x.db"))
        store_module._file_uri(PureWindowsPath(r"\\server\share\x.db"))
    for relative in (PurePosixPath("a/b"), PureWindowsPath(r"C:x.db")):
        with pytest.raises(ValueError):
            store_module._file_uri(relative)


def test_sqlite_opens_the_form_without_an_authority(tmp_path: Path) -> None:
    """The shape a UNC path gets (an empty authority, the path after it) is read as a path."""
    database = tmp_path / "plain.sqlite3"
    with closing(sqlite3.connect(database)) as db:
        db.execute("CREATE TABLE t (x)")
        db.commit()
    uri = "file://" + quote("/" + str(database)) + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        assert db.execute("SELECT COUNT(*) FROM t").fetchone()[0] == 0


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf")])
def test_a_value_that_is_not_json_is_refused_and_changes_nothing(
    store: ProjectStore, bad: float
) -> None:
    with store.change_state() as change:
        change.put("layout", {"zoom": 1})
    before = state_of(store)
    with pytest.raises(ValueError, match="JSON"), store.change_state() as change:
        change.put("layout", {"zoom": 2})
        change.put("view", {"zoom": bad})
    assert state_of(store) == before
    with (
        pytest.raises(ValueError, match="JSON"),
        store.transaction(PERSON, "workspace.label") as tx,
    ):
        tx.changed("isd://x")
        tx.save_command(ULID, "d", "applied", {"status": "applied", "zoom": bad})
    assert store.rev == 0 and store.command(ULID) is None


def test_the_revisions_and_the_version_come_from_one_snapshot(
    store: ProjectStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    commit_one(store)
    first = store.lineage
    real = store_module._lineage
    interleave: list[str] = []  # "after" or "before" the lineage is read, once

    def writer_in_between() -> None:
        commit_one(store)
        store.set_lineage(store_module.new_lineage())

    def lineage(db: sqlite3.Connection) -> str:
        if interleave == ["before"]:
            interleave.clear()
            writer_in_between()
        found = real(db)
        if interleave == ["after"]:
            interleave.clear()
            writer_in_between()
        return found

    monkeypatch.setattr(store_module, "_lineage", lineage)
    interleave.append("after")  # `revisions` reads the lineage first, then the rows
    rows = store.revisions()
    assert [r.rev for r in rows] == [1] and {r.lineage for r in rows} == {first}
    second = store.lineage
    assert store.rev == 2 and second != first
    interleave.append("before")  # `version` reads the rev first, then the lineage
    assert store.version == f"r2.{second}"  # not r2 with the lineage of revision 3
    assert store.rev == 3 and store.lineage != second


# Checks that were not made before: each fails on a deliberate break of the code ------------


def test_closing_truncates_the_log_even_when_a_reader_has_the_file_open(
    folder: Path, lock: OwnerLock
) -> None:
    """With no other connection SQLite's own close checkpoints and removes the log, which
    hides a missing or weaker checkpoint of the store's: keep a reader open across it."""
    store = ProjectStore.open_owner(folder, lock)
    for _ in range(5):
        commit_one(store)
    wal = folder / ".isd" / "studio.sqlite3-wal"
    assert wal.stat().st_size > 0
    reader = sqlite3.connect(
        store_module._uri(db_path(folder), "ro"), uri=True, isolation_level=None
    )
    reader.execute("SELECT COUNT(*) FROM revisions").fetchone()
    try:
        store.close()
        assert wal.stat().st_size == 0  # truncated, not only checkpointed
        with closing(raw(folder)) as db:  # and the main file holds every revision
            assert db.execute("SELECT COUNT(*) FROM revisions").fetchone()[0] == 5
    finally:
        reader.close()


def test_another_programs_database_with_a_meta_table_is_left_in_its_own_journal_mode(
    folder: Path, lock: OwnerLock
) -> None:
    """Without the ``application_id`` check the store would be taken for ours, switched to
    WAL and only then refused."""
    with closing(sqlite3.connect(db_path(folder))) as db, db:
        db.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
        db.execute("INSERT INTO meta VALUES ('lineage', 'abcdefgh')")
        db.execute("INSERT INTO meta VALUES ('state_rev', '0')")
    before = digest(folder)
    with pytest.raises(NotAStore):
        ProjectStore.open_owner(folder, lock)
    with pytest.raises(NotAStore):
        ProjectStore.open_reader(folder)
    assert digest(folder) == before
    assert store_files(folder) == ["studio.sqlite3"]
    with closing(raw(folder)) as db:
        assert db.execute("PRAGMA journal_mode").fetchone()[0] == "delete"


def test_the_commands_of_a_project_are_never_deleted(store: ProjectStore) -> None:
    store.record_command(ULID, "d", "pending_approval", {"status": "pending_approval"})
    with closing(raw(store.folder)) as db:
        with pytest.raises(sqlite3.DatabaseError, match="never deleted"):
            db.execute("DELETE FROM commands")
        with pytest.raises(sqlite3.DatabaseError, match="never deleted"):
            db.execute("DELETE FROM commands WHERE id = ?", (ULID,))
    assert store.command(ULID) is not None


def test_a_reader_cannot_write(folder: Path, lock: OwnerLock) -> None:
    ProjectStore.open_owner(folder, lock).close()
    reader = ProjectStore.open_reader(folder)
    with closing(store_module._read_connection(db_path(folder))) as db:
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            db.execute("INSERT INTO state(key, value) VALUES ('k', '1')")
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            db.execute("UPDATE meta SET value = 'x' WHERE key = 'lineage'")
    assert state_of(reader) == (0, {})


# A folder this account cannot write --------------------------------------------------------

_CANNOT_WRITE = pytest.mark.skipif(
    os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="needs an account that permissions apply to",
)


def left_in_wal_mode(folder: Path) -> None:
    """A store file that says it is a WAL database, with no ``-wal`` or ``-shm`` beside it."""
    with closing(sqlite3.connect(db_path(folder))) as db:
        assert db.execute("PRAGMA journal_mode = wal").fetchone()[0] == "wal"
    assert sorted(p.name for p in (folder / ".isd").glob("studio.sqlite3*")) == [
        "studio.sqlite3"
    ]


@_CANNOT_WRITE
def test_a_store_in_a_folder_nobody_here_can_write_is_read_as_it_is(
    folder: Path, store: ProjectStore
) -> None:
    with store.transaction(STUDIO, "files.changed"):
        pass
    store.close()
    left_in_wal_mode(folder)
    before = sorted(p.name for p in (folder / ".isd").iterdir())
    (folder / ".isd").chmod(0o555)
    try:
        info = peek(folder)
        reader = ProjectStore.open_reader(folder)
        assert info is not None and info.rev == 1
        assert reader.rev == 1 and reader.snapshot().rev == 1
        assert sorted(p.name for p in (folder / ".isd").iterdir()) == before
    finally:
        (folder / ".isd").chmod(0o755)


@_CANNOT_WRITE
def test_a_log_with_content_is_never_ignored_by_a_read_that_cannot_make_the_shm_file(
    folder: Path, tmp_path: Path
) -> None:
    owner_lock = OwnerLock(folder)
    owner_lock.acquire(port=4000)
    owned = ProjectStore.open_owner(folder, owner_lock)
    try:
        with owned.transaction(STUDIO, "files.changed"):
            pass
        copy = tmp_path / "copy"
        (copy / ".isd").mkdir(parents=True)
        # The main file and a log that holds a commit the main file does not: no -shm.
        for name in ("studio.sqlite3", "studio.sqlite3-wal"):
            shutil.copy(folder / ".isd" / name, copy / ".isd" / name)
    finally:
        owned.close()
        owner_lock.release()
    assert (copy / ".isd" / "studio.sqlite3-wal").stat().st_size > 0
    (copy / ".isd").chmod(0o555)
    try:
        with pytest.raises(StoreError, match="cannot be read"):
            ProjectStore.open_reader(copy)
    finally:
        (copy / ".isd").chmod(0o755)


def test_a_snapshot_is_one_moment_even_when_the_owner_writes_during_it(
    store: ProjectStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    with store.change_state() as state:
        state.put("focus", {"uri": "a"})
    real = store_module._state_rev
    done: list[bool] = []

    def write_in_between(db: sqlite3.Connection) -> int:
        if not done:
            done.append(True)
            with store.change_state() as state:  # the owner commits between two reads
                state.put("focus", {"uri": "b"})
        return real(db)

    monkeypatch.setattr(store_module, "_state_rev", write_in_between)
    snap = store.snapshot()
    assert done and (snap.state_rev, snap.state["focus"]) == (1, {"uri": "a"})
    monkeypatch.undo()
    assert store.snapshot().state["focus"] == {"uri": "b"}  # and the next one has it


def test_the_state_is_only_handed_out_with_its_lineage(store: ProjectStore) -> None:
    """A client that kept the state without the lineage would go on from the wrong place
    after a copy or a restore: the one way to read it is the snapshot, which names it."""
    assert not hasattr(ProjectStore, "state")
    snap = store.snapshot()
    assert LINEAGE.fullmatch(snap.lineage) and snap.lineage == store.lineage


# SQLite's own lock on the file (part 3 review, M1) ----------------------------------------

_PROBE_THE_LOCK = r"""
import fcntl, sys
with open(sys.argv[1], "rb+") as file:
    try:  # the range SQLite locks SHARED: the 510 bytes after its pending byte
        fcntl.lockf(file, fcntl.LOCK_EX | fcntl.LOCK_NB, 510, 0x40000002)
    except OSError:
        print("locked")
    else:
        print("unlocked")
"""


def sqlite_holds_a_lock_on(path: Path) -> bool:
    """Asked from another process, which is the only one that can tell."""
    out = subprocess.run(
        [sys.executable, "-c", _PROBE_THE_LOCK, str(path)],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    ).stdout.strip()
    assert out in ("locked", "unlocked")
    return out == "locked"


def touch(path: Path) -> None:
    status = path.stat()
    os.utime(path, ns=(status.st_atime_ns, status.st_mtime_ns + 5_000_000_000))


posix_locks = pytest.mark.skipif(
    os.name == "nt", reason="POSIX locks: Windows' belong to the handle"
)


@posix_locks
def test_the_owner_of_a_wal_store_keeps_sqlites_lock_through_every_look_at_the_file(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Closing any descriptor of a file drops every POSIX lock the process holds on it. The
    owner hashed its database by opening and closing it, so it held no lock from the moment
    the project opened, and another program's last close then deleted the log that the owner
    went on writing into."""
    monkeypatch.setattr(store_module, "_CHECKPOINT_PAGES", 1)
    owner = ProjectStore.open_owner(folder, lock)
    path = db_path(folder)
    assert sqlite_holds_a_lock_on(path), "after the open"
    hashes = count_hashes(monkeypatch)
    put_a_value(owner, 1)  # a checkpoint, and the file hashed again
    assert hashes and sqlite_holds_a_lock_on(path), "after a commit that checkpoints"
    touch(path)
    before = len(hashes)
    assert owner.check() is None
    assert len(hashes) > before and sqlite_holds_a_lock_on(path), "after check()"
    owner.close()
    assert not sqlite_holds_a_lock_on(path)  # and the probe can say so


@posix_locks
def test_the_owner_of_a_rollback_store_keeps_sqlites_lock_inside_a_write(
    folder: Path, lock: OwnerLock
) -> None:
    """With a rollback journal an idle connection holds no lock. Inside a write it does, and
    a touched file is read there."""
    owner = ProjectStore.open_owner(folder, lock, network=True)
    path = db_path(folder)
    commit_one(owner)
    touch(path)
    with owner.transaction(STUDIO, "files.changed"):
        assert sqlite_holds_a_lock_on(path)
    owner.close()


OWNER_BESIDE_A_PROGRAM_THAT_READS = r"""
import os, signal, subprocess, sys
from pathlib import Path
from isd_studio.workspace.lock import OwnerLock
from isd_studio.workspace.store import ProjectStore
folder = Path(sys.argv[1]); lock = OwnerLock(folder); lock.acquire(port=1)
store = ProjectStore.open_owner(folder, lock)
read = (
    "import sqlite3, sys; db = sqlite3.connect(sys.argv[1]); "
    "db.execute('SELECT COUNT(*) FROM state').fetchone(); db.close()"
)
subprocess.run([sys.executable, "-c", read, str(store.path)], check=True)
for number in range(3):
    with store.change_state() as change:
        change.put(f"k{number}", {"v": number})
print("acknowledged", flush=True)
os.kill(os.getpid(), signal.SIGKILL)
"""


@posix_locks
def test_another_programs_read_costs_no_acknowledged_commit(
    folder: Path, lock: OwnerLock
) -> None:
    """The reviewer's case. A script that opens the database, reads and closes believes it is
    the last connection when the owner holds no lock: it checkpoints and deletes the log,
    the owner writes into the deleted file, and a kill then loses what was acknowledged."""
    first = ProjectStore.open_owner(folder, lock)
    commit_one(first)
    first.close()
    lock.release()
    owner = subprocess.run(
        [sys.executable, "-c", OWNER_BESIDE_A_PROGRAM_THAT_READS, str(folder)],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    assert (owner.returncode, owner.stdout.strip()) == (-9, "acknowledged"), (
        owner.stderr
    )
    lock.acquire(port=2)
    again = ProjectStore.open_owner(folder, lock)
    assert sorted(again.snapshot().state) == ["k0", "k1", "k2"]
    again.close()


def test_the_looks_of_a_close_are_spread_over_about_a_second(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two looks with no pause were 130 microseconds apart, and a failure that lasted longer
    than that failed both."""
    monkeypatch.setattr(store_module, "_LOOK_PAUSE", _PAUSE_BETWEEN_LOOKS)
    owner = ProjectStore.open_owner(folder, lock)
    for _ in range(5):
        commit_one(owner)
    real = owner._find_replacement
    failing_until: list[float] = []

    def a_moment() -> str | None:
        if not failing_until:
            failing_until.append(time.monotonic() + 0.7)
        if time.monotonic() < failing_until[0]:
            raise OSError(errno.EMFILE, "Too many open files")
        return real()

    monkeypatch.setattr(owner, "_find_replacement", a_moment)
    owner.close()
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    reopened = ProjectStore.open_owner(folder, lock)
    assert reopened.rev == 5
    reopened.close()


@pytest.mark.skipif(
    os.name == "nt", reason="Windows does not remove a file that is open"
)
@pytest.mark.parametrize("how", ["removed", "another_in_its_place"])
def test_a_log_that_is_not_the_owners_stops_the_owner_and_costs_no_commit(
    folder: Path, lock: OwnerLock, how: str
) -> None:
    """The second review of part 3, note 1. With another log at the path (an older one that a
    sync client put back) or none, writes were acknowledged into a file that nothing else
    could find, and a kill lost them."""
    owner = ProjectStore.open_owner(folder, lock)
    for _ in range(2):
        commit_one(owner)
    log_file = the_log(folder)
    older = log_file.read_bytes()  # as a sync client keeps it
    for _ in range(3):
        commit_one(owner)
    if how == "removed":
        log_file.unlink()
    else:
        other = folder / "other-log"
        other.write_bytes(older)
        os.replace(other, log_file)
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(owner)
    assert refused.value.reason == "replaced" and owner.check() == "replaced"
    owner.close()
    assert not list((folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    reopened = ProjectStore.open_owner(folder, lock)
    assert reopened.rev == 5  # every acknowledged commit, and not the refused one
    reopened.close()


def test_a_lost_log_beside_an_overwritten_file_is_the_files_case(
    folder: Path, lock: OwnerLock, tmp_path: Path
) -> None:
    """The file is looked at first: a restored file must not be written into."""
    backup, lineage, rev = make_backup(tmp_path, "B")
    owner = ProjectStore.open_owner(folder, lock)
    commit_one(owner)
    restore_in_place(backup, folder)
    the_log(folder).unlink(missing_ok=True)
    with pytest.raises(StoreReadOnly) as refused:
        commit_one(owner)
    assert "overwritten" in (refused.value.detail or "")
    owner.close()
    assert db_path(folder).read_bytes() == backup.read_bytes()
    info = peek(folder)
    assert info is not None and (info.lineage, info.rev) == (lineage, rev)


@posix_locks
def test_a_read_that_is_under_way_at_close_keeps_its_lock(
    folder: Path, lock: OwnerLock
) -> None:
    """A client's thread reads through a connection of its own. Closing the owner's
    descriptor under it would drop that connection's lock."""
    owner = ProjectStore.open_owner(folder, lock)
    commit_one(owner)
    path = db_path(folder)
    with owner._reading() as db:
        db.execute("BEGIN")
        db.execute("SELECT COUNT(*) FROM state").fetchone()
        owner.close()
        assert sqlite_holds_a_lock_on(path)
        db.execute("COMMIT")
    assert owner._file is None and not sqlite_holds_a_lock_on(path)


@posix_locks
def test_a_descriptor_that_is_being_closed_is_closed_before_the_next_owner_connects(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The close can wait for a drive. A descriptor of the file that were closed after the
    next owner had connected would drop that owner's lock."""
    ProjectStore.open_owner(folder, lock).close()
    path = db_path(folder)
    key, descriptor = store_module._hold_the_file(path)  # a read, the only holder
    closing, go = threading.Event(), threading.Event()
    close = os.close

    def slow(number: int) -> None:
        if number == descriptor and not go.is_set():
            closing.set()
            assert go.wait(30)
        close(number)

    monkeypatch.setattr(os, "close", slow)
    letting_go = threading.Thread(target=store_module._let_the_file_go, args=(key,))
    letting_go.start()
    assert closing.wait(30)
    with ThreadPoolExecutor(1) as pool:
        owner = pool.submit(ProjectStore.open_owner, folder, lock)
        with pytest.raises(TimeoutError):
            owner.result(timeout=0.3)  # it waits for the close
        go.set()
        second = owner.result(timeout=30)
    letting_go.join(30)
    assert sqlite_holds_a_lock_on(path)
    second.close()


def test_the_table_of_held_files_is_never_locked_over_the_file_system(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    under: list[str] = []

    def watched(name: str, real: Callable[..., Any]) -> Callable[..., Any]:
        def looked(*args: Any, **more: Any) -> Any:
            if store_module._HELD_FILES_LOCK.locked():
                under.append(name)
            return real(*args, **more)

        return looked

    for name in ("stat", "open", "close"):
        monkeypatch.setattr(os, name, watched(name, getattr(os, name)))
    store = ProjectStore.open_owner(folder, lock)
    commit_one(store)
    with store.read() as db:
        db.execute("SELECT COUNT(*) FROM state").fetchone()
    store.close()
    assert not under


@posix_locks
def test_a_read_that_outlives_its_store_leaves_the_next_owners_lock(
    folder: Path, lock: OwnerLock
) -> None:
    """Round 2, F1. A POSIX lock belongs to the file and the process, not to a descriptor:
    the first store's descriptor, closed when its last read ended, dropped the lock of the
    store that had been opened on the same file meanwhile, and another program's read then
    cost that owner its acknowledged commits."""
    first = ProjectStore.open_owner(folder, lock)
    commit_one(first)
    path = db_path(folder)
    with first._reading() as db:
        db.execute("SELECT COUNT(*) FROM state").fetchone()
        first.close()
        second = ProjectStore.open_owner(folder, lock)
        assert sqlite_holds_a_lock_on(path)
    assert sqlite_holds_a_lock_on(path), (
        "the second owner's, when the first's read ends"
    )
    status = path.stat()
    key = (status.st_dev, status.st_ino)
    assert len(store_module._HELD_FILES[key].descriptors) == 1  # one, for both
    commit_one(second)
    second.close()
    assert not sqlite_holds_a_lock_on(path)
    assert key not in store_module._HELD_FILES  # and closed with the last of them


# A closed store, and the lock (round 5, L1) -----------------------------------------------

ANOTHER_PROGRAM_READS = (
    "import sqlite3, sys; db = sqlite3.connect(sys.argv[1]); "
    "db.execute('SELECT COUNT(*) FROM revisions').fetchall(); db.close()"
)


@posix_locks
def test_a_read_asked_of_a_closed_store_costs_the_next_owner_nothing(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A caller kept a store across its close and read it late, while the project was open
    again. The read held nothing, so the close of that owner took the descriptor away under
    it, SQLite went on counting its lock, and the next owner asked the system for none:
    another program's read then deleted the log, with an acknowledged write in it."""
    old = ProjectStore.open_owner(folder, lock)
    commit_one(old)
    old.close()
    path = db_path(folder)
    second = ProjectStore.open_owner(folder, lock)
    go, inside = threading.Event(), threading.Event()
    refused: list[StoreReadOnly] = []

    def read_late() -> None:
        try:
            old.snapshot()
        except StoreReadOnly as error:
            refused.append(error)
        finally:
            inside.set()

    thread = threading.Thread(target=read_late)
    real = store_module._lineage

    def slow(db: sqlite3.Connection) -> str:
        found = real(db)
        if threading.current_thread() is thread:
            inside.set()
            go.wait(30)
        return found

    monkeypatch.setattr(store_module, "_lineage", slow)
    thread.start()
    assert inside.wait(30)
    second.close()  # while the late read runs, if it was let start
    third = ProjectStore.open_owner(folder, lock)
    go.set()
    thread.join(30)
    assert sqlite_holds_a_lock_on(path)
    with third.change_state() as change:
        change.put("during", 1)
        subprocess.run(
            [sys.executable, "-c", ANOTHER_PROGRAM_READS, str(path)],
            check=True,
            timeout=60,
        )
    put_a_value(third, 2)
    assert third.check() is None and the_log(folder).exists()
    assert "during" in third.snapshot().state
    assert [error.code for error in refused] == ["closed"]
    third.close()


READS: list[tuple[str, Callable[[ProjectStore], object]]] = [
    ("snapshot", lambda store: store.snapshot()),
    ("lineage", lambda store: store.lineage),
    ("rev", lambda store: store.rev),
    ("version", lambda store: store.version),
    ("state_rev", lambda store: store.state_rev),
    ("revisions", lambda store: store.revisions()),
    ("command", lambda store: store.command("none")),
    ("journal_mode", lambda store: store.journal_mode),
]


@pytest.mark.parametrize("whose", ["an_owners", "a_readers"])
@pytest.mark.parametrize("read", [read for _, read in READS], ids=[n for n, _ in READS])
def test_a_closed_store_starts_no_read(
    folder: Path,
    lock: OwnerLock,
    whose: str,
    read: Callable[[ProjectStore], object],
) -> None:
    owner = ProjectStore.open_owner(folder, lock)
    commit_one(owner)
    store = owner if whose == "an_owners" else ProjectStore.open_reader(folder)
    read(store)
    store.close()
    with pytest.raises(StoreReadOnly) as refused:
        read(store)
    assert refused.value.code == "closed" and "is closed" in str(refused.value)
    owner.close()


@pytest.mark.parametrize("whose", ["an_owners", "a_readers"])
def test_a_read_that_is_under_way_at_the_close_finishes(
    folder: Path, lock: OwnerLock, whose: str
) -> None:
    owner = ProjectStore.open_owner(folder, lock)
    commit_one(owner)
    store = owner if whose == "an_owners" else ProjectStore.open_reader(folder)
    with store._snapshot() as db:
        store.close()
        assert db.execute("SELECT COUNT(*) FROM revisions").fetchone()[0] == 1
    owner.close()


@posix_locks
@pytest.mark.parametrize(
    "what", ["a_readers_read", "a_look_at_the_folder", "a_check_of_the_database"]
)
def test_every_read_under_way_holds_the_file(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch, what: str
) -> None:
    """A connection that holds nothing has the descriptor closed under it by whoever lets go
    meanwhile, and the lock SQLite counts for it is gone: the next owner then asks the system
    for none. A reader's read and a ``peek`` are connections of this process as much as an
    owner's are."""
    owner = ProjectStore.open_owner(folder, lock)
    commit_one(owner)
    path = db_path(folder)
    go, inside = threading.Event(), threading.Event()
    real = store_module._read_through
    late: list[threading.Thread] = []

    @contextmanager
    def slow(
        file: Path, held: tuple[object, int] | None, **how: Any
    ) -> Iterator[sqlite3.Connection]:
        with real(file, held, **how) as db:
            if threading.current_thread() in late:
                db.execute("BEGIN")
                db.execute("SELECT COUNT(*) FROM meta").fetchone()
                inside.set()
                go.wait(30)
                db.execute("COMMIT")
            yield db

    reader = ProjectStore.open_reader(folder)
    looks: dict[str, Callable[[], object]] = {
        "a_readers_read": lambda: reader.rev,
        "a_look_at_the_folder": lambda: peek(folder),
        "a_check_of_the_database": lambda: store_module.damaged(folder),
    }
    late.append(threading.Thread(target=looks[what]))
    monkeypatch.setattr(store_module, "_read_through", slow)
    late[0].start()
    assert inside.wait(30)
    owner.close()  # lets go while the read is on
    assert sqlite_holds_a_lock_on(path), "the read's"
    second = ProjectStore.open_owner(folder, lock)
    go.set()
    late[0].join(30)
    assert sqlite_holds_a_lock_on(path), "the next owner's"
    second.close()
    reader.close()
    assert not sqlite_holds_a_lock_on(path)


def test_a_close_that_comes_while_a_read_takes_its_hold_refuses_the_read(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The read takes its hold first and looks afterwards, so that no lock is held over
    the folder, and a close in between never lets a read start on a closed store."""
    owner = ProjectStore.open_owner(folder, lock)
    commit_one(owner)
    real = store_module._hold_for_a_read
    closed: list[bool] = []

    def hold(path: Path) -> tuple[object, int] | None:
        held = real(path)
        if not closed:
            closer = threading.Thread(target=owner.close)
            closer.start()
            closer.join(30)
            closed.append(not closer.is_alive())  # it did not wait for this read
        return held

    status = db_path(folder).stat()
    monkeypatch.setattr(store_module, "_hold_for_a_read", hold)
    with pytest.raises(StoreReadOnly):
        assert owner.rev
    assert closed == [True]
    assert (status.st_dev, status.st_ino) not in store_module._HELD_FILES


def noted(store: ProjectStore, closer: threading.Thread) -> threading.Event:
    """Set when ``closer`` asks for the store's write lock."""
    asked = threading.Event()
    real = store._lock

    class Noted:
        def __enter__(self) -> None:
            if threading.current_thread() is closer:
                asked.set()
            real.acquire()

        def __exit__(self, *exc: object) -> None:
            real.release()

        # what a call that does not close waits with (``Folder.waited``)
        def acquire(self, blocking: bool = True, timeout: float = -1) -> bool:
            return real.acquire(blocking, timeout)

        def release(self) -> None:
            real.release()

    store._lock = Noted()  # type: ignore[assignment]
    return asked


def test_a_write_that_reads_inside_its_block_finishes_while_a_close_waits(
    folder: Path, lock: OwnerLock
) -> None:
    """The close marked the store closed before it had the write lock, so a write under way
    was refused at its own read, and rolled back."""
    owner = ProjectStore.open_owner(folder, lock)
    commit_one(owner)
    closer = threading.Thread(target=owner.close)
    asked = noted(owner, closer)
    with owner.change_state() as change:
        change.put("during", 1)
        closer.start()
        assert asked.wait(30)  # the close waits for this write
        assert owner.rev == 1
    closer.join(30)
    assert not closer.is_alive()
    with pytest.raises(StoreReadOnly):
        owner.snapshot()
    reader = ProjectStore.open_reader(folder)
    assert "during" in reader.snapshot().state
    reader.close()


@posix_locks
def test_a_read_that_starts_while_a_close_waits_costs_the_next_owner_nothing(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It holds the file itself, so it may start then and end after the close."""
    old = ProjectStore.open_owner(folder, lock)
    commit_one(old)
    path = db_path(folder)
    inside, go = threading.Event(), threading.Event()
    got: list[object] = []

    def read() -> None:
        try:
            got.append(old.snapshot().rev)
        except StoreReadOnly as error:
            got.append(error.code)
        finally:
            inside.set()

    reader = threading.Thread(target=read)
    real = store_module._lineage

    def slow(db: sqlite3.Connection) -> str:
        found = real(db)
        if threading.current_thread() is reader:
            inside.set()
            go.wait(30)
        return found

    monkeypatch.setattr(store_module, "_lineage", slow)
    closer = threading.Thread(target=old.close)
    asked = noted(old, closer)
    with old.change_state() as change:
        change.put("first", 1)
        closer.start()
        assert asked.wait(30)
        reader.start()
        assert inside.wait(30)
    closer.join(30)  # closed, with the read still inside
    assert not closer.is_alive()
    following = ProjectStore.open_owner(folder, lock)
    go.set()
    reader.join(30)
    assert got == [1]
    assert sqlite_holds_a_lock_on(path)
    with following.change_state() as change:
        change.put("during", 1)
        subprocess.run(
            [sys.executable, "-c", ANOTHER_PROGRAM_READS, str(path)],
            check=True,
            timeout=60,
        )
    put_a_value(following, 2)
    assert following.check() is None and the_log(folder).exists()
    assert "during" in following.snapshot().state
    following.close()


# What version 1's routes read and write with ------------------------------------------


def test_read_gives_one_snapshot_of_the_committed_state_and_cannot_write(
    store: ProjectStore,
) -> None:
    commit_one(store)
    with store.read() as db:
        before = db.execute("SELECT COUNT(*) FROM revisions").fetchone()[0]
        commit_one(store)  # a commit while the block is open is not seen by it
        assert db.execute("SELECT COUNT(*) FROM revisions").fetchone()[0] == before
        with pytest.raises(sqlite3.OperationalError):
            db.execute("DELETE FROM state")
    with store.read() as db:
        assert db.execute("SELECT COUNT(*) FROM revisions").fetchone()[0] == before + 1


def test_read_works_for_a_reader_and_a_closed_store_starts_none(
    folder: Path, lock: OwnerLock
) -> None:
    owner = ProjectStore.open_owner(folder, lock)
    with owner.transaction(STUDIO, "files.changed") as tx:
        tx.db.execute(
            "INSERT INTO datasets(name, source, version, file) VALUES ('a', 'a', 'v', 'f')"
        )
    reader = ProjectStore.open_reader(folder)
    try:
        for each in (owner, reader):
            with each.read() as db:
                assert db.execute("SELECT name FROM datasets").fetchall()[0][0] == "a"
        owner.close()
        with pytest.raises(StoreReadOnly) as refused, owner.read():
            pass
        assert refused.value.code == "closed"
        with reader.read() as db:  # the reader's store is its own, and still open
            assert db.execute("SELECT COUNT(*) FROM datasets").fetchone()[0] == 1
    finally:
        reader.close()


def test_a_transaction_knows_the_version_its_revision_will_have(
    store: ProjectStore,
) -> None:
    with store.transaction(STUDIO, "files.changed") as tx:
        assert tx.pending_version() == f"r1.{store.lineage}"
    with store.transaction(STUDIO, "files.changed") as tx:
        assert tx.pending_version() == f"r2.{store.lineage}"
    assert store.version == f"r2.{store.lineage}"


def test_the_timestamp_is_utc_to_the_millisecond() -> None:
    assert re.fullmatch(
        r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+00:00", store_module.timestamp()
    )
