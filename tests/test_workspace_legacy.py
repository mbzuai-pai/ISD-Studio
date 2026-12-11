"""Reading version 1.0's data directory (ADR 0003, section 2): read-only, and only that."""

import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest
from legacy_data import DEAD_OWNER, V1Data, build_v1, tree_hashes

from isd_studio.workspace.legacy import LegacyError, LegacyReader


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
