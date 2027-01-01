"""``jobs.submit`` and ``jobs.cancel`` of a project's commands, and what a job leaves in the
project (ADR 0003, sections 3 and 6; ADR 0023).

The prediction here is a stand-in that loads no model; everything round it is the
service's own.
"""

import json
import sqlite3
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from test_project_routes import (  # noqa: F401
    DESKTOP,
    Window,
    command,
    desktop,
    looked_at_often,
    until,
    window,
)
from test_workspace_preview import own_folders, previews  # noqa: F401

from isd_studio import job_inputs, jobs, runtime, workspace
from isd_studio.job_commands import ProjectJobs
from isd_studio.jobs import INTERRUPTED, JobContext, Jobs
from isd_studio.policy.model import Grant
from isd_studio.workspace.commands import Allowed, Commands, Question, Reply
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.jobscope import CURRENT, JobScope
from isd_studio.workspace.projects import Project, ProjectError, Projects
from isd_studio.workspace.runs import Runs
from isd_studio.workspace.store import ProjectStore, Transaction
from isd_studio.workspace.words import say
from isd_workspace_protocol import Actor
from isd_workspace_protocol.commands import Command

PREDICT: dict[str, Any] = {
    "model": "10M-Alpha",
    "workflow": "rna_classification",
    "records": [{"id": "r1", "sequence": "GGGAAACCCUUUGGGAAACCC"}],
}
EMBED = {"model": "10M-Alpha", "records": PREDICT["records"]}
AGENT = Actor(kind="agent", session="s1")
PERSON = Actor(kind="person")


class Worker:
    """A stand-in for a job's handler, held until the test lets it go."""

    def __init__(self) -> None:
        self.ran: list[dict[str, Any]] = []
        self.started = threading.Event()
        self.go = threading.Event()
        self.go.set()
        self.fails = False

    def __call__(self, parameters: dict[str, Any], context: JobContext) -> Any:
        self.ran.append(parameters)
        self.started.set()
        end = time.monotonic() + 15  # a test that failed must not hold the process
        while not self.go.wait(0.02):
            context.checkpoint()
            assert time.monotonic() < end, "nothing let the job go"
        if self.fails:
            raise ValueError("The model could not be run.")
        return {"predictions": len(parameters["records"])}


@pytest.fixture
def worker(monkeypatch: pytest.MonkeyPatch) -> Iterator[Worker]:
    stand_in = Worker()
    monkeypatch.setitem(runtime.JOB_HANDLERS, "models.predict", stand_in)
    monkeypatch.setitem(runtime.JOB_HANDLERS, "models.embed", stand_in)
    yield stand_in
    stand_in.go.set()


def submit(
    parameters: dict[str, Any] | None = None,
    *targets: str,
    operation: str = "models.predict",
) -> dict[str, Any]:
    return command(
        "jobs.submit",
        *targets,
        operation=operation,
        parameters=PREDICT if parameters is None else parameters,
        device="cpu",
    )


class Lab:
    """A project of a running preview, with a session of an agent in it."""

    def __init__(self, ask: Window) -> None:
        self.window = ask
        self.number, self.uuid = ask.project()
        self.token = ask.session(self.uuid)
        self.commands = f"/workspace/projects/{self.number}/commands"

    def agent(self, sent: dict[str, Any]) -> tuple[int, Any]:
        return self.window.ask(self.token, "POST", self.commands, sent)

    def person(self, sent: dict[str, Any]) -> tuple[int, Any]:
        return self.window.ask(DESKTOP, "POST", self.commands, sent)

    def decide(self, sent: dict[str, Any], allow: bool = True) -> Any:
        path = f"{self.commands}/{sent['id']}/decision"
        return self.window.person("POST", path, {"allow": allow})

    def grant(self, operation: str) -> None:
        held = frozenset({Grant("jobs.submit", operation)})
        runtime.app.state.permissions.change(
            self.uuid, lambda draft: draft.set_grants("s1", held)
        )

    def jobs(self) -> list[dict[str, Any]]:
        return list(self.window.person("GET", "/jobs"))

    def job(self, job_id: int) -> dict[str, Any]:
        return dict(self.window.person("GET", f"/jobs/{job_id}"))

    @property
    def project(self) -> Project:
        project: Project = runtime.app.state.project_jobs.projects.get(self.number)
        return project

    def revisions(self) -> list[tuple[str, str, list[str]]]:
        """Each revision of a job's, as its operation, its actor and what it lists."""
        with self.project.store.read() as db:
            rows = db.execute(
                "SELECT op, actor, refs FROM revisions "
                "WHERE op LIKE 'jobs.%' ORDER BY rev"
            ).fetchall()
        return [
            (row[0], json.loads(row[1])["kind"], [r["uri"] for r in json.loads(row[2])])
            for row in rows
        ]

    def finished(self, job_id: int) -> None:
        """Wait until a job is over and the project has its end."""
        queue: Jobs = runtime.app.state.jobs
        until(lambda: getattr(queue.commanded(job_id), "recorded", False))


def number_of(uri: str) -> int:
    return int(uri.rsplit("/", 1)[1])


@pytest.fixture
def lab(desktop: None, worker: Worker) -> Iterator[Lab]:  # noqa: F811
    with window() as ask:
        yield Lab(ask)
        worker.go.set()


def test_an_agent_without_a_grant_gets_no_job_before_the_persons_yes(
    lab: Lab, worker: Worker
) -> None:
    sent = submit()
    status, said = lab.agent(sent)
    assert (status, said["status"]) == (202, "pending_approval")
    assert lab.jobs() == [] and worker.ran == [] and lab.revisions() == []
    asked = lab.window.person("GET", f"{lab.commands}/{sent['id']}")
    assert asked["status"] == "pending_approval"

    assert lab.decide(sent)["status"] == "applied"
    (job,) = lab.jobs()
    lab.finished(job["id"])
    assert lab.job(job["id"])["status"] == "succeeded"
    assert worker.ran == [PREDICT]


def test_the_persons_no_starts_nothing(lab: Lab, worker: Worker) -> None:
    sent = submit()
    lab.agent(sent)
    assert lab.decide(sent, allow=False)["status"] == "rejected"
    assert lab.jobs() == [] and worker.ran == []


def test_the_run_and_the_revisions_name_who_asked_and_what_was_read(
    lab: Lab, worker: Worker
) -> None:
    lab.grant("models.predict")
    status, said = lab.agent(submit())
    assert (status, said["status"]) == (201, "applied")
    job_ref, run_ref = (ref["uri"] for ref in said["refs"])
    job_id = number_of(job_ref)
    lab.finished(job_id)

    run = Runs(lab.project).read(run_ref.rsplit("/", 1)[1])
    assert (run.status, run.job, run.operation) == (
        "succeeded",
        job_id,
        "models.predict",
    )
    assert run.actor == {"kind": "agent", "session": "s1"}
    assert run.config == {"parameters": PREDICT, "device": "cpu"}
    assert [pin.uri.partition("?v=")[0] for pin in run.models] == [
        "isd:model/10M-Alpha"
    ]
    assert run.models[0].uri.partition("?v=")[2] and run.models[0].runtime_revision
    assert Runs(lab.project).result(run.id) == {"predictions": 1}
    assert lab.revisions() == [
        ("jobs.submit", "agent", [job_ref, run_ref]),
        ("jobs.finish", "studio", [job_ref, run_ref]),
    ]
    project = f"/workspace/projects/{lab.number}"
    changes = lab.window.person("GET", f"{project}/changes?after=0&state_after=0")
    assert job_ref in json.dumps(changes)


def test_a_job_that_saves_an_experiment_makes_one_revision_of_both(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def train(parameters: dict[str, Any], context: JobContext) -> Any:
        head = tmp_path / "head.json"
        head.write_text("{}", encoding="utf-8")
        experiment, _ = workspace.save_experiment(
            context.project_id or 0,
            parameters["dataset_id"],
            "Probe",
            [("Probe", "probe", head)],
            actor=Actor(kind="studio"),
        )
        return {"experiment_id": experiment}

    monkeypatch.setitem(runtime.JOB_HANDLERS, "models.train_probe", train)
    dataset = lab.window.dataset(lab.number, lab.uuid)
    wanted = {
        "dataset_id": number_of(dataset.partition("?v=")[0]),
        "task": "regression",
    }
    said = lab.person(submit(wanted, dataset, operation="models.train_probe"))[1]
    job_ref, run_ref = (ref["uri"] for ref in said["refs"])
    lab.finished(number_of(job_ref))

    submitted, ended = lab.revisions()
    assert (submitted[0], ended[0], ended[1]) == (
        "jobs.submit",
        "jobs.finish",
        "studio",
    )
    assert ended[2][:2] == [job_ref, run_ref]
    assert {uri.split("/")[3] for uri in ended[2][2:]} == {"experiment", "artifact"}
    run = Runs(lab.project).read(run_ref.rsplit("/", 1)[1])
    assert run.status == "succeeded"
    assert [pin.uri for pin in run.outputs] == ended[2][2:]
    assert [pin.uri for pin in run.inputs] == [dataset]


def test_a_comparison_names_the_jobs_that_it_reads(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(runtime.JOB_HANDLERS, "bench.compare", lambda p, c: {})
    lab.grant("bench.compare")
    refs = [lab.person(submit())[1]["refs"][0]["uri"] for _ in range(2)]
    wanted = {"job_ids": [number_of(ref) for ref in refs]}
    said = lab.agent(submit(wanted, refs[0], operation="bench.compare"))[1]
    assert said["error"]["message"] == say("job_inputs")
    queue: Jobs = runtime.app.state.jobs
    runs = [queue.commanded(number_of(ref)) for ref in refs]
    said = lab.agent(submit(wanted, *refs, operation="bench.compare"))[1]
    assert said["status"] == "applied"
    job_id = number_of(said["refs"][0]["uri"])
    lab.finished(job_id)
    run = Runs(lab.project).read(said["refs"][1]["uri"].rsplit("/", 1)[1])
    # each job by its run, which is the same run wherever the project is
    assert [pin.uri for pin in run.inputs] == [
        f"isd://{lab.uuid}/run/{json.loads(kept.run)['id']}" for kept in runs if kept
    ]


def test_a_grant_is_for_one_operation(lab: Lab, worker: Worker) -> None:
    lab.grant("models.predict")
    assert lab.agent(submit())[1]["status"] == "applied"
    said = lab.agent(submit(EMBED, operation="models.embed"))[1]
    assert said["status"] == "pending_approval"
    assert len(lab.jobs()) == 1


def test_an_agent_runs_the_operations_of_science_and_no_other(lab: Lab) -> None:
    sent = submit({}, operation="runtime.check_device")
    status, said = lab.agent(sent)
    assert (status, said["error"]["code"]) == (422, "invalid")
    assert said["error"]["message"] == say(
        "job_not_for_agents", operation="runtime.check_device"
    )
    status, said = lab.agent(submit({}, operation="models.nothing"))
    assert said["error"]["message"] == "Unknown job operation: models.nothing"
    status, said = lab.agent(submit({"model": "10M-Alpha"}))
    assert (status, said["error"]["code"]) == (422, "invalid")
    assert "records" in said["error"]["message"]
    assert lab.jobs() == []


def test_a_failed_and_a_cancelled_job_end_with_one_revision_each(
    lab: Lab, worker: Worker
) -> None:
    lab.grant("models.predict")
    worker.fails = True
    first = number_of(lab.agent(submit())[1]["refs"][0]["uri"])
    lab.finished(first)
    worker.fails = False
    worker.go.clear()
    worker.started.clear()
    running = number_of(lab.agent(submit())[1]["refs"][0]["uri"])
    waiting = number_of(lab.agent(submit())[1]["refs"][0]["uri"])
    assert worker.started.wait(10)

    refs = [f"isd://{lab.uuid}/job/{job}" for job in (waiting, running)]
    for ref in refs:  # a session cancels its own without asking
        assert lab.agent(command("jobs.cancel", ref))[1]["status"] == "applied"
    lab.finished(waiting)
    lab.finished(running)

    assert [lab.job(job)["status"] for job in (first, running, waiting)] == [
        "failed",
        "cancelled",
        "cancelled",
    ]
    ends = [refs[0] for op, _, refs in lab.revisions() if op == "jobs.finish"]
    assert sorted(map(number_of, ends)) == [first, running, waiting]
    statuses = {Runs(lab.project).read(i).status for i in Runs(lab.project).ids()}
    assert statuses == {"failed", "cancelled"}
    for job in (first, running, waiting):
        lab.window.person("POST", f"/jobs/{job}/cancel")  # a second press
    assert len([op for op, _, _ in lab.revisions() if op == "jobs.finish"]) == 3


def test_a_cancel_that_comes_too_late_changes_nothing(lab: Lab, worker: Worker) -> None:
    lab.grant("models.predict")
    ref = lab.agent(submit())[1]["refs"][0]["uri"]
    lab.finished(number_of(ref))
    before = lab.revisions()
    sent = command("jobs.cancel", ref)
    status, said = lab.agent(sent)
    assert (status, said["status"], said["rev"]) == (200, "applied", None)
    assert [r["uri"] for r in said["refs"]] == [ref]
    assert lab.revisions() == before
    assert lab.agent(sent)[1]["replayed"] is True


def test_a_cancel_of_another_actors_job_asks_the_person(
    lab: Lab, worker: Worker
) -> None:
    worker.go.clear()
    _, said = lab.person(submit())
    assert said["status"] == "applied"
    ref = said["refs"][0]["uri"]
    sent = command("jobs.cancel", ref)
    assert lab.agent(sent)[1]["status"] == "pending_approval"
    assert lab.job(number_of(ref))["status"] in ("queued", "running")
    assert lab.decide(sent)["status"] == "applied"
    lab.finished(number_of(ref))
    assert lab.job(number_of(ref))["status"] == "cancelled"


def test_a_cancel_allowed_after_the_job_ended_is_still_recorded(
    lab: Lab, worker: Worker
) -> None:
    worker.go.clear()
    _, said = lab.person(submit())
    ref = said["refs"][0]["uri"]
    sent = command("jobs.cancel", ref)
    assert lab.agent(sent)[1]["status"] == "pending_approval"
    worker.go.set()
    lab.finished(number_of(ref))
    before = len(lab.revisions())
    assert lab.decide(sent)["status"] == "applied"
    assert lab.revisions()[before:] == [("jobs.cancel", "agent", [ref])]
    assert lab.job(number_of(ref))["status"] == "succeeded"


def test_a_job_is_named_without_a_version_and_only_one_of_the_project(
    lab: Lab, worker: Worker
) -> None:
    status, said = lab.person(command("jobs.cancel", f"isd://{lab.uuid}/job/99"))
    assert (status, said["error"]["code"]) == (404, "not_found")
    versioned = command("jobs.cancel", f"isd://{lab.uuid}/job/1?v=r1.abc")
    status, _ = lab.person(versioned)
    assert status == 422
    other, other_uuid = lab.window.project("Other")
    mine = number_of(lab.person(submit())[1]["refs"][0]["uri"])
    # and one of version 1.0's, which no command asked for
    queue: Jobs = runtime.app.state.jobs
    old = int(str(queue.submit("models.predict", PREDICT, "cpu", lab.number)["id"]))
    for job_id in (mine, old):
        there = command("jobs.cancel", f"isd://{other_uuid}/job/{job_id}")
        status, said = lab.window.ask(
            DESKTOP, "POST", f"/workspace/projects/{other}/commands", there
        )
        assert (status, said["error"]["code"]) == (404, "not_found")


def test_one_command_id_is_one_job(lab: Lab, worker: Worker) -> None:
    lab.grant("models.predict")
    sent = submit()
    first = lab.agent(sent)[1]
    again = lab.agent(sent)[1]
    assert again["replayed"] and again["refs"] == first["refs"]
    other = {**sent, "args": {**sent["args"], "parameters": EMBED}}
    assert lab.agent(other)[1]["error"]["message"] == say("command_id_reused")
    assert lab.person(sent)[1]["replayed"]  # the person is shown every command
    assert len(lab.jobs()) == 1


def test_a_dataset_is_pinned_and_nothing_else_is_named(lab: Lab) -> None:
    dataset = lab.window.dataset(lab.number, lab.uuid)
    bare = dataset.partition("?v=")[0]
    train = {"dataset_id": number_of(bare), "task": "regression"}
    extra = lab.person(submit())[1]["refs"][0]["uri"]  # a job that it does not read
    for targets, code in [
        ((), "invalid"),
        ((dataset, extra), "invalid"),
        ((f"{bare}?v=sha256:{'0' * 64}",), "stale"),
    ]:
        said = lab.person(submit(train, *targets, operation="models.train_probe"))[1]
        assert said["error"]["code"] == code, targets
    said = lab.person(submit(PREDICT, dataset))[1]
    assert said["error"]["message"] == say("job_inputs")
    assert len(lab.jobs()) == 1


def test_a_number_that_no_project_can_hold_is_answered(lab: Lab) -> None:
    records = [{"id": "r1", "sequence": "GGGAAACCC"}]
    wanted = {"artifact_id": 10**30, "records": records}
    status, said = lab.person(submit(wanted, operation="models.apply_probe"))
    assert (status, said["status"]) == (201, "applied")  # the job says so, as in 1.0


# A probe's file ------------------------------------------------------------------------


def a_probe(lab: Lab) -> tuple[str, Path]:
    """A saved probe of the project's, by its pinned reference, and its file."""
    dataset = lab.window.dataset(lab.number, lab.uuid).partition("?v=")[0]
    file = lab.project.folder / "probe.json"
    head = {"model": "10M-Alpha", "depth": 12}
    head |= {"model_revision": "a1", "runtime_revision": "b2"}
    file.write_text(json.dumps(head), encoding="utf-8")
    _, (artifact,) = workspace.save_experiment(
        lab.number,
        number_of(dataset),
        "Probe",
        [("Probe", "probe", file)],
        actor=PERSON,
    )
    with lab.project.store.read() as db:
        digest = db.execute(
            "SELECT hash FROM artifacts WHERE id = ?", (artifact,)
        ).fetchone()[0]
    return f"isd://{lab.uuid}/artifact/{artifact}?v={digest}", file


def apply(probe: str) -> dict[str, Any]:
    parameters = {
        "artifact_id": number_of(probe.partition("?v=")[0]),
        "records": [{"id": "r1", "sequence": "GGGAAACCC"}],
    }
    return submit(parameters, probe, operation="models.apply_probe")


def test_a_probe_that_changes_before_the_yes_starts_nothing(lab: Lab) -> None:
    probe, file = a_probe(lab)
    sent = apply(probe)
    assert lab.agent(sent)[1]["status"] == "pending_approval"
    file.write_text(file.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    said = lab.decide(sent)
    assert (said["status"], said["error"]["code"]) == ("rejected", "stale")
    assert said["error"]["message"] == say(
        "probe_changed", artifact=number_of(probe.partition("?v=")[0])
    )
    assert lab.jobs() == []


@pytest.mark.parametrize("changes", [True, False], ids=["changed", "unchanged"])
def test_a_probe_that_changes_while_its_job_waits_is_not_applied(
    changes: bool, lab: Lab, worker: Worker
) -> None:
    probe, file = a_probe(lab)
    worker.go.clear()
    lab.grant("models.predict")
    held = lab.agent(submit())[1]["refs"][0]["uri"]  # the one worker is taken
    sent = apply(probe)
    assert lab.person(sent)[1]["status"] == "applied"
    job = lab.jobs()[0]["id"]  # the newest first
    if changes:
        file.write_text(file.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    worker.go.set()
    lab.finished(number_of(held))
    lab.finished(job)
    ended = lab.job(job)
    # no model is set up here, so a probe that passes the check goes on to say so
    refusal = say("probe_changed", artifact=number_of(probe.partition("?v=")[0]))
    assert ended["status"] == "failed"
    assert (ended["error"] == refusal) is changes
    assert changes or "set up" in ended["error"]


# Where the job's end cannot be recorded -------------------------------------------------


def test_a_forgotten_project_cancels_nothing_and_the_job_says_why(
    lab: Lab, worker: Worker
) -> None:
    worker.go.clear()
    ref = lab.person(submit())[1]["refs"][0]["uri"]
    assert worker.started.wait(10)
    runtime.app.state.project_jobs.projects.forget(lab.number)
    worker.go.set()
    job_id = number_of(ref)
    until(lambda: lab.job(job_id)["status"] == "failed")
    job = lab.job(job_id)
    assert job["error"].startswith(say("job_not_recorded", why="").rstrip())
    assert job["result"] == {"predictions": 1}


def test_the_service_records_later_what_it_could_not_record_at_once(
    desktop: None,  # noqa: F811
    worker: Worker,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    looked_at_often(monkeypatch)
    finish = Runs.finish
    refused: list[bool] = []

    def busy_once(self: Runs, *args: Any, **kwargs: Any) -> Any:
        if not refused:
            refused.append(True)
            raise OSError("The folder is busy")
        return finish(self, *args, **kwargs)

    monkeypatch.setattr(Runs, "finish", busy_once)
    worker.fails = True
    with window() as ask:
        lab = Lab(ask)
        job = number_of(lab.person(submit())[1]["refs"][0]["uri"])
        lab.finished(job)
        assert refused and [op for op, _, _ in lab.revisions()] == [
            "jobs.submit",
            "jobs.finish",
        ]


# Version 1.0's routes ------------------------------------------------------------------


def test_a_version_1_job_of_a_project_is_asked_for_as_a_command_is(
    lab: Lab, worker: Worker
) -> None:
    worker.go.clear()
    body = {
        "operation": "models.predict",
        "parameters": PREDICT,
        "device": "cpu",
        "project_id": lab.number,
    }
    status, job = lab.window.ask(DESKTOP, "POST", "/jobs", body)
    assert (status, job["project_id"], job["parameters"]) == (202, lab.number, PREDICT)
    assert lab.window.ask(DESKTOP, "POST", f"/jobs/{job['id']}/cancel")[0] == 200
    lab.finished(job["id"])
    assert [op for op, _, _ in lab.revisions()] == [
        "jobs.submit",
        "jobs.cancel",
        "jobs.finish",
    ]
    (run,) = Runs(lab.project).ids()
    assert Runs(lab.project).read(run).config["pinned_by"] == "studio"


def test_a_version_1_job_without_a_project_is_as_it_was(
    lab: Lab, worker: Worker
) -> None:
    body = {"operation": "models.predict", "parameters": PREDICT, "device": "cpu"}
    assert lab.window.ask(DESKTOP, "POST", "/jobs", body)[0] == 202
    assert lab.revisions() == []


# Stopped between the queue and the start -----------------------------------------------


class Kill(BaseException):
    """A stop at a named point: nothing that follows it runs, not even what undoes."""


class Bench:
    """The queue and the commands of one service, without the service."""

    def __init__(self, data: Path, projects: Projects, worker: Worker) -> None:
        self.queue = Jobs(
            data / "jobs.sqlite3", {"models.predict": worker}, job_inputs.CHECKS
        )
        self.jobs = ProjectJobs(self.queue, projects)
        self.commands = Commands(
            _allow, self.jobs.operations, carried=self.jobs.carried
        )
        self.jobs.commands = self.commands

    def send(self, project: Project, sent: dict[str, Any]) -> Reply:
        return self.commands.execute(
            project, Command.model_validate(sent), PERSON, can_wait=True
        )

    def close(self) -> None:
        self.queue.close()


def _allow(question: Question) -> Allowed:
    return Allowed()


def _no_hazard(folder: Path) -> list[Hazard]:
    return []


@pytest.fixture
def service(tmp_path: Path) -> Iterator[tuple[Projects, Project]]:
    projects = Projects(tmp_path / "data", port=4100, detector=_no_hazard)
    work = tmp_path / "work"
    work.mkdir()
    yield projects, projects.create("Lab", work)
    projects.close()


def _killed(*args: object, **kwargs: object) -> None:
    raise Kill


def _revisions(project: Project) -> list[str]:
    with project.store.read() as db:
        return [
            row[0]
            for row in db.execute(
                "SELECT op FROM revisions WHERE op LIKE 'jobs.%' ORDER BY rev"
            )
        ]


@pytest.mark.parametrize(
    "point, stored",
    [
        ((Transaction, "save_command"), False),
        ((Runs, "put"), True),
        ((Jobs, "release"), True),
    ],
    ids=["before the commit", "before the run is written", "before the worker has it"],
)
def test_a_service_stopped_at_each_step_starts_one_job_at_most(
    point: tuple[type, str],
    stored: bool,
    service: tuple[Projects, Project],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    projects, project = service
    worker = Worker()
    sent = submit()
    first = Bench(tmp_path / "data", projects, worker)
    with monkeypatch.context() as patched:
        patched.setattr(*point, _killed)
        with pytest.raises(Kill):
            first.send(project, sent)
    assert (project.store.command(sent["id"]) is not None) is stored
    assert worker.ran == []

    monkeypatch.setattr(jobs, "_owner_alive", lambda pid: False)  # it is gone
    second = Bench(tmp_path / "data", projects, worker)
    (job,) = second.queue.list()
    assert (job["status"], job["error"]) == ("failed", INTERRUPTED)
    second.jobs.keep(project)
    second.jobs.keep(project)  # recorded once
    assert _revisions(project) == (["jobs.submit", "jobs.finish"] if stored else [])
    if stored:
        (run,) = Runs(project).ids()
        assert Runs(project).read(run).status == "failed"
    else:
        assert Runs(project).ids() == []

    again = second.send(project, sent)
    assert again.result.status == "applied" and len(second.queue.list()) == 1
    if stored:
        assert again.result.replayed and worker.ran == []
    else:  # the row that never started is taken up, and runs once
        until(lambda: second.queue.commanded(1).recorded)  # type: ignore[union-attr]
        assert worker.ran == [PREDICT]
        assert second.queue.get(1)["status"] == "succeeded"
        assert _revisions(project) == ["jobs.submit", "jobs.finish"]
        (run,) = Runs(project).ids()
        assert Runs(project).read(run).status == "succeeded"
    first.close()
    second.close()


def test_the_queue_remembers_what_a_command_id_asked_for(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Where the command itself was never stored."""
    projects, project = service
    worker = Worker()
    sent = submit()
    first = Bench(tmp_path / "data", projects, worker)
    with monkeypatch.context() as patched:
        patched.setattr(Transaction, "save_command", _killed)
        with pytest.raises(Kill):
            first.send(project, sent)
    monkeypatch.setattr(jobs, "_owner_alive", lambda pid: False)
    second = Bench(tmp_path / "data", projects, worker)
    changed = {**PREDICT, "records": [{"id": "r2", "sequence": "GGGAAACCC"}]}
    other = {**sent, "args": {**sent["args"], "parameters": changed}}
    refused = second.send(project, other).result.error
    assert refused is not None and refused.message == say("command_id_reused")
    assert len(second.queue.list()) == 1 and worker.ran == []
    assert project.store.command(sent["id"]) is None  # the ID is still the job's
    first.close()
    second.close()


def test_a_command_that_is_still_being_applied_is_not_taken_up(
    tmp_path: Path,
) -> None:
    queue = Jobs(tmp_path / "jobs.sqlite3", {"models.predict": Worker()})
    asked = jobs.Commanded("u", "c", "d", "{}")
    held = queue.hold("models.predict", PREDICT, "cpu", 1, commanded=asked)
    with pytest.raises(RuntimeError, match="still being applied"):
        queue.hold("models.predict", PREDICT, "cpu", 1, commanded=asked)
    queue.drop(held)
    assert queue.list() == []
    queue.close()


def test_a_run_that_cannot_be_written_starts_no_job(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    projects, project = service
    worker = Worker()
    bench = Bench(tmp_path / "data", projects, worker)

    def full(*args: object) -> None:
        raise OSError("No space left on device")

    now = [0.0]
    bench.jobs.clock = lambda: now[0]
    with monkeypatch.context() as patched:
        patched.setattr(Runs, "put", full)
        assert bench.send(project, submit()).result.status == "applied"
        bench.jobs.keep(project)  # still cannot be written: tried again later
    job = bench.queue.get(1)
    assert job["status"] == "failed" and worker.ran == []
    assert str(job["error"]).endswith("No space left on device")
    assert _revisions(project) == ["jobs.submit"]
    bench.jobs.keep(project)  # not yet: the pause is not over
    assert _revisions(project) == ["jobs.submit"]
    now[0] += 2
    bench.jobs.keep(project)
    assert _revisions(project) == ["jobs.submit", "jobs.finish"]
    (run,) = Runs(project).ids()
    assert Runs(project).read(run).message == job["error"]
    bench.close()


def test_a_job_of_another_runtime_is_not_cancelled_from_here(
    service: tuple[Projects, Project], tmp_path: Path
) -> None:
    projects, project = service
    worker = Worker()
    worker.go.clear()
    first = Bench(tmp_path / "data", projects, worker)
    ref = first.send(project, submit()).result.refs[0].uri
    second = Bench(tmp_path / "data", projects, Worker())
    reply = second.send(project, command("jobs.cancel", ref))
    assert reply.status == 409 and reply.result.error is not None
    assert reply.result.error.message.startswith(
        "Cancel this job in the Studio runtime"
    )
    assert second.queue.get(1)["status"] in ("queued", "running")
    worker.go.set()
    first.close()
    second.close()


def test_a_write_that_was_kept_is_not_undone(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    projects, project = service
    worker = Worker()
    worker.go.clear()  # the job's end is not written while the store is broken
    bench = Bench(tmp_path / "data", projects, worker)

    def broken(*args: object) -> None:
        raise sqlite3.OperationalError("disk I/O error")

    sent = submit()
    with monkeypatch.context() as patched:
        patched.setattr(ProjectStore, "_after_a_commit", broken)
        with pytest.raises(sqlite3.OperationalError):
            bench.send(project, sent)
    assert project.store.command(sent["id"]) is not None
    assert len(bench.queue.list()) == 1
    worker.go.set()
    until(lambda: bench.queue.commanded(1).recorded)  # type: ignore[union-attr]
    assert len(worker.ran) == 1
    bench.close()


def test_a_job_reaches_no_project_but_its_own(
    service: tuple[Projects, Project],
) -> None:
    projects, project = service
    workspace.use_projects(projects)
    token = CURRENT.set(JobScope("another", (), {}))
    try:
        with pytest.raises(ProjectError) as refused:
            workspace.records(project.project_id, 1)
        assert refused.value.code == "job_other_project"
    finally:
        CURRENT.reset(token)
        workspace.start()


def test_a_commit_that_fails_starts_nothing_and_keeps_no_job(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    projects, project = service
    worker = Worker()
    bench = Bench(tmp_path / "data", projects, worker)

    def broken(*args: object) -> None:
        raise sqlite3.OperationalError("disk I/O error")

    with monkeypatch.context() as patched:
        patched.setattr(Transaction, "save_command", broken)
        with pytest.raises(sqlite3.OperationalError):
            bench.send(project, submit())
    assert bench.queue.list() == [] and worker.ran == []
    assert _revisions(project) == [] and Runs(project).ids() == []
    assert bench.send(project, submit()).result.status == "applied"
    until(lambda: bench.queue.commanded(1).recorded)  # type: ignore[union-attr]
    assert len(worker.ran) == 1
    bench.close()


def test_a_service_that_does_not_own_the_project_starts_nothing(
    service: tuple[Projects, Project], tmp_path: Path
) -> None:
    projects, project = service
    worker = Worker()
    owner = Bench(tmp_path / "data", projects, worker)
    other_projects = Projects(tmp_path / "data", port=4101, detector=_no_hazard)
    other = Bench(tmp_path / "data", other_projects, worker)
    reader = other_projects.get(project.project_id)
    assert not reader.owner
    reply = other.send(reader, submit())
    assert (reply.status, reply.result.error.code) == (409, "not_owner")  # type: ignore[union-attr]
    assert other.queue.list() == [] and worker.ran == []
    other.jobs.keep(reader)  # a reader records nothing
    assert owner.send(project, submit()).result.status == "applied"
    owner.close()
    other.close()
    other_projects.close()


def test_the_same_command_sent_twice_at_once_makes_one_job(
    service: tuple[Projects, Project], tmp_path: Path
) -> None:
    projects, project = service
    worker = Worker()
    bench = Bench(tmp_path / "data", projects, worker)
    sent = submit()
    replies: list[Reply] = []
    threads = [
        threading.Thread(target=lambda: replies.append(bench.send(project, sent)))
        for _ in range(8)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(20)
    refs = {tuple(ref.uri for ref in reply.result.refs) for reply in replies}
    assert len(replies) == 8 and len(refs) == 1 and len(bench.queue.list()) == 1
    until(lambda: bench.queue.commanded(1).recorded)  # type: ignore[union-attr]
    assert len(worker.ran) == 1
    bench.close()


def test_a_new_command_id_is_a_new_job(
    service: tuple[Projects, Project], tmp_path: Path
) -> None:
    projects, project = service
    bench = Bench(tmp_path / "data", projects, Worker())
    for _ in range(2):
        assert bench.send(project, submit()).result.status == "applied"
    assert len(bench.queue.list()) == 2
    bench.close()


def test_a_probe_is_pinned_as_a_list_pins_it(lab: Lab) -> None:
    probe, _ = a_probe(lab)
    bare = probe.partition("?v=")[0]
    path = f"/workspace/projects/{lab.number}/resources?kind=artifact"
    listed = lab.window.person("GET", path)["items"][0]["ref"]["uri"]
    assert listed.startswith(f"{bare}?v=r")
    parameters = {
        "artifact_id": number_of(bare),
        "records": [{"id": "r1", "sequence": "GGGAAACCC"}],
    }
    older = f"{bare}?v=r1.{listed.rsplit('.', 1)[1]}"
    assert older != listed
    said = lab.person(submit(parameters, older, operation="models.apply_probe"))[1]
    assert said["error"]["code"] == "stale"
    assert said["error"]["current"] == {older: listed.partition("?v=")[2]}
    said = lab.person(submit(parameters, listed, operation="models.apply_probe"))[1]
    assert said["status"] == "applied", said
    # the run names the probe by the hash, which is what the job checks
    run = Runs(lab.project).read(said["refs"][1]["uri"].rsplit("/", 1)[1])
    assert [pin.uri for pin in run.inputs] == [probe]


def test_a_cancel_by_a_run_says_to_name_the_job(lab: Lab) -> None:
    run = lab.person(submit())[1]["refs"][1]["uri"]
    said = lab.person(command("jobs.cancel", run))[1]
    assert said["error"]["message"] == say("target_run")
