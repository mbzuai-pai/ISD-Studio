"""Migrating a project of version 1.0 (ADR 0003, section 2, "v1.0 projects").

The first rule is that nothing of the person's is lost, so most of these tests look at
version 1.0's files before and after: the queue and the artifact files byte for byte, and
``workspace.sqlite3`` byte for byte until the registry row is written, row for row after.
"""

import csv
import errno
import hashlib
import http.server
import json
import math
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import tracemalloc
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path
from typing import Any, Self

import pytest
from legacy_data import (
    V1Data,
    build_v1,
    tree_hashes,
    v1_dump,
    v1_files,
    workspace_digest,
)

from isd_studio import service_secret
from isd_studio.bench import dataset_fingerprint
from isd_studio.workspace import datafiles
from isd_studio.workspace import legacy as legacy_module
from isd_studio.workspace import migrate as migrate_module
from isd_studio.workspace import registry as registry_module
from isd_studio.workspace import v1 as version_1
from isd_studio.workspace.installation import installation_id
from isd_studio.workspace.legacy import LegacyError, LegacyReader
from isd_studio.workspace.migrate import (
    STEPS,
    JobStillRunning,
    Migrated,
    MigrationError,
    MigrationInProgress,
    Migrator,
    ServiceRunning,
    installation_tag,
    temporary_name,
)
from isd_studio.workspace.projectfile import ProjectFileError
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.registry import (
    Registry,
    RegistryError,
    UnknownProject,
    is_studio_database,
)
from isd_studio.workspace.runs import Runs
from isd_studio.workspace.store import Aspect, ProjectStore, StoreError, peek
from isd_workspace_protocol import Revision, parse_ref


@pytest.fixture
def v1(private_data_directory: Path, tmp_path: Path) -> V1Data:
    data = build_v1(private_data_directory, tmp_path / "outside")
    Registry(
        data.data_dir
    ).entries()  # the registry's own tables, before anything is hashed
    return data


@pytest.fixture
def parent(tmp_path: Path) -> Path:
    """The folder the person chose for their projects, which is there."""
    folder = tmp_path / "Projects"
    folder.mkdir()
    return folder


def rows(folder: Path, sql: str, *args: object) -> list[sqlite3.Row]:
    with closing(
        sqlite3.connect(
            f"{(folder / '.isd' / 'studio.sqlite3').as_uri()}?mode=ro", uri=True
        )
    ) as db:
        db.row_factory = sqlite3.Row
        return db.execute(sql, args).fetchall()


def folders(parent: Path) -> list[str]:
    return sorted(p.name for p in parent.iterdir()) if parent.exists() else []


def migrate(v1: V1Data, parent: Path, name: str = "alpha", **kwargs: Any) -> Migrated:
    """As if a Studio answered on every port a record names, which no test starts."""
    kwargs.setdefault("answers", lambda port, secret: True)
    return Migrator(v1.data_dir, **kwargs).migrate(v1.ids[name], parent)


# What a migrated project holds -------------------------------------------------------


def test_a_project_is_migrated_whole(v1: V1Data, parent: Path) -> None:
    done = migrate(v1, parent)
    entry = done.entry
    assert done.created and entry.project_id == v1.ids["alpha"]
    folder = entry.folder
    assert folder == (parent / "Alpha").resolve() and folders(parent) == ["Alpha"]
    assert entry.last_rev == 1 and entry.name == "Alpha"

    info = json.loads((folder / ".isd" / "project.json").read_text())
    assert info["legacy_id"] == v1.ids["alpha"] and info["uuid"] == entry.uuid
    assert info["name"] == "Alpha" and info["copied_from"] is None
    assert not (folder / ".isd" / "migrating.json").exists()
    assert not (folder / ".isd" / "studio.sqlite3-wal").exists()  # checkpointed, closed


def test_datasets_keep_their_ids_records_and_get_a_version_and_a_file(
    v1: V1Data, parent: Path
) -> None:
    folder = migrate(v1, parent).entry.folder
    datasets = rows(folder, "SELECT * FROM datasets ORDER BY id")
    assert [(d["id"], d["name"], d["source"]) for d in datasets] == [
        (v1.ids["csv_set"], "train.csv", "train.csv"),
        (v1.ids["fasta_set"], "reads.fasta", "reads.fasta"),
    ]
    reader = LegacyReader(v1.data_dir)
    for dataset in datasets:
        with reader.read(v1.ids["alpha"]) as view:
            original = [dict(r) for r in view.records(dataset["id"])]
        stored = rows(
            folder,
            "SELECT * FROM records WHERE dataset_id = ? ORDER BY position",
            dataset["id"],
        )
        assert [dict(r) for r in stored] == [
            {"dataset_id": dataset["id"], **r} for r in original
        ]
        assert dataset["version"] == dataset_fingerprint(original)  # type: ignore[arg-type]
        assert dataset["created"] is None
        written = (folder / dataset["file"]).read_bytes()
        assert b"\r" not in written
        table = list(csv.reader(written.decode().splitlines()))
        assert table[0] == ["id", "sequence", "target", "group", "split"]
        assert [row[0] for row in table[1:]] == [r["id"] for r in original]
    assert (folder / "data" / f"{v1.ids['csv_set']}-train.csv").is_file()
    assert (folder / "data" / f"{v1.ids['fasta_set']}-reads.csv").is_file()
    assert (
        '"r,4",ACGUACGU,0.25,,validation'
        in (folder / "data" / f"{v1.ids['csv_set']}-train.csv").read_text()
    )


def test_experiments_and_artifacts_keep_their_ids_and_files_are_copied(
    v1: V1Data, parent: Path
) -> None:
    done = migrate(v1, parent)
    folder = done.entry.folder
    experiments = rows(folder, "SELECT * FROM experiments")
    assert [(e["id"], e["dataset_id"], e["name"]) for e in experiments] == [
        (v1.ids["experiment"], v1.ids["csv_set"], "First probe")
    ]
    by_name = {
        a["name"]: a for a in rows(folder, "SELECT * FROM artifacts ORDER BY id")
    }
    assert [a["id"] for a in by_name.values()] == sorted(
        a["id"] for a in by_name.values()
    )
    probe = by_name["probe"]
    assert (probe["id"], probe["storage"], probe["state"], probe["path"]) == (
        v1.ids["artifact_probe"],
        "project",
        "present",
        "results/probe-xyz.json",
    )
    expected = "sha256:" + hashlib.sha256(v1.paths["probe"].read_bytes()).hexdigest()
    assert probe["hash"] == expected
    assert (folder / probe["path"]).read_bytes() == v1.paths["probe"].read_bytes()
    report = by_name["report"]
    assert report["path"] == "results/comparison-abc123/report.md"
    for name in ("report.md", "figure.svg", "notes-not-registered.txt"):
        original = (
            v1.data_dir
            / "artifacts"
            / str(v1.ids["alpha"])
            / "comparison-abc123"
            / name
        )
        assert (
            folder / "results" / "comparison-abc123" / name
        ).read_bytes() == original.read_bytes()
    gone = by_name["gone"]  # inside the folder, deleted since
    assert (gone["storage"], gone["state"], gone["hash"]) == (
        "project",
        "missing",
        None,
    )
    elsewhere = by_name[
        "analysis.py"
    ]  # registered from outside: stays there, marked external
    assert (elsewhere["storage"], elsewhere["state"], elsewhere["path"]) == (
        "external",
        "present",
        str(v1.paths["elsewhere"]),
    )
    assert (
        elsewhere["hash"]
        == "sha256:" + hashlib.sha256(v1.paths["elsewhere"].read_bytes()).hexdigest()
    )
    vanished = by_name["vanished"]
    assert (vanished["storage"], vanished["state"], vanished["hash"]) == (
        "external",
        "missing",
        None,
    )
    assert v1.paths["elsewhere"].exists()  # never moved
    assert [w.code for w in done.warnings] == ["migration_artifact_missing"] * 2
    assert not (folder / "results" / "probe-gone.json").exists()


def test_every_job_of_the_project_gets_a_run_and_other_jobs_none(
    v1: V1Data, parent: Path
) -> None:
    folder = migrate(v1, parent).entry.folder
    runs = sorted((folder / ".isd" / "runs").iterdir())
    assert len(runs) == 3  # the jobs of no project and of project 99 have none
    documents = [json.loads((r / "run.json").read_text()) for r in runs]
    assert (
        [d["id"] for d in documents]
        == [r.name for r in runs]
        == sorted(r.name for r in runs)
    )
    first, second, third = documents
    assert (first["job"], first["operation"], first["status"]) == (
        1,
        "bench.split",
        "succeeded",
    )
    assert first["kind"] == "job" and first["replayable"] is True
    assert first["config"] == {"parameters": {"dataset_id": 1}, "device": "cpu"}
    assert first["result"] == "result.json"
    assert (
        runs[0] / "result.json"
    ).read_text() == '{"ok": 1}'  # as version 1.0 stored it
    assert (second["status"], second["result"]) == ("failed", "result.json")
    assert json.loads((runs[1] / "result.json").read_text()) == {"error": "boom"}
    # A job that was running when its process died is what version 1.0's recovery makes it.
    assert (third["status"], third["config"]["parameters"]) == ("failed", {"seed": 5})
    assert json.loads((runs[2] / "result.json").read_text()) == {
        "error": "Runtime stopped before completion"
    }
    assert all(d["actor"] == {"kind": "unknown"} for d in documents)


def test_a_moved_jobs_run_is_read_as_any_run_is(v1: V1Data, parent: Path) -> None:
    """What version 1.0 stored is carried, though a new run may not hold it."""
    with closing(sqlite3.connect(v1.jobs_db)) as db, db:
        db.execute(
            "UPDATE jobs SET parameters = ?, result = ?, progress = 'half' WHERE id = 1",
            ('{"rate": NaN, "name": "a\\udcff"}', '{"loss": NaN}'),
        )
    folder = migrate(v1, parent).entry.folder
    projects = Projects(v1.data_dir)
    try:
        runs = Runs(projects.get(v1.ids["alpha"]))
        first, second, third = runs.ids()
        assert [runs.read(run).job for run in (first, second, third)] == [1, 2, 3]
        record = runs.read(first)
        assert (record.status, record.actor) == ("succeeded", {"kind": "unknown"})
        assert math.isnan(record.config["parameters"]["rate"])
        assert record.config["parameters"]["name"] == "a?"  # no file can hold it
        assert math.isnan(runs.result(first)["loss"])
        assert record.progress == 0.0
        stored = folder / ".isd" / "runs" / first / "result.json"
        assert stored.read_bytes() == b'{"loss": NaN}'
        assert runs.result(second) == {"error": "boom"}
    finally:
        projects.close()


def test_a_job_that_is_still_running_in_a_live_service_is_waited_for(
    v1: V1Data, parent: Path
) -> None:
    """Before: it was copied as a run that stayed ``running`` for good, though the job went on
    in a process that would write its result to version 1.0's queue, where no run reads it."""
    # A service of this process, of a generation that does not itself refuse a migration.
    record(v1.data_dir, 43310, workspace=service_secret.WORKSPACE_GENERATION)
    with closing(sqlite3.connect(v1.jobs_db)) as db, db:
        db.execute("UPDATE jobs SET owner = ? WHERE status = 'running'", (os.getpid(),))
    with pytest.raises(JobStillRunning) as waiting:
        migrate(v1, parent)
    assert waiting.value.code == "migration_job_running"
    assert (waiting.value.fields["job"], waiting.value.fields["status"]) == (
        3,
        "running",
    )
    assert waiting.value.detail == "job 3 (models.train_probe) is running"
    nothing_was_made(v1, parent)
    with closing(sqlite3.connect(v1.jobs_db)) as db, db:  # a queued one as well
        db.execute("UPDATE jobs SET status = 'queued' WHERE status = 'running'")
    with pytest.raises(JobStillRunning) as waiting:
        migrate(v1, parent)
    assert waiting.value.fields["status"] == "queued"
    with closing(sqlite3.connect(v1.jobs_db)) as db, db:
        db.execute(
            "UPDATE jobs SET status = 'succeeded' WHERE owner = ?", (os.getpid(),)
        )
    done = migrate(v1, parent)  # the same call, once the job has finished
    third = sorted((done.entry.folder / ".isd" / "runs").iterdir())[2]
    assert json.loads((third / "run.json").read_text())["status"] == "succeeded"


@pytest.mark.parametrize("status", ["running", "queued"])
@pytest.mark.parametrize("record_left", [False, True])
def test_a_job_whose_process_id_another_program_has_does_not_stop_it(
    v1: V1Data, parent: Path, record_left: bool, status: str
) -> None:
    """Before: a job that a crash had left ``running``, whose process ID some long-lived
    program had taken since, stopped its project for as long as that program ran."""
    if record_left:  # the record the crash left too, with nothing on its port
        record(v1.data_dir, free_port())
    with closing(sqlite3.connect(v1.jobs_db)) as db, db:
        db.execute(
            "UPDATE jobs SET owner = ?, status = ? WHERE status = 'running'",
            (os.getpid(), status),
        )
    done = migrate(v1, parent, answers=service_secret.studio_answers)
    third = sorted((done.entry.folder / ".isd" / "runs").iterdir())[2]
    assert json.loads((third / "run.json").read_text())["status"] == "failed"
    assert json.loads((third / "result.json").read_text()) == {
        "error": "Runtime stopped before completion"
    }


def test_a_job_that_appears_after_the_look_at_the_jobs_is_not_copied_as_failed(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    record(v1.data_dir, 43311, workspace=service_secret.WORKSPACE_GENERATION)
    real = Migrator._refuse_while_a_job_runs
    looks: list[int] = []

    def look_then_a_job_starts(self: Migrator, project_id: int, name: str) -> None:
        real(self, project_id, name)
        looks.append(project_id)
        if len(looks) == 1:
            with closing(sqlite3.connect(v1.jobs_db)) as db, db:
                db.execute(
                    "UPDATE jobs SET status = 'running', owner = ? WHERE id = 1",
                    (os.getpid(),),
                )

    monkeypatch.setattr(Migrator, "_refuse_while_a_job_runs", look_then_a_job_starts)
    with pytest.raises(JobStillRunning) as waiting:
        migrate(v1, parent)
    assert waiting.value.fields["job"] == 1
    nothing_was_made(v1, parent)


def test_a_job_keeps_its_progress_and_its_last_message_in_its_run(
    v1: V1Data, parent: Path
) -> None:
    with closing(sqlite3.connect(v1.jobs_db)) as db, db:
        db.execute(
            "UPDATE jobs SET progress = 0.75, message = 'Epoch 3 of 4: loss 0.12' "
            "WHERE status = 'succeeded'"
        )
    folder = migrate(v1, parent).entry.folder
    documents = [
        json.loads((run / "run.json").read_text())
        for run in sorted((folder / ".isd" / "runs").iterdir())
    ]
    assert (documents[0]["progress"], documents[0]["message"]) == (
        0.75,
        "Epoch 3 of 4: loss 0.12",
    )
    assert all("progress" in d and "message" in d for d in documents)


def test_revision_1_is_the_migration_by_studio_and_its_references_parse(
    v1: V1Data, parent: Path
) -> None:
    entry = migrate(v1, parent).entry
    store = ProjectStore.open_reader(entry.folder)
    revisions = store.revisions()
    assert [r.rev for r in revisions] == [1]
    first = revisions[0]
    assert first.actor == {"kind": "studio"} and first.op == "projects.migrate"
    assert first.lineage == entry.lineage and store.version == f"r1.{entry.lineage}"
    protocol = first.as_protocol()
    assert isinstance(protocol, Revision) and protocol.more == 0
    kinds = [parse_ref(r.uri).kind for r in protocol.refs]
    assert kinds.count("dataset") == 2 and kinds.count("experiment") == 1
    assert kinds.count("artifact") == 6 and kinds.count("run") == 3
    assert all(r.uri.startswith(f"isd://{entry.uuid}/") for r in protocol.refs)
    assert all("?v=sha256:" in r.uri for r in protocol.refs if "/dataset/" in r.uri)
    store.close()


def test_the_migration_records_itself_as_the_maker_of_what_it_brought(
    v1: V1Data, parent: Path
) -> None:
    """One row for each dataset, experiment and artifact and aspect of it, none for a
    record or a run: a person's script is then not asked about its own version 1.0 work."""
    entry = migrate(v1, parent).entry
    base = f"isd://{entry.uuid}"
    expected: dict[tuple[str, Aspect], str | None] = {}
    for row in rows(entry.folder, "SELECT * FROM datasets"):
        expected[f"{base}/dataset/{row['id']}", "content"] = row["version"]
        expected[f"{base}/dataset/{row['id']}", "label"] = row["name"]
    for row in rows(entry.folder, "SELECT * FROM experiments"):
        expected[f"{base}/experiment/{row['id']}", "details"] = f"r1.{entry.lineage}"
        expected[f"{base}/experiment/{row['id']}", "label"] = row["name"]
    for row in rows(entry.folder, "SELECT * FROM artifacts"):
        expected[f"{base}/artifact/{row['id']}", "content"] = row["hash"]
        expected[f"{base}/artifact/{row['id']}", "details"] = f"r1.{entry.lineage}"
        expected[f"{base}/artifact/{row['id']}", "label"] = row["name"]
    made = {
        (r["resource"], r["aspect"]): r["version"]
        for r in rows(entry.folder, "SELECT * FROM made")
    }
    assert len(expected) == 2 * 2 + 2 * 1 + 3 * 6
    assert made == {  # keyed within the project; the details are at the row's revision
        (ref.removeprefix(f"{base}/"), aspect): None if aspect == "details" else version
        for (ref, aspect), version in expected.items()
    }
    store = ProjectStore.open_reader(entry.folder)
    answers = store.makers([(r, a, v) for (r, a), v in expected.items()])
    store.close()
    known = [a for a in answers if a is not None]
    assert {(a.rev, a.studio) for a in known} == {(1, "migration")}
    # An artifact with no file to hash has no content to speak of.
    assert len(answers) - len(known) == sum(v is None for v in expected.values()) > 0


def test_the_project_is_the_registry_and_opens_as_an_owned_project(
    v1: V1Data, parent: Path
) -> None:
    from isd_studio.workspace.projects import Projects

    entry = migrate(v1, parent).entry
    registered = Registry(v1.data_dir).entry(v1.ids["alpha"])
    assert registered == entry
    projects = Projects(v1.data_dir)
    try:
        project = projects.get(v1.ids["alpha"])
        assert (
            project.owner and project.events == []
        )  # nothing about its identity to repair
        assert project.info.legacy_id == v1.ids["alpha"]
        assert project.store.rev == 1
    finally:
        projects.close()


# Version 1.0's files -----------------------------------------------------------------


def test_version_1_files_are_unchanged_and_the_workspace_database_only_gains_a_row(
    v1: V1Data, parent: Path
) -> None:
    files, dump = v1_files(v1.data_dir), v1_dump(v1.data_dir)
    digest = workspace_digest(v1.data_dir)
    migrate(v1, parent)
    assert v1_files(v1.data_dir) == files  # the queue and every artifact, byte for byte
    assert v1_dump(v1.data_dir) == dump  # every row version 1.0 wrote
    assert workspace_digest(v1.data_dir) != digest  # the registry row, and only that
    with closing(sqlite3.connect(v1.workspace_db)) as db:
        assert db.execute("SELECT COUNT(*) FROM project_registry").fetchone()[0] == 1


def test_other_projects_are_left_for_when_they_are_used(
    v1: V1Data, parent: Path
) -> None:
    migrator = Migrator(v1.data_dir)
    assert migrator.pending() == [v1.ids["alpha"], v1.ids["beta"], v1.ids["twin"]]
    migrator.migrate(v1.ids["beta"], parent)
    assert migrator.pending() == [v1.ids["alpha"], v1.ids["twin"]]
    assert folders(parent) == ["Beta- the sequel - part 2"]


def test_a_second_call_finds_the_project_registered(v1: V1Data, parent: Path) -> None:
    first = migrate(v1, parent)
    again = migrate(v1, parent)
    assert (
        not again.created
        and again.entry == first.entry
        and folders(parent) == ["Alpha"]
    )
    other_parent = parent.parent / "elsewhere"
    assert not migrate(v1, other_parent).created and not other_parent.exists()


def test_a_project_version_1_does_not_have_is_unknown(v1: V1Data, parent: Path) -> None:
    with pytest.raises(UnknownProject):
        Migrator(v1.data_dir).migrate(99, parent)
    assert folders(parent) == []


# Names --------------------------------------------------------------------------------


def test_the_project_name_becomes_a_folder_name_and_a_collision_adds_the_integer(
    v1: V1Data, parent: Path
) -> None:
    migrator = Migrator(v1.data_dir)
    migrator.migrate(v1.ids["alpha"], parent)
    migrator.migrate(v1.ids["twin"], parent)
    migrator.migrate(v1.ids["beta"], parent)
    assert folders(parent) == [
        "Alpha",
        f"Alpha ({v1.ids['twin']})",
        "Beta- the sequel - part 2",
    ]
    names = {e.project_id: e.name for e in Registry(v1.data_dir).entries()}
    assert (
        names[v1.ids["beta"]] == "Beta: the sequel / part 2"
    )  # the name is not changed


def test_a_folder_of_the_person_with_that_name_is_never_touched(
    v1: V1Data, parent: Path
) -> None:
    (parent / "Alpha").mkdir(parents=True)
    (parent / "Alpha" / "thesis.tex").write_text("mine")
    (parent / "Alpha (1)" / "sub").mkdir(parents=True)
    (parent / "Alpha (1)" / "sub" / "x").write_text("also mine")
    before = tree_hashes(parent)
    entry = migrate(v1, parent).entry
    assert (
        entry.folder.name == f"Alpha ({v1.ids['alpha']}) 2"
        or entry.folder.name == "Alpha (1) 2"
    )
    after = tree_hashes(parent)
    assert {k: v for k, v in after.items() if k in before} == before


def test_a_forgotten_project_is_not_migrated_again(v1: V1Data, parent: Path) -> None:
    migrator = Migrator(v1.data_dir)
    entry = migrator.migrate(v1.ids["alpha"], parent).entry
    Registry(v1.data_dir).forget(entry.project_id)
    assert not migrator.migrate(v1.ids["alpha"], parent).created
    assert folders(parent) == ["Alpha"]


def test_a_data_directory_that_moved_still_finds_its_artifacts(
    v1: V1Data, parent: Path
) -> None:
    folder = v1.data_dir / "artifacts" / str(v1.ids["alpha"])
    old = f"/Network/old-home/studio/artifacts/{v1.ids['alpha']}/probe-xyz.json"
    with closing(sqlite3.connect(v1.workspace_db)) as db, db:
        db.execute(
            "UPDATE artifacts SET path = ? WHERE id = ?",
            (old, v1.ids["artifact_probe"]),
        )
    probe = next(
        a
        for a in rows(migrate(v1, parent).entry.folder, "SELECT * FROM artifacts")
        if a["name"] == "probe"
    )
    assert (probe["storage"], probe["state"], probe["path"]) == (
        "project",
        "present",
        "results/probe-xyz.json",
    )
    assert folder.is_dir()


def test_a_link_in_the_artifact_folder_is_not_followed(
    v1: V1Data, parent: Path
) -> None:
    secret = v1.outside / "private.txt"
    secret.write_text("not part of any project")
    folder = v1.data_dir / "artifacts" / str(v1.ids["alpha"])
    (folder / "link.txt").symlink_to(secret)
    (folder / "linked-folder").symlink_to(v1.outside)
    done = migrate(v1, parent)
    results = done.entry.folder / "results"
    assert (
        not (results / "link.txt").exists() and not (results / "linked-folder").exists()
    )
    assert not list(done.entry.folder.rglob("private.txt"))
    links = [w for w in done.warnings if w.code == "migration_link_not_copied"]
    assert any("link.txt" in w for w in links)
    assert any("linked-folder" in w for w in links)


def test_an_unreadable_file_is_missing_not_a_failure(v1: V1Data, parent: Path) -> None:
    if os.geteuid() == 0:
        pytest.skip("root reads everything")
    v1.paths["probe"].chmod(0)
    try:
        done = migrate(v1, parent)
    finally:
        v1.paths["probe"].chmod(0o600)
    by_name = {a["name"]: a for a in rows(done.entry.folder, "SELECT * FROM artifacts")}
    assert (by_name["probe"]["state"], by_name["probe"]["hash"]) == ("missing", None)
    assert any(
        w.code == "migration_file_unreadable" and "probe-xyz.json" in w
        for w in done.warnings
    )
    assert not (done.entry.folder / "results" / "probe-xyz.json").exists()


def test_data_that_cannot_be_put_into_the_project_stops_the_migration(
    v1: V1Data, parent: Path
) -> None:
    with closing(sqlite3.connect(v1.workspace_db)) as db, db:
        db.execute(
            "UPDATE experiments SET dataset_id = ? WHERE id = ?",
            (v1.ids["beta_set"], v1.ids["experiment"]),
        )
    dump = v1_dump(v1.data_dir)
    with pytest.raises(MigrationError) as refused:
        migrate(v1, parent)
    assert refused.value.code == "migration_dataset_missing"
    assert [p for p in parent.iterdir()] == [] and Registry(v1.data_dir).entry(
        v1.ids["alpha"]
    ) is None
    assert v1_dump(v1.data_dir) == dump


def lose_its_project_file(folder: Path) -> None:
    (folder / ".isd" / "project.json").unlink()


def lose_its_store(folder: Path) -> None:
    (folder / ".isd" / "studio.sqlite3").unlink()


def become_another_project(folder: Path) -> None:
    path = folder / ".isd" / "project.json"
    document = json.loads(path.read_text())
    document["uuid"] = "00000000-0000-4000-8000-000000000000"
    path.write_text(json.dumps(document))


def have_a_project_file_that_cannot_be_read(folder: Path) -> None:
    (folder / ".isd" / "project.json").write_text("{")


def lose_everything_but_the_marker(folder: Path) -> None:
    for path in sorted(folder.rglob("*"), reverse=True):
        if path.is_file() and path.name != "migrating.json":
            path.unlink()


@pytest.mark.parametrize(
    "spoil, built_again_in",
    [
        (lose_its_project_file, "Alpha (1)"),
        (lose_its_store, "Alpha (1)"),
        (have_a_project_file_that_cannot_be_read, "Alpha (1)"),
        (lose_everything_but_the_marker, "Alpha (1)"),
        (become_another_project, "Alpha"),  # whole, so the next use finishes it
    ],
)
def test_a_folder_that_does_not_read_back_is_not_registered(
    v1: V1Data, parent: Path, spoil: Any, built_again_in: str
) -> None:
    """Before: nothing between the rename and the registry row looked at what had been
    renamed, so a folder whose files something else had removed was registered empty, and
    the project was never migrated again."""

    def hook(step: str) -> None:
        if step == "renamed":
            spoil(parent / "Alpha")

    with pytest.raises(MigrationError) as refused:
        migrate(v1, parent, hook=hook)
    assert refused.value.code == "migration_not_read_back"
    assert Registry(v1.data_dir).entry(v1.ids["alpha"]) is None
    assert (parent / "Alpha" / ".isd").is_dir()  # left as it is, not removed
    done = migrate(v1, parent)  # the next use
    assert done.created and done.entry.folder.name == built_again_in
    assert len(rows(done.entry.folder, "SELECT * FROM artifacts")) == 6


def copy_of_the_data_folder(v1: V1Data, to: Path) -> Path:
    """What a person makes who tries version 2.0 on a copy first: it carries the
    installation ID."""
    installation_id(v1.data_dir)
    shutil.copytree(v1.data_dir, to, symlinks=True)
    return to


def in_the_copy(copy: Path, v1: V1Data, parent: Path) -> Migrated:
    return Migrator(copy, services=list).migrate(v1.ids["alpha"], parent)


def apart(first: Migrated, second: Migrated) -> None:
    assert first.entry.folder != second.entry.folder
    assert first.entry.uuid != second.entry.uuid
    for done in (first, second):
        assert len(rows(done.entry.folder, "SELECT * FROM artifacts")) == 6
        assert len(list((done.entry.folder / ".isd" / "runs").iterdir())) == 3
        assert all(
            (done.entry.folder / row["path"]).is_file()
            for row in rows(
                done.entry.folder,
                "SELECT path FROM artifacts WHERE storage = 'project' "
                "AND state = 'present'",
            )
        )


def test_a_copy_of_a_data_folder_migrates_into_folders_of_its_own(
    v1: V1Data, parent: Path, tmp_path: Path
) -> None:
    """Before: the copy took the original's finished folder for its own, which lacked only
    a row in the copy's registry, and both named one project."""
    copy = copy_of_the_data_folder(v1, tmp_path / "data-copy")
    original = migrate(v1, parent)
    apart(original, in_the_copy(copy, v1, parent))


@pytest.mark.parametrize("step", ["folder_made", "runs_written", "synced"])
def test_a_copy_does_not_remove_what_the_original_is_building(
    v1: V1Data, parent: Path, tmp_path: Path, step: str
) -> None:
    """Before: the copy removed the original's temporary folder as its own leftover, while
    it was being built; removing it part by part, it could leave the original to register a
    folder with files missing, or with nothing in it."""
    copy = copy_of_the_data_folder(v1, tmp_path / "data-copy")
    other: list[Migrated] = []

    def hook(name: str) -> None:
        if name == step:
            other.append(in_the_copy(copy, v1, parent))

    original = migrate(v1, parent, hook=hook)
    apart(original, other[0])


def test_a_copy_does_not_register_what_the_original_has_not_yet(
    v1: V1Data, parent: Path, tmp_path: Path
) -> None:
    copy = copy_of_the_data_folder(v1, tmp_path / "data-copy")
    crash(v1, parent, "renamed")  # finished, with no row in the original's registry
    other = in_the_copy(copy, v1, parent)
    original = migrate(v1, parent)
    assert original.entry.folder == (parent / "Alpha").resolve()
    apart(original, other)


@pytest.mark.parametrize("step", ["renamed", "synced"])
def test_a_copy_made_after_a_migration_keeps_apart_for_the_projects_left(
    v1: V1Data, parent: Path, tmp_path: Path, step: str
) -> None:
    """It carries the value's file. Before: the original's folder for a project that
    neither had migrated passed for the copy's own."""
    migrate(v1, parent)  # alpha: the value is made
    copy = copy_of_the_data_folder(v1, tmp_path / "data-copy")
    assert folder_value(copy) != folder_value(v1.data_dir)
    beta = v1.ids["beta"]
    other: list[Migrated] = []

    def in_copy() -> Migrated:
        return Migrator(copy, services=list).migrate(beta, parent)

    if step == "renamed":  # finished, with no row in the original's registry
        crash(v1, parent, step, "beta")
        other.append(in_copy())
        original = migrate(v1, parent, "beta")
    else:

        def hook(name: str) -> None:
            if name == step:
                other.append(in_copy())

        original = migrate(v1, parent, "beta", hook=hook)
    assert original.entry.folder != other[0].entry.folder
    assert original.entry.uuid != other[0].entry.uuid


def test_a_data_folder_that_is_renamed_keeps_its_value(
    private_data_directory: Path, tmp_path: Path
) -> None:
    first = folder_value(private_data_directory)
    moved = private_data_directory.rename(tmp_path / "moved")
    assert folder_value(moved) == first


def test_the_value_of_a_data_folder_is_made_once_and_a_damaged_one_again(
    private_data_directory: Path,
) -> None:
    path = private_data_directory / "migration" / "folder.json"
    first = folder_value(private_data_directory)
    assert len(first) == 32 and folder_value(private_data_directory) == first
    assert json.loads(path.read_text())["value"] == first
    here = private_data_directory.stat().st_ino
    for damaged in (
        "",
        "{",
        "[]",
        "{}",
        '{"value": "a"}',
        f'{{"value": 7, "folder": {here}}}',
        f'{{"value": "", "folder": {here}}}',
    ):
        path.write_text(damaged)
        again = folder_value(private_data_directory)
        assert len(again) == 32 and again != first
        assert folder_value(private_data_directory) == again


# A version 1.0 service -----------------------------------------------------------------


def record(data: Path, port: int, **fields: object) -> Path:
    run = data / "run"
    run.mkdir(mode=0o700, exist_ok=True)
    path = run / f"service-{port}.json"
    path.write_text(
        json.dumps({"port": port, "pid": os.getpid(), "secret": "0" * 64, **fields})
    )
    path.chmod(0o600)
    return path


def test_a_running_version_1_service_stops_the_migration(
    v1: V1Data, parent: Path
) -> None:
    record(v1.data_dir, 43201)  # no generation field: version 1.0 wrote this
    with pytest.raises(ServiceRunning) as raised:
        migrate(v1, parent)
    assert raised.value.code == "migration_v1_running"
    assert str(v1.data_dir / "run" / "service-43201.json") in str(raised.value)
    assert (
        folders(parent) == [] and Registry(v1.data_dir).entry(v1.ids["alpha"]) is None
    )


def test_a_record_that_cannot_be_understood_stops_it_too(
    v1: V1Data, parent: Path
) -> None:
    record(v1.data_dir, 43202).write_bytes(b"not json")
    with pytest.raises(ServiceRunning) as raised:
        migrate(v1, parent)
    assert raised.value.code == "migration_record_unreadable"
    record_named = str(v1.data_dir / "run" / "service-43202.json")
    assert record_named in str(raised.value)  # which file


def test_a_service_of_this_version_does_not(v1: V1Data, parent: Path) -> None:
    record(v1.data_dir, 43203, workspace=service_secret.WORKSPACE_GENERATION)
    assert migrate(v1, parent).created


def test_a_stale_record_does_not(v1: V1Data, parent: Path) -> None:
    record(v1.data_dir, free_port(), pid=2**22 - 3)
    assert migrate(v1, parent, answers=service_secret.studio_answers).created


def test_a_version_1_service_that_starts_while_the_project_is_built_stops_it(
    v1: V1Data, parent: Path
) -> None:
    def hook(step: str) -> None:
        if step == "synced":
            record(v1.data_dir, 43205)

    with pytest.raises(ServiceRunning):
        migrate(v1, parent, hook=hook)
    assert (
        folders(parent) == [] and Registry(v1.data_dir).entry(v1.ids["alpha"]) is None
    )
    (v1.data_dir / "run" / "service-43205.json").unlink()
    assert migrate(v1, parent).created  # after it stops, the project is migrated


def test_the_services_of_another_data_directory_are_not_asked(
    v1: V1Data, parent: Path, tmp_path: Path
) -> None:
    other = tmp_path / "other"
    other.mkdir()
    Registry(other).entries()  # makes its database
    with closing(sqlite3.connect(other / "workspace.sqlite3")) as db, db:
        db.execute("INSERT INTO projects(id, name) VALUES (1, 'Elsewhere')")
    with pytest.raises(MigrationError) as refused:
        Migrator(other).migrate(1, parent)
    assert refused.value.code == "migration_services_unknown"
    assert folders(parent) == []


# Failure at every step ------------------------------------------------------------------

CHILD = """
import os, sys
from pathlib import Path
from isd_studio.workspace.migrate import Migrator

step = sys.argv[3]
def hook(name):
    if name == step:
        os._exit(9)

Migrator(Path(sys.argv[1]), hook=hook).migrate(int(sys.argv[2]), Path(sys.argv[4]))
"""


def crash(v1: V1Data, parent: Path, step: str, name: str = "alpha") -> None:
    child = subprocess.run(
        [
            sys.executable,
            "-c",
            CHILD,
            str(v1.data_dir),
            str(v1.ids[name]),
            step,
            str(parent),
        ],
        capture_output=True,
        timeout=120,
        check=False,
    )
    assert child.returncode == 9, child.stderr.decode()


def check_finished(
    v1: V1Data, parent: Path, done: Migrated, *, marker_left: bool = False
) -> None:
    """One folder, one registry row, and the content complete."""
    assert folders(parent) == ["Alpha"]
    entries = Registry(v1.data_dir).entries()
    assert [e.project_id for e in entries] == [v1.ids["alpha"]]
    folder = done.entry.folder
    assert not list(parent.glob(".isd-migrating-*"))
    assert (folder / ".isd" / "migrating.json").exists() == marker_left
    assert len(rows(folder, "SELECT * FROM datasets")) == 2
    assert len(rows(folder, "SELECT * FROM artifacts")) == 6
    assert len(list((folder / ".isd" / "runs").iterdir())) == 3
    assert [r["rev"] for r in rows(folder, "SELECT rev FROM revisions")] == [1]
    assert entries[0].last_rev == 1 and entries[0].lineage == done.entry.lineage


@pytest.mark.parametrize("step", STEPS)
def test_killed_at_any_step_nothing_is_lost_and_the_next_call_finishes(
    v1: V1Data, parent: Path, step: str
) -> None:
    files, dump, digest = (
        v1_files(v1.data_dir),
        v1_dump(v1.data_dir),
        workspace_digest(v1.data_dir),
    )
    outside = tree_hashes(v1.outside)
    crash(v1, parent, step)
    assert v1_files(v1.data_dir) == files  # the queue and artifact files: byte for byte
    assert v1_dump(v1.data_dir) == dump
    registered = STEPS.index(step) >= STEPS.index("registered")
    if not registered:  # only the registry row changes the file, and not yet written
        assert workspace_digest(v1.data_dir) == digest
    done = migrate(v1, parent)
    assert done.created != registered
    # Killed between the row and the removal, the marker stays: nothing reads it then.
    check_finished(v1, parent, done, marker_left=step == "registered")
    assert v1_files(v1.data_dir) == files and v1_dump(v1.data_dir) == dump
    assert tree_hashes(v1.outside) == outside


@pytest.mark.parametrize("step", STEPS)
def test_an_error_at_any_step_leaves_no_half_built_folder_before_the_rename(
    v1: V1Data, parent: Path, step: str
) -> None:
    files, dump = v1_files(v1.data_dir), v1_dump(v1.data_dir)

    def hook(name: str) -> None:
        if name == step:
            raise RuntimeError(f"stopped at {name}")

    with pytest.raises(RuntimeError, match=f"stopped at {step}"):
        migrate(v1, parent, hook=hook)
    if STEPS.index(step) < STEPS.index("renamed"):
        assert (
            folders(parent) == []
            and Registry(v1.data_dir).entry(v1.ids["alpha"]) is None
        )
    assert v1_files(v1.data_dir) == files and v1_dump(v1.data_dir) == dump
    done = migrate(v1, parent)
    check_finished(v1, parent, done, marker_left=step == "registered")


def test_a_folder_a_crash_left_between_the_rename_and_the_row_is_registered_not_rebuilt(
    v1: V1Data, parent: Path
) -> None:
    crash(v1, parent, "renamed")
    folder = parent / "Alpha"
    stamp = (folder / ".isd" / "studio.sqlite3").stat().st_mtime_ns
    done = migrate(v1, parent)
    assert done.created and done.entry.folder == folder.resolve()
    assert (
        folder / ".isd" / "studio.sqlite3"
    ).stat().st_mtime_ns == stamp  # not built again
    check_finished(v1, parent, done)


def test_a_temporary_folder_of_another_project_or_made_by_someone_else_is_left_alone(
    v1: V1Data, parent: Path
) -> None:
    mine = installation_id(v1.data_dir)
    other = parent / temporary_name(mine, v1.ids["beta"], "0123456789ab")
    other.mkdir()
    (other / "file").write_text("x")
    lookalike = parent / temporary_name(mine, v1.ids["alpha"], "0123456789ab")
    (lookalike / "papers").mkdir(parents=True)
    (lookalike / "papers" / "mine.txt").write_text("mine")
    done = migrate(v1, parent)
    assert (other / "file").read_text() == "x"  # another project's, whoever made it
    assert (
        lookalike / "papers" / "mine.txt"
    ).read_text() == "mine"  # no marker, not empty
    assert any(".isd-migrating-" in w for w in done.warnings)


# Several callers --------------------------------------------------------------------------


def test_two_threads_migrating_one_project_make_one_folder(
    v1: V1Data, parent: Path
) -> None:
    results: list[Migrated] = []
    errors: list[BaseException] = []
    barrier = threading.Barrier(4)

    def run() -> None:
        try:
            barrier.wait()
            results.append(Migrator(v1.data_dir).migrate(v1.ids["alpha"], parent))
        except BaseException as exc:  # noqa: BLE001 - reported below
            errors.append(exc)

    threads = [threading.Thread(target=run) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(120)
    assert errors == [] and len(results) == 4
    assert sum(r.created for r in results) == 1
    assert len({r.entry.uuid for r in results}) == 1 and folders(parent) == ["Alpha"]


def test_two_processes_migrating_one_project_make_one_folder(
    v1: V1Data, parent: Path
) -> None:
    script = (
        "from pathlib import Path; import sys\n"
        "from isd_studio.workspace.migrate import Migrator\n"
        "done = Migrator(Path(sys.argv[1])).migrate(int(sys.argv[2]), Path(sys.argv[3]))\n"
        "print(done.created, done.entry.uuid)\n"
    )
    children = [
        subprocess.Popen(
            [
                sys.executable,
                "-c",
                script,
                str(v1.data_dir),
                str(v1.ids["alpha"]),
                str(parent),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        for _ in range(3)
    ]
    outputs = []
    for child in children:
        out, err = child.communicate(timeout=180)
        assert child.returncode == 0, err
        outputs.append(out.split())
    assert sorted(o[0] for o in outputs) == ["False", "False", "True"]
    assert len({o[1] for o in outputs}) == 1 and folders(parent) == ["Alpha"]


def test_the_lock_is_in_the_data_directory_beside_nothing_of_version_1(
    v1: V1Data, parent: Path
) -> None:
    migrate(v1, parent)
    assert (v1.data_dir / "migration" / f"{v1.ids['alpha']}.lock").is_file()
    assert not (
        v1.data_dir / "run"
    ).exists()  # the service records' folder is not touched


def projects(parent: Path) -> Iterator[Path]:
    yield from parent.iterdir()


# The first use of a project ------------------------------------------------------------


def test_the_first_use_migrates_into_the_folder_the_person_chose_and_later_ones_open_it(
    v1: V1Data, parent: Path
) -> None:
    from isd_studio.workspace.projects import Projects

    Registry(v1.data_dir).set_migration_parent(parent)
    projects = Projects(v1.data_dir)
    try:
        assert [
            e.project_id for e in projects.entries()
        ] == []  # listing migrates nothing
        assert folders(parent) == []
        project = projects.use(v1.ids["alpha"])
        assert project.owner and project.events == ["migrated"]
        assert project.folder == (parent / "Alpha").resolve() and folders(parent) == [
            "Alpha"
        ]
        codes = [w.code for w in project.warnings]  # the two artifacts
        assert codes == ["migration_artifact_missing"] * 2
        assert {w.folder for w in project.warnings} == {project.folder}
        assert all("'Alpha'" in w for w in project.warnings)
        again = projects.use(v1.ids["alpha"])
        assert again is project and again.events == ["migrated"]
        assert [e.project_id for e in projects.entries()] == [v1.ids["alpha"]]
    finally:
        projects.close()
    reopened = Projects(v1.data_dir)
    try:
        project = reopened.use(v1.ids["alpha"])
        assert project.events == [] and project.warnings == []  # nothing is repeated
    finally:
        reopened.close()


def test_without_a_chosen_folder_the_projects_folder_variable_is_used_then_the_home_folder(
    v1: V1Data, parent: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The default folder is Studio's to make, at the first project that goes into it."""
    from isd_studio.workspace.projects import Projects

    monkeypatch.setenv("ISD_STUDIO_PROJECTS_DIR", str(parent))
    projects = Projects(v1.data_dir)
    try:
        assert projects.migration_parent() == parent
        assert projects.use(v1.ids["beta"]).folder.parent == parent.resolve()
        # The person's own choice, in the registry, comes before the variable.
        chosen = parent.parent / "chosen"
        Registry(v1.data_dir).set_migration_parent(chosen)
        assert projects.migration_parent() == chosen.resolve()
    finally:
        projects.close()
    monkeypatch.delenv("ISD_STUDIO_PROJECTS_DIR")
    Registry(v1.data_dir).set_migration_parent(None)
    default = tmp_path / "home" / "ISD Studio Projects"  # not there yet
    monkeypatch.setattr("isd_studio.paths.default_projects_directory", lambda: default)
    projects = Projects(v1.data_dir)
    try:
        assert projects.migration_parent() == default
        assert projects.use(v1.ids["alpha"]).folder.parent == default.resolve()
    finally:
        projects.close()


def test_a_folder_that_the_variable_names_and_is_not_there_is_not_made(
    v1: V1Data, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_studio.workspace.projects import Projects, ProjectsFolderMissing

    named = tmp_path / "drive" / "Projects"
    monkeypatch.setenv("ISD_STUDIO_PROJECTS_DIR", str(named))
    projects = Projects(v1.data_dir)
    try:
        with pytest.raises(ProjectsFolderMissing) as refused:
            projects.use(v1.ids["alpha"])
        assert refused.value.folder == named.resolve()
    finally:
        projects.close()
    assert not named.parent.exists()


def test_a_chosen_folder_that_is_not_there_is_not_made(
    v1: V1Data, tmp_path: Path
) -> None:
    """Its drive may not be connected: a folder made in its place would be a second, empty
    one, on another disk, with the person's project in it."""
    from isd_studio.workspace.projects import Projects, ProjectsFolderMissing

    chosen = tmp_path / "drive" / "Projects"
    Registry(v1.data_dir).set_migration_parent(chosen)
    projects = Projects(v1.data_dir)
    try:
        with pytest.raises(ProjectsFolderMissing) as refused:
            projects.use(v1.ids["alpha"])
        error = refused.value
        assert (error.code, error.name, error.folder) == (
            "projects_folder_missing",
            "Alpha",
            chosen.resolve(),
        )
        assert str(chosen.resolve()) in str(error)
        assert not chosen.parent.exists()
        nothing_was_made(v1, chosen)
        chosen.mkdir(parents=True)  # the drive is connected again
        assert projects.use(v1.ids["alpha"]).folder.parent == chosen.resolve()
    finally:
        projects.close()


def test_a_link_to_a_folder_that_is_not_there_is_not_made_either(
    v1: V1Data, tmp_path: Path
) -> None:
    from isd_studio.workspace.projects import ProjectsFolderMissing

    link = tmp_path / "Projects-on-the-drive"
    link.symlink_to(tmp_path / "drive" / "Projects", target_is_directory=True)
    with pytest.raises(ProjectsFolderMissing):
        migrate(v1, link)
    assert not (tmp_path / "drive").exists()


def test_a_folder_that_was_named_is_made_only_when_it_is_the_default(
    v1: V1Data, tmp_path: Path
) -> None:
    from isd_studio.workspace.projects import ProjectsFolderMissing

    folder = tmp_path / "not yet" / "ISD Studio Projects"
    with pytest.raises(ProjectsFolderMissing):
        migrate(v1, folder)
    assert not folder.parent.exists()
    migrator = Migrator(v1.data_dir)
    done = migrator.migrate(v1.ids["alpha"], folder, make_parent=True)
    assert done.entry.folder.parent == folder.resolve()


@pytest.mark.parametrize("below", [(), ("deeper",)])
def test_a_file_where_the_folder_for_projects_is_needed_is_named(
    v1: V1Data, tmp_path: Path, below: tuple[str, ...]
) -> None:
    blocker = tmp_path / "blocker"
    blocker.write_text("not a folder")
    with pytest.raises(MigrationError) as refused:
        migrate(v1, blocker.joinpath(*below))
    assert refused.value.code == "migration_folder_is_a_file"
    assert str(blocker) in str(refused.value)
    assert Registry(v1.data_dir).entry(v1.ids["alpha"]) is None


def test_a_test_that_names_no_folder_cannot_reach_the_real_one(
    v1: V1Data, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_studio.workspace.projects import Projects

    monkeypatch.delenv("ISD_STUDIO_PROJECTS_DIR")
    projects = Projects(v1.data_dir)
    try:
        with pytest.raises(AssertionError, match="projects folder"):
            projects.use(v1.ids["alpha"])
        assert Registry(v1.data_dir).entry(v1.ids["alpha"]) is None
    finally:
        projects.close()


def test_get_does_not_migrate_and_an_unknown_integer_is_unknown(
    v1: V1Data, parent: Path
) -> None:
    from isd_studio.workspace.projects import Projects

    Registry(v1.data_dir).set_migration_parent(parent)
    projects = Projects(v1.data_dir)
    try:
        with pytest.raises(UnknownProject):
            projects.get(v1.ids["alpha"])  # part A's meaning: registered projects only
        with pytest.raises(UnknownProject):
            projects.use(99)
        assert folders(parent) == []
        entry = projects.use(v1.ids["alpha"]).entry
        projects.forget(entry.project_id)
        with pytest.raises(UnknownProject):
            projects.use(
                v1.ids["alpha"]
            )  # forgotten stays forgotten, not migrated again
        assert folders(parent) == ["Alpha"]
    finally:
        projects.close()


def test_a_version_1_service_stops_the_first_use_with_nothing_changed(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_studio.workspace.projects import Projects

    monkeypatch.setattr(service_secret, "studio_answers", lambda port, secret: True)
    Registry(v1.data_dir).set_migration_parent(parent)
    record(v1.data_dir, 43301)
    projects = Projects(v1.data_dir)
    try:
        with pytest.raises(ServiceRunning):
            projects.use(v1.ids["alpha"])
    finally:
        projects.close()
    assert folders(parent) == []


@pytest.mark.skipif(os.name == "nt", reason="the POSIX lock")
@pytest.mark.parametrize("code", [errno.ENOTSUP, errno.ENOLCK])
def test_a_data_directory_without_locks_is_a_migration_error_and_changes_nothing(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch, code: int
) -> None:
    import fcntl

    def refuse(descriptor: int, operation: int) -> None:
        raise OSError(code, os.strerror(code))

    monkeypatch.setattr(fcntl, "flock", refuse)
    with pytest.raises(MigrationError) as refused:
        migrate(v1, parent)
    assert refused.value.code == "migration_no_locks"
    assert os.strerror(code) in (refused.value.detail or "")
    assert folders(parent) == []
    assert Registry(v1.data_dir).entry(v1.ids["alpha"]) is None


# Reading a project does not hold version 1.0's file or the memory ------------------------


def test_the_registry_can_be_written_while_a_project_is_being_built(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The file is the registry's too. A reader that kept its transaction open for the whole
    build made a registry write wait its 10 s and fail with ``database is locked``: that was
    13.5 s for a project of 3 x 1,000,000 records."""
    outcome: dict[str, object] = {}
    real = migrate_module._fingerprint

    def write_meanwhile(rows: Any) -> str:
        if not outcome:
            started = time.monotonic()
            try:
                Registry(v1.data_dir).set_migration_parent(parent / "elsewhere")
                outcome["error"] = None
            except (RegistryError, sqlite3.Error) as exc:
                outcome["error"] = exc
            outcome["seconds"] = time.monotonic() - started
        return real(rows)

    monkeypatch.setattr(migrate_module, "_fingerprint", write_meanwhile)
    assert migrate(v1, parent).created
    assert outcome["error"] is None
    assert isinstance(outcome["seconds"], float) and outcome["seconds"] < 2


def test_the_fingerprint_taken_one_record_at_a_time_is_the_one_bench_takes() -> None:
    rows = [
        {"id": name, "sequence": seq, "target": target, "group": group, "split": split}
        for name, seq, target, group, split in [
            ("b", "ACGU", "1.5", "g1", "train"),
            ("a", "GGCC", None, "g1", "test"),
            ("\u00e9", "UUAA", "2", None, None),
            ("B", "ACGUACGU", "0.25", "", "validation"),
            ("\U0001f9ec", "AC", "-1e-3", "g\u00e9", "train"),
            ("10", "A", "0", "g", "train"),
            ("9", "A", "0", "g", "train"),
            ('quote"d, id', "A", "0", "g", "train"),
        ]
    ]
    in_id_order = sorted(rows, key=lambda row: str(row["id"]))
    assert migrate_module._fingerprint(in_id_order) == dataset_fingerprint(rows)  # type: ignore[arg-type]
    assert migrate_module._fingerprint(iter(in_id_order)) == dataset_fingerprint(
        list(reversed(rows))  # type: ignore[arg-type]
    )
    assert migrate_module._fingerprint([]) == dataset_fingerprint([])


def test_a_big_project_is_migrated_one_record_at_a_time(
    v1: V1Data, parent: Path
) -> None:
    """Version 1.0 data of 20,000 records: holding them in lists takes ~20 MB at the least
    (a million took 1.4 GB); streamed, the peak is a few."""
    from isd_studio.workspace import v1 as workspace

    lines = "\n".join(
        f"r{n},{'ACGU' * 15},{n % 7},g{n % 11},train" for n in range(20_000)
    )
    big = workspace.create_project("Big")["id"]
    assert isinstance(big, int)
    workspace.import_dataset(
        big,
        filename="big.csv",
        text="id,sequence,target,group,split\n" + lines + "\n",
        target_column="target",
        group_column="group",
        split_column="split",
    )
    tracemalloc.start()
    try:
        done = Migrator(v1.data_dir, answers=lambda port, secret: True).migrate(
            big, parent
        )
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert done.created
    assert len(rows(done.entry.folder, "SELECT 1 FROM records")) == 20_000
    assert peak < 6_000_000, f"{peak / 1e6:.1f} MB at the peak"


def test_a_private_copy_a_killed_run_left_is_removed_by_the_next_and_only_this_projects(
    v1: V1Data, parent: Path
) -> None:
    scratch = v1.data_dir / "migration"
    mine = scratch / f"read-{v1.ids['alpha']}-leftover"
    other = scratch / f"read-{v1.ids['beta']}-leftover"
    for folder in (mine, other):
        folder.mkdir(parents=True)
        (folder / "project.sqlite3").write_bytes(b"x" * 100)
    assert migrate(v1, parent).created
    assert not mine.exists() and other.exists()
    assert sorted(p.name for p in scratch.iterdir() if p.name.startswith("read-")) == [
        other.name
    ]  # and none of this run's own


def test_a_run_that_fails_leaves_no_private_copy_behind(
    v1: V1Data, parent: Path
) -> None:
    def hook(name: str) -> None:
        if name == "runs_written":
            raise RuntimeError("stopped")

    with pytest.raises(RuntimeError, match="stopped"):
        migrate(v1, parent, hook=hook)
    assert [p.name for p in (v1.data_dir / "migration").glob("read-*")] == []


# A disk that cannot take the copy stops the migration; a file that cannot be read does not --


def more_artifacts(v1: V1Data, count: int = 5) -> list[Path]:
    folder = v1.data_dir / "artifacts" / str(v1.ids["alpha"])
    folder.mkdir(parents=True, exist_ok=True)
    made = []
    for number in range(count):
        path = folder / f"extra-{number}.bin"
        path.write_bytes(bytes([number]) * 4096)
        made.append(path)
    return made


def nothing_was_made(v1: V1Data, parent: Path) -> None:
    assert folders(parent) == []  # no final folder, no temporary one
    assert Registry(v1.data_dir).entry(v1.ids["alpha"]) is None
    assert [p.name for p in (v1.data_dir / "migration").glob("read-*")] == []


@pytest.mark.parametrize(
    "database, step",
    [
        ("workspace.sqlite3", "cleaned"),
        ("workspace.sqlite3", "identified"),
        ("jobs.sqlite3", "cleaned"),
    ],
    ids=["the_first_look", "the_copy", "the_jobs"],
)
def test_a_database_of_version_1_that_is_in_use_is_not_said_to_need_a_backup(
    v1: V1Data,
    parent: Path,
    monkeypatch: pytest.MonkeyPatch,
    database: str,
    step: str,
) -> None:
    """A program that writes version 1.0's data keeps a read out. That was told as data
    that cannot be read, with "restore it from a backup"."""
    monkeypatch.setattr(legacy_module, "_BUSY_SECONDS", 0.1)
    with closing(
        sqlite3.connect(v1.data_dir / database, isolation_level=None)
    ) as other:

        def hook(name: str) -> None:
            if name == step:
                other.execute("BEGIN EXCLUSIVE")

        with pytest.raises(MigrationError) as refused:
            migrate(v1, parent, hook=hook)
    assert refused.value.code == "migration_v1_busy"
    assert "Nothing was changed" in str(refused.value)
    assert "backup" not in str(refused.value)
    nothing_was_made(v1, parent)
    assert migrate(v1, parent).created  # and it is moved once the database is free


@pytest.mark.parametrize(
    "code, said",
    [
        (errno.ENOSPC, "migration_no_space"),
        (errno.EDQUOT, "migration_no_space"),
        (errno.EROFS, "migration_unwritable"),
        (errno.EACCES, "migration_unwritable"),
        (errno.EIO, "migration_failed"),
    ],
)
def test_a_target_that_cannot_be_written_stops_the_migration_and_leaves_nothing(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch, code: int, said: str
) -> None:
    """Before: the error was a warning and the file an artifact marked ``missing``, for the
    third file and for every file after it, and a project with no probes was registered."""
    more_artifacts(v1)
    files, dump = v1_files(v1.data_dir), v1_dump(v1.data_dir)
    real = migrate_module._copy_hashed
    calls: list[Path] = []

    def third_fails(source: Path, target: Path) -> str:
        calls.append(source)
        if len(calls) == 3:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"half")  # the file that did not fit
            raise OSError(code, os.strerror(code), str(target))
        return real(source, target)

    with monkeypatch.context() as patch:
        patch.setattr(migrate_module, "_copy_hashed", third_fails)
        with pytest.raises(MigrationError) as raised:
            migrate(v1, parent)
    assert (raised.value.code, raised.value.name) == (said, "Alpha")
    assert os.strerror(code) in (raised.value.detail or "")
    assert os.strerror(code) not in str(raised.value)  # not for the person
    assert isinstance(raised.value.__cause__, OSError)
    assert len(calls) == 3  # it stopped: the files after the third were not tried
    nothing_was_made(v1, parent)
    assert v1_files(v1.data_dir) == files and v1_dump(v1.data_dir) == dump
    assert migrate(v1, parent).created  # with room, the same call migrates


def test_a_disk_that_cannot_take_the_private_copy_is_the_same_error(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = sqlite3.connect

    class Full(sqlite3.Connection):
        def execute(self, sql: str, *args: Any) -> sqlite3.Cursor:
            if sql.startswith("INSERT INTO main.records"):
                full = sqlite3.OperationalError("database or disk is full")
                full.sqlite_errorcode = 13  # SQLITE_FULL
                raise full
            return super().execute(sql, *args)

    def connect(target: Any, *args: Any, **kwargs: Any) -> Any:
        if str(target).endswith("project.sqlite3") and "factory" not in kwargs:
            kwargs["factory"] = Full
        return real(target, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", connect)
        with pytest.raises(MigrationError) as raised:
            migrate(v1, parent)
    assert isinstance(raised.value.__cause__, OSError)
    nothing_was_made(v1, parent)
    # The private copy is on the data folder's disk. Before: the advice was to free space
    # for, or to move, the projects, and neither helps.
    assert raised.value.code == "migration_data_full"
    assert f"holds {v1.data_dir}," in str(raised.value)


def a_full_database() -> sqlite3.OperationalError:
    """SQLite's own error for a database that cannot grow."""
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("CREATE TABLE t(x)")
        db.execute("PRAGMA max_page_count = 1")
        try:
            db.execute("INSERT INTO t VALUES (zeroblob(1000000))")
        except sqlite3.OperationalError as exc:
            return exc
    raise AssertionError("the database grew")


def test_the_new_store_filling_its_disk_names_the_projects_disk(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Before: the message was SQLite's "database or disk is full", and said nothing."""

    def fill(db: sqlite3.Connection, *args: Any) -> None:
        raise a_full_database()

    with monkeypatch.context() as patch:
        patch.setattr(migrate_module, "_write_dataset", fill)
        with pytest.raises(MigrationError) as raised:
            migrate(v1, parent)
    assert raised.value.code == "migration_no_space"
    message = str(raised.value)
    assert str(parent.resolve()) in message and str(v1.data_dir) not in message
    assert isinstance(raised.value.__cause__, OSError)
    nothing_was_made(v1, parent)


def test_a_registry_that_cannot_grow_names_the_data_folders_disk(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def full(*args: Any, **kwargs: Any) -> None:
        raise a_full_database()

    with monkeypatch.context() as patch:
        patch.setattr(Registry, "adopt", full)
        with pytest.raises(MigrationError) as raised:
            migrate(v1, parent)
    assert raised.value.code == "migration_unregistered_full"
    assert f"holds {v1.data_dir}," in str(raised.value)
    assert str(parent.resolve() / "Alpha") in str(raised.value)  # what is there now
    assert migrate(v1, parent).created  # the finished folder is registered


@pytest.mark.parametrize(
    "number, code",
    [
        (errno.ENOSPC, "migration_unregistered_full"),
        (errno.EDQUOT, "migration_unregistered_full"),
        (errno.EIO, "migration_unregistered"),
    ],
)
def test_a_folder_the_list_did_not_take_is_named_whatever_stopped_it(
    v1: V1Data,
    parent: Path,
    monkeypatch: pytest.MonkeyPatch,
    number: int,
    code: str,
) -> None:
    def fail(*args: Any, **kwargs: Any) -> None:
        raise OSError(number, os.strerror(number))

    with monkeypatch.context() as patch:
        patch.setattr(Registry, "adopt", fail)
        with pytest.raises(MigrationError) as raised:
            migrate(v1, parent)
    assert raised.value.code == code
    assert str(parent.resolve() / "Alpha") in str(raised.value)
    assert "Nothing was changed" not in str(raised.value)


def test_a_folder_with_too_little_room_is_refused_before_anything_is_written(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    more_artifacts(v1)
    asked: list[Path] = []

    def disk_usage(path: Path) -> Any:
        asked.append(Path(path))
        return type("Usage", (), {"free": 10_000})()

    with monkeypatch.context() as patch:
        patch.setattr(shutil, "disk_usage", disk_usage)
        with pytest.raises(MigrationError) as refused:
            migrate(v1, parent)
    assert refused.value.code == "migration_needs_room"
    assert refused.value.folder == parent.resolve()
    assert asked and asked[0].parent == parent.resolve()
    nothing_was_made(v1, parent)
    assert migrate(v1, parent).created


def test_the_room_check_counts_the_artifacts(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Room for the records three times over, and not for the artifacts too."""
    big = v1.data_dir / "artifacts" / str(v1.ids["alpha"]) / "big.bin"
    big.write_bytes(bytes(8_000_000))

    def disk_usage(path: Path) -> Any:
        return type("Usage", (), {"free": 4_000_000})()

    with monkeypatch.context() as patch:
        patch.setattr(shutil, "disk_usage", disk_usage)
        with pytest.raises(MigrationError) as refused:
            migrate(v1, parent)
    assert refused.value.code == "migration_needs_room"
    nothing_was_made(v1, parent)
    big.unlink()
    with monkeypatch.context() as patch:
        patch.setattr(shutil, "disk_usage", disk_usage)
        assert migrate(v1, parent).created  # without it, that room is enough


def test_a_file_that_cannot_be_read_is_still_only_a_warning(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The mirror image: the *source* fails, in the middle of the file, and the others
    are copied."""
    extra = more_artifacts(v1)
    real_open = Path.open

    class Exploding:
        def __init__(self, inner: Any) -> None:
            self.inner = inner

        def read(self, size: int = -1) -> bytes:
            raise OSError(errno.EIO, os.strerror(errno.EIO))

        def __enter__(self) -> Self:
            return self

        def __exit__(self, *exc: object) -> None:
            self.inner.close()

    def open_(self: Path, mode: str = "r", *args: Any, **kwargs: Any) -> Any:
        found = real_open(self, mode, *args, **kwargs)
        return Exploding(found) if self == extra[1] and mode == "rb" else found

    with monkeypatch.context() as patch:
        patch.setattr(Path, "open", open_)
        done = migrate(v1, parent)
    assert any(
        w.code == "migration_file_unreadable" and "extra-1.bin" in w
        for w in done.warnings
    )
    results = done.entry.folder / "results"
    assert (results / "extra-0.bin").is_file() and (results / "extra-2.bin").is_file()
    assert not (results / "extra-1.bin").exists()  # nothing half-copied is left


@pytest.mark.skipif(
    os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="a folder that cannot be listed needs POSIX permissions, not root",
)
def test_a_folder_of_version_1_that_cannot_be_listed_is_a_warning(
    v1: V1Data, parent: Path
) -> None:
    hidden = v1.data_dir / "artifacts" / str(v1.ids["alpha"]) / "closed"
    hidden.mkdir(parents=True)
    (hidden / "inside.txt").write_text("x")
    hidden.chmod(0)
    try:
        done = migrate(v1, parent)
    finally:
        hidden.chmod(0o700)
    assert any(
        w.code == "migration_not_listed" and "closed" in w for w in done.warnings
    )


# Two data folders of one account, one parent --------------------------------------------


def mentions_a_temporary_folder(done: Migrated) -> bool:
    return any(".isd-migrating-" in warning for warning in done.warnings)


def second_data_folder(
    v1: V1Data, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> V1Data:
    """Version 1.0 data of a second installation, whose project 1 is the first's project 1."""
    other = tmp_path / "other-data"
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(other))
    made = build_v1(other, tmp_path / "other-outside")
    Registry(other).entries()
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(v1.data_dir))
    assert made.ids["alpha"] == v1.ids["alpha"]  # the same number in both data folders
    assert installation_id(other) != installation_id(v1.data_dir)
    return made


@pytest.mark.parametrize("step", ["runs_written", "synced", "store_closed"])
def test_two_data_folders_migrating_into_one_parent_do_not_take_each_others_folder(
    v1: V1Data,
    parent: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    step: str,
) -> None:
    """Before: B found A's temporary folder (the marker named project 1, which is both) and
    removed it while A was still building, and A's rename failed."""
    other = second_data_folder(v1, tmp_path, monkeypatch)
    seen: dict[str, Any] = {}

    def hook(name: str) -> None:
        if name != step:
            return
        mine = [p for p in parent.iterdir() if p.name.startswith(".isd-migrating-")]
        assert len(mine) == 1  # A's, in the middle of its build
        seen["temp"] = mine[0]
        seen["b"] = Migrator(other.data_dir, services=list).migrate(
            other.ids["alpha"], parent
        )
        assert mine[0].is_dir() and (mine[0] / ".isd" / "migrating.json").is_file()
        assert not mentions_a_temporary_folder(seen["b"])  # A's was not even looked at

    a = Migrator(v1.data_dir, hook=hook, answers=lambda port, secret: True).migrate(
        v1.ids["alpha"], parent
    )
    b = seen["b"]
    assert a.created and b.created and a.entry.uuid != b.entry.uuid
    assert sorted(p.name for p in parent.iterdir()) == ["Alpha", "Alpha (1)"]
    assert a.entry.folder != b.entry.folder
    for done in (a, b):
        assert len(rows(done.entry.folder, "SELECT * FROM datasets")) == 2
        assert len(rows(done.entry.folder, "SELECT * FROM artifacts")) == 6
        assert not (done.entry.folder / ".isd" / "migrating.json").exists()
    assert Registry(v1.data_dir).entry(v1.ids["alpha"]).folder == a.entry.folder  # type: ignore[union-attr]
    assert Registry(other.data_dir).entry(other.ids["alpha"]).folder == b.entry.folder  # type: ignore[union-attr]


def test_a_temporary_folder_of_another_installation_is_neither_removed_nor_mentioned(
    v1: V1Data, parent: Path
) -> None:
    foreign = parent / temporary_name(
        "ffffffff-aaaa-bbbb-cccc-000000000000", v1.ids["alpha"], "0123456789ab"
    )
    (foreign / ".isd").mkdir(parents=True)
    (foreign / ".isd" / "migrating.json").write_text(
        json.dumps({"legacy_id": v1.ids["alpha"], "installation": "ffffffff-aaaa"})
    )
    (foreign / "data.csv").write_text("theirs")
    done = migrate(v1, parent)
    assert (foreign / "data.csv").read_text() == "theirs"
    assert not mentions_a_temporary_folder(done)
    assert installation_tag("ffffffff-aaaa-bbbb-cccc-000000000000") == "ffffffff"
    assert installation_tag("") == "00000000"


def test_a_marker_of_another_installation_in_a_folder_with_this_ones_name_is_left_alone(
    v1: V1Data, parent: Path
) -> None:
    name = temporary_name(installation_id(v1.data_dir), v1.ids["alpha"], "0123456789ab")
    folder = parent / name
    (folder / ".isd").mkdir(parents=True)
    (folder / ".isd" / "migrating.json").write_text(
        json.dumps({"legacy_id": v1.ids["alpha"], "installation": "someone-else"})
    )
    (folder / "data.csv").write_text("theirs")
    done = migrate(v1, parent)
    assert (folder / "data.csv").read_text() == "theirs"
    assert any(w.code == "migration_left_alone" and name in w for w in done.warnings)


# A kill at any point leaves a folder that is recognised ----------------------------------


def folder_value(data: Path) -> str:
    return migrate_module._data_folder_value(data, 5.0, "Alpha")


def leftover(v1: V1Data, parent: Path, state: str) -> Path:
    """The folder a kill leaves at each point of making and of removing one."""
    parent.mkdir(exist_ok=True)
    name = temporary_name(installation_id(v1.data_dir), v1.ids["alpha"], "0123456789ab")
    folder = parent / name
    isd = folder / ".isd"
    marker = json.dumps(
        {
            "legacy_id": v1.ids["alpha"],
            "installation": installation_id(v1.data_dir),
            "data_folder": folder_value(v1.data_dir),
            "pid": 1,
        }
    )
    folder.mkdir()
    if state == "folder only":
        return folder
    isd.mkdir()
    if state == "isd folder only":
        return folder
    if state == "marker being written":
        (isd / "migrating.json.part").write_text(marker[:20])
    elif state == "marker not whole (an older order)":
        (isd / ".gitignore").write_text("x")
        (isd / "migrating.json").write_text("")
    elif state == "layout but no marker (an older order)":
        (isd / ".gitignore").write_text("x")
    elif state == "marker whole, nothing else":
        (isd / "migrating.json").write_text(marker)
    elif state == "removal: only the marker left":
        (isd / "migrating.json").write_text(marker)
        (folder / "data").mkdir()
    elif state == "removal: marker gone, folders left":
        (folder / "data").mkdir()
        (isd / "runs" / "01H").mkdir(parents=True)
    else:
        raise AssertionError(state)
    return folder


STATES = [
    "folder only",
    "isd folder only",
    "marker being written",
    "marker not whole (an older order)",
    "layout but no marker (an older order)",
    "marker whole, nothing else",
    "removal: only the marker left",
    "removal: marker gone, folders left",
]


@pytest.mark.parametrize("state", STATES)
def test_every_folder_a_kill_can_leave_is_recognised_and_removed_without_a_word(
    v1: V1Data, parent: Path, state: str
) -> None:
    folder = leftover(v1, parent, state)
    done = migrate(v1, parent)
    assert not mentions_a_temporary_folder(done) and not folder.exists()
    check_finished(v1, parent, done)


def test_a_folder_that_holds_something_of_the_persons_is_not_recognised_whatever_it_is_called(
    v1: V1Data, parent: Path
) -> None:
    folder = leftover(v1, parent, "layout but no marker (an older order)")
    (folder / "notes.txt").write_text("mine")
    done = migrate(v1, parent)
    assert (folder / "notes.txt").read_text() == "mine"
    assert any(w.code == "migration_left_alone" for w in done.warnings)


KILL_IN_REMOVAL = """
import os, sys
from pathlib import Path
from isd_studio.workspace import migrate as module

stop = sys.argv[2]
real_unlink, real_rmdir = Path.unlink, Path.rmdir
state = {"marker_gone": False}

def unlink(self, *args, **kwargs):
    if stop == "before the marker" and self.name == "migrating.json":
        os._exit(9)
    real_unlink(self, *args, **kwargs)
    if self.name == "migrating.json":
        state["marker_gone"] = True
        if stop == "after the marker":
            os._exit(9)

Path.unlink = unlink
module._remove_temporary(Path(sys.argv[1]))
"""


@pytest.mark.parametrize("stop", ["before the marker", "after the marker"])
def test_a_removal_killed_before_or_after_the_marker_goes_is_finished_by_the_next_run(
    v1: V1Data, parent: Path, stop: str
) -> None:
    """Of the three kills that matter, the first two are in the table above (while the
    marker is written; after the layout and before the marker, in the older order). This
    is the third: inside the removal, with a real process killed at that point."""

    def hook(name: str) -> None:
        if name == "synced":
            raise KeyboardInterrupt  # not an Exception: the run's cleanup leaves the folder

    with pytest.raises(KeyboardInterrupt):
        migrate(v1, parent, hook=hook)
    (folder,) = list(parent.glob(".isd-migrating-*"))
    assert (folder / ".isd" / "migrating.json").is_file() and (folder / "data").is_dir()
    child = subprocess.run(
        [sys.executable, "-c", KILL_IN_REMOVAL, str(folder), stop],
        capture_output=True,
        timeout=120,
        check=False,
    )
    assert child.returncode == 9, child.stderr.decode()
    assert folder.exists()  # the kill left it, with or without the marker
    assert (folder / ".isd" / "migrating.json").exists() == (
        stop == "before the marker"
    )
    done = migrate(v1, parent)
    assert not mentions_a_temporary_folder(done) and not folder.exists()
    check_finished(v1, parent, done)


def test_the_marker_is_written_whole_under_another_name_before_anything_else_is_in_the_folder(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A marker that a kill leaves empty or partial, with the rest of the folder made, is a
    folder nobody can tell is migration's. So it is renamed into place whole, and first."""
    real = os.replace
    seen: list[tuple[str, str, list[str]]] = []

    def replace(source: Any, target: Any) -> None:
        source, target = Path(source), Path(target)
        if target.name == "migrating.json":
            inside = sorted(
                p.relative_to(source.parent.parent).as_posix()
                for p in source.parent.parent.rglob("*")
            )
            seen.append((source.name, target.name, inside))
        real(source, target)

    with monkeypatch.context() as patch:
        patch.setattr(os, "replace", replace)
        migrate(v1, parent)
    assert seen == [
        ("migrating.json.part", "migrating.json", [".isd", ".isd/migrating.json.part"])
    ]


@pytest.mark.parametrize("where", ["", "Projects", "migration", "a/b"])
def test_a_folder_inside_the_data_folder_is_refused_before_anything_is_made(
    v1: V1Data, where: str
) -> None:
    parent = v1.data_dir / where if where else v1.data_dir
    installation_id(v1.data_dir)  # made by the first Migrator of any data folder
    before = tree_hashes(v1.data_dir)
    with pytest.raises(MigrationError) as refused:
        migrate(v1, parent)
    assert refused.value.code == "parent_inside_data"
    assert tree_hashes(v1.data_dir) == before  # not a folder, not a lock file
    assert Registry(v1.data_dir).entry(v1.ids["alpha"]) is None


# Whatever goes wrong leaves as a MigrationError that has its cause ------------------------


def locked() -> sqlite3.OperationalError:
    return sqlite3.OperationalError("database is locked")


@pytest.mark.parametrize(
    "where, make",
    [
        ("the registry's first question", lambda: locked()),
        ("a registry that is newer", lambda: RegistryError("this registry is newer")),
        ("the store", lambda: StoreError("the store is broken")),
        (
            "the folder",
            lambda: PermissionError(errno.EACCES, "Permission denied", "/x"),
        ),
        ("a project file", lambda: ProjectFileError("identity_damaged")),
    ],
)
def test_every_error_that_leaves_migrate_is_a_migration_error_with_its_cause(
    v1: V1Data,
    parent: Path,
    monkeypatch: pytest.MonkeyPatch,
    where: str,
    make: Any,
) -> None:
    """Before: a raw ``OSError``, ``StoreError``, ``RegistryError`` or ``OperationalError``
    reached the route as a 500."""
    error = make()
    patches = {
        "the registry's first question": (Registry, "entry"),
        "a registry that is newer": (Registry, "v1_project"),
        "the store": (ProjectStore, "open_owner"),
        "the folder": (migrate_module, "_sync_tree"),
        "a project file": (migrate_module, "write_info"),
    }
    target, name = patches[where]

    def fail(*args: Any, **kwargs: Any) -> None:
        raise error

    with monkeypatch.context() as patch:
        patch.setattr(target, name, fail)
        with pytest.raises(MigrationError) as raised:
            migrate(v1, parent)
    assert raised.value.__cause__ is error
    said = {
        "the registry's first question": "migration_database_busy",
        "a registry that is newer": "migration_failed",
        "the store": "migration_failed",
        "the folder": "migration_unwritable",
        "a project file": "identity_damaged",  # its own sentence already
    }
    assert raised.value.code == said[where]
    if where != "the registry's first question":
        nothing_was_made(v1, parent)


def test_an_unknown_project_and_an_error_in_the_program_itself_are_not_migration_errors(
    v1: V1Data, parent: Path
) -> None:
    with pytest.raises(UnknownProject):
        Migrator(v1.data_dir, answers=lambda port, secret: True).migrate(99, parent)

    def hook(name: str) -> None:
        if name == "cleaned":
            raise ZeroDivisionError

    with pytest.raises(ZeroDivisionError):
        migrate(v1, parent, hook=hook)


def test_a_lock_file_that_is_a_link_or_a_folder_is_a_migration_error(
    v1: V1Data, parent: Path
) -> None:
    lock = v1.data_dir / "migration" / f"{v1.ids['alpha']}.lock"
    lock.parent.mkdir()
    lock.mkdir()
    with pytest.raises(MigrationError) as refused:
        migrate(v1, parent)
    assert getattr(refused.value.__cause__, "code", None) == "data_lock_is_a_folder"
    lock.rmdir()
    lock.symlink_to(v1.data_dir / "nowhere")
    with pytest.raises(MigrationError) as refused:
        migrate(v1, parent)
    assert getattr(refused.value.__cause__, "code", None) == "data_lock_is_a_link"
    assert not (v1.data_dir / "nowhere").exists()


# A second caller: waits in its own process, is told to try again from another ------------

HOLDER = """
import sys, time
from pathlib import Path
from isd_studio.workspace.lock import FileLock

lock = FileLock(Path(sys.argv[1]))
lock.acquire()
print("held", flush=True)
time.sleep(120)
"""


def test_a_second_caller_in_the_same_process_waits_for_the_first_however_long_it_takes(
    v1: V1Data, parent: Path
) -> None:
    """Before: it gave up after the wait (60 s) with "being migrated by another process",
    though the process was its own, and a build of a big project takes longer."""
    reached, release = threading.Event(), threading.Event()
    results: dict[str, Any] = {}

    def slow(step: str) -> None:
        if step == "data_written":
            reached.set()
            assert release.wait(60)

    def first() -> None:
        results["first"] = migrate(v1, parent, hook=slow)

    def second() -> None:
        try:
            results["second"] = migrate(
                v1, parent, wait=0.2
            )  # a wait the first outlasts
        except MigrationError as exc:
            results["second"] = exc

    one = threading.Thread(target=first)
    one.start()
    assert reached.wait(60)
    two = threading.Thread(target=second)
    two.start()
    time.sleep(1.0)  # five times its wait
    assert two.is_alive() and "second" not in results
    release.set()
    one.join(60)
    two.join(60)
    assert results["first"].created
    assert isinstance(results["second"], Migrated), results["second"]
    assert not results["second"].created
    assert results["second"].entry.folder == results["first"].entry.folder
    assert folders(parent) == ["Alpha"]


def test_a_wait_for_another_process_that_runs_out_is_its_own_error_and_changes_nothing(
    v1: V1Data, parent: Path
) -> None:
    lock = v1.data_dir / "migration" / f"{v1.ids['alpha']}.lock"
    holder = subprocess.Popen(
        [sys.executable, "-c", HOLDER, str(lock)], stdout=subprocess.PIPE, text=True
    )
    try:
        assert holder.stdout is not None and holder.stdout.readline().strip() == "held"
        started = time.monotonic()
        with pytest.raises(MigrationInProgress) as raised:
            migrate(v1, parent, wait=0.3)
        assert 0.3 <= time.monotonic() - started < 10
        assert isinstance(
            raised.value, MigrationError
        )  # the routes' 409 still catches it
        assert not isinstance(raised.value, ServiceRunning)
        assert (raised.value.code, raised.value.name) == (
            "migration_in_progress",
            "Alpha",
        )
        nothing_was_made(v1, parent)
    finally:
        holder.kill()
        holder.wait()
    assert migrate(v1, parent).created  # the holder is gone: the same call goes through


def test_another_project_is_not_kept_waiting_by_a_migration_in_the_same_process(
    v1: V1Data, parent: Path
) -> None:
    reached, release = threading.Event(), threading.Event()

    def slow(step: str) -> None:
        if step == "data_written":
            reached.set()
            assert release.wait(60)

    results: dict[str, Any] = {}
    one = threading.Thread(
        target=lambda: results.update(alpha=migrate(v1, parent, hook=slow))
    )
    one.start()
    assert reached.wait(60)
    try:
        started = time.monotonic()
        beta = migrate(v1, parent, "beta")  # alpha is still being built
        assert beta.created and time.monotonic() - started < 30
        assert "alpha" not in results
    finally:
        release.set()
        one.join(60)
    assert results["alpha"].created


# Version 1.0 changed while the project was built: build it again -------------------------


def write_in_version_1(v1: V1Data, what: str, mutable: dict[str, int]) -> None:
    """What a Studio of version 1.0 that starts, writes and stops during a build does."""
    from isd_studio.workspace import v1 as workspace

    alpha = v1.ids["alpha"]
    number = mutable["count"] = mutable.get("count", 0) + 1
    if what == "a dataset":
        workspace.import_dataset(
            alpha,
            filename=f"late-{number}.csv",
            text="id,sequence,target\nz1,ACGU,1\n",
            target_column="target",
            group_column=None,
            split_column=None,
        )
    elif what == "an artifact file":
        (v1.data_dir / "artifacts" / str(alpha)).mkdir(parents=True, exist_ok=True)
        (v1.data_dir / "artifacts" / str(alpha) / f"late-{number}.txt").write_text("x")
    elif what == "an experiment":
        workspace.save_experiment(
            alpha, v1.ids["csv_set"], f"late-{number}", artifacts=[]
        )
    elif what == "a job":
        with closing(sqlite3.connect(v1.jobs_db)) as db, db:
            db.execute(
                "UPDATE jobs SET status = 'cancelled' WHERE project_id = ? AND id = 2",
                (alpha,),
            )


CHANGES = ["a dataset", "an artifact file", "an experiment", "a job"]


@pytest.mark.parametrize("what", CHANGES)
def test_a_project_that_version_1_changes_while_it_is_built_is_built_again(
    v1: V1Data, parent: Path, what: str
) -> None:
    """Before: the project was registered without what version 1.0 had written meanwhile
    (a dataset imported at the ``results_copied`` step was in version 1.0 and not in the
    folder), and the window was the whole build, which is 14 s for a big project."""
    state: dict[str, int] = {}
    builds: list[str] = []

    def hook(step: str) -> None:
        if step == "folder_made":
            builds.append(step)
        if step == "results_copied" and len(builds) == 1:
            write_in_version_1(v1, what, state)

    done = migrate(v1, parent, hook=hook)
    assert len(builds) == 2  # built again once, and then the data stood still
    assert folders(parent) == ["Alpha"]  # the first build was removed
    folder = done.entry.folder
    if what == "a dataset":
        assert len(rows(folder, "SELECT * FROM datasets")) == 3
    elif what == "an artifact file":
        assert (folder / "results" / "late-1.txt").is_file()
    elif what == "an experiment":
        assert len(rows(folder, "SELECT * FROM experiments")) == 2
    else:
        statuses = {
            json.loads((r / "run.json").read_text())["job"]: json.loads(
                (r / "run.json").read_text()
            )["status"]
            for r in (folder / ".isd" / "runs").iterdir()
        }
        assert statuses[2] == "cancelled"
    assert not list(parent.glob(".isd-migrating-*"))


def test_a_project_that_version_1_never_stops_changing_is_not_migrated(
    v1: V1Data, parent: Path
) -> None:
    state: dict[str, int] = {}
    builds: list[str] = []

    def hook(step: str) -> None:
        if step == "folder_made":
            builds.append(step)
        if step == "results_copied":
            write_in_version_1(v1, "a dataset", state)

    with pytest.raises(ServiceRunning) as refused:
        migrate(v1, parent, hook=hook)
    assert refused.value.code == "migration_v1_writing"
    assert "(4 times)" in (refused.value.detail or "")
    assert len(builds) == 4  # the first and three more
    nothing_was_made(v1, parent)


def test_a_project_that_stands_still_is_built_once(v1: V1Data, parent: Path) -> None:
    builds: list[str] = []
    migrate(
        v1,
        parent,
        hook=lambda step: builds.append(step) if step == "folder_made" else None,
    )
    assert builds == ["folder_made"]


def test_the_digest_sees_what_a_migration_reads_and_nothing_of_another_project(
    v1: V1Data,
) -> None:
    reader = LegacyReader(v1.data_dir)
    alpha, beta = v1.ids["alpha"], v1.ids["beta"]
    first = reader.digest(alpha)
    assert reader.digest(alpha) == first  # nothing changed: the same
    state: dict[str, int] = {}
    write_in_version_1(v1, "a dataset", state)
    assert reader.digest(alpha) != first
    other = reader.digest(beta)
    from isd_studio.workspace import v1 as workspace

    workspace.import_dataset(
        alpha,
        filename="again.csv",
        text="id,sequence,target\nq1,ACGU,1\n",
        target_column="target",
        group_column=None,
        split_column=None,
    )
    assert reader.digest(beta) == other  # another project's change is not this one's
    before = reader.digest(alpha)
    (v1.data_dir / "artifacts" / str(beta)).mkdir(parents=True, exist_ok=True)
    (v1.data_dir / "artifacts" / str(beta) / "file.txt").write_text("x")
    assert reader.digest(alpha) == before  # nor is another project's file
    assert reader.digest(beta) != other


# A record whose service is gone does not block every project of version 1.0 --------------


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def test_a_record_of_a_service_that_a_crash_ended_does_not_stop_a_migration(
    v1: V1Data, parent: Path
) -> None:
    """Its process ID is this test's own, as one that another program has reused is alive
    too; nothing listens on its port. Before: every project of version 1.0 was refused
    until someone deleted the file."""
    port = free_port()
    record(v1.data_dir, port)
    done = Migrator(v1.data_dir, answers=service_secret.studio_answers).migrate(
        v1.ids["alpha"], parent
    )
    assert done.created
    assert (v1.data_dir / "run" / f"service-{port}.json").exists()  # and not removed


@pytest.mark.parametrize("the_records_own", [True, False])
def test_a_record_stops_it_when_its_service_proves_the_records_secret(
    v1: V1Data, parent: Path, the_records_own: bool
) -> None:
    """A record that a crash left may name a port that a Studio of another data folder has
    taken since. Before: that stopped the migration, with nothing of this folder to stop."""
    held = "0" * 64 if the_records_own else "1" * 64  # the record says zeros

    class Studio(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            challenge = self.headers[service_secret.CHALLENGE_HEADER]
            body = json.dumps(
                {
                    "status": "ok",
                    "service": "isd-studio",
                    "proof": service_secret.proof(held, challenge),
                }
            ).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Studio)
    thread = threading.Thread(
        target=lambda: server.serve_forever(poll_interval=0.01), daemon=True
    )
    thread.start()
    try:
        port = server.server_address[1]
        record(v1.data_dir, port)
        migrator = Migrator(v1.data_dir, answers=service_secret.studio_answers)
        if the_records_own:
            with pytest.raises(ServiceRunning, match=f"service-{port}.json") as raised:
                migrator.migrate(v1.ids["alpha"], parent)
            assert raised.value.code == "migration_v1_running"
            nothing_was_made(v1, parent)
        else:
            assert migrator.migrate(v1.ids["alpha"], parent).created
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


# The breaks a reviewer made that no test noticed ----------------------------------------


def test_a_temporary_folder_of_another_project_is_left_alone_even_with_a_marker(
    v1: V1Data, parent: Path
) -> None:
    mine = installation_id(v1.data_dir)
    value = folder_value(v1.data_dir)

    def folder_for(named_for: int, marker_names: int) -> Path:
        folder = parent / temporary_name(mine, named_for, f"{named_for:012x}")
        (folder / ".isd").mkdir(parents=True)
        (folder / ".isd" / "migrating.json").write_text(
            json.dumps(
                {"legacy_id": marker_names, "installation": mine, "data_folder": value}
            )
        )
        (folder / "data.csv").write_text("not mine to remove")
        return folder

    beta = v1.ids["beta"]
    # Another installation whose ID starts as this one does (the name has eight letters of it):
    # only the marker, which holds the whole ID, tells the two apart.
    sibling = temporary_name(mine, v1.ids["alpha"], "5" * 12)
    (parent / sibling / ".isd").mkdir(parents=True)
    (parent / sibling / ".isd" / "migrating.json").write_text(
        json.dumps(
            {
                "legacy_id": v1.ids["alpha"],
                "installation": mine + "-sibling",
                "data_folder": value,
            }
        )
    )
    (parent / sibling / "data.csv").write_text("another installation's")
    wrong_name = folder_for(beta, beta)  # beta's: named so, and says so
    wrong_marker = folder_for(v1.ids["alpha"], beta)  # named for alpha, says beta
    done = migrate(v1, parent)
    assert (wrong_name / "data.csv").is_file() and (wrong_marker / "data.csv").is_file()
    assert (parent / sibling / "data.csv").is_file()
    assert not any(
        wrong_name.name in warning for warning in done.warnings
    )  # not looked at
    assert any(
        w.code == "migration_left_alone" and wrong_marker.name in w
        for w in done.warnings
    )


def finished_but_not_registered(v1: V1Data, parent: Path) -> Path:
    crash(v1, parent, "renamed")
    return parent / "Alpha"


def corrupt_info(folder: Path, **fields: object) -> None:
    path = folder / ".isd" / "project.json"
    document = json.loads(path.read_text())
    document.update(fields)
    path.write_text(json.dumps(document))


def a_store_with_no_revision(folder: Path) -> None:
    from isd_studio.workspace.lock import OwnerLock

    for name in ("studio.sqlite3", "studio.sqlite3-wal", "studio.sqlite3-shm"):
        (folder / ".isd" / name).unlink(missing_ok=True)
    owner = OwnerLock(folder)
    owner.acquire()
    try:
        ProjectStore.open_owner(folder, owner).close()
    finally:
        owner.release()


@pytest.mark.parametrize(
    "what",
    ["another installation", "another project", "no revision", "a registered uuid"],
)
def test_a_complete_folder_is_only_adopted_when_it_is_this_installations_project_and_new(
    v1: V1Data, parent: Path, what: str
) -> None:
    finished = finished_but_not_registered(v1, parent)
    uuid = json.loads((finished / ".isd" / "project.json").read_text())["uuid"]
    if what == "another installation":
        corrupt_info(finished, installation="someone-else")
    elif what == "another project":
        corrupt_info(finished, legacy_id=v1.ids["alpha"] + 100)
    elif what == "no revision":
        a_store_with_no_revision(finished)
    else:  # the folder is some other registered project's
        lineage = peek(finished)
        assert lineage is not None
        Registry(v1.data_dir).adopt(v1.ids["beta"], uuid, finished, lineage.lineage, 1)
    before = tree_hashes(finished)
    done = migrate(v1, parent)
    assert (
        done.created and done.entry.folder != finished.resolve()
    )  # built, not adopted
    assert done.entry.folder.name == "Alpha (1)"
    assert tree_hashes(finished) == before  # and the other folder is not touched
    assert Registry(v1.data_dir).entry(v1.ids["alpha"]).folder == done.entry.folder  # type: ignore[union-attr]


def test_a_path_that_climbs_out_of_the_artifact_folder_is_not_mapped_into_it(
    v1: V1Data, parent: Path
) -> None:
    """The data directory moved, so a stored path names ``artifacts/<P>/`` under a folder that
    is gone; ``..`` after it must not walk to a file beside the project's folder."""
    beside = v1.data_dir / "artifacts" / "keep-out.txt"
    beside.write_text("another project's, or none")
    stored = f"/gone/for/good/artifacts/{v1.ids['alpha']}/../keep-out.txt"
    with closing(sqlite3.connect(v1.workspace_db)) as db, db:
        db.execute("UPDATE artifacts SET path = ? WHERE name = 'gone'", (stored,))
    folder = migrate(v1, parent).entry.folder
    row = rows(folder, "SELECT * FROM artifacts WHERE name = 'gone'")[0]
    assert (row["storage"], row["state"], row["path"]) == (
        "external",
        "missing",
        stored,
    )
    assert not (folder / "keep-out.txt").exists()
    assert all(
        ".." not in r["path"]
        for r in rows(folder, "SELECT path FROM artifacts WHERE storage = 'project'")
    )


def test_the_artifact_folder_itself_is_not_a_file_inside_it(
    v1: V1Data, parent: Path
) -> None:
    here = v1.data_dir / "artifacts" / str(v1.ids["alpha"])
    with closing(sqlite3.connect(v1.workspace_db)) as db, db:
        db.execute(
            "UPDATE artifacts SET path = ? WHERE name = 'vanished'", (str(here),)
        )
    row = rows(
        migrate(v1, parent).entry.folder,
        "SELECT * FROM artifacts WHERE name = 'vanished'",
    )[0]
    assert (row["storage"], row["path"], row["state"], row["hash"]) == (
        "external",
        str(here),
        "present",
        None,
    )  # a folder of version 1.0's, which stays where it is: not "results/."


def test_a_database_of_studios_that_is_an_artifact_is_not_read(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Closing any descriptor of a file drops every lock the process holds on it, SQLite's
    among them: hashing the registry by hand would take its lock away from the connection that
    is writing it (part 3 review, M1)."""
    linked = parent.parent / "Another Name"
    linked.symlink_to(v1.workspace_db)
    with closing(sqlite3.connect(v1.workspace_db)) as db, db:
        db.execute(
            "UPDATE artifacts SET path = ? WHERE name = 'vanished'",
            (str(v1.workspace_db),),
        )
        db.execute(
            "UPDATE artifacts SET path = ? WHERE name = 'analysis.py'", (str(linked),)
        )
    hashed: list[Path] = []
    real = datafiles.hash_file

    def recording(path: Path) -> str:
        hashed.append(path)
        return real(path)

    monkeypatch.setattr(migrate_module, "hash_file", recording)
    folder = migrate(v1, parent).entry.folder
    for name, stored in (("vanished", v1.workspace_db), ("analysis.py", linked)):
        row = rows(folder, "SELECT * FROM artifacts WHERE name = ?", name)[0]
        assert (row["path"], row["state"], row["hash"]) == (
            str(stored),
            "present",
            None,
        )
    assert not [p for p in hashed if p.resolve() == v1.workspace_db.resolve()]


def test_which_files_are_studios_databases(tmp_path: Path) -> None:
    data = tmp_path / "data"
    data.mkdir()
    for yes in (
        data / "workspace.sqlite3",
        data / "workspace.sqlite3-shm",
        data / "jobs.sqlite3",
        data / "jobs.sqlite3-shm",
        tmp_path / "Thesis" / ".isd" / "studio.sqlite3",
        tmp_path / "Thesis" / ".ISD" / "Studio.sqlite3-shm",  # a disk that ignores case
    ):
        assert is_studio_database(yes, data), yes
    for no in (
        tmp_path / "workspace.sqlite3",  # a person's own, of the same name
        tmp_path / "Thesis" / "studio.sqlite3",
        data / "workspace.sqlite3-wal",  # SQLite locks no byte of a log
        tmp_path / "Thesis" / ".isd" / "project.json",
    ):
        assert not is_studio_database(no, data), no


def test_what_is_written_is_flushed_before_the_rename_and_the_parent_after_it(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A rename that reaches the disk before the files in the renamed folder leaves a project
    folder that looks finished and is not."""
    events: list[tuple[str, Path]] = []
    real_sync, real_rename = migrate_module._sync_file, os.rename

    def sync(path: Path) -> None:
        events.append(("sync", Path(path)))
        real_sync(path)

    def rename(source: Any, target: Any) -> None:
        events.append(("rename", Path(source)))
        real_rename(source, target)

    with monkeypatch.context() as patch:
        patch.setattr(migrate_module, "_sync_file", sync)
        patch.setattr(os, "rename", rename)
        done = migrate(v1, parent)
    at = next(i for i, (kind, _) in enumerate(events) if kind == "rename")
    temp = events[at][1]
    before = {
        path.relative_to(temp).as_posix()
        for kind, path in events[:at]
        if kind == "sync" and path.is_relative_to(temp)
    }
    assert ".isd/studio.sqlite3" in before  # the store
    assert any(name.startswith("data/") and name.endswith(".csv") for name in before)
    assert any(name.startswith("results/") for name in before)
    assert any(name.endswith("run.json") for name in before)
    assert "." in before and ".isd" in before  # the folders of the tree, too
    assert ("sync", parent.resolve()) in events[
        at + 1 :
    ]  # the parent, after the rename
    assert done.created


def test_a_copied_file_keeps_its_modification_time(v1: V1Data, parent: Path) -> None:
    source = v1.paths["probe"]
    os.utime(source, ns=(1_600_000_000_123_456_789, 1_600_000_000_123_456_789))
    folder = migrate(v1, parent).entry.folder
    copied = folder / "results" / source.name
    assert copied.stat().st_mtime_ns // 1000 == source.stat().st_mtime_ns // 1000


# A writer of version 1.0 that was killed -------------------------------------------------

CRASHED_WRITER = """
import os, sqlite3, sys
db = sqlite3.connect(sys.argv[1], isolation_level=None)
db.execute("PRAGMA cache_size = 1")
db.execute("BEGIN")
for number in range(200):
    db.execute("INSERT INTO records VALUES (?, ?, ?, ?, NULL, NULL, NULL)",
               (1, 1000 + number, f"crash{number}", "ACGU" * 400))
os._exit(7)
"""


def test_a_hot_journal_of_a_killed_version_1_writer_is_rolled_back_by_the_registry_open(
    v1: V1Data, parent: Path
) -> None:
    """The document says so: the reader alone refuses such a database, but ``migrate`` opens
    the registry read-write first, which is what version 1.0 does on its next open. The
    migrated project has what version 1.0 had committed, and not the killed write."""
    subprocess.run(
        [sys.executable, "-c", CRASHED_WRITER, str(v1.workspace_db)],
        check=False,
        timeout=60,
    )
    journal = v1.workspace_db.with_name("workspace.sqlite3-journal")
    assert journal.exists(), "the crash should have left a rollback journal"
    with pytest.raises(LegacyError), LegacyReader(v1.data_dir).read(v1.ids["alpha"]):
        pass  # the reader alone refuses
    done = migrate(v1, parent)
    assert not journal.exists()  # rolled back, as version 1.0's next open would
    assert not any(
        r["id"].startswith("crash")
        for r in rows(done.entry.folder, "SELECT * FROM records")
    )
    with closing(sqlite3.connect(v1.workspace_db)) as db:
        assert (
            db.execute(
                "SELECT count(*) FROM records WHERE id LIKE 'crash%'"
            ).fetchone()[0]
            == 0
        )


def test_a_list_that_is_in_use_when_a_migration_starts_is_said_so(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(registry_module, "_BUSY_SECONDS", 0.05)
    with closing(
        sqlite3.connect(v1.data_dir / "workspace.sqlite3", isolation_level=None)
    ) as other:
        other.execute("BEGIN EXCLUSIVE")
        with pytest.raises(MigrationError) as raised:
            migrate(v1, parent)
        other.execute("ROLLBACK")
    assert raised.value.code == "migration_database_busy"
    nothing_was_made(v1, parent)


# A move that failed after the folder was in place --------------------------------------


MORE = "id,sequence\nlate,ACGU\n"


def held_at_the_registry_write(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> MigrationError:
    """Another program takes version 1.0's database just after the folder is in place."""
    monkeypatch.setattr(registry_module, "_BUSY_SECONDS", 0.05)
    with closing(
        sqlite3.connect(v1.data_dir / "workspace.sqlite3", isolation_level=None)
    ) as other:

        def hook(name: str) -> None:
            if name == "renamed":
                other.execute("BEGIN EXCLUSIVE")

        with pytest.raises(MigrationError) as raised:
            migrate(v1, parent, hook=hook)
        other.execute("ROLLBACK")
    return raised.value


def test_a_move_the_list_could_not_record_says_what_is_there(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    refused = held_at_the_registry_write(v1, parent, monkeypatch)
    assert refused.code == "migration_unregistered_busy"
    assert "Nothing was changed" not in str(refused)
    assert str(parent.resolve() / "Alpha") in str(refused)
    assert folders(parent) == ["Alpha"]
    done = migrate(v1, parent)  # version 1.0 is as it was: the folder is the move
    assert done.entry.folder == (parent / "Alpha").resolve() and not done.warnings


@pytest.mark.parametrize("how", ["the list was in use", "the service was killed"])
def test_a_folder_made_before_version_1_changed_is_not_registered(
    v1: V1Data,
    parent: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    how: str,
) -> None:
    """The person goes on in version 1.0 after a move that did not finish. The folder is
    older than their data now: registering it would hide what they added since."""
    if how == "the service was killed":
        crash(v1, parent, "renamed")
    else:
        held_at_the_registry_write(v1, parent, monkeypatch)
    old = parent / "Alpha"
    (old / "notes.txt").write_text("mine")  # whatever is in it stays
    before = tree_hashes(old)
    added = version_1.import_dataset(v1.ids["alpha"], filename="more.csv", text=MORE)
    done = migrate(v1, parent)
    assert done.entry.folder.name == f"Alpha ({v1.ids['alpha']})"
    moved = rows(done.entry.folder, "SELECT id, name FROM datasets ORDER BY id")
    assert (added["id"], "more.csv") in [(r["id"], r["name"]) for r in moved]
    assert tree_hashes(old) == before  # neither deleted nor changed
    said = [w for w in done.warnings if w.code == "migration_older_copy"]
    assert len(said) == 1 and str(old.resolve()) in said[0]
    assert said[0] in caplog.messages


def test_a_folder_an_unfinished_move_left_is_not_given_the_old_number_when_opened(
    v1: V1Data, parent: Path
) -> None:
    """Opening it by hand is another way to register it, with data that may be old."""
    crash(v1, parent, "renamed")
    added = version_1.import_dataset(v1.ids["alpha"], filename="more.csv", text=MORE)
    opened = Projects(v1.data_dir).open(parent / "Alpha")
    assert opened.entry.project_id != v1.ids["alpha"]
    opened.close()
    done = migrate(v1, parent)
    assert done.entry.project_id == v1.ids["alpha"]
    moved = rows(done.entry.folder, "SELECT id FROM datasets")
    assert added["id"] in [r["id"] for r in moved]


def test_a_move_takes_a_name_the_list_does_not_have_though_no_folder_is_there(
    v1: V1Data, parent: Path
) -> None:
    """Two projects of version 1.0 have one name. The first is moved and its folder
    deleted; its name looks free on disk, and the list could never give it to the second,
    which was refused at every try."""
    first = migrate(v1, parent, "alpha")
    shutil.rmtree(first.entry.folder)
    second = migrate(v1, parent, "twin")
    assert second.entry.folder.name == f"Alpha ({v1.ids['twin']})"
    assert not second.warnings and folders(parent) == [second.entry.folder.name]


def test_a_folder_the_list_gives_to_another_project_is_not_taken_up_again(
    v1: V1Data, parent: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A move that was not recorded left its folder, and the list has another project at
    that path since. Taking the folder up again would be refused at every try."""
    held_at_the_registry_write(v1, parent, monkeypatch)
    Registry(v1.data_dir).new_project("Other", "another", parent / "Alpha", "lineage")
    done = migrate(v1, parent)
    assert done.entry.folder.name == f"Alpha ({v1.ids['alpha']})"
    assert folders(parent) == ["Alpha", done.entry.folder.name]
