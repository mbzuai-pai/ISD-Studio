"""The preview of the workspace service (``isd_studio.preview``): off without its variable,
started only on folders that are not the account's own, and answering version 1.0's routes
from project folders where it is on."""

import asyncio
import json
import logging
import os
import secrets
import sqlite3
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI, HTTPException
from legacy_data import CSV, build_v1
from test_service_secret import Service, bearer, sidecar
from test_service_secret import call as send

from isd_studio import paths, preview, runtime, service_secret, workspace, workspace_api
from isd_studio.jobs import INTERRUPTED, JobContext, Jobs
from isd_studio.workspace import registry as registry_module
from isd_studio.workspace import v1
from isd_studio.workspace.lock import read_owner
from isd_studio.workspace.migrate import (
    MigrationError,
    MigrationInProgress,
    Migrator,
)
from isd_studio.workspace.projects import ProjectError, Projects
from isd_studio.workspace.registry import Registry
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")
STUDIO = Actor(kind="studio")


@pytest.fixture(autouse=True)
def own_folders(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    """Stand-ins for the account's own two folders, and no projects left in the facade."""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setattr(paths, "default_data_directory", lambda: home / "Data")
    monkeypatch.setattr(paths, "default_projects_directory", lambda: home / "Projects")
    monkeypatch.delenv(preview.VARIABLE, raising=False)
    yield home
    workspace.shutdown()
    workspace.start()


@pytest.fixture
def previews(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(preview.VARIABLE, "1")


def projects_folder() -> Path:
    return Path(os.environ["ISD_STUDIO_PROJECTS_DIR"])


def run_service(call: Callable[[FastAPI], Any]) -> Any:
    """``call`` while a service is started, as uvicorn starts and stops one."""
    service = FastAPI()
    service.state.sessions = None

    async def one() -> Any:
        async with runtime.lifespan(service):
            return call(service)

    return asyncio.run(one())


# Without the variable ---------------------------------------------------------------


@pytest.mark.parametrize("value", [None, "", "0", "true", "yes"])
def test_without_the_variable_version_1_answers_and_nothing_else_is_made(
    value: str | None,
    private_data_directory: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    if value is not None:
        monkeypatch.setenv(preview.VARIABLE, value)

    def made(service: FastAPI) -> None:
        assert service.state.preview is False
        workspace.create_project("Alpha", actor=LOCAL)

    run_service(made)
    assert v1.list_projects() == [{"id": 1, "name": "Alpha"}]
    assert not list(projects_folder().iterdir())
    with closing(sqlite3.connect(private_data_directory / "workspace.sqlite3")) as db:
        tables = {name for (name,) in db.execute("SELECT name FROM sqlite_master")}
    assert "project_registry" not in tables


def test_health_and_the_record_say_nothing_of_a_preview_without_the_variable(
    tmp_path: Path,
) -> None:
    secret = secrets.token_hex(32)
    with sidecar(tmp_path / "data", secret) as service:
        status, _, raw = send(service.port, "GET", "/health")
        assert status == 200
        assert json.loads(raw) == {"status": "ok", "service": "isd-studio"}
        record = tmp_path / "data" / "run" / f"service-{service.port}.json"
        assert set(json.loads(record.read_text())) == {"port", "pid", "secret"}


# Where it starts --------------------------------------------------------------------


@pytest.mark.parametrize(
    "unset", [("ISD_STUDIO_DATA_DIR",), ("ISD_STUDIO_PROJECTS_DIR",), ("both",)]
)
def test_it_starts_only_where_both_folders_are_named(
    unset: tuple[str, ...], previews: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    names = ["ISD_STUDIO_DATA_DIR", "ISD_STUDIO_PROJECTS_DIR"]
    for name in names if unset == ("both",) else unset:
        monkeypatch.delenv(name)
    with pytest.raises(preview.Refused) as refused:
        preview.check()
    said = str(refused.value)
    for name in names if unset == ("both",) else unset:
        assert "Not set: " in said and name in said.split("Not set: ")[1]


def test_an_empty_folder_variable_counts_as_not_set(
    previews: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", "")
    with pytest.raises(preview.Refused, match="Not set: ISD_STUDIO_DATA_DIR"):
        preview.check()


def linked(tmp_path: Path, name: str, to: Path) -> Path:
    link = tmp_path / name
    try:
        link.symlink_to(to, target_is_directory=True)
    except OSError:
        pytest.skip("this system makes no links without a right")
    return link


@pytest.mark.parametrize("variable", ["ISD_STUDIO_DATA_DIR", "ISD_STUDIO_PROJECTS_DIR"])
@pytest.mark.parametrize(
    "chosen",
    [
        "Data",
        "Projects",
        "Data/inside",
        "Projects/a/b",
        "",  # the home folder, which holds both
        "Data/..",
        "projects",  # another letter case
        "link to Data",
        "link into Data",
        "link to home/Projects",
    ],
)
@pytest.mark.parametrize("made", [True, False], ids=["there", "not there yet"])
def test_a_folder_that_is_holds_or_lies_in_an_own_one_is_refused(
    variable: str,
    chosen: str,
    made: bool,
    previews: None,
    own_folders: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    home = own_folders
    if made:
        (home / "Data").mkdir()
        (home / "Projects").mkdir()
        (home / "Data" / "inside").mkdir(exist_ok=True)
    if chosen == "link to Data":
        folder = linked(tmp_path, "shortcut", home / "Data")
    elif chosen == "link into Data":
        folder = linked(tmp_path, "deep", home / "Data" / "inside")
    elif chosen == "link to home/Projects":
        folder = linked(tmp_path, "way", home) / "Projects"
    else:
        folder = home / chosen
    monkeypatch.setenv(variable, str(folder))
    if chosen == "projects" and made and not folder.exists():
        preview.check()  # this volume tells letter case apart: it is another folder
        return
    with pytest.raises(preview.Refused, match="the account's own"):
        preview.check()
    assert not (home / "Data" / "workspace.sqlite3").exists()


def test_a_link_to_where_an_own_folder_is_yet_to_be_made_is_refused(
    previews: None,
    own_folders: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Nothing is there yet: the link leads to the folder that would hold the own one."""
    above = own_folders / "Library"
    monkeypatch.setattr(paths, "default_data_directory", lambda: above / "Data")
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(linked(tmp_path, "way", above)))
    with pytest.raises(preview.Refused, match="the account's own"):
        preview.check()


def test_folders_beside_the_own_ones_are_taken(
    previews: None, own_folders: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = own_folders
    (home / "Data").mkdir()
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(home / "Data 2"))
    monkeypatch.setenv("ISD_STUDIO_PROJECTS_DIR", str(home / "Projects of the preview"))
    data, chosen = preview.check()
    assert data == (home / "Data 2").resolve()
    assert chosen == home / "Projects of the preview"


def test_a_list_that_names_a_folder_of_the_accounts_own_is_refused(
    previews: None, private_data_directory: Path, own_folders: Path
) -> None:
    Registry(private_data_directory).set_migration_parent(own_folders / "Projects")
    with pytest.raises(preview.Refused, match="choice for new projects"):
        preview.check()


def test_a_listed_project_in_an_own_folder_is_refused(
    previews: None, private_data_directory: Path, own_folders: Path
) -> None:
    (own_folders / "Projects").mkdir()
    opened = Projects(private_data_directory)
    try:
        opened.create("Alpha", own_folders / "Projects")
    finally:
        opened.close()
    with pytest.raises(preview.Refused, match="list of projects in the data folder"):
        preview.check()


def test_a_refused_service_writes_nothing_and_says_why(tmp_path: Path) -> None:
    """The service as a desktop starts it, with a home of the tests' own."""
    home, data = tmp_path / "account", tmp_path / "account" / "their-data"
    projects = tmp_path / "preview-projects"
    for folder in (home, data, projects):
        folder.mkdir()
    env = {
        **os.environ,
        "HOME": str(home),
        "USERPROFILE": str(home),
        "XDG_DATA_HOME": str(home),
        "LOCALAPPDATA": str(home),
        preview.VARIABLE: "1",
        "ISD_STUDIO_DATA_DIR": str(home),  # holds the default data folder
        "ISD_STUDIO_PROJECTS_DIR": str(projects),
    }
    ran = subprocess.run(
        [sys.executable, "-m", "isd_studio.runtime"],
        env=env,
        input=secrets.token_hex(32) + "\n",
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert ran.returncode != 0
    assert ran.stdout.startswith("ISD_RUNTIME_ERROR ")
    assert "the account's own" in ran.stdout
    assert sorted(p.name for p in home.iterdir()) == ["their-data"]
    assert not list(data.iterdir()) and not list(projects.iterdir())


def test_an_application_started_without_serve_is_refused_before_it_writes(
    previews: None, own_folders: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (own_folders / "Data").mkdir()
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(own_folders / "Data"))
    with pytest.raises(preview.Refused):
        run_service(lambda _: None)
    assert not list((own_folders / "Data").iterdir())


# The preview itself -----------------------------------------------------------------


def test_version_1_routes_are_answered_from_project_folders_and_say_who_wrote(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    projects, data = projects_folder(), tmp_path / "data"
    registered = tmp_path / "out.txt"
    registered.write_text("x")
    shell, secret = secrets.token_hex(32), secrets.token_hex(32)
    monkeypatch.setenv(preview.VARIABLE, "1")
    with sidecar(data, secret, shell=shell) as service:

        def post(who: str, path: str, body: object) -> None:
            code, _, raw = send(service.port, "POST", path, bearer(who), body)
            assert code == 201, raw

        post(shell, "/workspace/projects", {"name": "Alpha"})
        post(secret, "/workspace/projects", {"name": "Beta"})
        for who in (shell, secret):
            post(
                who,
                "/workspace/projects/1/datasets",
                {"filename": "a.csv", "text": CSV},
            )
        for who in (shell, secret):
            experiment = {
                "name": "E",
                "dataset_id": 1,
                "artifacts": [{"name": "out", "path": str(registered)}],
            }
            post(who, "/workspace/projects/1/experiments", experiment)

        _, _, raw = send(service.port, "GET", "/health")
        assert json.loads(raw) == {
            "status": "ok",
            "service": "isd-studio",
            "preview": "workspace",
        }
        owner = read_owner(projects / "Alpha")
        assert owner is not None and owner.port == service.port
        record = json.loads((data / "run" / f"service-{service.port}.json").read_text())
        assert set(record) == {"port", "pid", "secret", "run"}
        assert "workspace" not in record

    def written(name: str) -> list[tuple[str, str]]:
        store = projects / name / ".isd" / "studio.sqlite3"
        with closing(sqlite3.connect(store)) as db:
            rows = db.execute("SELECT op, actor FROM revisions ORDER BY rowid")
            return [(op, json.loads(actor)["kind"]) for op, actor in rows]

    assert written("Alpha") == [
        ("projects.create", "person"),
        ("datasets.import", "person"),
        ("datasets.import", "local"),
        ("experiments.create", "person"),
        ("experiments.create", "local"),
    ]
    assert written("Beta") == [("projects.create", "local")]


def test_a_stop_leaves_each_project_one_file_and_its_lock_free(
    previews: None, private_data_directory: Path
) -> None:
    def used(service: FastAPI) -> int:
        assert service.state.preview is True
        number = int(str(workspace.create_project("Alpha", actor=LOCAL)["id"]))
        workspace.import_dataset(number, filename="a.csv", text=CSV, actor=LOCAL)
        return number

    number = run_service(used)
    store = projects_folder() / "Alpha" / ".isd"
    assert not list(store.glob("studio.sqlite3-*"))
    other = Projects(private_data_directory)
    try:
        assert other.get(number).owner
    finally:
        other.close()


def test_after_the_stop_every_function_is_refused_until_a_service_starts(
    previews: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    number = run_service(lambda _: workspace.create_project("Alpha", actor=LOCAL)["id"])
    late: list[Callable[[], object]] = [
        workspace.list_projects,
        lambda: workspace.project(number),
        lambda: workspace.create_project("Beta", actor=LOCAL),
        lambda: workspace.records(number, 1),
        lambda: workspace.import_dataset(number, text=CSV, actor=LOCAL),
        lambda: workspace.save_experiment(number, 1, "E", [], actor=STUDIO),
        lambda: workspace.artifact(number, 1),
        lambda: workspace.dataset_source(number, 1),
    ]
    for call in late:
        with pytest.raises(ProjectError) as refused:
            call()
        assert refused.value.code == "studio_closing"
    with pytest.raises(HTTPException) as answered:
        workspace_api.detail(number)
    assert answered.value.status_code == 409
    # Nothing went to version 1.0's database instead: it has the number that Alpha
    # reserved there, and no project for the late "Beta".
    assert v1.list_projects() == [{"id": number, "name": "Alpha"}]

    monkeypatch.delenv(preview.VARIABLE)
    named = run_service(lambda _: workspace.create_project("Gamma", actor=LOCAL))
    assert named["name"] == "Gamma"  # version 1.0 answers again
    assert not (projects_folder() / "Gamma").exists()


def test_a_thread_that_was_inside_the_functions_opens_nothing_after_the_stop(
    previews: None, private_data_directory: Path
) -> None:
    held = run_service(
        lambda _: (
            workspace.create_project("Alpha", actor=LOCAL)["id"],
            workspace._projects(),
        )
    )
    number, content = held
    with pytest.raises(ProjectError) as refused:
        content.project(number)
    assert refused.value.code == "studio_closing"
    other = Projects(private_data_directory)
    try:
        assert other.get(number).owner
    finally:
        other.close()


# What the routes answer that version 1.0 could not -----------------------------------


def test_a_write_to_a_project_another_service_owns_is_a_409_and_a_read_is_not(
    previews: None, private_data_directory: Path
) -> None:
    def made(_: FastAPI) -> int:
        number = int(str(workspace.create_project("Alpha", actor=LOCAL)["id"]))
        workspace.import_dataset(number, filename="a.csv", text=CSV, actor=LOCAL)
        return number

    number = run_service(made)
    other = Projects(private_data_directory)

    def ask(_: FastAPI) -> None:
        assert workspace_api.detail(number)["name"] == "Alpha"
        rows = workspace_api.get_records(number, 1, limit=10, offset=0)
        assert len(rows) == 4
        with pytest.raises(HTTPException) as refused:
            workspace_api.import_data(
                number,
                workspace_api.DatasetInput(filename="b.csv", text=CSV),
                actor=LOCAL,
            )
        assert refused.value.status_code == 409
        assert "open in another Studio on this computer" in str(refused.value.detail)
        with pytest.raises(HTTPException) as unknown:
            workspace_api.detail(99)
        assert unknown.value.status_code == 404

    try:
        assert other.get(number).owner  # this one holds the project now
        run_service(ask)
    finally:
        other.close()


def test_a_move_that_another_process_has_not_finished_is_a_503_that_says_when(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    unfinished = MigrationInProgress("migration_in_progress", name="Alpha")

    def busy(project_id: int) -> dict[str, object]:
        raise unfinished

    monkeypatch.setattr(workspace, "project", busy)
    with pytest.raises(HTTPException) as waiting:
        workspace_api.detail(3)
    assert waiting.value.status_code == 503
    assert waiting.value.headers == {
        "Retry-After": str(workspace_api.RETRY_AFTER_SECONDS)
    }
    assert str(waiting.value.detail) == str(unfinished)


def test_a_projects_folder_that_cannot_be_written_is_a_409_that_names_it(
    previews: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    blocker = tmp_path / "blocker"
    blocker.write_text("a file, where a folder was meant")
    monkeypatch.setenv("ISD_STUDIO_PROJECTS_DIR", str(blocker / "projects"))

    def ask(_: FastAPI) -> None:
        with pytest.raises(HTTPException) as refused:
            workspace_api.create(workspace_api.ProjectInput(name="Alpha"), actor=LOCAL)
        assert refused.value.status_code == 409
        assert str(blocker) in str(refused.value.detail)
        assert workspace_api.projects() == []

    run_service(ask)


def test_a_job_submitted_while_the_list_is_in_use_is_to_be_tried_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A probe's dataset is checked at submission, and the check reads the list."""
    data, secret = tmp_path / "data", secrets.token_hex(32)
    monkeypatch.setenv(preview.VARIABLE, "1")
    quick = "from isd_studio.workspace import registry\nregistry._BUSY_SECONDS = 0.05"
    text = "id,sequence,target,split\na,AA,3,train\nb,GG,4,val\nc,CC,2,test\n"
    with sidecar(data, secret, code=quick) as service:

        def ask(method: str, path: str, body: object = None) -> tuple[int, Any]:
            code, _, raw = send(service.port, method, path, bearer(secret), body)
            return code, json.loads(raw)

        assert ask("POST", "/workspace/projects", {"name": "Busy"})[0] == 201
        dataset = {"filename": "l.csv", "text": text}
        assert ask("POST", "/workspace/projects/1/datasets", dataset)[0] == 201
        job = {
            "operation": "models.train_probe",
            "project_id": 1,
            "device": "cpu",
            "parameters": {"dataset_id": 1, "task": "regression"},
        }
        with closing(
            sqlite3.connect(data / "workspace.sqlite3", isolation_level=None)
        ) as other:
            other.execute("BEGIN EXCLUSIVE")
            code, answer = ask("POST", "/jobs", job)
            other.execute("ROLLBACK")
        assert code == 503, answer
        assert answer["detail"].startswith("Another program is using")
        assert ask("GET", "/jobs")[1] == []


# A job that is still running --------------------------------------------------------


@contextmanager
def a_stubborn_job(
    handlers: dict[str, Any], release: threading.Event, started: threading.Event
) -> Iterator[None]:
    def handler(parameters: dict[str, Any], context: JobContext) -> Any:
        started.set()
        release.wait(20)
        return {"done": True}

    handlers["test.stubborn"] = handler
    try:
        yield
    finally:
        release.set()
        del handlers["test.stubborn"]


def test_a_job_that_does_not_end_in_time_is_logged_and_read_as_interrupted(
    previews: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    private_data_directory: Path,
) -> None:
    monkeypatch.setattr(preview, "JOBS_WAIT", 0.2)
    release, started = threading.Event(), threading.Event()
    with a_stubborn_job(runtime.JOB_HANDLERS, release, started):

        def submit(service: FastAPI) -> tuple[Jobs, int, int, float]:
            jobs: Jobs = service.state.jobs
            running = jobs.submit("test.stubborn", {}, "cpu")["id"]
            assert started.wait(10)
            queued = jobs.submit("test.stubborn", {}, "cpu")["id"]
            return jobs, int(str(running)), int(str(queued)), time.monotonic()

        with caplog.at_level(logging.WARNING):
            jobs, running, queued, before = run_service(submit)
        assert time.monotonic() - before < 10  # the stop did not wait for the job
        for job_id in (running, queued):
            record = Jobs.read(private_data_directory / "jobs.sqlite3", job_id)
            assert (record["status"], record["error"]) == ("failed", INTERRUPTED)
            assert f"Job {job_id} had not ended when Studio stopped" in caplog.text
        with caplog.at_level(logging.WARNING):
            release.set()  # it ends now, after Studio has stopped
            jobs._pool.shutdown(wait=True)
        assert f"Job {running} ended after Studio had stopped" in caplog.text
        for job_id in (running, queued):
            record = jobs.get(job_id)
            assert (record["status"], record["error"]) == ("failed", INTERRUPTED)


def test_a_job_that_ends_in_time_is_recorded_as_it_ended(
    previews: None, caplog: pytest.LogCaptureFixture, private_data_directory: Path
) -> None:
    release, started = threading.Event(), threading.Event()
    with a_stubborn_job(runtime.JOB_HANDLERS, release, started):

        def submit(service: FastAPI) -> int:
            jobs: Jobs = service.state.jobs
            job = jobs.submit("test.stubborn", {}, "cpu")["id"]
            assert started.wait(10)
            threading.Timer(0.2, release.set).start()
            return int(str(job))

        with caplog.at_level(logging.WARNING):
            job = run_service(submit)
    record = Jobs.read(private_data_directory / "jobs.sqlite3", job)
    assert record["status"] == "cancelled"  # a stop cancels, as it does without preview
    assert "had not ended" not in caplog.text


def test_a_job_that_ends_while_the_projects_are_closing_is_interrupted_too(
    previews: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    private_data_directory: Path,
) -> None:
    """It is refused what it would save, so it must not read as though it had ended."""
    monkeypatch.setattr(preview, "JOBS_WAIT", 0.2)
    release, started = threading.Event(), threading.Event()
    close_projects = workspace.shutdown
    held: list[Jobs] = []

    def closing_slowly(until: float | None = None) -> None:
        release.set()
        held[0]._pool.shutdown(wait=True)  # the job ends before the projects are closed
        close_projects(until)

    with a_stubborn_job(runtime.JOB_HANDLERS, release, started):

        def submit(service: FastAPI) -> int:
            held.append(service.state.jobs)
            job = held[0].submit("test.stubborn", {}, "cpu")["id"]
            assert started.wait(10)
            stopping.setattr(workspace, "shutdown", closing_slowly)
            return int(str(job))

        with monkeypatch.context() as stopping, caplog.at_level(logging.WARNING):
            job = run_service(submit)
    record = Jobs.read(private_data_directory / "jobs.sqlite3", job)
    assert (record["status"], record["error"]) == ("failed", INTERRUPTED)
    assert f"Job {job} had not ended when Studio stopped" in caplog.text
    assert f"Job {job} ended after Studio had stopped" in caplog.text


@pytest.mark.parametrize("trouble", ["fails", "hangs"])
def test_the_projects_are_closed_where_closing_the_jobs_fails_or_hangs(
    trouble: str,
    previews: None,
    private_data_directory: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(preview, "JOBS_WAIT", 0.2)
    over = threading.Event()

    def troubled(self: Jobs) -> None:
        if trouble == "fails":
            raise OSError("the queue cannot be written")
        over.wait(20)

    monkeypatch.setattr(Jobs, "close", troubled)
    before = time.monotonic()
    try:
        number = run_service(
            lambda _: workspace.create_project("Alpha", actor=LOCAL)["id"]
        )
        assert time.monotonic() - before < 10
    finally:
        over.set()
    assert ("The jobs could not be closed" in caplog.text) is (trouble == "fails")
    other = Projects(private_data_directory)
    try:
        assert other.get(number).owner
    finally:
        other.close()


def test_a_jobs_database_in_use_does_not_hold_up_the_projects(
    previews: None,
    private_data_directory: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Another program holds it as the service stops, and frees it once the projects are
    closed: nothing that closes them waits for it."""
    monkeypatch.setattr(preview, "JOBS_WAIT", 0.2)
    release, started = threading.Event(), threading.Event()
    close_projects = workspace.shutdown
    queue = private_data_directory / "jobs.sqlite3"
    with (
        a_stubborn_job(runtime.JOB_HANDLERS, release, started),
        closing(sqlite3.connect(":memory:")) as other,
    ):

        def submit(service: FastAPI) -> int:
            job = service.state.jobs.submit("test.stubborn", {}, "cpu")["id"]
            assert started.wait(10)
            other.execute("ATTACH DATABASE ? AS queue", (str(queue),))
            other.execute("BEGIN EXCLUSIVE")

            def close_and_free(until: float | None = None) -> None:
                close_projects(until)
                other.execute("ROLLBACK")

            stopping.setattr(workspace, "shutdown", close_and_free)
            return int(str(job))

        before = time.monotonic()
        with monkeypatch.context() as stopping:
            job = run_service(submit)
        assert time.monotonic() - before < 10
    record = Jobs.read(queue, job)
    assert (record["status"], record["error"]) == ("failed", INTERRUPTED)


@pytest.mark.parametrize("damage", ["not a database", "a folder"])
def test_a_damaged_list_of_projects_is_a_reason_not_to_start(
    damage: str, previews: None, private_data_directory: Path
) -> None:
    listed = private_data_directory / "workspace.sqlite3"
    if damage == "a folder":
        listed.mkdir()
    else:
        listed.write_bytes(b"this is no database " * 100)
    with pytest.raises(preview.Refused, match="cannot read the list of projects"):
        preview.check()


# Moving a project of version 1.0 ----------------------------------------------------


def record_of(port: int, secret: str, run: str | None) -> None:
    folder = service_secret.run_directory()
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    record: dict[str, object] = {"port": port, "pid": os.getpid(), "secret": secret}
    if run is not None:
        record["run"] = run
    path = folder / f"service-{port}.json"
    path.write_text(json.dumps(record))
    path.chmod(0o600)


@pytest.mark.skipif(sys.platform == "win32", reason="writes a record by hand")
@pytest.mark.parametrize(
    ("run", "moves"),
    [(preview.RUN, True), ("0" * 32, False), (None, False)],
    ids=["its own record", "another preview's", "version 1.0's"],
)
def test_only_its_own_record_does_not_refuse_the_move(
    run: str | None,
    moves: bool,
    private_data_directory: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = build_v1(private_data_directory, tmp_path / "outside")
    record_of(48111, secrets.token_hex(32), run)
    monkeypatch.setattr(
        service_secret, "studio_answers", lambda port, secret=None: True
    )
    projects = Projects(private_data_directory, own_run=preview.RUN)
    try:
        if moves:
            assert projects.use(data.ids["alpha"]).owner
        else:
            with pytest.raises(MigrationError, match="version 1.0"):
                projects.use(data.ids["alpha"])
    finally:
        projects.close()


def test_a_service_without_a_run_of_its_own_counts_every_record(
    private_data_directory: Path,
) -> None:
    """The migrator as anyone else makes it: no record is its own."""
    old = service_secret.RecordedService("service-1.json", 1, None, None)
    migrator = Migrator(private_data_directory, services=lambda: [old])
    with pytest.raises(MigrationError):
        migrator._refuse_while_v1_runs("Alpha")


def test_a_preview_moves_a_project_of_version_1_beside_no_other_service(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two real services on one data folder: the preview moves a project only alone."""
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(data))
    built = build_v1(data, tmp_path / "outside")
    path = f"/workspace/projects/{built.ids['alpha']}"

    def read(service: Service) -> tuple[int, str]:
        code, _, raw = send(service.port, "GET", path, bearer(service.secret))
        return code, raw.decode()

    with sidecar(data, secrets.token_hex(32)) as other:  # version 1.0's way
        assert read(other)[0] == 200
        monkeypatch.setenv(preview.VARIABLE, "1")
        with sidecar(data, secrets.token_hex(32)) as service:
            code, said = read(service)
            assert code == 409 and "version 1.0" in said, said
    with sidecar(data, secrets.token_hex(32)) as service:
        code, said = read(service)
        assert code == 200, said
    assert any(projects_folder().iterdir())


def test_a_listed_name_is_read_from_the_registry_in_a_preview(
    previews: None, private_data_directory: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """What another process holding the list is told is a 409, not a 500."""
    monkeypatch.setattr(registry_module, "_BUSY_SECONDS", 0.05)

    def ask(_: FastAPI) -> None:
        workspace.create_project("Alpha", actor=LOCAL)
        with closing(
            sqlite3.connect(
                private_data_directory / "workspace.sqlite3", isolation_level=None
            )
        ) as other:
            other.execute("BEGIN EXCLUSIVE")
            with pytest.raises(HTTPException) as answered:
                workspace_api.projects()
            assert answered.value.status_code == 409
            other.execute("ROLLBACK")

    run_service(ask)
