"""The project registry in workspace.sqlite3 (ADR 0003, section 2, "IDs")."""

import hashlib
import os
import sqlite3
import subprocess
import sys
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest

from isd_studio import workspace
from isd_studio.workspace import registry as registry_module
from isd_studio.workspace.database_files import database_file
from isd_studio.workspace.registry import (
    FolderTaken,
    ParentInsideData,
    Registry,
    RegistryBusy,
    RegistryReadOnly,
    RegistryStep,
    UnknownProject,
    inside_data_folder,
    registry_schema_version,
)
from isd_studio.workspace.v1 import SCHEMA as V1_SCHEMA

UUID_A = "6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"
UUID_B = "9a0b1c2d-3e4f-4a5b-8c6d-7e8f90a1b2c3"
UUID_C = "11111111-2222-4333-8444-555555555555"
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")


@pytest.fixture
def registry(tmp_path: Path) -> Registry:
    return Registry(tmp_path / "data")


def folder(tmp_path: Path, name: str) -> Path:
    path = tmp_path / name
    path.mkdir(exist_ok=True)
    return path


def v1_rows(path: Path) -> dict[str, list[tuple[object, ...]]]:
    """Every row of v1's tables, to compare before and after."""
    with closing(sqlite3.connect(path)) as db:
        return {
            table: db.execute(f"SELECT * FROM {table} ORDER BY 1, 2").fetchall()
            for table in ("projects", "datasets", "records", "experiments", "artifacts")
        }


def test_a_new_project_gets_the_next_integer_and_is_listed(
    registry: Registry, tmp_path: Path
) -> None:
    a = registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    b = registry.new_project("Beta", UUID_B, folder(tmp_path, "b"), "abcdefgh", 3)
    assert (a.project_id, b.project_id) == (1, 2)
    assert (a.name, a.uuid, a.lineage, a.last_rev) == ("Alpha", UUID_A, "k7m2q9xd", 0)
    assert (b.last_rev, b.forgotten, b.hazard_warned) == (3, False, False)
    assert registry.entries() == [a, b]
    assert registry.entry(2) == b and registry.by_uuid(UUID_A) == a
    assert registry.by_folder(tmp_path / "a") == a
    assert registry.entry(9) is None and registry.by_uuid(UUID_C) is None


def test_v1_lists_a_project_made_in_v2_and_v2_continues_after_v1(
    private_data_directory: Path, tmp_path: Path
) -> None:
    registry = Registry(private_data_directory)
    first = workspace.create_project("made in v1", actor=LOCAL)
    assert isinstance(first["id"], int)
    entry = registry.new_project(
        "made in v2", UUID_A, folder(tmp_path, "a"), "k7m2q9xd"
    )
    assert entry.project_id == first["id"] + 1
    assert [p["name"] for p in workspace.list_projects()] == [
        "made in v1",
        "made in v2",
    ]
    assert workspace.project(entry.project_id)["datasets"] == []


def test_an_integer_is_never_reused_after_its_row_is_gone(
    registry: Registry, tmp_path: Path
) -> None:
    for number, uuid in enumerate((UUID_A, UUID_B, UUID_C), 1):
        registry.new_project(
            f"P{number}", uuid, folder(tmp_path, str(number)), "k7m2q9xd"
        )
    with closing(sqlite3.connect(registry.path)) as db, db:
        db.execute("DELETE FROM project_registry WHERE project_id = 3")
        db.execute("DELETE FROM projects WHERE id = 3")
    assert registry.high_water() == 3
    again = registry.new_project(
        "P4", "22222222-3333-4444-8555-666666666666", folder(tmp_path, "4"), "k7m2q9xd"
    )
    assert again.project_id == 4


def test_the_high_water_mark_also_follows_the_projects_v1_made(
    private_data_directory: Path,
) -> None:
    registry = Registry(private_data_directory)
    for name in ("a", "b", "c"):
        workspace.create_project(name, actor=LOCAL)
    assert registry.high_water() == 3


def test_forgetting_keeps_the_row_the_integer_and_the_folder(
    private_data_directory: Path, tmp_path: Path
) -> None:
    registry = Registry(private_data_directory)
    where = folder(tmp_path, "a")
    (where / "keep.txt").write_text("the person's file")
    entry = registry.new_project("Alpha", UUID_A, where, "k7m2q9xd")
    forgotten = registry.forget(entry.project_id)
    assert forgotten.forgotten and forgotten.project_id == entry.project_id
    assert registry.entries() == [] and registry.entries(forgotten=True) == [forgotten]
    assert registry.by_folder(where) is None
    assert registry.by_uuid(UUID_A) == forgotten  # identity still finds it
    assert (where / "keep.txt").read_text() == "the person's file"
    assert [p["id"] for p in workspace.list_projects()] == [entry.project_id]
    assert registry.listing() == []  # what a client lists leaves it out
    # The same folder registers again under the same integer.
    again = registry.relocate(entry.project_id, where)
    assert not again.forgotten and again.project_id == entry.project_id
    next_one = registry.new_project("Beta", UUID_B, folder(tmp_path, "b"), "abcdefgh")
    assert next_one.project_id == entry.project_id + 1


def test_every_forget_is_counted_and_opening_again_keeps_the_count(
    registry: Registry, tmp_path: Path
) -> None:
    """A token minted before a forget is dead even when the project was opened again before
    the service that minted it looked (ADR 0006, section 6)."""
    where = folder(tmp_path, "a")
    entry = registry.new_project("Alpha", UUID_A, where, "k7m2q9xd")
    assert entry.forgets == 0
    assert registry.forget(1).forgets == 1
    assert registry.relocate(1, where).forgets == 1
    registry.rename(1, "Renamed")
    registry.note_revision(UUID_A, "k7m2q9xd", 5)
    assert registry.entry(1) == registry.by_uuid(UUID_A)
    assert registry.forget(1).forgets == 2


def test_an_older_writer_stays_out_of_a_registry_that_counts_forgets(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    monkeypatch.setattr(
        registry_module, "REGISTRY_STEPS", registry_module.REGISTRY_STEPS[:2]
    )
    with pytest.raises(RegistryReadOnly):
        Registry(registry.data_dir).forget(1)


def test_a_moved_folder_is_pointed_at_again(registry: Registry, tmp_path: Path) -> None:
    entry = registry.new_project("Alpha", UUID_A, folder(tmp_path, "old"), "k7m2q9xd")
    moved = registry.relocate(entry.project_id, folder(tmp_path, "new"))
    assert moved.folder == (tmp_path / "new").resolve() and moved.uuid == UUID_A
    assert registry.by_folder(tmp_path / "old") is None


def test_two_projects_never_share_a_folder(registry: Registry, tmp_path: Path) -> None:
    where = folder(tmp_path, "a")
    registry.new_project("Alpha", UUID_A, where, "k7m2q9xd")
    with pytest.raises(FolderTaken):
        registry.new_project("Beta", UUID_B, where, "abcdefgh")
    other = registry.new_project("Beta", UUID_B, folder(tmp_path, "b"), "abcdefgh")
    with pytest.raises(FolderTaken):
        registry.relocate(other.project_id, where)
    # No integer was spent on the refused project.
    assert registry.high_water() == other.project_id == 2


def test_a_listed_folder_that_is_slow_to_answer_holds_no_read_of_the_registry(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The listed folders are looked at before the write, which the reads wait for."""
    listed = folder(tmp_path, "listed")
    registry.new_project("a", UUID_A, listed, "k7m2q9xd")
    other = folder(tmp_path, "other")
    looking, answers = threading.Event(), threading.Event()
    real, hung = os.stat, str(listed.resolve())

    def slow(path: Any, *args: Any, **kwargs: Any) -> os.stat_result:
        if str(path) == hung and not answers.is_set():
            looking.set()
            answers.wait(60)
        return real(path, *args, **kwargs)

    monkeypatch.setattr(os, "stat", slow)
    made = threading.Thread(
        target=lambda: registry.new_project("b", UUID_B, other, "abcdefgh")
    )
    made.start()
    try:
        assert looking.wait(30)
        with ThreadPoolExecutor(1) as pool:
            assert [e.name for e in pool.submit(registry.entries).result(5)] == ["a"]
    finally:
        answers.set()
        made.join(30)
    assert [entry.name for entry in registry.entries()] == ["a", "b"]


def test_a_relocate_decided_before_a_forget_leaves_the_project_forgotten(
    registry: Registry, tmp_path: Path
) -> None:
    made = registry.new_project("a", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    registry.forget(made.project_id)
    moved = folder(tmp_path, "b")
    with pytest.raises(UnknownProject):
        registry.relocate(made.project_id, moved, forgets=made.forgets)
    read = registry.entry(made.project_id)
    assert read is not None and read.forgotten
    back = registry.relocate(made.project_id, moved, forgets=read.forgets)
    assert not back.forgotten and back.folder == moved.resolve()


def test_a_folder_spelled_alike_is_waited_for_before_the_write(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry.new_project("a", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    second = registry.new_project("b", UUID_B, folder(tmp_path, "b"), "k7m2q9xe")
    turns = database_file(registry.path)
    inside: list[bool] = []

    def one_file(a: Path, b: Path) -> bool:
        inside.append(turns._turn._is_owned())  # type: ignore[attr-defined]
        return False

    monkeypatch.setattr(registry_module, "_one_file", one_file)
    monkeypatch.setattr(registry_module, "_folded", lambda text: "")  # all alike
    monkeypatch.setattr(
        registry_module, "looks", lambda paths, look, **kinds: [None] * len(paths)
    )
    registry_module._those_that_are(second.folder, [second.folder])
    assert not inside  # a path spelled exactly alike is not waited for
    registry.relocate(second.project_id, folder(tmp_path, "c"))
    assert inside and not any(inside)


def test_the_folder_to_migrate_into_is_looked_at_before_the_write(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Inside it, a folder that does not answer would hold every read of the registry."""
    chosen = folder(tmp_path, "chosen")
    registry.set_migration_parent(None)  # the data folder is there from here on
    turns = database_file(registry.path)
    inside: list[bool] = []
    real = Path.resolve

    def watched(self: Path, strict: bool = False) -> Path:
        if self == chosen:
            inside.append(turns._turn._is_owned())  # type: ignore[attr-defined]
        return real(self, strict=strict)

    monkeypatch.setattr(Path, "resolve", watched)
    registry.set_migration_parent(chosen)
    assert inside and not any(inside)


def test_a_folder_spelled_through_a_symlink_is_the_same_folder(
    registry: Registry, tmp_path: Path
) -> None:
    where = folder(tmp_path, "real")
    link = tmp_path / "link"
    link.symlink_to(where, target_is_directory=True)
    entry = registry.new_project("Alpha", UUID_A, link, "k7m2q9xd")
    assert registry.by_folder(where) == entry and registry.by_folder(link) == entry
    with pytest.raises(FolderTaken):
        registry.new_project("Beta", UUID_B, where, "abcdefgh")


def test_the_last_revision_seen_only_rises_and_only_within_its_lineage(
    registry: Registry, tmp_path: Path
) -> None:
    entry = registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    assert registry.note_revision(UUID_A, "k7m2q9xd", 5)
    assert not registry.note_revision(UUID_A, "k7m2q9xd", 5)
    assert not registry.note_revision(UUID_A, "k7m2q9xd", 4)
    assert not registry.note_revision(UUID_A, "other000", 9)
    assert not registry.note_revision(UUID_B, "k7m2q9xd", 9)
    assert registry.entry(entry.project_id) is not None
    assert registry.entry(entry.project_id).last_rev == 5  # type: ignore[union-attr]
    changed = registry.set_lineage(entry.project_id, "newlinea", 2)
    assert (changed.lineage, changed.last_rev) == ("newlinea", 2)


def test_rename_and_the_warning_flag(registry: Registry, tmp_path: Path) -> None:
    entry = registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    assert registry.rename(entry.project_id, "  Gamma ").name == "Gamma"
    with pytest.raises(ValueError, match="name is required"):
        registry.rename(entry.project_id, "  ")
    registry.mark_warned(entry.project_id)
    assert registry.entries()[0].hazard_warned
    for call in (
        lambda: registry.forget(99),
        lambda: registry.rename(99, "x"),
        lambda: registry.relocate(99, tmp_path),
        lambda: registry.set_lineage(99, "k7m2q9xd", 0),
        lambda: registry.mark_warned(99),
    ):
        with pytest.raises(UnknownProject):
            call()


def test_a_registry_row_needs_a_project_row(registry: Registry, tmp_path: Path) -> None:
    with pytest.raises(UnknownProject):
        registry.adopt(7, UUID_A, folder(tmp_path, "a"), "k7m2q9xd", 1)
    assert registry.entries() == []


def test_a_v1_project_is_adopted_under_its_own_integer(
    private_data_directory: Path, tmp_path: Path
) -> None:
    registry = Registry(private_data_directory)
    made = workspace.create_project("v1 project", actor=LOCAL)
    assert isinstance(made["id"], int)
    entry = registry.adopt(made["id"], UUID_A, folder(tmp_path, "a"), "k7m2q9xd", 1)
    assert (entry.project_id, entry.name, entry.last_rev) == (
        made["id"],
        "v1 project",
        1,
    )
    with pytest.raises(registry_module.RegistryError, match="already registered"):
        registry.adopt(made["id"], UUID_B, folder(tmp_path, "b"), "k7m2q9xd", 1)


def test_v1s_data_and_jobs_are_never_changed(
    private_data_directory: Path, tmp_path: Path
) -> None:
    project = workspace.create_project("v1 project", actor=LOCAL)
    assert isinstance(project["id"], int)
    workspace.import_dataset(
        project["id"],
        filename="a.csv",
        text="id,sequence\ns1,ACGU\ns2,GGCC\n",
        actor=LOCAL,
    )
    jobs = private_data_directory / "jobs.sqlite3"
    jobs.write_bytes(b"stands in for the queue")
    jobs_hash = hashlib.sha256(jobs.read_bytes()).hexdigest()
    before = v1_rows(private_data_directory / "workspace.sqlite3")
    registry = Registry(private_data_directory)
    entry = registry.adopt(project["id"], UUID_A, folder(tmp_path, "a"), "k7m2q9xd", 1)
    registry.relocate(entry.project_id, folder(tmp_path, "b"))
    registry.forget(entry.project_id)
    registry.new_project("made in v2", UUID_B, folder(tmp_path, "c"), "abcdefgh")
    after = v1_rows(private_data_directory / "workspace.sqlite3")
    assert after["datasets"] == before["datasets"]
    assert after["records"] == before["records"]
    assert after["experiments"] == before["experiments"]
    assert after["artifacts"] == before["artifacts"]
    assert after["projects"][: len(before["projects"])] == before["projects"]
    assert hashlib.sha256(jobs.read_bytes()).hexdigest() == jobs_hash
    # v1 still reads its project, with its dataset, after all of it.
    assert len(workspace.project(project["id"])["datasets"]) == 1  # type: ignore[arg-type]


def test_processes_that_issue_integers_together_never_issue_one_twice(
    tmp_path: Path,
) -> None:
    script = (
        "import sys, uuid\n"
        "from pathlib import Path\n"
        "from isd_studio.workspace.registry import Registry\n"
        "registry = Registry(Path(sys.argv[1]))\n"
        "for number in range(8):\n"
        "    folder = Path(sys.argv[2]) / f'{sys.argv[3]}-{number}'\n"
        "    folder.mkdir()\n"
        "    entry = registry.new_project('p', str(uuid.uuid4()), folder, 'k7m2q9xd')\n"
        "    print(entry.project_id)\n"
    )
    data = tmp_path / "data"
    children = [
        subprocess.Popen(
            [sys.executable, "-c", script, str(data), str(tmp_path), str(n)],
            stdout=subprocess.PIPE,
            text=True,
        )
        for n in range(4)
    ]
    issued = [
        int(line)
        for child in children
        for line in child.communicate(timeout=120)[0].split()
    ]
    assert all(child.returncode == 0 for child in children)
    assert sorted(issued) == list(range(1, 33))
    assert [e.project_id for e in Registry(data).entries()] == list(range(1, 33))


def test_the_folder_for_migrated_projects_is_chosen_and_cleared(
    registry: Registry, tmp_path: Path
) -> None:
    assert registry.migration_parent() is None
    registry.set_migration_parent(tmp_path / "Projects")
    assert registry.migration_parent() == (tmp_path / "Projects").resolve()
    registry.set_migration_parent(tmp_path / "Other")
    assert registry.migration_parent() == (tmp_path / "Other").resolve()
    registry.set_migration_parent(None)
    assert registry.migration_parent() is None
    assert registry.high_water() == 0  # the setting is not an integer


def test_a_project_of_v1_is_known_by_its_integer(registry: Registry) -> None:
    registry.entries()  # makes v1's tables
    with closing(
        sqlite3.connect(registry.data_dir / "workspace.sqlite3", isolation_level=None)
    ) as db:
        db.execute("INSERT INTO projects(id, name) VALUES (4, 'from v1')")
    assert registry.v1_project(4) == "from v1" and registry.v1_project(5) is None
    assert registry.entry(4) is None  # known to v1, not registered


def test_the_listing_is_version_1s_table_without_the_forgotten_ones(
    private_data_directory: Path, tmp_path: Path
) -> None:
    registry = Registry(private_data_directory)
    assert registry.listing() == []
    old = workspace.create_project("From version 1.0", actor=LOCAL)[
        "id"
    ]  # no registry row: not migrated
    made = registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    other = registry.new_project("Beta", UUID_B, folder(tmp_path, "b"), "abcdefgh")
    assert registry.listing() == [
        (old, "From version 1.0"),
        (made.project_id, "Alpha"),
        (other.project_id, "Beta"),
    ]
    registry.rename(made.project_id, "Gamma")
    registry.forget(other.project_id)
    assert registry.listing() == [(old, "From version 1.0"), (made.project_id, "Gamma")]


def test_a_rename_leaves_every_v1_row(
    private_data_directory: Path, tmp_path: Path
) -> None:
    db = private_data_directory / "workspace.sqlite3"
    v1 = workspace.create_project("Thesis data", actor=LOCAL)
    workspace.create_project("Other", actor=LOCAL)
    registry = Registry(private_data_directory)
    v1_id = v1["id"]
    assert isinstance(v1_id, int)
    adopted = registry.adopt(v1_id, UUID_A, folder(tmp_path, "a"), "k7m2q9xd", 1)
    made = registry.new_project("Made here", UUID_B, folder(tmp_path, "b"), "k7m2q9xd")
    before = v1_rows(db)
    assert registry.rename(adopted.project_id, " Renamed ").name == "Renamed"
    assert registry.rename(made.project_id, "Also renamed").name == "Also renamed"
    assert v1_rows(db) == before  # v1.0 keeps the names it gave
    assert [p["name"] for p in workspace.list_projects()] == [
        "Thesis data",
        "Other",
        "Made here",
    ]
    assert [e.name for e in registry.entries()] == ["Renamed", "Also renamed"]
    assert registry.entry(adopted.project_id) == registry.by_uuid(UUID_A)


def test_a_rename_that_is_blank_is_refused_and_changes_nothing(
    registry: Registry, tmp_path: Path
) -> None:
    entry = registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    with pytest.raises(ValueError, match="name is required"):
        registry.rename(entry.project_id, "   ")
    assert registry.entry(entry.project_id) == entry


def test_a_project_name_is_stripped_and_a_blank_one_refused_as_v1_does(
    registry: Registry, tmp_path: Path
) -> None:
    made = registry.new_project(" Alpha ", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    assert made.name == "Alpha"
    with pytest.raises(ValueError, match="name is required"):
        registry.new_project("   ", UUID_B, folder(tmp_path, "b"), "k7m2q9xd")
    assert [e.name for e in registry.entries()] == ["Alpha"]
    assert registry.high_water() == 1  # a refused name issues no integer


def test_a_state_this_studio_does_not_know_is_not_registered(
    registry: Registry, tmp_path: Path
) -> None:
    where = folder(tmp_path, "a")
    entry = registry.new_project("Alpha", UUID_A, where, "k7m2q9xd")
    with closing(sqlite3.connect(registry.path)) as db, db:
        db.execute("UPDATE project_registry SET state = 'archived'")  # a later Studio's
    assert registry.entries() == [] and registry.by_folder(where) is None
    [seen] = registry.entries(forgotten=True)
    assert seen.forgotten and seen.project_id == entry.project_id
    # Its folder is free for another project, as a forgotten project's is.
    other = registry.new_project("Beta", UUID_B, where, "abcdefgh")
    assert other.project_id == entry.project_id + 1


# Tests for changes of the code that no test noticed -----------------------------------------


def test_two_spellings_of_one_existing_folder_are_one_folder(tmp_path: Path) -> None:
    from isd_studio.workspace.registry import same_folder

    where = folder(tmp_path, "a")
    other = folder(tmp_path, "b")
    assert same_folder(tmp_path / "b" / ".." / "a", where)  # == says they differ
    assert not same_folder(where, other)
    # A folder that is not there is compared by how it is spelled.
    assert same_folder(tmp_path / "gone", tmp_path / "gone")
    assert not same_folder(tmp_path / "gone", tmp_path / "also-gone")


def test_a_folder_is_looked_up_by_where_it_is_not_how_it_is_spelled(
    registry: Registry, tmp_path: Path
) -> None:
    import shutil

    where = folder(tmp_path, "proj")
    entry = registry.new_project("Alpha", UUID_A, where, "k7m2q9xd")
    shutil.rmtree(where)  # a folder that was deleted can only be compared by spelling
    assert registry.by_folder(tmp_path / "elsewhere" / ".." / "proj") == entry
    assert registry.by_folder(tmp_path / "other") is None


def test_the_registry_table_cannot_hold_a_row_for_a_project_v1_did_not_make(
    registry: Registry,
) -> None:
    with (
        pytest.raises(sqlite3.IntegrityError),
        registry._connect(write=True) as db,
    ):
        db.execute(
            "INSERT INTO project_registry(project_id, uuid, folder, lineage) "
            "VALUES (99, ?, '/x', 'k7m2q9xd')",
            (UUID_A,),
        )
    assert registry.entries(forgotten=True) == []


# The registry has a schema number and numbered steps -----------------------------------------


def meta_of(path: Path) -> dict[str, str]:
    with closing(sqlite3.connect(path)) as db:
        return dict(db.execute("SELECT key, value FROM registry_meta"))


def with_a_later_step(
    monkeypatch: pytest.MonkeyPatch, version: int, writers_from: int
) -> None:
    """Pretend this Studio has one more step, as a newer Studio does."""
    step = RegistryStep(
        version,
        f"CREATE TABLE IF NOT EXISTS later_{version} (x INTEGER);",
        writers_from,
    )
    monkeypatch.setattr(
        registry_module, "REGISTRY_STEPS", (*registry_module.REGISTRY_STEPS, step)
    )


def test_a_new_registry_records_its_schema_and_who_may_write(
    registry: Registry,
) -> None:
    registry.entries()
    meta = meta_of(registry.path)
    assert registry_schema_version() == 3
    assert meta["schema"] == "3"
    # Steps 2 and 3 are things that every writer must keep: the lineages and the forgets.
    assert meta["writers_from"] == "3"


def make_an_early_registry(registry: Registry, tmp_path: Path) -> None:
    """The registry as the first commits made it: no ``name``, a CHECK on ``state``, and
    neither a ``schema`` nor a ``writers_from``."""
    registry.path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(registry.path)) as db:
        db.executescript(V1_SCHEMA)
        db.executescript(
            """
            CREATE TABLE registry_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            INSERT INTO registry_meta VALUES ('id_high_water', '1');
            CREATE TABLE project_registry (
                project_id INTEGER PRIMARY KEY REFERENCES projects(id),
                uuid TEXT NOT NULL UNIQUE,
                folder TEXT NOT NULL,
                lineage TEXT NOT NULL,
                last_rev INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL DEFAULT 'registered'
                    CHECK (state IN ('registered', 'forgotten')),
                hazard_warned INTEGER NOT NULL DEFAULT 0
            );
            """
        )
        db.execute("INSERT INTO projects(id, name) VALUES (1, 'Early')")
        db.execute(
            "INSERT INTO project_registry(project_id, uuid, folder, lineage, last_rev) "
            "VALUES (1, ?, ?, 'k7m2q9xd', 4)",
            (UUID_A, str(folder(tmp_path, "early"))),
        )
        db.commit()


def test_a_registry_made_before_the_steps_were_numbered_is_read_and_written(
    registry: Registry, tmp_path: Path
) -> None:
    """Without the first step it fails every read with ``no such column: r.name``."""
    make_an_early_registry(registry, tmp_path)
    (entry,) = registry.entries()
    assert (entry.name, entry.last_rev, entry.lineage) == ("Early", 4, "k7m2q9xd")
    renamed = registry.rename(1, "Renamed")
    assert renamed.name == "Renamed"
    again = Registry(registry.data_dir)
    assert again.entry(1) == renamed
    other = again.new_project("Next", UUID_B, folder(tmp_path, "b"), "abcdefgh")
    assert other.project_id == 2  # the high-water mark was kept
    meta = meta_of(registry.path)
    assert (meta["schema"], meta["writers_from"]) == ("3", "3")


def every_write(registry: Registry, tmp_path: Path) -> list[Callable[[], object]]:
    here = folder(tmp_path, "somewhere")
    return [
        lambda: registry.new_project("New", UUID_C, here, "abcdefgh"),
        lambda: registry.adopt(1, UUID_C, here, "abcdefgh", 0),
        lambda: registry.relocate(1, here),
        lambda: registry.forget(1),
        lambda: registry.rename(1, "Other"),
        lambda: registry.set_lineage(1, "abcdefgh", 0),
        lambda: registry.note_revision(UUID_A, "k7m2q9xd", 9),
        lambda: registry.mark_warned(1),
    ]


def test_a_registry_that_needs_a_newer_writer_is_read_and_never_written(
    registry: Registry, tmp_path: Path
) -> None:
    registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd", 2)
    ours = registry_schema_version()
    with closing(sqlite3.connect(registry.path)) as db:  # a newer Studio's upgrade
        db.execute(
            "UPDATE registry_meta SET value = ? WHERE key = 'schema'", (str(ours + 3),)
        )
        db.execute(
            "UPDATE registry_meta SET value = ? WHERE key = 'writers_from'",
            (str(ours + 1),),
        )
        db.commit()
    before = hashlib.sha256(registry.path.read_bytes()).hexdigest()
    seen = registry.entries()
    assert [(e.project_id, e.name, e.last_rev) for e in seen] == [(1, "Alpha", 2)]
    assert registry.by_uuid(UUID_A) == seen[0] and registry.high_water() == 1
    for write in every_write(registry, tmp_path):
        with pytest.raises(RegistryReadOnly) as refused:
            write()
        assert (refused.value.needs, refused.value.have) == (ours + 1, ours)
        assert "newer Studio" in str(refused.value)
    assert hashlib.sha256(registry.path.read_bytes()).hexdigest() == before
    assert meta_of(registry.path)["schema"] == str(ours + 3)  # not brought down


def test_a_later_step_that_older_writers_survive_leaves_them_writing(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    ours = registry_schema_version()
    with monkeypatch.context() as newer:
        with_a_later_step(newer, ours + 1, writers_from=ours)
        newer_studio = Registry(registry.data_dir)
        newer_studio.entries()
        assert meta_of(registry.path)["schema"] == str(ours + 1)
    # This Studio is back at its own schema and writes to a registry one step ahead.
    registry.rename(1, "Written by the older Studio")
    assert registry.entry(1) is not None
    meta = meta_of(registry.path)
    assert (meta["schema"], meta["writers_from"]) == (str(ours + 1), str(ours))


def test_a_step_that_older_writers_would_break_stops_them_and_keeps_doing_so(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    ours = registry_schema_version()
    with monkeypatch.context() as newer:
        with_a_later_step(newer, ours + 1, writers_from=ours + 1)
        Registry(registry.data_dir).entries()
        # a later step that is safe again
        with_a_later_step(newer, ours + 2, writers_from=ours)
        Registry(registry.data_dir).entries()
    meta = meta_of(registry.path)
    assert (meta["schema"], meta["writers_from"]) == (
        str(ours + 2),
        str(ours + 1),
    )  # the highest, not the last
    assert registry.entry(1) is not None  # read
    with pytest.raises(RegistryReadOnly, match="newer Studio"):
        registry.rename(1, "No")


def rows_of(path: Path) -> dict[str, list[tuple[object, ...]]]:
    with closing(sqlite3.connect(path)) as db:
        return {
            table: db.execute(f"SELECT * FROM {table} ORDER BY 1, 2").fetchall()
            for table in ("projects", "project_registry", "project_lineages")
        } | {
            "meta": db.execute(
                "SELECT * FROM registry_meta WHERE key NOT IN ('schema', 'writers_from') "
                "ORDER BY 1"
            ).fetchall()
        }


@pytest.mark.parametrize("which", range(8))
def test_a_newer_studio_that_upgrades_between_the_check_and_the_write_is_not_written_over(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, which: int
) -> None:
    """The check that this Studio may write is made before the write lock is held. A hook
    in the gap makes a second connection do what a newer Studio's upgrade does at that
    moment: every write is then refused, and none lands in the registry."""
    registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd", 2)
    ours = registry_schema_version()
    write = every_write(registry, tmp_path)[which]
    before = rows_of(registry.path)
    original = Registry._bring_up_to_date
    hooked: list[bool] = []

    def upgrade_in_the_gap(
        self: Registry, db: sqlite3.Connection
    ) -> RegistryReadOnly | None:
        outcome = original(self, db)
        if not hooked:
            hooked.append(True)
            with closing(sqlite3.connect(registry.path)) as second:
                second.execute(
                    "UPDATE registry_meta SET value = '9' WHERE key = 'schema'"
                )
                second.execute(
                    "UPDATE registry_meta SET value = '9' WHERE key = 'writers_from'"
                )
                second.commit()
        return outcome

    monkeypatch.setattr(Registry, "_bring_up_to_date", upgrade_in_the_gap)
    with pytest.raises(RegistryReadOnly) as refused:
        write()
    assert hooked and (refused.value.needs, refused.value.have) == (9, ours)
    assert rows_of(registry.path) == before  # nothing was written
    assert (
        meta_of(registry.path)["writers_from"] == "9"
    )  # and the newer Studio's stands


def a_step_that_adds_columns_older_writers_survive(
    monkeypatch: pytest.MonkeyPatch,
) -> int:
    ours = registry_schema_version()
    step = RegistryStep(
        ours + 1,
        "ALTER TABLE registry_meta ADD COLUMN set_by TEXT NOT NULL DEFAULT 'unknown'; "
        "ALTER TABLE project_lineages ADD COLUMN seen_by TEXT NOT NULL DEFAULT 'unknown';",
        ours,  # columns with defaults that an older writer never looks at
    )
    monkeypatch.setattr(
        registry_module, "REGISTRY_STEPS", (*registry_module.REGISTRY_STEPS, step)
    )
    return ours + 1


def test_an_older_writer_does_not_reset_what_a_newer_one_filled_in(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``INSERT OR REPLACE`` deletes a row and inserts one, so a column of a later step
    went back to its default every time the older Studio wrote the high-water mark or a
    lineage it had left once before."""
    registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    with monkeypatch.context() as newer:
        a_step_that_adds_columns_older_writers_survive(newer)
        newer_studio = Registry(registry.data_dir)
        newer_studio.set_lineage(1, "bbbbbbbb", 1)  # leaves k7m2q9xd, which is recorded
        newer_studio.set_lineage(1, "k7m2q9xd", 1)  # and comes back, leaving bbbbbbbb
        with closing(
            sqlite3.connect(registry.path)
        ) as db:  # what the newer one fills in
            db.execute("UPDATE registry_meta SET set_by = 'newer Studio'")
            db.execute("UPDATE project_lineages SET seen_by = 'newer Studio'")
            db.commit()
    # This Studio is back at its own schema, which is one behind, and still writes.
    registry.new_project("Beta", UUID_B, folder(tmp_path, "b"), "cccccccc")
    registry.note_revision(UUID_A, "k7m2q9xd", 2)
    registry.set_lineage(1, "dddddddd", 2)  # leaves k7m2q9xd for a second time
    with closing(sqlite3.connect(registry.path)) as db:
        meta = dict(
            db.execute(
                "SELECT key, set_by FROM registry_meta WHERE key = 'id_high_water'"
            )
        )
        lineages = db.execute(
            "SELECT lineage, last_rev, seen_by FROM project_lineages ORDER BY 1"
        ).fetchall()
        high_water = db.execute(
            "SELECT value FROM registry_meta WHERE key = 'id_high_water'"
        ).fetchone()[0]
    assert meta == {"id_high_water": "newer Studio"}
    assert (
        high_water == "2"
    )  # and the value is the older one's: the update did its work
    assert ("k7m2q9xd", 2, "newer Studio") in lineages  # the revision was updated
    assert all(seen_by == "newer Studio" for _, _, seen_by in lineages)


def test_the_second_read_inside_the_upgrade_keeps_a_step_from_being_applied_twice(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Step 1 is idempotent, so twelve processes at once never showed it. A later step with
    a plain ``ALTER TABLE`` fails with "duplicate column" in the second of two processes
    if each trusts the read it made before it took the write lock."""
    registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    ours = registry_schema_version()
    step = RegistryStep(
        ours + 1,
        "ALTER TABLE registry_meta ADD COLUMN extra TEXT;",  # fails when applied twice
        ours,
    )
    monkeypatch.setattr(
        registry_module, "REGISTRY_STEPS", (*registry_module.REGISTRY_STEPS, step)
    )
    first, second = Registry(registry.data_dir), Registry(registry.data_dir)
    original = Registry._versions
    gap: list[str] = []

    def read_then_let_the_other_upgrade(db: sqlite3.Connection) -> tuple[int, int]:
        seen = original(db)
        if not gap:  # the first read of the first process, before its write lock
            gap.append("second brought up to date")
            second.entries()
        return seen

    monkeypatch.setattr(
        Registry, "_versions", staticmethod(read_then_let_the_other_upgrade)
    )
    assert [e.project_id for e in first.entries()] == [1]  # no "duplicate column name"
    assert gap == ["second brought up to date"]
    monkeypatch.undo()
    assert meta_of(registry.path)["schema"] == str(ours + 1)
    with closing(sqlite3.connect(registry.path)) as db:
        columns = [row[1] for row in db.execute("PRAGMA table_info(registry_meta)")]
    assert columns.count("extra") == 1


def test_a_registry_that_the_first_step_made_is_upgraded_to_the_lineage_table(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A registry made by the code of part 1 has schema 1: this Studio brings it to 2 and
    what it held stays."""
    with monkeypatch.context() as part_one:
        part_one.setattr(
            registry_module, "REGISTRY_STEPS", registry_module.REGISTRY_STEPS[:1]
        )
        # Part 1's code asked for no column that a later step adds.
        part_one.setattr(
            Registry, "_SELECT", Registry._SELECT.replace("r.forgets", "0 AS forgets")
        )
        made = registry.new_project(
            "Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd", 3
        )
        registry.rename(1, "Renamed")
        assert registry_schema_version() == 1
        assert meta_of(registry.path)["schema"] == "1"
        with closing(sqlite3.connect(registry.path)) as db:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master")}
        assert "project_lineages" not in tables
    here = Registry(registry.data_dir)
    (entry,) = here.entries()
    assert (entry.project_id, entry.name, entry.lineage, entry.last_rev) == (
        made.project_id,
        "Renamed",
        "k7m2q9xd",
        3,
    )
    meta = meta_of(registry.path)
    assert (meta["schema"], meta["writers_from"]) == ("3", "3")
    here.set_lineage(1, "abcdefgh", 0)  # records the lineage it left, in the new table
    assert here.followed(1, "k7m2q9xd")


def test_a_studio_without_the_lineage_table_reads_a_registry_that_has_it_and_writes_nothing(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd", 3)
    registry.set_lineage(1, "abcdefgh", 0)
    with closing(sqlite3.connect(registry.path)) as db:
        before = db.execute("SELECT * FROM project_lineages").fetchall()
    assert before  # the left lineage is recorded
    with monkeypatch.context() as part_one:
        part_one.setattr(
            registry_module, "REGISTRY_STEPS", registry_module.REGISTRY_STEPS[:1]
        )
        older = Registry(registry.data_dir)
        assert [e.lineage for e in older.entries()] == ["abcdefgh"]  # read
        writes: list[Callable[[], object]] = [
            lambda: older.set_lineage(1, "k7m2q9xd", 3),  # would skip the table
            lambda: older.rename(1, "No"),
            lambda: older.new_project("B", UUID_B, folder(tmp_path, "b"), "abcdefgh"),
        ]
        for write in writes:
            with pytest.raises(RegistryReadOnly) as refused:
                write()
            assert (refused.value.needs, refused.value.have) == (3, 1)
    with closing(sqlite3.connect(registry.path)) as db:
        assert db.execute("SELECT * FROM project_lineages").fetchall() == before
    entry = registry.entry(1)
    assert entry is not None and entry.lineage == "abcdefgh"


def test_the_registry_says_whether_this_studio_may_write_it(
    registry: Registry, tmp_path: Path
) -> None:
    assert registry.read_only() is None
    registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    with closing(sqlite3.connect(registry.path)) as db, db:
        db.execute("UPDATE registry_meta SET value = '99' WHERE key = 'writers_from'")
    refusal = registry.read_only()
    assert isinstance(refusal, RegistryReadOnly)
    assert (refusal.needs, refusal.have) == (99, registry_schema_version())
    assert [e.name for e in registry.entries()] == ["Alpha"]  # asking changed nothing


def test_a_folder_for_migrated_projects_inside_the_data_folder_is_refused(
    tmp_path: Path,
) -> None:
    data = tmp_path / "data"
    registry = Registry(data)
    registry.set_migration_parent(tmp_path / "Projects")
    link = tmp_path / "link-into-data"
    data.mkdir(exist_ok=True)
    link.symlink_to(data, target_is_directory=True)
    for inside in (data, data / "Projects", data / "a" / "b", link, link / "Projects"):
        with pytest.raises(ParentInsideData) as refused:
            registry.set_migration_parent(inside)
        assert refused.value.code == "parent_inside_data"
    assert registry.migration_parent() == (tmp_path / "Projects").resolve()  # unchanged
    for outside in (tmp_path / "data-2", tmp_path / "datafolder", tmp_path):
        registry.set_migration_parent(
            outside
        )  # a name that only starts the same is fine
        assert registry.migration_parent() == outside.resolve()


@pytest.mark.parametrize("tail", [("artifacts", "x"), ()])
def test_another_letter_case_does_not_get_a_parent_into_the_data_folder(
    tmp_path: Path, tail: tuple[str, ...]
) -> None:
    """Before: the paths were compared as text, and ``DATA`` was taken for another folder."""
    data = tmp_path / "data"
    data.mkdir()
    other_case = tmp_path / "DATA"
    if not other_case.is_dir():
        pytest.skip("this volume tells letter case apart")
    registry = Registry(data)
    with pytest.raises(ParentInsideData):
        registry.set_migration_parent(other_case.joinpath(*tail))
    assert registry.migration_parent() is None


@pytest.mark.parametrize("tail", [("artifacts", "x"), ()])
def test_a_folder_is_known_by_what_it_is_not_only_by_its_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, tail: tuple[str, ...]
) -> None:
    """The same on any volume: two spellings that resolving leaves apart and that name one
    folder, made here with a link and a ``resolve`` that does not follow it."""
    data = tmp_path / "data"
    data.mkdir()
    spelling = tmp_path / "spelling"
    spelling.symlink_to(data, target_is_directory=True)
    with monkeypatch.context() as patch:
        patch.setattr(Path, "resolve", lambda self, strict=False: self)
        assert inside_data_folder(spelling.joinpath(*tail), data)
        assert not inside_data_folder(tmp_path / "elsewhere", data)
        assert not inside_data_folder(tmp_path, data)  # what holds it is not in it


@pytest.mark.parametrize(
    "write", ["new_project", "adopt", "relocate", "forget", "rename", "set_lineage"]
)
def test_a_writer_tells_what_it_wrote_without_looking_again(
    registry: Registry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, write: str
) -> None:
    """A second look can find the database in use, and the person would be told that what
    was done was not. A look before the write is free to be refused."""
    first = registry.new_project("Alpha", UUID_A, folder(tmp_path, "a"), "k7m2q9xd")
    workspace.create_project("Old", actor=LOCAL)
    with closing(sqlite3.connect(registry.path)) as db:
        db.execute("INSERT INTO projects(id, name) VALUES (7, 'Old')")
        db.commit()
    calls = {
        "new_project": lambda: registry.new_project(
            "Beta", UUID_B, folder(tmp_path, "b"), "abcdefgh"
        ),
        "adopt": lambda: registry.adopt(
            7, UUID_C, folder(tmp_path, "c"), "abcdefgh", 1
        ),
        "relocate": lambda: registry.relocate(first.project_id, folder(tmp_path, "d")),
        "forget": lambda: registry.forget(first.project_id),
        "rename": lambda: registry.rename(first.project_id, "Gamma"),
        "set_lineage": lambda: registry.set_lineage(first.project_id, "zzzzzzzz", 2),
    }
    looked: list[bool] = []
    open_database = Registry._connect

    def once(self: Registry, *, write: bool) -> Any:
        if True in looked:  # nothing is looked at once the write has begun
            raise RegistryBusy("registry_busy", detail="database is locked")
        looked.append(write)
        return open_database(self, write=write)

    monkeypatch.setattr(Registry, "_connect", once)
    entry = calls[write]()
    monkeypatch.undo()
    assert entry == registry.entry(entry.project_id)
    assert looked[-1] is True and looked.count(True) == 1
