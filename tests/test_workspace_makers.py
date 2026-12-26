"""Who made what is current of a resource (ADR 0006, section 10)."""

import re
import sqlite3
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest

from isd_studio.workspace import store as store_module
from isd_studio.workspace.lock import OwnerLock
from isd_studio.workspace.projectfile import create_layout
from isd_studio.workspace.store import (
    JOBS_FINISH,
    REVISION_REF_CAP,
    Aspect,
    Maker,
    NeedsMigration,
    ProjectStore,
    StoreReadOnly,
)

STUDIO = {"kind": "studio"}
PERSON = {"kind": "person"}
AGENT = {"kind": "agent", "session": "01JF5ABCDEFGHJKMNPQRSTVWXY"}
PROJECT = "isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"
ARTIFACT = f"{PROJECT}/artifact/31"
FIRST = "sha256:" + "1" * 64
SECOND = "sha256:" + "2" * 64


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


def change(
    store: ProjectStore,
    actor: dict[str, Any],
    op: str,
    pin: str | None,
    label: str | None = None,
    *,
    made: tuple[Aspect, ...] = ("content",),
    resource: str = ARTIFACT,
) -> str:
    """One revision that changes ``resource``; its version, ``r<rev>.<lineage>``."""
    with store.transaction(actor, op) as tx:
        uri = resource if pin is None else f"{resource}?v={pin}"
        tx.changed(uri, label, made=made)
    assert tx.revision is not None
    return f"r{tx.revision.rev}.{tx.revision.lineage}"


def who(
    store: ProjectStore,
    aspect: Aspect,
    version: str | None,
    resource: str = ARTIFACT,
) -> Maker | None:
    (answer,) = store.makers([(resource, aspect, version)])
    return answer


def test_each_aspect_is_made_on_its_own(store: ProjectStore) -> None:
    first = change(
        store,
        PERSON,
        "artifacts.register",
        FIRST,
        "Figure-2",
        made=("content", "details", "label"),
    )
    second = change(store, AGENT, "artifacts.update", SECOND)
    content = who(store, "content", SECOND)
    assert content == Maker(AGENT, 2, "artifacts.update", None)
    assert second.startswith("r2.")
    # What the agent did not change is still the person's.
    details, label = store.makers(
        [(ARTIFACT, "details", first), (ARTIFACT, "label", "Figure-2")]
    )
    assert details is not None and label is not None
    assert (details.actor, details.rev) == (label.actor, label.rev) == (PERSON, 1)


def test_another_version_than_the_row_speaks_of_is_not_known(
    store: ProjectStore,
) -> None:
    """A file that was edited outside Studio is not taken for the last command's work, and
    a write that forgot to record leaves an answer that asks, not one that allows."""
    change(store, PERSON, "artifacts.register", FIRST, "Figure-2")
    assert who(store, "content", FIRST) is not None
    assert who(store, "content", SECOND) is None
    assert who(store, "content", None) is None
    assert who(store, "label", "Figure-2") is None  # no write made the label here
    assert who(store, "content", FIRST, f"{PROJECT}/artifact/32") is None
    change(store, AGENT, "artifacts.update", None)  # nobody knows what is there now
    assert who(store, "content", FIRST) is None and who(store, "content", None) is None


@pytest.mark.parametrize(
    ("op", "studio"),
    [
        ("projects.migrate", "migration"),
        ("files.changed", "watcher"),
        (JOBS_FINISH, "job"),
        ("artifacts.register", None),
    ],
)
def test_which_of_studios_writes_it_was_is_told_by_the_operation(
    store: ProjectStore, op: str, studio: str | None
) -> None:
    change(store, STUDIO, op, FIRST)
    answer = who(store, "content", FIRST)
    assert answer is not None and (answer.op, answer.studio) == (op, studio)


def test_another_actors_operation_of_the_same_name_is_not_studios(
    store: ProjectStore,
) -> None:
    change(store, PERSON, "files.changed", FIRST)
    answer = who(store, "content", FIRST)
    assert answer is not None and (answer.actor, answer.studio) == (PERSON, None)


@pytest.mark.parametrize(
    "actor",
    [
        {"kind": "agent"},
        {"kind": "person", "session": "s"},
        {"kind": "unknown"},
        {"kind": "watcher"},
    ],
)
def test_a_write_has_a_caller_the_protocol_knows(
    store: ProjectStore, actor: dict[str, Any]
) -> None:
    """An agent has a session and no other actor does, and ``unknown`` is an answer about a
    maker, never a caller."""
    with pytest.raises(ValueError):
        change(store, actor, "artifacts.update", FIRST)
    assert store.rev == 0


@pytest.mark.parametrize("actor", [PERSON, AGENT, {"kind": "local"}])
def test_only_the_service_finishes_a_job(
    store: ProjectStore, actor: dict[str, Any]
) -> None:
    with pytest.raises(ValueError, match=JOBS_FINISH):
        change(store, actor, JOBS_FINISH, FIRST)
    assert store.rev == 0 and who(store, "content", FIRST) is None


def test_no_command_of_the_protocol_finishes_a_job() -> None:
    """The names of ADR 0003's table of operations, section 3."""
    text = (
        Path(__file__).parent.parent / "docs/adr/0003-workspace-protocol.md"
    ).read_text(encoding="utf-8")
    table = text.split("\n### 3. Operations", 1)[1].split("\n### 4.", 1)[0]
    names: set[str] = set()
    for row in table.splitlines():
        if not row.startswith("| `"):
            continue
        area = ""
        for name in re.findall(r"`([a-z_]*\.[a-z_]+)`", row.split("|")[1]):
            area = name.split(".")[0] or area
            names.add(f"{area}.{name.split('.')[1]}")
    assert {"jobs.submit", "jobs.cancel", "projects.forget", "workspace.get"} <= names
    assert JOBS_FINISH not in names


def test_every_resource_of_a_big_revision_has_its_maker(store: ProjectStore) -> None:
    """A revision lists 100 references; the table is not cut."""
    count = REVISION_REF_CAP + 50
    with store.transaction(STUDIO, "projects.migrate") as tx:
        for number in range(count):
            tx.changed(f"{PROJECT}/artifact/{number}?v={FIRST}", made=("content",))
    assert tx.revision is not None
    assert (len(tx.revision.refs), tx.revision.more) == (REVISION_REF_CAP, 50)
    answers = store.makers(
        [(f"{PROJECT}/artifact/{n}", "content", FIRST) for n in range(count)]
    )
    assert [a.studio for a in answers if a is not None] == ["migration"] * count


def test_a_resource_that_never_changes_has_no_row(store: ProjectStore) -> None:
    run = f"{PROJECT}/run/01JF5ABCDEFGHJKMNPQRSTVWXY"
    change(store, STUDIO, JOBS_FINISH, None, made=(), resource=run)
    assert store.revisions()[-1].refs == [{"uri": run}]
    with store.read() as db:
        assert db.execute("SELECT COUNT(*) FROM made").fetchone()[0] == 0


def test_a_write_that_names_what_it_cannot_is_refused(store: ProjectStore) -> None:
    for made, wrong in ((("label",), "label"), (("colour",), "colour")):
        with (
            pytest.raises(ValueError, match=wrong),
            store.transaction(PERSON, "artifacts.update") as tx,
        ):
            tx.changed(ARTIFACT, made=made)  # type: ignore[arg-type]
    assert store.rev == 0


def test_a_block_that_fails_records_no_maker(store: ProjectStore) -> None:
    with pytest.raises(ZeroDivisionError), store.transaction(PERSON, "x.y") as tx:
        tx.changed(f"{ARTIFACT}?v={FIRST}", made=("content",))
        raise ZeroDivisionError
    assert who(store, "content", FIRST) is None


def test_a_write_reads_who_made_it_before_it_changes_it(store: ProjectStore) -> None:
    change(store, PERSON, "artifacts.register", FIRST)
    with store.transaction(AGENT, "artifacts.update") as tx:
        (before,) = tx.makers([(ARTIFACT, "content", FIRST)])
        tx.changed(f"{ARTIFACT}?v={SECOND}", made=("content",))
    assert before is not None and before.actor == PERSON
    assert who(store, "content", SECOND) == Maker(AGENT, 2, "artifacts.update", None)


def test_a_reader_is_told_without_a_lock(folder: Path, store: ProjectStore) -> None:
    change(store, PERSON, "artifacts.register", FIRST)
    reader = ProjectStore.open_reader(folder)
    try:
        answer = who(reader, "content", FIRST)
    finally:
        reader.close()
    assert answer is not None and answer.actor == PERSON


def test_a_write_claims_only_what_it_names(store: ProjectStore) -> None:
    """An agent that changes the label of the person's file has not made the file."""
    change(store, PERSON, "artifacts.register", FIRST, made=("content",))
    with store.transaction(AGENT, "artifacts.update") as tx:
        tx.changed(f"{ARTIFACT}?v={FIRST}", "Renamed", made=("label",))
    with store.transaction(AGENT, "artifacts.update") as tx:
        tx.changed(f"{ARTIFACT}?v={FIRST}")  # listed in the revision, nothing claimed
    content = who(store, "content", FIRST)
    assert content is not None and content.actor == PERSON


def test_a_copy_of_the_folder_still_knows_who_made_what(store: ProjectStore) -> None:
    """A copy gets a new UUID and a new lineage. The resources are asked for under the new
    UUID, and the details are at the same revision, named under the new lineage."""
    old = change(
        store, PERSON, "artifacts.register", FIRST, made=("content", "details")
    )
    store.set_lineage("abcdefgh")
    copied = "isd://0d9c8b7a-6f5e-4d3c-9b2a-1f0e9d8c7b6a/artifact/31"
    content, details = store.makers(
        [(copied, "content", FIRST), (copied, "details", "r1.abcdefgh")]
    )
    assert content is not None and details is not None
    assert (details.actor, details.rev) == (PERSON, 1)
    assert who(store, "details", old) is None


def test_a_store_made_before_the_table_knows_nobody_and_old_writers_stay_out(
    folder: Path, lock: OwnerLock, monkeypatch: pytest.MonkeyPatch
) -> None:
    steps = store_module.MIGRATIONS
    with monkeypatch.context() as old:
        old.setattr(store_module, "MIGRATIONS", steps[:2])
        before = ProjectStore.open_owner(folder, lock)
        with before.transaction(PERSON, "artifacts.register") as tx:
            tx.changed(f"{ARTIFACT}?v={FIRST}", made=())
        before.close()
    with pytest.raises(NeedsMigration):
        ProjectStore.open_reader(folder)
    upgraded = ProjectStore.open_owner(folder, lock)
    assert who(upgraded, "content", FIRST) is None  # not filled from the revisions
    upgraded.close()
    with closing(sqlite3.connect(folder / ".isd" / "studio.sqlite3")) as db:
        meta = dict(db.execute("SELECT key, value FROM meta"))
    assert meta["writers_from"] == "3"
    monkeypatch.setattr(store_module, "MIGRATIONS", steps[:2])
    older = ProjectStore.open_owner(folder, lock)
    with pytest.raises(StoreReadOnly) as refused, older.transaction(PERSON, "x.y"):
        pass
    older.close()
    assert refused.value.reason == "newer"
