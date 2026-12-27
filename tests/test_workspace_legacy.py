"""Reading version 1.0's data directory (ADR 0003, section 2): read-only, and only that."""

import sqlite3
import subprocess
import sys
import tracemalloc
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from legacy_data import DEAD_OWNER, V1Data, build_v1, tree_hashes

from isd_studio.workspace import legacy
from isd_studio.workspace import v1 as workspace_v1
from isd_studio.workspace.database_files import one_at_a_time
from isd_studio.workspace.legacy import (
    LegacyError,
    LegacyReader,
    copy_folder_prefix,
)
from isd_studio.workspace.store import _uri as stores_uri
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")


@pytest.fixture
def v1(private_data_directory: Path, tmp_path: Path) -> V1Data:
    return build_v1(private_data_directory, tmp_path / "outside")


def test_a_project_is_read_whole_from_one_transaction(v1: V1Data) -> None:
    reader = LegacyReader(v1.data_dir)
    assert reader.project_ids() == [v1.ids["alpha"], v1.ids["beta"], v1.ids["twin"]]
    with reader.read(v1.ids["alpha"]) as view:
        project = view.project
        assert project.name == "Alpha"
        assert [(d.id, d.name) for d in project.datasets] == [
            (v1.ids["csv_set"], "train.csv"),
            (v1.ids["fasta_set"], "reads.fasta"),
        ]
        assert [e.name for e in project.experiments] == ["First probe"]
        assert [a.name for a in project.artifacts] == [
            "probe",
            "report",
            "figure",
            "gone",
            "analysis.py",
            "vanished",
        ]
        rows = [dict(r) for r in view.records(v1.ids["csv_set"])]
        assert [r["id"] for r in rows] == ["r1", "r2", "r3", "r,4"]
        assert [r["position"] for r in rows] == sorted(r["position"] for r in rows)
        assert rows[0] == {
            "position": rows[0]["position"],
            "id": "r1",
            "sequence": "ACGU",
            "target": "1.5",
            "group": "g1",
            "split": "train",
        }
        assert rows[1]["target"] == "" or rows[1]["target"] is None
        assert [r["id"] for r in view.records(v1.ids["fasta_set"])] == ["s1", "s2"]
    with reader.read(v1.ids["beta"]) as view:
        assert [d.name for d in view.project.datasets] == ["small.tsv"]
        assert view.project.experiments == [] and view.project.artifacts == []


def test_a_project_version_1_does_not_have_is_an_error(v1: V1Data) -> None:
    reader = LegacyReader(v1.data_dir)
    with pytest.raises(LegacyError, match="no project 99"), reader.read(99):
        pass
    with (
        pytest.raises(LegacyError, match="no project 1"),
        LegacyReader(v1.data_dir / "nowhere").read(1),
    ):
        pass
    assert LegacyReader(v1.data_dir / "nowhere").project_ids() == []


def test_jobs_are_those_of_the_project_as_stored(v1: V1Data) -> None:
    reader = LegacyReader(v1.data_dir)
    jobs = reader.jobs(v1.ids["alpha"])
    assert [(j.operation, j.status) for j in jobs] == [
        ("bench.split", "succeeded"),
        ("models.train_probe", "failed"),
        ("models.train_probe", "running"),
    ]
    assert jobs[0].parameters == '{"dataset_id": 1}' and jobs[0].result == '{"ok": 1}'
    assert jobs[1].error == "boom" and jobs[1].result is None
    assert jobs[2].owner == DEAD_OWNER
    assert [j.status for j in reader.jobs(v1.ids["beta"])] == ["cancelled"]
    assert reader.jobs(v1.ids["twin"]) == []
    assert LegacyReader(v1.data_dir / "nowhere").jobs(1) == []


def test_nothing_in_the_data_directory_changes_not_even_by_a_byte(v1: V1Data) -> None:
    before = tree_hashes(v1.data_dir)
    reader = LegacyReader(v1.data_dir)
    for project_id in reader.project_ids():
        with reader.read(project_id) as view:
            for dataset in view.project.datasets:
                list(view.records(dataset.id))
        reader.jobs(project_id)
    assert tree_hashes(v1.data_dir) == before  # no journal, no new file, no change


def test_the_connection_cannot_write_even_if_asked_to(v1: V1Data) -> None:
    reader = LegacyReader(v1.data_dir)
    with reader.read(v1.ids["alpha"]) as view:
        with pytest.raises(sqlite3.OperationalError):
            view._db.execute("INSERT INTO projects(name) VALUES ('sneaked')")
        with pytest.raises(sqlite3.OperationalError):
            view._db.execute("DELETE FROM records")


def test_a_database_that_is_not_one_is_reported_and_left_alone(tmp_path: Path) -> None:
    data = tmp_path / "data"
    data.mkdir()
    (data / "workspace.sqlite3").write_bytes(
        b"not a database, not at all, not even close"
    )
    before = tree_hashes(data)
    reader = LegacyReader(data)
    with pytest.raises(LegacyError):
        reader.project_ids()
    with pytest.raises(LegacyError), reader.read(1):
        pass
    assert tree_hashes(data) == before


CRASH = """
import os, sqlite3, sys
db = sqlite3.connect(sys.argv[1], isolation_level=None)
db.execute("PRAGMA cache_size = 1")
db.execute("BEGIN")
for number in range(200):
    db.execute("INSERT INTO records VALUES (?, ?, ?, ?, NULL, NULL, NULL)",
               (1, 1000 + number, f"crash{number}", "ACGU" * 400))
os._exit(7)  # a crash in the middle of a write: the journal stays behind
"""


def test_a_database_a_writer_crashed_in_is_reported_and_not_touched(v1: V1Data) -> None:
    subprocess.run(
        [sys.executable, "-c", CRASH, str(v1.workspace_db)], check=False, timeout=60
    )
    journal = v1.workspace_db.with_name("workspace.sqlite3-journal")
    assert journal.exists(), "the crash should have left a rollback journal"
    before = tree_hashes(v1.data_dir)
    reader = LegacyReader(v1.data_dir)
    with pytest.raises(LegacyError):
        reader.project_ids()
    with pytest.raises(LegacyError), reader.read(v1.ids["alpha"]) as view:
        list(view.records(v1.ids["csv_set"]))
    assert tree_hashes(v1.data_dir) == before  # the journal is still there, unread


# The read is a copy: version 1.0's file is free while the copy is read -------------------


def _write_in_v1(workspace_db: Path, record_id: str) -> None:
    """A writer of version 1.0, with no patience: a lock held against it fails at once."""
    with sqlite3.connect(workspace_db, timeout=0.1) as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "INSERT INTO records VALUES (?, ?, ?, ?, NULL, NULL, NULL)",
            (1, 9000, record_id, "ACGU"),
        )


def test_version_1s_file_is_free_to_a_writer_while_the_view_is_read(
    v1: V1Data, tmp_path: Path
) -> None:
    """Before: the read transaction stayed open for the whole migration, and a writer on
    the same file (the registry's, version 1.0's) waited its 10 s and failed."""
    reader = LegacyReader(v1.data_dir)
    csv_set = v1.ids["csv_set"]
    with reader.read(v1.ids["alpha"], tmp_path / "scratch") as view:
        first = [r["id"] for r in view.records(csv_set)]
        _write_in_v1(v1.workspace_db, "written-meanwhile")  # not blocked, not an error
        assert [r["id"] for r in view.records(csv_set)] == first  # one moment
        assert "written-meanwhile" not in first
    with reader.read(v1.ids["alpha"], tmp_path / "scratch") as again:
        assert "written-meanwhile" in [r["id"] for r in again.records(csv_set)]


def test_version_1s_file_is_let_go_between_the_batches_of_the_copy(
    v1: V1Data, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A large copy does not keep the file for itself: between two batches another
    request has its turn at it, and version 1.0 writes. The copy holds what there was
    when it began."""
    csv_set, alpha = v1.ids["csv_set"], v1.ids["alpha"]
    between: list[int] = []

    def others() -> None:
        def take() -> None:
            with one_at_a_time(v1.workspace_db, 0.05):
                pass

        with ThreadPoolExecutor(1) as elsewhere:
            elsewhere.submit(take).result(timeout=30)
            if not between:  # an import of version 1.0's, in the middle of the copy
                elsewhere.submit(
                    workspace_v1.import_dataset,
                    alpha,
                    filename="late.csv",
                    text="id,sequence\nz,ACGU",
                ).result(timeout=30)
        between.append(1)

    monkeypatch.setattr(legacy, "_BATCH", 1)
    monkeypatch.setattr(legacy, "_give_way", others)
    with LegacyReader(v1.data_dir).read(alpha, tmp_path / "scratch") as view:
        assert [r["id"] for r in view.records(csv_set)] == ["r1", "r2", "r3", "r,4"]
        assert [r["id"] for r in view.records(v1.ids["fasta_set"])] == ["s1", "s2"]
        assert "late.csv" not in [d.name for d in view.project.datasets]
    assert len(between) >= 4  # one batch a record, and the file free after each
    with LegacyReader(v1.data_dir).read(alpha, tmp_path / "scratch") as after:
        assert "late.csv" in [d.name for d in after.project.datasets]


def test_the_copy_is_private_made_where_asked_and_gone_when_the_block_ends(
    v1: V1Data, tmp_path: Path
) -> None:
    scratch = tmp_path / "somewhere" / "scratch"  # made if it does not exist
    reader = LegacyReader(v1.data_dir)
    alpha = v1.ids["alpha"]
    with reader.read(alpha, scratch) as view:
        (folder,) = list(scratch.iterdir())
        assert folder.name.startswith(copy_folder_prefix(alpha))
        assert view.copy_bytes > 0 and (folder / "project.sqlite3").is_file()
    assert list(scratch.iterdir()) == []
    with pytest.raises(RuntimeError, match="stop"), reader.read(alpha, scratch):
        raise RuntimeError("stop")
    assert list(scratch.iterdir()) == []  # also when the block raises
    with pytest.raises(LegacyError, match="no project 99"), reader.read(99, scratch):
        pass
    assert list(scratch.iterdir()) == []  # also when there is no such project
    with reader.read(alpha) as plain:  # no scratch: the system's temporary folder
        assert plain.project.name == "Alpha"


def test_records_come_in_position_order_or_in_the_order_the_fingerprint_is_taken_in(
    private_data_directory: Path, tmp_path: Path
) -> None:
    data = private_data_directory
    from isd_studio import workspace

    project = workspace.create_project("Order", actor=LOCAL)["id"]
    assert isinstance(project, int)
    ids = ["b", "a", "\u00e9", "B", "z", "\U0001f9ec", "10", "9"]
    rows = "\n".join(f"{name},ACGU,1,g,train" for name in ids)
    workspace.import_dataset(
        project,
        filename="o.csv",
        text="id,sequence,target,group,split\n" + rows + "\n",
        target_column="target",
        group_column="group",
        split_column="split",
        actor=LOCAL,
    )
    assert data.is_dir()
    with LegacyReader(data).read(project, tmp_path / "scratch") as view:
        dataset = view.project.datasets[0].id
        assert [r["id"] for r in view.records(dataset)] == ids
        by_id = [r["id"] for r in view.records_by_id(dataset)]
        assert by_id == sorted(ids)  # Python's order, which the fingerprint sorts by
        assert by_id[:3] == ["10", "9", "B"]  # not the order they were written in


def test_reading_a_big_project_holds_one_record_at_a_time(
    private_data_directory: Path, tmp_path: Path
) -> None:
    """The first version read every record of a dataset into a list: a million records
    took 1.4 GB. A list of these 60,000 would take about 40 MB."""
    data = private_data_directory
    with sqlite3.connect(data / "workspace.sqlite3") as db:
        db.executescript(
            "CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL);"
            "CREATE TABLE datasets (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL,"
            " name TEXT NOT NULL, source TEXT NOT NULL);"
            "CREATE TABLE records (dataset_id INTEGER NOT NULL, position INTEGER NOT NULL,"
            ' id TEXT NOT NULL, sequence TEXT NOT NULL, target TEXT, "group" TEXT,'
            " split TEXT, PRIMARY KEY (dataset_id, position), UNIQUE (dataset_id, id));"
            "CREATE TABLE experiments (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL,"
            " dataset_id INTEGER NOT NULL, name TEXT NOT NULL);"
            "CREATE TABLE artifacts (id INTEGER PRIMARY KEY, experiment_id INTEGER NOT NULL,"
            " name TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL);"
            "INSERT INTO projects VALUES (1, 'Big');"
            "INSERT INTO datasets VALUES (1, 1, 'big.csv', 'x');"
        )
        db.executemany(
            "INSERT INTO records VALUES (1, ?, ?, ?, '0.5', 'g', 'train')",
            ((n, f"r{n}", "ACGU" * 15) for n in range(60_000)),
        )
    reader = LegacyReader(data)
    tracemalloc.start()
    try:
        with reader.read(1, tmp_path / "scratch") as view:
            for order in (view.records, view.records_by_id):
                tracemalloc.reset_peak()
                count = sum(1 for _ in order(1))
                assert count == 60_000
                assert tracemalloc.get_traced_memory()[1] < 5_000_000
    finally:
        tracemalloc.stop()


def test_the_database_is_opened_with_the_stores_uri_so_that_a_share_has_no_authority(
    v1: V1Data, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """``Path.as_uri`` gives ``file://server/share`` for a UNC path, which SQLite refuses;
    the store's function gives the form it accepts (store round 1, finding 13)."""
    asked: list[tuple[Path, str]] = []

    def spy(path: Path, mode: str) -> str:
        asked.append((path, mode))
        return stores_uri(path, mode)

    monkeypatch.setattr(legacy, "read_only_uri", spy)
    reader = LegacyReader(v1.data_dir)
    reader.project_ids()
    with reader.read(v1.ids["alpha"], tmp_path / "scratch"):
        pass
    reader.jobs(v1.ids["alpha"])
    assert {mode for _, mode in asked} == {"ro"}
    assert {path.name for path, _ in asked} == {"workspace.sqlite3", "jobs.sqlite3"}
    assert len(asked) == 3  # the list of projects, the copy and the jobs
