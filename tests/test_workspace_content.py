"""Version 1's eight workspace functions over the project store (ADR 0003, sections 2 and 7).

The first test runs one scenario against version 1.0's own functions and against the content
API and compares every answer, including the errors; three more compare several projects with
odd names, the reads of a migrated project, and concurrent imports. This compares
*functions*. It does not show that the routes, the SDK, the CLI or the MCP server behave as
before, because none of them calls these functions in this test: that needs the routes
served from this API, in separate processes, against `main`.
"""

import errno
import hashlib
import logging
import os
import re
import shutil
import sqlite3
import sys
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from legacy_data import CSV, FASTA, V1Data, build_v1, tree_hashes

from isd_studio.bench import dataset_fingerprint
from isd_studio.workspace import content as content_module
from isd_studio.workspace import datafiles, v1
from isd_studio.workspace import projects as projects_module
from isd_studio.workspace.content import Content, ProjectsFolderError
from isd_studio.workspace.lock import NotOwner
from isd_studio.workspace.projects import (
    ProjectError,
    Projects,
    ProjectsFolderMissing,
)
from isd_studio.workspace.registry import Registry
from isd_studio.workspace.store import Aspect, StoreReadOnly, Transaction
from isd_workspace_protocol import Actor, Revision, parse_ref

LOCAL = Actor(kind="local")
STUDIO = Actor(kind="studio")

Outcome = tuple[str, Any]


def attempt(call: Callable[[], Any]) -> Outcome:
    """What a call returned, or the kind and text of what it raised."""
    try:
        return "ok", call()
    except Exception as exc:  # noqa: BLE001 - the error is the answer being compared
        return "raised", (type(exc).__name__, str(exc))


class Surface:
    """The eight functions, version 1.0's or the content API's. Those of the content API's
    that write also take who asked, which here is ``local``."""

    def __init__(self, source: Any) -> None:
        self.source = source

    def __getattr__(self, name: str) -> Callable[..., Any]:
        function = getattr(self.source, name)
        writes = ("create_project", "import_dataset", "save_experiment")
        if isinstance(self.source, Content) and name in writes:
            return partial(function, actor=LOCAL)
        return function  # type: ignore[no-any-return]


def scenario(api: Surface, work: Path) -> list[Outcome]:
    """Everything the routes can do, in an order that makes each answer depend on the last."""
    outside = work / "outside"
    outside.mkdir(parents=True, exist_ok=True)
    on_disk = outside / "table.tsv"
    on_disk.write_text("name\tseq\tlabel\nx1\tAC GU\t1\nx2\tGGCC\t\n", encoding="utf-8")
    probe = outside / "probe.json"
    probe.write_text("{}", encoding="utf-8")
    report = outside / "report.md"
    report.write_text("# r", encoding="utf-8")
    locked = outside / "locked.bin"  # exists, and nobody may read it
    locked.unlink(missing_ok=True)
    locked.write_bytes(b"secret")
    if os.name != "nt":
        locked.chmod(0)
    steps: list[Callable[[], Any]] = [
        api.list_projects,
        lambda: api.create_project("  Alpha  "),
        lambda: api.create_project("   "),
        lambda: api.project(1),
        lambda: api.project(99),
        lambda: api.import_dataset(
            1,
            filename="a.csv",
            text=CSV,
            target_column="target",
            group_column="group",
            split_column="split",
        ),
        lambda: api.import_dataset(1, filename="reads.fasta", text=FASTA),
        lambda: api.import_dataset(
            1,
            path=on_disk,
            id_column="name",
            sequence_column="seq",
            target_column="label",
        ),
        lambda: api.import_dataset(
            1, filename="bom.csv", text="\ufeffid,sequence\nb1,ACGU\n"
        ),
        lambda: api.import_dataset(
            1, filename="dup.csv", text="id,sequence\nd,AC\nd,GU\n"
        ),
        lambda: api.import_dataset(1, filename="empty.csv", text="id,sequence\n"),
        lambda: api.import_dataset(1, filename="gap.csv", text="id,sequence\n,AC\n"),
        lambda: api.import_dataset(1, filename="cols.csv", text="id,seq\nz,AC\n"),
        lambda: api.import_dataset(
            1, filename="odd.csv", text="id,sequence\nz,AC,extra\n"
        ),
        lambda: api.import_dataset(1, filename="notes.txt", text="id,sequence\nz,AC\n"),
        lambda: api.import_dataset(1, filename="a.csv"),
        lambda: api.import_dataset(1, path=on_disk, filename="a.csv", text="x"),
        lambda: api.import_dataset(1, path=work / "missing.csv"),
        lambda: api.import_dataset(99, filename="a.csv", text=CSV),
        # The input is looked at before the project: a name that is no FASTA, CSV or TSV is
        # refused for that, though there is no project 99 either.
        lambda: api.import_dataset(99, filename="a.txt", text=CSV),
        lambda: api.import_dataset(1, filename="broken.fasta", text="ACGU\n"),
        lambda: api.import_dataset(
            1, filename="after-errors.csv", text="id,sequence\nq,AC\n"
        ),
        lambda: api.records(1, 1),
        lambda: api.records(1, 1, limit=2),
        lambda: api.records(1, 1, limit=2, offset=1),
        lambda: api.records(1, 1, offset=3),
        lambda: api.records(1, 1, limit=0),
        lambda: api.records(1, 2),
        lambda: api.records(1, 3),
        lambda: api.records(1, 77),
        lambda: api.records(99, 1),
        lambda: api.dataset_source(1, 1),
        lambda: api.dataset_source(1, 3),
        lambda: api.dataset_source(1, 77),
        lambda: api.save_experiment(
            1, 1, "First", [("probe", "probe", probe), ("report", "report", report)]
        ),
        lambda: api.save_experiment(
            1,
            1,
            "Broken",
            [("probe", "probe", probe), ("gone", "file", outside / "nope")],
        ),
        lambda: api.save_experiment(1, 77, "No dataset", []),
        lambda: api.save_experiment(99, 1, "No project", []),
        lambda: api.save_experiment(1, 2, "Second", []),
        lambda: api.artifact(1, 1),
        lambda: api.artifact(1, 2),
        lambda: api.artifact(1, 3),
        lambda: api.artifact(99, 1),
        # A file that is there and cannot be read is registered: version 1.0 never read it.
        lambda: api.save_experiment(1, 1, "Locked", [("locked", "file", locked)]),
        lambda: api.artifact(1, 3),
        lambda: api.project(1),
        api.list_projects,
    ]
    try:
        return [attempt(step) for step in steps]
    finally:
        if os.name != "nt":
            locked.chmod(0o600)  # so that the directory can be removed, and run again


def test_both_generations_answer_every_call_alike(
    private_data_directory: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old_answers = scenario(Surface(v1), tmp_path / "work")
    data = tmp_path / "new-data"
    (tmp_path / "projects").mkdir()  # a folder that was chosen is there
    Registry(data).set_migration_parent(tmp_path / "projects")
    content = Content(Projects(data))
    try:
        new_answers = scenario(Surface(content), tmp_path / "work")
    finally:
        content.close()
    assert len(old_answers) == len(new_answers) > 40
    for number, (old, new) in enumerate(zip(old_answers, new_answers, strict=True)):
        assert new == old, (
            f"call {number}: version 2.0 answered {new}, version 1.0 {old}"
        )
    assert (
        sum(1 for kind, _ in new_answers if kind == "raised") > 12
    )  # the errors are compared too
    # Two answers that nothing else holds: a name that is no table is refused for that before
    # the project (which does not exist) is looked for, and a file that is there but cannot be
    # read is registered, because version 1.0 never read it.
    assert old_answers[19] == (
        "raised",
        ("ValueError", "a.txt: expected a FASTA, CSV or TSV file"),
    )
    assert new_answers[-4] == old_answers[-4] == ("ok", (3, [3]))
    assert os.environ["ISD_STUDIO_DATA_DIR"] == str(private_data_directory)


# More that both generations can be compared on -----------------------------------------
#
# A dataset, experiment and artifact ID is the project's own in version 2.0 and the data
# directory's in version 1.0, on purpose, so answers that carry one of them are compared by
# their rank within the project.

ODD_NAMES = [
    "Ünï cødé 日本語",
    "a/b\\c:d*e?",
    "CON",
    "x" * 300,
    "..hidden",
    "trailing. ",
    "emoji 🧬",
    "\u200b",
    "A-B",
    "A/B",
    "  spaced   out  ",
]
ODD_FILES = [
    "my data.csv",
    "ünï.fasta",
    "UPPER.CSV",
    "a.b.c.tsv",
    "x" * 250 + ".csv",
    "con.csv",
    "a:b.csv",
    "dir/inner.csv",
    "tab\tname.csv",
    "emoji 🧬.csv",
    "again.csv",
    "again.csv",
]


def ranked(shown: Any) -> Any:
    """A ``project`` answer with its dataset, experiment and artifact IDs made ranks."""
    if not isinstance(shown, dict) or "datasets" not in shown:
        return shown
    datasets = {d["id"]: n for n, d in enumerate(shown["datasets"], 1)}
    artifact_rank = 0
    experiments = []
    for n, experiment in enumerate(shown["experiments"], 1):
        artifacts = []
        for artifact in experiment["artifacts"]:
            artifact_rank += 1
            artifacts.append({**artifact, "id": artifact_rank})
        experiments.append(
            {
                **experiment,
                "id": n,
                "dataset_id": datasets[experiment["dataset_id"]],
                "artifacts": artifacts,
            }
        )
    return {
        **shown,
        "datasets": [{**d, "id": datasets[d["id"]]} for d in shown["datasets"]],
        "experiments": experiments,
    }


def table_text(filename: str) -> str:
    suffix = Path(filename).suffix.lower()
    if suffix in (".fasta", ".fa"):
        return FASTA
    return CSV.replace(",", "\t") if suffix == ".tsv" else CSV


def several_projects(api: Surface, work: Path) -> list[Outcome]:
    """Odd project names, odd file names, and datasets and experiments in several projects."""
    outside = work / "several"
    outside.mkdir(parents=True, exist_ok=True)
    probe = outside / "probe.json"
    probe.write_text("{}", encoding="utf-8")
    answers: list[Outcome] = [
        attempt(partial(api.create_project, n)) for n in ODD_NAMES
    ]
    projects = [a[1]["id"] for a in answers if a[0] == "ok"]
    answers.append(attempt(api.list_projects))
    assert len(projects) >= 3
    real: dict[tuple[int, int], int] = {}
    counts: dict[int, int] = {}
    for index, filename in enumerate(ODD_FILES):
        project = projects[index % 3]
        outcome = attempt(
            partial(
                api.import_dataset,
                project,
                filename=filename,
                text=table_text(filename),
            )
        )
        if outcome[0] == "ok":
            counts[project] = counts.get(project, 0) + 1
            real[(project, counts[project])] = outcome[1]["id"]
            outcome = ("ok", {**outcome[1], "id": f"dataset {counts[project]}"})
        answers.append(outcome)
    for (project, rank), dataset in real.items():
        answers.append(attempt(partial(api.records, project, dataset, limit=2)))
        source = attempt(partial(api.dataset_source, project, dataset))
        answers.append(
            ("ok", {**source[1], "id": f"dataset {rank}"})
            if source[0] == "ok"
            else source
        )
    for project in projects[:3]:
        if (project, 1) not in real:
            continue
        experiment = attempt(
            partial(
                api.save_experiment,
                project,
                real[(project, 1)],
                f"E{project}",
                [("probe", "probe", probe)],
            )
        )
        if experiment[0] != "ok":
            answers.append(experiment)
            continue
        _, ids = experiment[1]
        answers.append(
            ("ok", ("experiment 1", [f"artifact {n}" for n, _ in enumerate(ids, 1)]))
        )
        shown = attempt(partial(api.artifact, project, ids[0]))
        answers.append(
            ("ok", {**shown[1], "id": "artifact 1"}) if shown[0] == "ok" else shown
        )
    for project in projects:
        answers.append(attempt(partial(lambda p: ranked(api.project(p)), project)))
    answers.append(attempt(api.list_projects))
    return answers


def test_several_projects_odd_names_and_odd_file_names_are_answered_alike(
    private_data_directory: Path, tmp_path: Path
) -> None:
    old_answers = several_projects(Surface(v1), tmp_path / "work")
    data = tmp_path / "new-data"
    (tmp_path / "projects").mkdir()  # a folder that was chosen is there
    Registry(data).set_migration_parent(tmp_path / "projects")
    content = Content(Projects(data))
    try:
        new_answers = several_projects(Surface(content), tmp_path / "work")
        made = tmp_path / "projects"
        folders = sorted(p.name for p in made.iterdir())
        copies = list(made.glob("*/data/*.csv"))
        leftovers = list(made.glob("*/data/.*"))
    finally:
        content.close()
    assert len(old_answers) == len(new_answers) > 40
    for number, (old, new) in enumerate(zip(old_answers, new_answers, strict=True)):
        assert new == old, (
            f"call {number}: version 2.0 answered {new}, version 1.0 {old}"
        )
    assert len(folders) == len(
        ODD_NAMES
    )  # one folder for each project, whatever its name
    assert all(
        kind == "ok" for kind, _ in new_answers
    )  # all of it is accepted, in both
    assert len(copies) == len(ODD_FILES) and not leftovers  # each dataset has its CSV


def test_reads_of_every_project_of_version_1_are_answered_alike_after_it_is_migrated(
    private_data_directory: Path, tmp_path: Path
) -> None:
    data = build_v1(private_data_directory, tmp_path / "outside")
    ids = [data.ids[key] for key in ("alpha", "beta", "twin")]

    def reads(api: Surface) -> list[Outcome]:
        answers: list[Outcome] = [attempt(api.list_projects)]
        for project in [*ids, 99]:
            shown = attempt(partial(api.project, project))
            answers.append(shown)
            if shown[0] != "ok":
                continue
            for dataset in shown[1]["datasets"]:
                d = dataset["id"]
                answers += [
                    attempt(partial(api.records, project, d)),
                    attempt(partial(api.records, project, d, limit=2, offset=1)),
                    attempt(partial(api.dataset_source, project, d)),
                ]
            for experiment in shown[1]["experiments"]:
                for artifact in experiment["artifacts"]:
                    answers.append(
                        attempt(partial(api.artifact, project, artifact["id"]))
                    )
        # A dataset of another project is not one of this one, and an ID of nobody's is not.
        answers += [
            attempt(partial(api.records, ids[0], data.ids["beta_set"])),
            attempt(partial(api.dataset_source, ids[1], data.ids["csv_set"])),
            attempt(partial(api.artifact, ids[1], data.ids["artifact_probe"])),
            attempt(partial(api.records, ids[0], 9999)),
        ]
        return [(kind, copied_paths(value)) for kind, value in answers]

    old_answers = reads(Surface(v1))
    (tmp_path / "projects").mkdir()
    Registry(private_data_directory).set_migration_parent(tmp_path / "projects")
    content = Content(Projects(private_data_directory))
    try:
        new_answers = reads(Surface(content))
        assert (
            len(list((tmp_path / "projects").iterdir())) == 3
        )  # each was migrated by its read
    finally:
        content.close()
    assert len(old_answers) == len(new_answers) > 20
    for number, (old, new) in enumerate(zip(old_answers, new_answers, strict=True)):
        assert new == old, (
            f"read {number}: version 2.0 answered {new}, version 1.0 {old}"
        )


def copied_paths(value: Any) -> Any:
    """An artifact that version 1.0 kept under ``artifacts/<project>/`` is copied into the
    project's ``results/`` by the migration, so its path names the copy: compare what comes
    after the folder."""
    if isinstance(value, dict):
        return {
            k: (
                re.sub(r"^.*/(?:artifacts/\d+|results)/", "<copy>/", v)
                if k == "path" and isinstance(v, str)
                else copied_paths(v)
            )
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [copied_paths(v) for v in value]
    if isinstance(value, tuple):
        return tuple(copied_paths(v) for v in value)
    return value


def race(api: Surface, work: Path) -> dict[str, Any]:
    """Six imports at once into one project: whatever order they take, the same datasets."""
    api.create_project("Race")
    names = [f"r{i}.csv" for i in range(6)]
    tables = {name: f"id,sequence\n{name}-a,ACGU\n{name}-b,GGCC\n" for name in names}
    with ThreadPoolExecutor(6) as pool:
        outcomes = list(
            pool.map(
                lambda name: attempt(
                    partial(api.import_dataset, 1, filename=name, text=tables[name])
                ),
                names,
            )
        )
    assert all(kind == "ok" for kind, _ in outcomes), outcomes
    by_name = {
        name: value["id"] for name, (_, value) in zip(names, outcomes, strict=True)
    }
    return {
        "ids": sorted(by_name.values()),
        "records": {name: api.records(1, key) for name, key in by_name.items()},
        "datasets": sorted(
            (d["name"], d["record_count"]) for d in api.project(1)["datasets"]
        ),
    }


def test_concurrent_imports_into_one_project_end_as_they_do_in_version_1(
    private_data_directory: Path, tmp_path: Path
) -> None:
    old = race(Surface(v1), tmp_path / "work")
    data = tmp_path / "new-data"
    (tmp_path / "projects").mkdir()  # a folder that was chosen is there
    Registry(data).set_migration_parent(tmp_path / "projects")
    content = Content(Projects(data))
    try:
        new = race(Surface(content), tmp_path / "work")
        with content.projects.get(1).store.read() as db:
            assert db.execute("SELECT count(*) FROM datasets").fetchone()[0] == 6
        assert len(revisions(content, 1)) == 7  # the project, and one for each import
        folder = content.projects.get(1).folder
        with content.projects.get(1).store.read() as db:
            files = dict(db.execute("SELECT name, file FROM datasets").fetchall())
        for (
            name,
            file,
        ) in files.items():  # each dataset's CSV is its own, whatever the order
            text = (folder / file).read_text()
            assert f"{name}-a,ACGU" in text and f"{name}-b,GGCC" in text, (name, text)
        assert not list((folder / "data").glob(".*.tmp"))
    finally:
        content.close()
    assert new == old
    assert old["ids"] == [1, 2, 3, 4, 5, 6]


# What is not the same, on purpose ------------------------------------------------------


@pytest.fixture
def parent(tmp_path: Path) -> Path:
    """The folder the person chose for their projects, which is there."""
    folder = tmp_path / "Projects"
    folder.mkdir()
    return folder


@pytest.fixture
def content(private_data_directory: Path, parent: Path) -> Iterator[Content]:
    Registry(private_data_directory).set_migration_parent(parent)
    opened = Content(Projects(private_data_directory))
    yield opened
    opened.close()


def revisions(content: Content, project_id: int) -> list[Revision]:
    project = content.projects.get(project_id)
    return [r.as_protocol() for r in project.store.revisions()]


def test_a_new_project_is_a_folder_and_its_creation_is_revision_1(
    content: Content, parent: Path
) -> None:
    made = content.create_project("  Whale songs ", actor=LOCAL)
    assert made == {"id": 1, "name": "Whale songs"}
    folder = parent / "Whale songs"
    assert (folder / ".isd" / "project.json").is_file()
    [first] = revisions(content, 1)
    assert first.actor.kind == "local" and first.op == "projects.create"
    assert [parse_ref(r.uri).kind for r in first.refs] == ["project"]
    assert first.refs[0].label == "Whale songs"
    assert content.create_project("Whale songs", actor=LOCAL)["id"] == 2
    assert (parent / "Whale songs 2").is_dir()  # a name already taken gets a number


def test_each_write_is_one_revision_that_a_failure_does_not_make(
    content: Content, tmp_path: Path
) -> None:
    content.create_project("Alpha", actor=LOCAL)
    artifact = tmp_path / "out.json"
    artifact.write_text("{}")
    imported = content.import_dataset(
        1, filename="a.csv", text=CSV, target_column="target", actor=LOCAL
    )
    with pytest.raises(ValueError):
        content.import_dataset(
            1, filename="bad.csv", text="id,sequence\nd,AC\nd,GU\n", actor=LOCAL
        )
    key, ids = content.save_experiment(
        1, 1, "First", [("out", "file", artifact)], actor=LOCAL
    )
    with pytest.raises(ValueError):
        content.save_experiment(
            1, 1, "Broken", [("out", "file", tmp_path / "nope")], actor=LOCAL
        )
    log = revisions(content, 1)
    assert [r.op for r in log] == [
        "projects.create",
        "datasets.import",
        "experiments.create",
    ]
    assert all(r.actor.kind == "local" for r in log)
    assert [parse_ref(r.uri).kind for r in log[2].refs] == ["experiment", "artifact"]
    assert imported["id"] == 1 and key == 1 and ids == [1]
    with content.projects.get(1).store.read() as db:
        version = db.execute("SELECT version FROM datasets").fetchone()[0]
    dataset, copy = (parse_ref(ref.uri) for ref in log[1].refs)
    assert (dataset.kind, dataset.version) == ("dataset", version)
    # Its copy under data/, pinned at what the file holds.
    written = content.projects.get(1).folder / "data" / "1-a.csv"
    assert (copy.kind, copy.path[0].id) == ("file", "data/1-a.csv")
    assert copy.version == "sha256:" + hashlib.sha256(written.read_bytes()).hexdigest()
    assert log[2].refs[0].uri.endswith(f"?v=r3.{log[2].lineage}")  # pinned to itself


def test_each_write_records_who_made_what_it_made(
    content: Content, tmp_path: Path
) -> None:
    content.create_project("Alpha", actor=LOCAL)
    artifact = tmp_path / "out.json"
    artifact.write_text("{}")
    content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    content.save_experiment(1, 1, "First", [("out", "file", artifact)], actor=LOCAL)
    project = content.projects.get(1)
    base = f"isd://{project.uuid}"
    with project.store.read() as db:
        dataset = db.execute("SELECT version FROM datasets").fetchone()[0]
        digest = db.execute("SELECT hash FROM artifacts").fetchone()[0]
    saved = project.store.version  # the revision of the experiment and its artifact
    copy = datafiles.hash_file(project.folder / "data" / "1-a.csv")
    expected: list[tuple[str, Aspect, str | None, int]] = [
        (f"{base}/", "label", "Alpha", 1),
        (f"{base}/dataset/1", "content", dataset, 2),
        (f"{base}/dataset/1", "label", "a.csv", 2),
        (f"{base}/file/data%2F1-a.csv", "content", copy, 2),
        (f"{base}/experiment/1", "details", saved, 3),
        (f"{base}/experiment/1", "label", "First", 3),
        (f"{base}/artifact/1", "details", saved, 3),
        (f"{base}/artifact/1", "label", "out", 3),
    ]
    # The file existed before it was registered: who wrote it is not known.
    assert project.store.makers([(f"{base}/artifact/1", "content", digest)]) == [None]
    answers = project.store.makers([(r, a, v) for r, a, v, _ in expected])
    assert [(a.rev, a.actor) if a else None for a in answers] == [
        (rev, {"kind": "local"}) for *_, rev in expected
    ]
    with project.store.read() as db:
        assert db.execute("SELECT COUNT(*) FROM made").fetchone()[0] == len(expected)


def test_a_jobs_own_output_is_made_by_the_job(content: Content, tmp_path: Path) -> None:
    """A job of Studio's wrote the file, so its content has a maker (ADR 0006, section 4):
    Studio, under the operation that tells a job's output from Studio's other writes. The
    name is not Studio's choice, so who set the label is left unknown."""
    content.create_project("Alpha", actor=LOCAL)
    content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    written = tmp_path / "probe.json"
    written.write_text("{}")
    content.save_experiment(1, 1, "Probe", [("out", "probe", written)], actor=STUDIO)
    project = content.projects.get(1)
    base = f"isd://{project.uuid}"
    with project.store.read() as db:
        digest = db.execute("SELECT hash FROM artifacts").fetchone()[0]
    saved = project.store.version
    answers = project.store.makers(
        [
            (f"{base}/artifact/1", "content", digest),
            (f"{base}/artifact/1", "details", saved),
            (f"{base}/experiment/1", "details", saved),
            (f"{base}/artifact/1", "label", "out"),
            (f"{base}/experiment/1", "label", "Probe"),
        ]
    )
    assert [(a.actor, a.studio) if a else None for a in answers] == [
        ({"kind": "studio"}, "job")
    ] * 3 + [None, None]
    last = revisions(content, 1)[-1]
    assert (last.op, last.actor.kind) == ("jobs.finish", "studio")


def test_ids_belong_to_the_project(content: Content) -> None:
    content.create_project("A", actor=LOCAL)
    content.create_project("B", actor=LOCAL)
    first = content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    second = content.import_dataset(2, filename="b.csv", text=CSV, actor=LOCAL)
    assert first["id"] == 1 and second["id"] == 1  # version 1.0 would have said 2
    assert content.records(2, 1)[0]["id"] == "r1"
    with pytest.raises(v1.NotFound, match="Dataset 2 does not exist in project 2"):
        content.records(2, 2)


def test_a_dataset_has_a_version_a_copy_in_the_folder_and_positions_from_1(
    content: Content, parent: Path
) -> None:
    content.create_project("Alpha", actor=LOCAL)
    content.import_dataset(
        1, filename="train.csv", text=CSV, target_column="target", actor=LOCAL
    )
    project = content.projects.get(1)
    with project.store.read() as db:
        row = db.execute("SELECT * FROM datasets").fetchone()
        positions = [
            r[0] for r in db.execute("SELECT position FROM records ORDER BY position")
        ]
    assert positions == [1, 2, 3, 4]
    assert row["version"] == dataset_fingerprint(content.records(1, 1))
    assert row["file"] == "data/1-train.csv" and row["created"]
    text = (parent / "Alpha" / "data" / "1-train.csv").read_text()
    assert text.splitlines()[0] == "id,sequence,target,group,split"
    assert '"r,4",ACGUACGU,0.25,,' in text


def test_an_artifact_inside_the_folder_is_the_projects_and_one_outside_is_external(
    content: Content, parent: Path, tmp_path: Path
) -> None:
    content.create_project("Alpha", actor=LOCAL)
    content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    folder = (parent / "Alpha").resolve()
    (folder / "results").mkdir()
    inside = folder / "results" / "probe.json"
    inside.write_text('{"a": 1}')
    hidden = folder / ".isd" / "secret"
    hidden.write_text("x")
    outside = tmp_path / "elsewhere.txt"
    outside.write_text("y")
    content.save_experiment(
        1,
        1,
        "E",
        [("in", "probe", inside), ("hid", "file", hidden), ("out", "file", outside)],
        actor=LOCAL,
    )
    with content.projects.get(1).store.read() as db:
        rows = {r["name"]: dict(r) for r in db.execute("SELECT * FROM artifacts")}
    assert (rows["in"]["storage"], rows["in"]["path"]) == (
        "project",
        "results/probe.json",
    )
    assert (rows["hid"]["storage"], rows["hid"]["path"]) == ("external", str(hidden))
    assert (rows["out"]["storage"], rows["out"]["path"]) == (
        "external",
        str(outside.resolve()),
    )
    assert all(
        r["state"] == "present" and r["hash"].startswith("sha256:")
        for r in rows.values()
    )
    found = content.project(1)["experiments"][0]["artifacts"]  # type: ignore[index]
    assert [a["path"] for a in found] == [
        str(inside),
        str(hidden),
        str(outside.resolve()),
    ]
    assert content.artifact(1, 1)["path"] == str(inside)


def test_listing_shows_a_project_of_version_1_without_migrating_it_and_hides_forgotten_ones(
    content: Content, tmp_path: Path, parent: Path
) -> None:
    data = build_v1(content.projects.data_dir, tmp_path / "outside")
    assert [p["name"] for p in content.list_projects()] == [
        "Alpha",
        "Beta: the sequel / part 2",
        "Alpha",
    ]
    assert list(parent.iterdir()) == []
    content.create_project(
        "New one", actor=LOCAL
    )  # a project of version 2.0 has the next integer
    assert [p["id"] for p in content.list_projects()] == [
        *sorted(data.ids[k] for k in ("alpha", "beta", "twin")),
        4,
    ]
    content.project(data.ids["beta"])  # a project is forgotten once it is a folder
    content.projects.forget(data.ids["beta"])
    assert data.ids["beta"] not in [p["id"] for p in content.list_projects()]
    with pytest.raises(v1.NotFound):
        content.project(data.ids["beta"])


def test_the_first_use_of_a_project_of_version_1_migrates_it_and_nothing_is_lost(
    content: Content, tmp_path: Path, parent: Path
) -> None:
    data = build_v1(content.projects.data_dir, tmp_path / "outside")
    alpha, csv_set = data.ids["alpha"], data.ids["csv_set"]
    old_records = v1.records(alpha, csv_set)
    old_source = v1.dataset_source(alpha, csv_set)
    old_datasets = [
        (d["id"], d["name"], d["record_count"]) for d in _datasets(v1.project(alpha))
    ]
    old_probe = Path(str(v1.artifact(alpha, data.ids["artifact_probe"])["path"]))
    before = tree_hashes(data.data_dir / "artifacts")
    assert content.records(alpha, csv_set) == old_records
    assert content.dataset_source(alpha, csv_set) == old_source
    assert [
        (d["id"], d["name"], d["record_count"])
        for d in _datasets(content.project(alpha))
    ] == old_datasets
    moved = Path(str(content.artifact(alpha, data.ids["artifact_probe"])["path"]))
    assert moved == (parent / "Alpha").resolve() / "results" / "probe-xyz.json"
    assert moved.read_bytes() == old_probe.read_bytes()
    assert tree_hashes(data.data_dir / "artifacts") == before
    assert (
        content.create_project("After", actor=LOCAL)["id"] == 4
    )  # the integers go on from 1.0's


def test_a_write_on_a_project_another_service_owns_is_refused_and_a_read_is_not(
    content: Content, private_data_directory: Path
) -> None:
    content.create_project("Alpha", actor=LOCAL)
    content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    other = Content(Projects(private_data_directory))
    try:
        assert other.records(1, 1) == content.records(1, 1)
        assert other.project(1)["name"] == "Alpha"
        for write in (
            lambda: other.import_dataset(1, filename="b.csv", text=CSV, actor=LOCAL),
            lambda: other.save_experiment(1, 1, "E", [], actor=LOCAL),
        ):
            # ``NotOwner``, which says who and on which port: forwarding will need it.
            with pytest.raises(NotOwner) as refused:
                write()
            assert refused.value.code == "open_elsewhere"
        assert [r.op for r in revisions(content, 1)] == [
            "projects.create",
            "datasets.import",
        ]
    finally:
        other.close()


@pytest.mark.skipif(
    sys.platform == "win32" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="needs an account that permissions apply to",
)
def test_a_write_on_a_project_that_can_only_be_read_says_why(
    content: Content, parent: Path
) -> None:
    content.create_project("Alpha", actor=LOCAL)
    content.projects.close()
    isd = parent / "Alpha" / ".isd"
    isd.chmod(0o555)
    try:
        with pytest.raises(StoreReadOnly) as refused:
            content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    finally:
        isd.chmod(0o755)
    assert (refused.value.reason, refused.value.code) == ("read_only_folder",) * 2
    assert refused.value.name == "Alpha"


def test_a_project_whose_folder_is_gone_is_not_found_and_says_where_it_was(
    content: Content, parent: Path
) -> None:
    content.create_project("Alpha", actor=LOCAL)
    content.projects.close()
    shutil.rmtree(parent / "Alpha")
    with pytest.raises(v1.NotFound) as refused:
        content.project(1)
    assert str((parent / "Alpha").resolve()) in str(refused.value)  # where it was
    assert getattr(refused.value.__cause__, "code", None) == "project_missing"


def test_the_database_of_version_1_gets_only_registry_rows(
    content: Content, tmp_path: Path
) -> None:
    data = build_v1(content.projects.data_dir, tmp_path / "outside")
    before = _v1_rows(data)
    content.records(data.ids["alpha"], data.ids["csv_set"])
    content.create_project("New", actor=LOCAL)
    after = _v1_rows(data)
    assert {k: v for k, v in after.items() if k != "projects"} == {
        k: v for k, v in before.items() if k != "projects"
    }
    assert (
        after["projects"][: len(before["projects"])] == before["projects"]
    )  # only a row is added


def _v1_rows(data: V1Data) -> dict[str, list[tuple[object, ...]]]:
    with closing(sqlite3.connect(data.workspace_db)) as db:
        return {
            table: [
                tuple(r) for r in db.execute(f"SELECT * FROM {table} ORDER BY 1, 2")
            ]
            for table in ("projects", "datasets", "records", "experiments", "artifacts")
        }


def _datasets(shown: dict[str, object]) -> list[dict[str, Any]]:
    datasets = shown["datasets"]
    assert isinstance(datasets, list)
    return datasets


# The folder for projects cannot be written -------------------------------------------------


def _unwritable_folder(
    kind: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Path:
    """A folder for projects that cannot be used, three ways; its name is what the message
    must give. One that was chosen and is not there is refused before this, as missing."""
    if kind == "a file in the way":
        blocker = tmp_path / "blocker"
        blocker.write_text("not a folder")
        return blocker / "inside"
    if kind == "read-only":
        if os.name == "nt" or os.geteuid() == 0:
            pytest.skip("permissions do not apply here")
        locked = tmp_path / "read-only"
        locked.mkdir()
        locked.chmod(0o500)
        return locked
    full = tmp_path / "full-disk"
    full.mkdir()

    def no_room(parent: Path, *_: object) -> Path:
        raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC), str(parent))

    monkeypatch.setattr(projects_module, "unique_folder", no_room)
    return full


@pytest.mark.parametrize("kind", ["a file in the way", "read-only", "disk full"])
def test_a_folder_for_projects_that_cannot_be_written_is_named_and_nothing_is_made(
    content: Content,
    tmp_path: Path,
    parent: Path,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
) -> None:
    """Before: the raw ``OSError`` left ``create_project``, a 500 with no body, which the
    desktop showed as a failure to read JSON."""
    broken = _unwritable_folder(kind, tmp_path, monkeypatch)
    Registry(content.projects.data_dir).set_migration_parent(broken)
    try:
        with pytest.raises(ProjectsFolderError) as refused:
            content.create_project("Whale songs", actor=LOCAL)
        message = str(refused.value)
        assert str(broken) in message  # which folder
        assert (
            "ISD_STUDIO_PROJECTS_DIR" in message and "desktop" in message
        )  # what to do
        assert isinstance(refused.value.__cause__, OSError)
        assert refused.value.folder == broken
        assert content.list_projects() == []  # and nothing was registered
        if kind == "disk full":
            assert "disk is full" in message
        monkeypatch.undo()  # the folder can be written again, or another is chosen
        Registry(content.projects.data_dir).set_migration_parent(parent)
        assert content.create_project("Whale songs", actor=LOCAL) == {
            "id": 1,
            "name": "Whale songs",
        }
    finally:
        if kind == "read-only":
            broken.chmod(0o700)


@pytest.mark.parametrize("name", [".isd/studio.sqlite3", "registry"])
def test_a_database_that_studio_keeps_cannot_be_an_artifact(
    content: Content, parent: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """Hashing it would close a descriptor of it, and that drops SQLite's locks."""
    content.create_project("A", actor=LOCAL)
    content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    database = parent / "A" / name
    if name == "registry":
        database = content.projects.data_dir / "workspace.sqlite3"
    hashed: list[Path] = []
    monkeypatch.setattr(content_module, "hash_file", hashed.append)
    with pytest.raises(ValueError, match="database"):
        content.save_experiment(1, 1, "run", [("mine", "file", database)], actor=LOCAL)
    assert hashed == []
    assert revisions(content, 1)[-1].op != "experiments.create"


def test_a_file_in_the_way_of_the_folder_for_projects_is_the_one_named(
    content: Content, tmp_path: Path
) -> None:
    """The system names the folder it was making; the person has to move the file."""
    blocker = tmp_path / "blocker"
    blocker.write_text("not a folder")
    for chosen in (blocker, blocker / "deeper" / "projects"):
        Registry(content.projects.data_dir).set_migration_parent(chosen)
        with pytest.raises(ProjectsFolderError) as refused:
            content.create_project("Whale songs", actor=LOCAL)
        assert f"({blocker.resolve()} is a file, not a folder)" in str(refused.value)


@pytest.mark.parametrize("number", [errno.ENOSPC, errno.EDQUOT], ids=["disk", "quota"])
def test_a_folder_for_projects_that_cannot_be_made_for_want_of_room_says_so(
    content: Content, monkeypatch: pytest.MonkeyPatch, number: int
) -> None:
    def no_room(parent: Path, **_: object) -> None:
        raise OSError(number, os.strerror(number), str(parent))

    monkeypatch.setattr(content_module, "ready_projects_folder", no_room)
    with pytest.raises(ProjectsFolderError) as refused:
        content.create_project("Whale songs", actor=LOCAL)
    assert "(the disk is full or the account's quota is used up)" in str(refused.value)


@pytest.mark.parametrize("by", ["in Studio", "with the variable"])
def test_a_chosen_folder_for_projects_that_is_not_there_is_not_made(
    private_data_directory: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    by: str,
) -> None:
    """Its drive may not be connected: a folder made in its place would be a second, empty
    projects folder."""
    chosen = tmp_path / "drive" / "Projects"
    if by == "in Studio":
        Registry(private_data_directory).set_migration_parent(chosen)
    else:
        monkeypatch.setenv("ISD_STUDIO_PROJECTS_DIR", str(chosen))
    content = Content(Projects(private_data_directory))
    try:
        with pytest.raises(ProjectsFolderMissing) as refused:
            content.create_project("Whale songs", actor=LOCAL)
        error = refused.value
        assert (error.code, error.name) == ("projects_folder_missing", "Whale songs")
        assert error.folder == content.projects.migration_parent()
        assert not chosen.parent.exists() and content.list_projects() == []
        chosen.mkdir(parents=True)  # the drive is connected again
        assert content.create_project("Whale songs", actor=LOCAL)["id"] == 1
    finally:
        content.close()


def test_the_default_folder_for_projects_is_made_for_the_first_one(
    private_data_directory: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    default = tmp_path / "home" / "ISD Studio Projects"
    monkeypatch.delenv("ISD_STUDIO_PROJECTS_DIR")
    monkeypatch.setattr("isd_studio.paths.default_projects_directory", lambda: default)
    content = Content(Projects(private_data_directory))
    try:
        content.create_project("Whale songs", actor=LOCAL)
        assert (default / "Whale songs").is_dir()
    finally:
        content.close()


# Hashing and writing the CSV happen before the write transaction -----------------------


def _store_is_free(project: Any) -> bool:
    """Whether another connection could start a write on the project's store now."""
    db = sqlite3.connect(project.folder / ".isd" / "studio.sqlite3", timeout=0.2)
    try:
        db.execute("BEGIN IMMEDIATE")
        db.execute("ROLLBACK")
        return True
    except sqlite3.OperationalError:
        return False
    finally:
        db.close()


def test_artifacts_are_hashed_and_the_csv_is_written_before_the_write_transaction(
    content: Content, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Before both ran inside the transaction, which holds the project's store: a big
    dataset or many large artifacts kept every other write waiting for as long."""
    content.create_project("A", actor=LOCAL)
    project = content.projects.get(1)
    artifact = tmp_path / "out.json"
    artifact.write_text("{}")
    seen: list[tuple[str, bool]] = []
    real_hash, real_stage = datafiles.hash_file, datafiles.stage_csv

    def hashing(path: Path) -> str:
        seen.append(("hash", _store_is_free(project)))
        return real_hash(path)

    def staging(folder: Path, rows: Any) -> Path:
        seen.append(("csv", _store_is_free(project)))
        return real_stage(folder, rows)

    monkeypatch.setattr("isd_studio.workspace.content.hash_file", hashing)
    monkeypatch.setattr("isd_studio.workspace.content.stage_csv", staging)
    content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    content.save_experiment(1, 1, "E", [("out", "file", artifact)], actor=LOCAL)
    # The CSV and its hash for the import, then the hash of the artifact.
    assert seen == [("csv", True), ("hash", True), ("hash", True)]


@pytest.mark.parametrize("change", ["size", "modification time"])
def test_a_file_that_changed_after_it_was_hashed_is_hashed_again_inside_the_transaction(
    content: Content, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, change: str
) -> None:
    content.create_project("A", actor=LOCAL)
    content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    artifact = tmp_path / "out.json"
    artifact.write_text("first")
    real_hash = datafiles.hash_file
    hashed: list[str] = []

    def hashing(path: Path) -> str:
        digest = real_hash(path)
        hashed.append(digest)
        if len(hashed) == 1:  # changed while the transaction was about to start
            if change == "size":
                path.write_text("second, and longer")
            else:
                path.write_text("FIRST")  # the same size
                os.utime(path, ns=(2_000_000_000_000_000_000,) * 2)
        return digest

    monkeypatch.setattr("isd_studio.workspace.content.hash_file", hashing)
    content.save_experiment(1, 1, "E", [("out", "file", artifact)], actor=LOCAL)
    with content.projects.get(1).store.read() as db:
        stored = db.execute("SELECT hash FROM artifacts").fetchone()[0]
    assert len(hashed) == 2 and stored == real_hash(artifact) != hashed[0]


def test_a_file_that_did_not_change_is_hashed_once(
    content: Content, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    content.create_project("A", actor=LOCAL)
    content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    artifact = tmp_path / "out.json"
    artifact.write_text("{}")
    real_hash, hashed = datafiles.hash_file, []

    def hashing(path: Path) -> str:
        hashed.append(path)
        return real_hash(path)

    monkeypatch.setattr("isd_studio.workspace.content.hash_file", hashing)
    content.save_experiment(1, 1, "E", [("out", "file", artifact)] * 2, actor=LOCAL)
    assert len(hashed) == 2  # once for each of the two entries, and not again


@pytest.mark.parametrize("point", ["before the file is named", "after it is named"])
def test_a_dataset_that_is_not_made_leaves_no_file_in_data(
    content: Content, monkeypatch: pytest.MonkeyPatch, point: str
) -> None:
    content.create_project("A", actor=LOCAL)
    project = content.projects.get(1)
    before = len(revisions(content, 1))

    def boom(*_: object, **__: object) -> Any:
        raise RuntimeError("the transaction failed")

    if point == "before the file is named":
        monkeypatch.setattr("isd_studio.workspace.content.dataset_file", boom)
    else:
        monkeypatch.setattr(Transaction, "changed", boom)
    with pytest.raises(RuntimeError, match="transaction failed"):
        content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    assert list((project.folder / "data").iterdir()) == []  # not even a temporary one
    assert len(revisions(content, 1)) == before
    with project.store.read() as db:
        assert db.execute("SELECT count(*) FROM datasets").fetchone()[0] == 0


@pytest.mark.skipif(
    sys.platform == "win32" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="permissions do not apply here",
)
def test_an_artifact_that_is_there_and_cannot_be_read_is_registered_missing_with_a_warning(
    content: Content, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    content.create_project("A", actor=LOCAL)
    content.import_dataset(1, filename="a.csv", text=CSV, actor=LOCAL)
    locked = tmp_path / "locked.bin"
    locked.write_bytes(b"secret")
    locked.chmod(0)
    try:
        with caplog.at_level(logging.WARNING, logger=content_module.__name__):
            key, ids = content.save_experiment(
                1, 1, "E", [("locked", "file", locked)], actor=LOCAL
            )
    finally:
        locked.chmod(0o600)
    assert (key, ids) == (1, [1])
    with content.projects.get(1).store.read() as db:
        row = db.execute("SELECT state, hash, storage FROM artifacts").fetchone()
    assert (row["state"], row["hash"], row["storage"]) == ("missing", None, "external")
    assert any("Could not read" in r.getMessage() for r in caplog.records)


def test_several_requests_on_a_project_of_version_1_migrate_it_once(
    content: Content, tmp_path: Path, parent: Path
) -> None:
    import threading

    data = build_v1(content.projects.data_dir, tmp_path / "outside")
    answers: list[object] = []
    errors: list[BaseException] = []
    barrier = threading.Barrier(6)

    def ask() -> None:
        try:
            barrier.wait()
            answers.append(content.records(data.ids["alpha"], data.ids["csv_set"]))
        except BaseException as exc:  # noqa: BLE001 - reported below
            errors.append(exc)

    threads = [threading.Thread(target=ask) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(120)
    assert errors == [] and len(answers) == 6 and all(a == answers[0] for a in answers)
    assert sorted(p.name for p in parent.iterdir()) == ["Alpha"]
    assert [e.project_id for e in content.projects.entries()] == [data.ids["alpha"]]


# A store that is closed between the look and the read ---------------------------------

READS: list[tuple[str, Callable[[Content], object]]] = [
    ("project", lambda content: content.project(1)),
    ("records", lambda content: content.records(1, 1)),
    ("dataset_source", lambda content: content.dataset_source(1, 1)),
    ("artifact", lambda content: content.artifact(1, 1)),
]
EACH_READ = pytest.mark.parametrize(
    "read", [read for _, read in READS], ids=[name for name, _ in READS]
)


def a_project_with_a_dataset_and_an_artifact(content: Content, work: Path) -> None:
    out = work / "out.json"
    out.write_text("{}")
    content.create_project("Alpha", actor=LOCAL)
    content.import_dataset(
        1, filename="a.csv", text=CSV, target_column="target", actor=LOCAL
    )
    content.save_experiment(1, 1, "First", [("out", "file", out)], actor=LOCAL)
    content.projects.close()


def after_the_first_open(
    monkeypatch: pytest.MonkeyPatch, happens: Callable[[Content, int], object]
) -> list[int]:
    """``happens`` to the project once, between the first look at it and its read, as
    another request would do it. The list counts the looks."""
    real = Content._open
    looks: list[int] = []

    def opened(self: Content, project_id: int, **given: Any) -> Any:
        project = real(self, project_id, **given)
        looks.append(project_id)
        if len(looks) == 1:
            happens(self, project_id)
        return project

    monkeypatch.setattr(Content, "_open", opened)
    return looks


@EACH_READ
def test_a_read_of_a_database_that_another_request_found_replaced_reads_the_new_one(
    content: Content,
    parent: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    read: Callable[[Content], object],
) -> None:
    a_project_with_a_dataset_and_an_artifact(content, tmp_path)
    database = parent / "Alpha" / ".isd" / "studio.sqlite3"
    backup = database.read_bytes()
    expected = read(content)
    content.import_dataset(1, filename="later.csv", text=CSV, actor=LOCAL)
    content.projects.close()
    before = content.projects.get(1)

    def restored_and_opened_by_another(self: Content, project_id: int) -> None:
        database.write_bytes(backup)  # over the open project
        assert self.projects.use(project_id) is not before  # closed, and opened anew
        assert before.store.read_only_reason is not None

    looks = after_the_first_open(monkeypatch, restored_and_opened_by_another)
    assert read(content) == expected
    assert looks == [1, 1]


@EACH_READ
def test_a_read_of_a_project_that_another_request_forgot_says_that_it_is_not_there(
    content: Content,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    read: Callable[[Content], object],
) -> None:
    a_project_with_a_dataset_and_an_artifact(content, tmp_path)
    looks = after_the_first_open(
        monkeypatch, lambda self, project_id: self.projects.forget(project_id)
    )
    with pytest.raises(v1.NotFound) as refused:
        read(content)
    assert looks == [1]  # the second look found no project to hand out
    monkeypatch.undo()
    with pytest.raises(v1.NotFound) as afresh:
        read(content)
    assert str(refused.value) == str(afresh.value)


def test_a_read_is_asked_twice_and_no_more_and_a_write_once(
    content: Content, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    a_project_with_a_dataset_and_an_artifact(content, tmp_path)
    real = Content._open
    looks: list[int] = []

    def always_closed(self: Content, project_id: int, **given: Any) -> Any:
        project = real(self, project_id, **given)
        looks.append(project_id)
        project.store.close()
        return project

    monkeypatch.setattr(Content, "_open", always_closed)
    with pytest.raises(StoreReadOnly) as refused:
        content.records(1, 1)
    assert refused.value.code == "closed" and looks == [1, 1]
    looks.clear()
    with pytest.raises(StoreReadOnly) as refused:
        content.import_dataset(1, filename="b.csv", text=CSV, actor=LOCAL)
    assert refused.value.code == "closed" and looks == [1]


@EACH_READ
def test_a_read_that_a_shutdown_overtakes_opens_nothing_again(
    content: Content,
    private_data_directory: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    read: Callable[[Content], object],
) -> None:
    a_project_with_a_dataset_and_an_artifact(content, tmp_path)
    looks = after_the_first_open(monkeypatch, lambda self, _: self.shutdown())
    with pytest.raises(ProjectError) as refused:
        read(content)
    assert refused.value.code == "studio_closing" and looks == [1]
    other = Projects(private_data_directory)
    try:
        assert other.get(1).owner
    finally:
        other.close()


def test_a_project_of_version_1_is_not_migrated_after_a_shutdown(
    content: Content, tmp_path: Path, parent: Path
) -> None:
    data = build_v1(content.projects.data_dir, tmp_path / "outside")
    content.shutdown()
    with pytest.raises(ProjectError) as refused:
        content.project(data.ids["alpha"])
    assert refused.value.code == "studio_closing"
    assert list(parent.iterdir()) == []


def test_a_moved_project_keeps_version_1s_numbers_though_it_was_not_the_first(
    content: Content, tmp_path: Path
) -> None:
    """Numbers are per project now, and were one sequence for all projects in version 1.0.
    What a script or a note names keeps its number; only what is made after the move is
    numbered within the project."""
    data = build_v1(content.projects.data_dir, tmp_path / "outside")
    beta, beta_set = data.ids["beta"], data.ids["beta_set"]
    head = tmp_path / "outside" / "beta.json"
    head.write_text("{}", encoding="utf-8")
    experiment, artifacts = v1.save_experiment(
        beta, beta_set, "Beta probe", [("head", "probe", head)]
    )
    assert min(beta_set, experiment, artifacts[0]) > 1  # or renumbering would pass too

    def numbers(shown: dict[str, object]) -> object:
        experiments = shown["experiments"]
        assert isinstance(experiments, list)
        return (
            [d["id"] for d in _datasets(shown)],
            [
                (e["id"], e["dataset_id"], [a["id"] for a in e["artifacts"]])
                for e in experiments
            ],
        )

    before = numbers(v1.project(beta))
    assert numbers(content.project(beta)) == before  # the first use moves it
    assert content.records(beta, beta_set)
    added = content.import_dataset(beta, filename="more.csv", text=CSV, actor=LOCAL)
    assert added["id"] == beta_set + 1  # no number is used twice
