"""Run records: ``.isd/runs/<id>/`` (ADR 0003, section 6)."""

import json
import os
import shutil
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from durable_calls import recorded

from isd_studio.workspace import runs as runs_module
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.runs import (
    Ending,
    ModelPin,
    Pin,
    RunError,
    RunOver,
    Runs,
    UnknownRun,
)
from isd_workspace_protocol.state import Actor

PERSON = Actor(kind="person")
AGENT = Actor(kind="agent", session="s1")
SHA = "sha256:" + "a" * 64


def no_hazard(folder: Path) -> list[Hazard]:
    return []


@pytest.fixture
def work(tmp_path: Path) -> Path:
    path = tmp_path / "work"
    path.mkdir()
    return path


@pytest.fixture
def projects(tmp_path: Path) -> Iterator[Projects]:
    service = Projects(tmp_path / "data", port=4100, detector=no_hazard)
    yield service
    service.close()


@pytest.fixture
def project(projects: Projects, work: Path) -> Project:
    return projects.create("Lab", work)


@pytest.fixture
def runs(project: Project) -> Runs:
    return Runs(project)


def record_on_disk(project: Project, run_id: str) -> dict[str, Any]:
    path = project.folder / ".isd" / "runs" / run_id / "run.json"
    document: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return document


def started(runs: Runs) -> str:
    run_id = runs.create("models.predict", actor=PERSON).id
    runs.start(run_id)
    return run_id


def tree(folder: Path) -> dict[str, bytes | None]:
    return {
        path.relative_to(folder).as_posix(): path.read_bytes()
        if path.is_file()
        else None
        for path in sorted(folder.rglob("*"))
    }


def link(target: Path, name: Path) -> None:
    try:
        name.symlink_to(target, target_is_directory=target.is_dir())
    except OSError:
        pytest.skip("this account may not make links")


# A run from queued to ended ------------------------------------------------------------


def test_a_run_is_recorded_as_it_is_queued_begun_and_ended(
    project: Project, runs: Runs
) -> None:
    base = f"isd://{project.uuid}"
    queued = runs.create(
        "models.train_probe",
        actor=AGENT,
        job=12,
        inputs=[Pin(uri=f"{base}/dataset/7?v={SHA}")],
        models=[
            ModelPin(uri="isd:model/10M-Alpha?v=abc123", runtime_revision="def456")
        ],
        code=[Pin(uri=f"{base}/file/analysis%2Fprobe.py?v={SHA}")],
        config={"parameters": {"epochs": 3}, "device": "cpu", "seed": 42},
    )
    document = record_on_disk(project, queued.id)
    assert document == queued.model_dump()
    assert document["queued"]
    assert (document["status"], document["started"], document["finished"]) == (
        "queued",
        None,
        None,
    )
    assert document["actor"] == {"kind": "agent", "session": "s1"}
    assert (document["kind"], document["replayable"], document["job"]) == (
        "job",
        True,
        12,
    )
    assert runs.result(queued.id) is None

    running = runs.start(queued.id)
    assert running.status == "running" and running.started is not None
    with runs.log(queued.id, "stdout.txt") as log:
        log.write(b"epoch 1\n")
    with runs.log(queued.id, "stdout.txt") as log:
        log.write(b"epoch 2\n")

    made = Pin(uri=f"{base}/artifact/31?v={SHA}")
    ended = runs.finish(queued.id, "succeeded", result={"loss": 0.1}, outputs=[made])
    assert record_on_disk(project, queued.id) == ended.model_dump()
    assert (ended.status, ended.progress, ended.result, ended.logs) == (
        "succeeded",
        1.0,
        "result.json",
        ["stdout.txt"],
    )
    assert ended.outputs == [made] and ended.finished is not None
    assert ended.started == running.started
    assert runs.result(queued.id) == {"loss": 0.1}
    folder = project.folder / ".isd" / "runs" / queued.id
    assert (folder / "stdout.txt").read_bytes() == b"epoch 1\nepoch 2\n"
    assert sorted(os.listdir(folder)) == ["result.json", "run.json", "stdout.txt"]
    assert runs.read(queued.id) == ended


def test_the_runs_are_listed_oldest_first_and_an_unfinished_create_is_not_one(
    project: Project, runs: Runs
) -> None:
    assert runs.ids() == []
    made = [runs.create("models.predict", actor=PERSON).id for _ in range(3)]
    folder = project.folder / ".isd" / "runs"
    (folder / ("7" + "Z" * 25)).mkdir()  # no run.json: the create did not finish
    (folder / "notes").mkdir()
    assert runs.ids() == made


@pytest.mark.parametrize("ending", ["failed", "cancelled"])
def test_a_queued_run_can_end_without_having_begun(runs: Runs, ending: Ending) -> None:
    run_id = runs.create("models.predict", actor=PERSON).id
    ended = runs.finish(run_id, ending, message="why")
    assert (ended.status, ended.started, ended.result, ended.message) == (
        ending,
        None,
        None,
        "why",
    )


def test_a_run_changes_only_forwards(project: Project, runs: Runs) -> None:
    queued = runs.create("models.predict", actor=PERSON).id
    with pytest.raises(RunOver):
        runs.finish(queued, "succeeded", result=1)
    runs.start(queued)
    with pytest.raises(RunOver):
        runs.start(queued)
    runs.finish(queued, "cancelled")
    before = record_on_disk(project, queued)
    refused: list[Callable[[], object]] = [
        lambda: runs.start(queued),
        lambda: runs.finish(queued, "succeeded", result=1),
        lambda: runs.finish(queued, "failed"),
    ]
    for again in refused:
        with pytest.raises(RunOver):
            again()
    assert record_on_disk(project, queued) == before
    assert not (project.folder / ".isd" / "runs" / queued / "result.json").exists()
    with pytest.raises(ValueError, match="does not end as"):
        runs.finish(queued, "queued")  # type: ignore[arg-type]


# What is refused before anything is written --------------------------------------------


@pytest.mark.parametrize(
    "uri",
    [
        "isd://{uuid}/dataset/7",
        "isd://{uuid}/file/a.py",
        "isd:model/10M-Alpha",
        "isd://{uuid}/selection/current",
        "dataset 7",
        "/home/me/data.csv",
    ],
)
def test_a_reference_that_is_not_pinned_is_not_recorded(
    project: Project, runs: Runs, uri: str
) -> None:
    pin = Pin(uri=uri.format(uuid=project.uuid))
    with pytest.raises(ValueError):  # RefError is one
        runs.create("models.predict", actor=PERSON, inputs=[pin])
    with pytest.raises(ValueError):
        runs.create("models.predict", actor=PERSON, code=[pin])
    with pytest.raises(ValueError):
        model = ModelPin(uri=pin.uri, runtime_revision="r")
        runs.create("models.predict", actor=PERSON, models=[model])
    assert runs.ids() == []
    run_id = started(runs)
    with pytest.raises(ValueError):
        runs.finish(run_id, "succeeded", result=1, outputs=[pin])
    assert runs.read(run_id).status == "running" and runs.result(run_id) is None


def test_a_reference_that_has_no_versions_is_recorded_as_it_is(
    project: Project, runs: Runs
) -> None:
    job = Pin(uri=f"isd://{project.uuid}/job/3")
    frozen = Pin(uri=f"isd://{project.uuid}/selection/01JF6M3Z0000000000000000AB")
    made = runs.create("bench.compare", actor=PERSON, inputs=[job, frozen])
    assert made.inputs == [job, frozen]


def test_a_success_records_its_result(runs: Runs) -> None:
    run_id = started(runs)
    with pytest.raises(ValueError, match="records its result"):
        runs.finish(run_id, "succeeded")
    assert runs.read(run_id).status == "running"
    runs.finish(run_id, "succeeded", result=None)
    assert (runs.read(run_id).result, runs.result(run_id)) == ("result.json", None)


def test_text_that_a_file_cannot_hold_leaves_nothing_behind(
    project: Project, runs: Runs
) -> None:
    """A file name that is not text reaches Python as a lone surrogate."""
    name = "model-\udcff.pt"
    with pytest.raises(ValueError):  # UnicodeEncodeError is one
        runs.create("models.predict", actor=PERSON, config={"file": name})
    runs_folder = project.folder / ".isd" / "runs"
    assert not runs_folder.exists() or list(runs_folder.iterdir()) == []
    run_id = started(runs)
    with pytest.raises(ValueError):
        runs.finish(run_id, "succeeded", result={"file": name})
    assert runs.result(run_id) is None
    made = f"isd://{project.uuid}/artifact/31?v={SHA}"
    with pytest.raises(ValueError):
        output = Pin.model_validate({"uri": made, "label": name})
        runs.finish(run_id, "succeeded", result=1, outputs=[output])
    assert runs.read(run_id).status == "running"
    assert not (project.folder / ".isd" / "runs" / run_id / "result.json").exists()
    ended = runs.finish(run_id, "failed", message=f"no {name}")
    assert ended.message == "no model-\\udcff.pt"
    assert runs.read(run_id).message == ended.message


@pytest.mark.parametrize("value", [float("nan"), {"a": object()}])
def test_a_result_that_is_not_json_is_refused_and_the_run_is_unchanged(
    runs: Runs, value: object
) -> None:
    run_id = started(runs)
    with pytest.raises((ValueError, TypeError)):
        runs.finish(run_id, "succeeded", result=value)
    assert runs.read(run_id).status == "running"
    with pytest.raises((ValueError, TypeError)):
        runs.create("models.predict", actor=PERSON, config={"x": value})
    assert runs.ids() == [run_id]


@pytest.mark.parametrize("run_id", ["../../project", "..", "", "a" * 26])
def test_an_id_that_is_not_a_run_names_nothing(
    project: Project, runs: Runs, run_id: str
) -> None:
    runs.create("models.predict", actor=PERSON)
    before = tree(project.folder / ".isd" / "runs")
    for use in (
        lambda: runs.read(run_id),
        lambda: runs.result(run_id),
        lambda: runs.start(run_id),
        lambda: runs.log(run_id, "stdout.txt"),
    ):
        with pytest.raises(UnknownRun) as refused:
            use()
        assert refused.value.code == "run_unknown"
    assert tree(project.folder / ".isd" / "runs") == before


def test_a_log_has_one_of_two_names(runs: Runs) -> None:
    run_id = started(runs)
    for name in ("run.json", "../../project.json", "x.txt"):
        with pytest.raises(ValueError, match="logs are"):
            runs.log(run_id, name)


# Writes that would not be this project's -----------------------------------------------


def use_it(runs: Runs, run_id: str) -> list[Callable[[], object]]:
    return [
        lambda: runs.create("models.predict", actor=PERSON),
        lambda: runs.finish(run_id, "succeeded", result=1),
        lambda: runs.log(run_id, "stdout.txt"),
    ]


def test_only_the_service_that_owns_the_project_writes_its_runs(
    tmp_path: Path, project: Project, runs: Runs
) -> None:
    run_id = started(runs)
    other = Projects(tmp_path / "data", port=4200, detector=no_hazard)
    try:
        theirs = Runs(other.open(project.folder))
        before = tree(project.folder / ".isd" / "runs")
        for use in use_it(theirs, run_id):
            with pytest.raises(RunError) as refused:
                use()
            assert refused.value.code == "open_elsewhere"
        assert tree(project.folder / ".isd" / "runs") == before
        assert theirs.read(run_id).status == "running"  # reading needs no ownership
        assert theirs.ids() == [run_id]
    finally:
        other.close()


def test_a_closed_project_takes_no_run(project: Project, runs: Runs) -> None:
    run_id = started(runs)
    project.close()
    for use in use_it(runs, run_id):
        with pytest.raises(RunError) as refused:
            use()
        assert refused.value.code == "closed"
    assert runs.read(run_id).status == "running"


def test_a_job_that_outlives_its_folder_writes_nothing_where_it_was(
    projects: Projects, project: Project, runs: Runs, work: Path
) -> None:
    run_id = started(runs)
    moved = work / "Lab, moved"
    try:
        project.folder.rename(moved)
    except OSError:
        pytest.skip("this system does not move a folder that is open")
    before = tree(moved / ".isd" / "runs")
    for use in [*use_it(runs, run_id), lambda: runs.read(run_id), runs.ids]:
        with pytest.raises(RunError) as refused:
            use()
        assert refused.value.code == "project_missing"
    assert not project.folder.exists()

    # Another project now stands at the path the first one had.
    second = Projects(work.parent / "data2", port=4300, detector=no_hazard)
    try:
        theirs = second.create("Lab", work)
        assert theirs.folder == project.folder
        for use in [*use_it(runs, run_id), lambda: runs.read(run_id), runs.ids]:
            with pytest.raises(RunError) as refused:
                use()
            assert refused.value.code == "other_project_here"
        assert Runs(theirs).ids() == []
    finally:
        second.close()
    assert tree(moved / ".isd" / "runs") == before


def change_underneath(project: Project, how: str, aside: Path) -> None:
    """Do to the project, behind the service that owns it, what a restore or a copy does."""
    database = project.folder / ".isd" / "studio.sqlite3"
    if how == "database replaced":
        copy = database.with_name("restored.sqlite3")
        shutil.copy(database, copy)
        os.replace(copy, database)
    elif how == "database overwritten":
        database.write_bytes(b"not a database" * 100)
    else:
        folder = project.folder
        original = folder.with_name("Lab, before")
        try:
            folder.rename(original)
        except OSError:
            pytest.skip("this system does not move a folder that is open")
        if how == "folder swapped for a copy":
            shutil.copytree(original, folder, symlinks=True)
        else:
            shutil.copytree(original, aside, symlinks=True)
            link(aside, folder)


@pytest.mark.parametrize("write", ["create", "start", "finish", "log"])
@pytest.mark.parametrize(
    "how",
    [
        "database replaced",
        "database overwritten",
        "folder swapped for a copy",
        "folder swapped for a link to a copy",
    ],
)
def test_no_run_is_written_once_the_project_has_changed_underneath(
    project: Project, runs: Runs, tmp_path: Path, how: str, write: str
) -> None:
    queued = runs.create("models.predict", actor=PERSON).id
    running = started(runs)
    writes: dict[str, Callable[[], object]] = {
        "create": lambda: runs.create("models.predict", actor=PERSON),
        "start": lambda: runs.start(queued),
        "finish": lambda: runs.finish(running, "succeeded", result=1),
        "log": lambda: runs.log(running, "stdout.txt"),
    }
    change_underneath(project, how, tmp_path / "aside")
    before = tree(project.folder / ".isd" / "runs")
    with pytest.raises(RunError) as refused:
        writes[write]()
    assert refused.value.code == "changed_underneath"
    assert tree(project.folder / ".isd" / "runs") == before


def test_closing_the_project_waits_for_a_run_that_is_being_written(
    projects: Projects, project: Project, runs: Runs, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id = started(runs)
    writing, go = threading.Event(), threading.Event()
    write = runs_module._write

    def held(path: Path, text: str) -> None:
        writing.set()
        assert go.wait(10)
        write(path, text)

    monkeypatch.setattr(runs_module, "_write", held)
    ending = threading.Thread(
        target=runs.finish, args=(run_id, "succeeded"), kwargs={"result": 1}
    )
    ending.start()
    assert writing.wait(10)
    closing = threading.Thread(target=projects.close)
    closing.start()
    closing.join(0.2)
    waited = closing.is_alive()  # and so no other service can own the project yet
    go.set()
    ending.join(10)
    closing.join(10)
    assert waited and not closing.is_alive()
    assert record_on_disk(project, run_id)["status"] == "succeeded"


def test_a_record_is_flushed_and_so_are_the_folders_that_name_it(
    project: Project, runs: Runs, monkeypatch: pytest.MonkeyPatch
) -> None:
    def of(kind: str, path: Path) -> tuple[str, int, int]:
        status = os.stat(path)
        return (kind, status.st_dev, status.st_ino)

    with recorded(monkeypatch) as made:
        run_id = runs.create("models.predict", actor=PERSON).id
    isd = project.folder / ".isd"
    folder = isd / "runs" / run_id
    record = folder / "run.json"
    written = [of("file", record), of("replace", record), of("folder", folder)]
    assert made == [*written, of("folder", isd / "runs"), of("folder", isd)]

    with recorded(monkeypatch) as begun:
        runs.start(run_id)
    assert begun == [of("file", record), of("replace", record), of("folder", folder)]


@pytest.mark.parametrize("where", ["isd", "runs", "run"])
def test_no_run_is_read_or_written_through_a_link(
    project: Project, runs: Runs, tmp_path: Path, where: str
) -> None:
    run_id = started(runs)
    root = project.folder / ".isd" / "runs"
    outside = tmp_path / "outside"
    target = {"isd": root.parent, "runs": root, "run": root / run_id}[where]
    shutil.move(target, outside)
    link(outside, target)
    before = tree(outside)
    uses = use_it(runs, run_id)
    uses += [lambda: runs.read(run_id), lambda: runs.result(run_id)]
    if where == "run":
        uses = uses[1:]  # a new run goes into a folder of its own, which is fine
        assert run_id not in runs.ids()
    for use in uses:
        with pytest.raises(RunError) as refused:
            use()
        assert refused.value.code == "run_folder_not_a_folder"
    assert tree(outside) == before


def test_a_file_where_the_runs_go_is_said_and_left(
    project: Project, runs: Runs
) -> None:
    path = project.folder / ".isd" / "runs"
    path.write_bytes(b"not a folder")
    for use in (lambda: runs.create("models.predict", actor=PERSON), runs.ids):
        with pytest.raises(RunError) as refused:
            use()
        assert refused.value.code == "run_folder_not_a_folder"
    assert path.read_bytes() == b"not a folder"


@pytest.mark.parametrize("name", ["run.json", "result.json", "stdout.txt"])
def test_a_file_of_a_run_that_is_a_link_is_not_followed(
    project: Project, runs: Runs, tmp_path: Path, name: str
) -> None:
    run_id = started(runs)
    runs.finish(run_id, "succeeded", result={"a": 1})
    other = started(runs)
    target = (
        project.folder / ".isd" / "runs" / (other if name == "stdout.txt" else run_id)
    )
    outside = tmp_path / "outside.json"
    path = target / name
    outside.write_bytes(path.read_bytes() if path.exists() else b"kept\n")
    path.unlink(missing_ok=True)
    link(outside, path)
    before = outside.read_bytes()
    uses: dict[str, Callable[[], object]] = {
        "run.json": lambda: runs.read(run_id),
        "result.json": lambda: runs.result(run_id),
        "stdout.txt": lambda: runs.log(other, name),
    }
    with pytest.raises(RunError) as refused:
        uses[name]()
    assert refused.value.code == "run_damaged"
    assert outside.read_bytes() == before


def test_a_log_with_a_second_name_is_not_added_to(
    project: Project, runs: Runs, tmp_path: Path
) -> None:
    run_id = started(runs)
    outside = tmp_path / "outside.txt"
    outside.write_bytes(b"kept\n")
    try:
        os.link(outside, project.folder / ".isd" / "runs" / run_id / "stdout.txt")
    except OSError:
        pytest.skip("this file system has no hard links")
    with pytest.raises(RunError) as refused:
        runs.log(run_id, "stdout.txt")
    assert refused.value.code == "run_damaged"
    assert outside.read_bytes() == b"kept\n"


# Records written by another hand -------------------------------------------------------


def test_what_a_newer_studio_added_to_a_record_is_kept(
    project: Project, runs: Runs
) -> None:
    run_id = started(runs)
    path = project.folder / ".isd" / "runs" / run_id / "run.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["peak_memory"] = 12
    document["inputs"] = [{"uri": "isd:kind/of?later", "role": "probe"}]
    path.write_text(json.dumps(document), encoding="utf-8")
    runs.finish(run_id, "succeeded", result=1)
    after = record_on_disk(project, run_id)
    assert after["peak_memory"] == 12
    assert after["inputs"] == [{"uri": "isd:kind/of?later", "role": "probe"}]
    assert after["status"] == "succeeded"


def test_a_run_as_a_version_1_project_is_given_it_reads_back(
    project: Project, runs: Runs
) -> None:
    run_id = "01JF6M3Z0000000000000000AB"
    folder = project.folder / ".isd" / "runs" / run_id
    folder.mkdir(parents=True)
    (folder / "result.json").write_text('{"text": "done"}', encoding="utf-8")
    document = {
        "id": run_id,
        "kind": "job",
        "replayable": True,
        "actor": {"kind": "unknown"},
        "job": 4,
        "operation": "models.predict",
        "status": "succeeded",
        "progress": 1.0,
        "message": "",
        "queued": None,
        "started": None,
        "finished": None,
        "inputs": [],
        "models": [],
        "config": {"parameters": None, "device": "cpu"},
        "code": [],
        "result": "result.json",
        "logs": [],
        "events": None,
        "outputs": [],
    }
    (folder / "run.json").write_text(json.dumps(document), encoding="utf-8")
    assert runs.ids() == [run_id]
    assert runs.read(run_id).model_dump() == document
    assert runs.result(run_id) == {"text": "done"}


@pytest.mark.parametrize("text", ["", "{", "[]", '{"id": "x"}', "another run's"])
def test_a_damaged_record_says_so_and_stays_as_it_is(
    project: Project, runs: Runs, text: str
) -> None:
    run_id = started(runs)
    path = project.folder / ".isd" / "runs" / run_id / "run.json"
    if text == "another run's":
        other = runs.create("models.predict", actor=PERSON).id
        text = (path.parent.parent / other / "run.json").read_text(encoding="utf-8")
    path.write_text(text, encoding="utf-8")
    uses: list[Callable[[], object]] = [
        lambda: runs.read(run_id),
        lambda: runs.finish(run_id, "failed"),
    ]
    for use in uses:
        with pytest.raises(RunError) as refused:
            use()
        assert refused.value.code == "run_damaged"
    assert path.read_text(encoding="utf-8") == text


def test_a_write_that_fails_leaves_the_record_as_it_was(
    project: Project, runs: Runs, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id = started(runs)
    before = tree(project.folder / ".isd" / "runs")

    def full(descriptor: int) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(runs_module, "sync_file", full)
    with pytest.raises(OSError):
        runs.finish(run_id, "succeeded", result={"a": 1})
    assert tree(project.folder / ".isd" / "runs") == before


def test_a_record_never_says_succeeded_without_the_result_it_points_at(
    project: Project, runs: Runs
) -> None:
    run_id = started(runs)
    # Something stands where the result goes, so it cannot be written.
    (project.folder / ".isd" / "runs" / run_id / "result.json").mkdir()
    before = record_on_disk(project, run_id)
    with pytest.raises(OSError):
        runs.finish(run_id, "succeeded", result={"a": 1})
    assert record_on_disk(project, run_id) == before


def test_a_cancel_that_arrives_while_a_run_is_being_ended_does_not_undo_it(
    runs: Runs, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id = started(runs)
    writing, go = threading.Event(), threading.Event()
    write = runs_module._write

    def held(path: Path, text: str) -> None:
        if not writing.is_set():
            writing.set()
            assert go.wait(10)
        write(path, text)

    monkeypatch.setattr(runs_module, "_write", held)
    refused: list[BaseException] = []

    def cancel() -> None:
        try:
            runs.finish(run_id, "cancelled")
        except RunOver as exc:
            refused.append(exc)

    ending = threading.Thread(
        target=runs.finish, args=(run_id, "succeeded"), kwargs={"result": 1}
    )
    ending.start()
    assert writing.wait(10)
    cancelling = threading.Thread(target=cancel)
    cancelling.start()
    cancelling.join(0.2)  # it waits for the one that is writing
    go.set()
    ending.join(10)
    cancelling.join(10)
    assert runs.read(run_id).status == "succeeded" and len(refused) == 1
