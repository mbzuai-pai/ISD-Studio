"""What the commands of jobs guard: what the person is told, what is opened and when, what
a full disk or a busy database leaves behind, and what waits for what (ADR 0023)."""

# the fixtures of the tests beside this one are imported, and taken as arguments
# ruff: noqa: F811

import json
import logging
import os
import shutil
import sqlite3
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import Any

import pytest
from test_job_commands import (  # noqa: F401
    PERSON,
    PREDICT,
    Bench,
    Kill,
    Lab,
    Worker,
    _killed,
    _revisions,
    a_probe,
    apply,
    lab,
    number_of,
    service,
    submit,
    worker,
)
from test_project_routes import (  # noqa: F401
    DESKTOP,
    command,
    desktop,
    looked_at_often,
    revoked_elsewhere,
    until,
    window,
)
from test_workspace_preview import own_folders, previews  # noqa: F401

from isd_studio import job_commands, jobs, probe_files, runtime, workspace
from isd_studio.atlas import library
from isd_studio.jobs import INTERRUPTED, NOT_STARTED, Commanded, JobContext, Jobs
from isd_studio.providers import resources
from isd_studio.workspace import reader
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.runs import RunOver, Runs
from isd_studio.workspace.words import say
from isd_workspace_protocol import Actor
from isd_workspace_protocol.commands import Command

OTHER = Actor(kind="agent", session="s2")


def data_dir() -> Path:
    folder: Path = runtime.app.state.project_jobs.projects.data_dir
    return folder


def asked(lab: Lab, sent: dict[str, Any]) -> str:
    """The sentence that the person is asked."""
    said = lab.agent(sent)[1]
    assert said["status"] == "pending_approval", said
    record = lab.window.person("GET", f"{lab.commands}/{sent['id']}")
    return str(record["request"]["words"])


def refused(lab: Lab, sent: dict[str, Any], status: int, sentence: str) -> None:
    got, said = lab.person(sent)
    assert (got, said["status"]) == (status, "rejected"), said
    assert said["error"]["message"] == sentence


def artifact_of(probe: str) -> int:
    return number_of(probe.partition("?v=")[0])


@contextmanager
def another_write(project: Project) -> Iterator[None]:
    """A write of the project's that goes on until it is let go."""
    inside, done = threading.Event(), threading.Event()

    def hold() -> None:
        with project.store.transaction({"kind": "person"}, "test.slow"):
            inside.set()
            done.wait(20)

    thread = threading.Thread(target=hold)
    thread.start()
    assert inside.wait(5)
    try:
        yield
    finally:
        done.set()
        thread.join(5)


# What the person is told ----------------------------------------------------------------


def test_the_person_is_told_the_model_and_how_many_sequences(lab: Lab) -> None:
    two = {"id": "r2", "sequence": "GGGAAACCC"}
    wanted = {**PREDICT, "records": [*PREDICT["records"], two]}
    revision = resources.active_revision(data_dir(), "10M-Alpha")
    words = asked(lab, submit(wanted))
    assert words == say(
        "job_predict",
        model=f"10M-Alpha (revision {revision[:8]})",
        count=2,
        device="cpu",
    )


def test_the_person_is_told_the_model_that_trains_and_the_sequences_of_a_probe(
    lab: Lab,
) -> None:
    probe, _ = a_probe(lab)
    dataset = lab.window.person(
        "GET", f"/workspace/projects/{lab.number}/resources?kind=dataset"
    )["items"][0]["ref"]["uri"]
    wanted = {
        "dataset_id": number_of(dataset.partition("?v=")[0]),
        "task": "regression",
        "model": "10M-Alpha",
    }
    words = asked(lab, submit(wanted, dataset, operation="models.train_probe"))
    assert words.startswith("Train a probe with 10M-Alpha (revision ")
    words = asked(lab, apply(probe))
    assert words == say("job_apply", artifact=artifact_of(probe), count=1, device="cpu")


# A probe's file -------------------------------------------------------------------------


def _remove(file: Path, lab: Lab) -> None:
    file.unlink()


def _pipe(file: Path, lab: Lab) -> None:
    file.unlink()
    os.mkfifo(file)


def _symlink_to_the_store(file: Path, lab: Lab) -> None:
    file.unlink()
    file.symlink_to(lab.project.folder / ".isd" / "studio.sqlite3")


def _second_name_of_the_store(file: Path, lab: Lab) -> None:
    file.unlink()
    os.link(lab.project.folder / ".isd" / "studio.sqlite3", file)


def _second_name(file: Path, lab: Lab) -> None:
    os.link(file, file.with_name("again.json"))


def _a_link_to_a_database_in_the_folder(file: Path, lab: Lab) -> None:
    """As of a copy of another project, which lies in this one."""
    store = lab.project.folder / "old" / ".isd" / "studio.sqlite3"
    store.parent.mkdir(parents=True)
    store.write_bytes(b"not read")
    file.unlink()
    file.symlink_to(store)


def _a_folder(file: Path, lab: Lab) -> None:
    file.unlink()
    file.mkdir()


SPOILT: dict[str, tuple[Callable[[Path, Lab], None], int, str]] = {
    "gone": (_remove, 409, "probe_gone"),
    "a pipe": (_pipe, 422, "probe_unreadable"),
    "a link to the store": (_symlink_to_the_store, 422, "probe_unreadable"),
    "the store itself": (_second_name_of_the_store, 422, "probe_unreadable"),
    "two names": (_second_name, 422, "probe_unreadable"),
    "a folder": (_a_folder, 422, "probe_unreadable"),
    "a database": (_a_link_to_a_database_in_the_folder, 422, "probe_unreadable"),
}


@pytest.mark.skipif(os.name == "nt", reason="pipes and links as POSIX makes them")
@pytest.mark.parametrize("spoil, status, code", SPOILT.values(), ids=SPOILT)
def test_a_probe_file_that_is_not_one_is_refused_and_harms_nothing(
    spoil: Callable[[Path, Lab], None], status: int, code: str, lab: Lab
) -> None:
    probe, file = a_probe(lab)
    spoil(file, lab)
    refused(lab, apply(probe), status, say(code, artifact=artifact_of(probe)))
    assert lab.jobs() == []
    # the project is written as before: no lock of it was lost
    assert lab.person(submit())[1]["status"] == "applied"


def test_a_probe_file_over_the_limit_is_refused(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    probe, file = a_probe(lab)
    monkeypatch.setattr(probe_files, "LIMIT", file.stat().st_size - 1)
    sentence = say("probe_unreadable", artifact=artifact_of(probe))
    refused(lab, apply(probe), 422, sentence)


def test_a_probe_file_is_not_opened_before_the_yes(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    probe, _ = a_probe(lab)
    opened: list[str] = []
    content = reader.Reader.content

    def noted(self: reader.Reader, name: str, limit: int) -> bytes | None:
        opened.append(name)
        return content(self, name, limit)

    monkeypatch.setattr(reader.Reader, "content", noted)
    sent = apply(probe)
    assert lab.agent(sent)[1]["status"] == "pending_approval"
    assert "probe.json" not in opened
    assert lab.decide(sent, allow=False)["status"] == "rejected"
    assert "probe.json" not in opened
    sent = apply(probe)
    assert lab.agent(sent)[1]["status"] == "pending_approval"
    assert lab.decide(sent)["status"] == "applied"
    assert "probe.json" in opened


@pytest.mark.skipif(os.name == "nt", reason="pipes as POSIX makes them")
def test_the_job_reads_a_probe_as_the_command_does(lab: Lab, worker: Worker) -> None:
    probe, file = a_probe(lab)
    worker.go.clear()
    lab.grant("models.predict")
    held = lab.agent(submit())[1]["refs"][0]["uri"]  # the one worker is taken
    assert lab.person(apply(probe))[1]["status"] == "applied"
    job = lab.jobs()[0]["id"]
    _pipe(file, lab)
    worker.go.set()
    lab.finished(number_of(held))
    lab.finished(job)
    ended = lab.job(job)
    sentence = say("probe_unreadable", artifact=artifact_of(probe))
    assert (ended["status"], ended["error"]) == ("failed", sentence)


def test_a_probe_without_a_hash_is_not_applied(lab: Lab) -> None:
    probe, _ = a_probe(lab)
    with lab.project.store.transaction({"kind": "person"}, "test.unhash") as tx:
        tx.db.execute(
            "UPDATE artifacts SET hash = NULL WHERE id = ?", (artifact_of(probe),)
        )
        tx.changed(probe.partition("?v=")[0])
    unnamed = apply(probe) | {"targets": []}  # no pin can be given of it
    refused(lab, unnamed, 422, say("probe_unhashed"))
    assert lab.jobs() == []


def test_the_run_of_an_applied_probe_names_its_model(lab: Lab) -> None:
    probe, _ = a_probe(lab)
    said = lab.person(apply(probe))[1]
    job_ref, run_ref = (ref["uri"] for ref in said["refs"])
    lab.finished(number_of(job_ref))
    (model,) = Runs(lab.project).read(run_ref.rsplit("/", 1)[1]).models
    assert (model.uri, model.runtime_revision) == ("isd:model/10M-Alpha?v=a1", "b2")


# A probe outside the project folder -----------------------------------------------------


def trained(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, where: Callable[[int], Path]
) -> str:
    """A probe that a job of the project saved, its file where ``where`` says."""

    def train(parameters: dict[str, Any], context: JobContext) -> Any:
        head = where(context.project_id or 0)
        head.parent.mkdir(parents=True, exist_ok=True)
        saved = {"model": "10M-Alpha", "model_revision": "a1", "runtime_revision": "b2"}
        head.write_text(json.dumps(saved), encoding="utf-8")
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
    lab.finished(number_of(said["refs"][0]["uri"]))
    return newest_artifact(lab)


def newest_artifact(lab: Lab) -> str:
    with lab.project.store.read() as db:
        row = db.execute(
            "SELECT id, hash, storage FROM artifacts ORDER BY id DESC LIMIT 1"
        ).fetchone()
    assert row["storage"] == "external"
    return f"isd://{lab.uuid}/artifact/{row['id']}?v={row['hash']}"


def test_an_agent_applies_a_probe_that_a_job_of_the_project_made(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    probe = trained(
        lab, monkeypatch, lambda n: data_dir() / "artifacts" / str(n) / "head.json"
    )
    lab.grant("models.apply_probe")
    said = lab.agent(apply(probe))[1]
    assert said["status"] == "applied", said


@pytest.mark.parametrize("made", [True, False], ids=["a job's", "registered"])
def test_an_agent_applies_no_other_probe_from_outside_the_folder(
    made: bool, lab: Lab, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    if made:  # by a run, and not in Studio's folder of probes
        probe = trained(lab, monkeypatch, lambda n: tmp_path / "head.json")
    else:  # in Studio's folder of probes, and made by no run
        folder = data_dir() / "artifacts" / str(lab.number)
        folder.mkdir(parents=True)
        head = folder / "head.json"
        head.write_text("{}", encoding="utf-8")
        dataset = lab.window.dataset(lab.number, lab.uuid).partition("?v=")[0]
        workspace.save_experiment(
            lab.number,
            number_of(dataset),
            "Probe",
            [("Probe", "probe", head)],
            actor=PERSON,
        )
        probe = newest_artifact(lab)
    lab.grant("models.apply_probe")
    status, said = lab.agent(apply(probe))
    assert (status, said["error"]["code"]) == (422, "invalid")
    sentence = say("probe_outside", artifact=artifact_of(probe))
    assert said["error"]["message"] == sentence
    # the person reads it, and is told what is in it
    got = lab.person(apply(probe))[1]
    assert (got["status"] == "applied") is made


# The gate comes first -------------------------------------------------------------------


def test_a_read_only_session_has_nothing_looked_up(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime.app.state.permissions.change(
        lab.uuid, lambda draft: draft.set_preset("s1", "read-only")
    )
    checked: list[str] = []
    check = Jobs.check

    def noted(self: Jobs, operation: str, *args: Any) -> None:
        checked.append(operation)
        check(self, operation, *args)

    monkeypatch.setattr(Jobs, "check", noted)
    status, said = lab.agent(submit())
    assert (status, said["error"]["code"]) == (403, "denied")
    assert checked == []


def test_a_command_names_no_more_than_a_thousand_jobs(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(runtime.JOB_HANDLERS, "bench.compare", lambda p, c: {})
    lab.grant("bench.compare")
    over = {"job_ids": list(range(1, job_commands.MOST + 2))}
    status, said = lab.agent(submit(over, operation="bench.compare"))
    sentence = say("job_too_many", limit=job_commands.MOST)
    assert (status, said["error"]["message"]) == (422, sentence)
    assert lab.jobs() == []
    most = {"job_ids": list(range(1, job_commands.MOST + 1))}
    said = lab.agent(submit(most, operation="bench.compare"))[1]
    assert said["status"] == "applied"  # what is wrong with them, the job says
    lab.finished(number_of(said["refs"][0]["uri"]))


def test_an_agents_parameters_are_checked_as_the_command_is_read(lab: Lab) -> None:
    lab.grant("bench.compare")
    status, said = lab.agent(submit({"job_ids": "all"}, operation="bench.compare"))
    assert (status, said["error"]["code"]) == (422, "invalid")
    assert said["error"]["message"].startswith("Invalid parameters for bench.compare")
    assert lab.jobs() == []


def test_parameters_that_are_no_json_are_refused(
    service: tuple[Projects, Project], tmp_path: Path
) -> None:
    projects, project = service
    bench = Bench(tmp_path / "data", projects, Worker())
    # an operation that no check reads the parameters of
    bench.queue.handlers = {"runtime.check_device": Worker()}
    wanted = {"dtype": float("nan")}
    sent = submit(wanted, operation="runtime.check_device")
    said = bench.send(project, sent).result
    assert said.error is not None and said.error.code == "invalid"
    assert bench.queue.list() == []
    bench.close()


# A busy queue database ------------------------------------------------------------------


def test_a_busy_queue_database_is_said_so_and_holds_nothing_else(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(job_commands, "_SOON", 0.2)
    other = sqlite3.connect(runtime.app.state.jobs.path)
    other.execute("BEGIN EXCLUSIVE")
    try:
        start = time.monotonic()
        status, said = lab.person(submit())
        assert (status, said["error"]["code"]) == (503, "unavailable")
        assert said["error"]["message"] == say("job_queue_busy")
        assert time.monotonic() - start < 10
        lab.window.dataset(lab.number, lab.uuid)  # a write of the project's
    finally:
        other.rollback()
        other.close()
    assert lab.person(submit())[1]["status"] == "applied"


# Cancel ---------------------------------------------------------------------------------


def test_a_cancel_does_not_wait_for_another_write(lab: Lab, worker: Worker) -> None:
    worker.go.clear()
    ref = lab.person(submit())[1]["refs"][0]["uri"]
    assert worker.started.wait(10)
    job_id = number_of(ref)
    with another_write(lab.project):
        start = time.monotonic()
        sent = command("jobs.cancel", ref)
        status, said = lab.person(sent)
        assert (status, said["status"], said["rev"]) == (200, "applied", None)
        assert time.monotonic() - start < 6
        until(lambda: lab.job(job_id)["status"] == "cancelled")
        again = lab.person(sent)[1]
        assert again["replayed"] and again["status"] == "applied"
    until(lambda: "jobs.cancel" in [op for op, _, _ in lab.revisions()], 30)
    lab.finished(job_id)
    ops = [op for op, _, _ in lab.revisions()]
    assert ops == ["jobs.submit", "jobs.cancel", "jobs.finish"]  # once each
    assert lab.person(sent)[1]["replayed"]


def test_version_1s_cancel_does_not_wait_for_the_project(
    lab: Lab, worker: Worker
) -> None:
    worker.go.clear()
    ref = lab.person(submit())[1]["refs"][0]["uri"]
    assert worker.started.wait(10)
    job_id = number_of(ref)
    with another_write(lab.project):
        start = time.monotonic()
        status, said = lab.window.ask(DESKTOP, "POST", f"/jobs/{job_id}/cancel")
        assert (status, said["message"]) == (200, "Cancellation requested")
        assert time.monotonic() - start < 2
        until(lambda: lab.job(job_id)["status"] == "cancelled")
    lab.finished(job_id)
    ops = [op for op, _, _ in lab.revisions()]
    assert ops == ["jobs.submit", "jobs.cancel", "jobs.finish"]


def test_the_owner_stores_later_what_a_cancel_could_not_store(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    started, go = threading.Event(), threading.Event()

    def deaf(parameters: dict[str, Any], context: JobContext) -> Any:
        started.set()  # it does not look for a cancel until it is let go
        go.wait(40)
        return {}

    monkeypatch.setitem(runtime.JOB_HANDLERS, "models.predict", deaf)
    ref = lab.person(submit())[1]["refs"][0]["uri"]
    assert started.wait(10)
    with another_write(lab.project):
        assert lab.person(command("jobs.cancel", ref))[1]["rev"] is None
    try:  # its job has not ended, so nothing but the upkeep can store the cancel
        until(lambda: "jobs.cancel" in [op for op, _, _ in lab.revisions()], 30)
    finally:
        go.set()
    lab.finished(number_of(ref))


def test_the_persons_yes_cancels_no_job_of_another_runtime(
    lab: Lab, worker: Worker
) -> None:
    other = Jobs(runtime.app.state.jobs.path, {"models.predict": worker})
    worker.go.clear()
    try:
        job = other.submit("models.predict", PREDICT, "cpu", lab.number)["id"]
        sent = command("jobs.cancel", f"isd://{lab.uuid}/job/{job}")
        assert lab.agent(sent)[1]["status"] == "pending_approval"
        said = lab.decide(sent)
        assert said["error"]["code"] == "conflict", said
        assert said["error"]["message"].startswith("Cancel this job in the Studio")
    finally:
        worker.go.set()
        other.close()


# Two presses of Allow -------------------------------------------------------------------


def test_a_second_allow_is_given_the_answer_of_the_first(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    sent = submit()
    assert lab.agent(sent)[1]["status"] == "pending_approval"
    holding, let_go = threading.Event(), threading.Event()
    hold = Jobs.hold

    def slow(self: Jobs, *args: Any, **kwargs: Any) -> int:
        holding.set()
        let_go.wait(10)
        return hold(self, *args, **kwargs)

    monkeypatch.setattr(Jobs, "hold", slow)
    path = f"{lab.commands}/{sent['id']}/decision"
    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(lab.window.ask, DESKTOP, "POST", path, {"allow": True})
        assert holding.wait(10)
        second = pool.submit(lab.window.ask, DESKTOP, "POST", path, {"allow": True})
        time.sleep(0.5)  # it has read the command as waiting, and waits to write
        let_go.set()
        answers = [first.result(20), second.result(20)]
    got = [(status, said["status"]) for status, said in answers]
    assert got == [(200, "applied")] * 2
    assert len(lab.jobs()) == 1


# A full disk ----------------------------------------------------------------------------


class Full:
    """The queue's database, once told to, writes nothing."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.on = False
        db = Jobs._db
        full = self

        @contextmanager
        def failing(queue: Jobs) -> Iterator[sqlite3.Connection]:
            if full.on:
                raise sqlite3.OperationalError("database or disk is full")
            with db(queue) as connection:
                yield connection

        monkeypatch.setattr(Jobs, "_db", failing)


@pytest.mark.parametrize("fails_at", ["drop", "abandon", "release"])
def test_a_full_disk_leaves_no_job_that_waits_for_nothing(
    fails_at: str,
    service: tuple[Projects, Project],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    projects, project = service
    worker = Worker()
    bench = Bench(tmp_path / "data", projects, worker)
    full = Full(monkeypatch)
    step = getattr(Jobs, fails_at)

    def then_full(queue: Jobs, *args: Any) -> None:
        full.on = True
        try:
            step(queue, *args)
        finally:
            full.on = False

    monkeypatch.setattr(Jobs, fails_at, then_full)
    if fails_at == "drop":  # a command that is not stored

        def not_stored(*args: object) -> None:
            raise sqlite3.OperationalError("database or disk is full")

        monkeypatch.setattr(
            "isd_studio.workspace.store.Transaction.save_command", not_stored
        )
        with pytest.raises(sqlite3.OperationalError):
            bench.send(project, submit())
    else:
        if fails_at == "abandon":  # and its run cannot be written either

            def no_run(*args: object) -> None:
                raise OSError("No space left on device")

            monkeypatch.setattr(Runs, "put", no_run)
        with suppress(sqlite3.OperationalError):
            bench.send(project, submit())
        monkeypatch.setattr(Runs, "put", Runs.__dict__["put"])
    if fails_at == "release":  # it runs all the same: its command is stored
        until(lambda: bench.queue.get(1)["status"] == "succeeded")
        assert len(worker.ran) == 1
    else:
        assert bench.queue.get(1)["status"] == "queued"
        bench.jobs.keep(project)
        job = bench.queue.get(1)
        assert (job["status"], job["error"]) == ("failed", NOT_STARTED)
        assert worker.ran == []
    bench.close()


# What the queue keeps -------------------------------------------------------------------


def test_the_queue_keeps_one_job_for_a_command_and_its_sender(tmp_path: Path) -> None:
    worker = Worker()
    queue = Jobs(tmp_path / "jobs.sqlite3", {"models.predict": worker})
    kept = Commanded("u", "c", "d", "{}")
    mine = Actor(kind="agent", session="s1")
    job = queue.hold(
        "models.predict", PREDICT, "cpu", 1, commanded=kept, submitter=mine
    )
    queue.release(job)
    until(lambda: queue.get(job)["status"] == "succeeded")
    # the same command again runs nothing, also where it was never stored
    assert (
        queue.hold("models.predict", PREDICT, "cpu", 1, commanded=kept, submitter=mine)
        == job
    )
    assert queue.get(job)["status"] == "succeeded" and len(worker.ran) == 1
    with pytest.raises(jobs.CommandReused):
        queue.hold("models.predict", PREDICT, "cpu", 1, commanded=kept, submitter=OTHER)
    queue.close()


def test_a_job_released_as_the_queue_closes_is_interrupted(tmp_path: Path) -> None:
    queue = Jobs(tmp_path / "jobs.sqlite3", {"models.predict": Worker()})
    job = queue.hold("models.predict", PREDICT, "cpu", 1)
    queue.close()
    queue.release(job)
    assert (queue.get(job)["status"], queue.get(job)["error"]) == (
        "failed",
        INTERRUPTED,
    )


def test_another_session_does_not_take_up_a_job_of_a_command_that_was_not_stored(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    projects, project = service
    sent = submit()
    first = Bench(tmp_path / "data", projects, Worker())
    with monkeypatch.context() as patched:
        patched.setattr("isd_studio.workspace.store.Transaction.save_command", _killed)
        with pytest.raises(Kill):
            first.send(project, sent)
    second = Bench(tmp_path / "data", projects, Worker())
    reply = second.commands.execute(
        project, Command.model_validate(sent), OTHER, can_wait=True
    )
    assert reply.result.error is not None
    assert reply.result.error.message == say("command_id_reused")
    first.close()
    second.close()


def test_a_job_that_is_taken_up_again_is_this_services_and_has_its_new_run(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    projects, project = service
    selected = ["a" * 40]
    monkeypatch.setattr(resources, "active_revision", lambda *args: selected[0])
    sent = submit()
    first = Bench(tmp_path / "data", projects, Worker())
    with monkeypatch.context() as patched:
        patched.setattr("isd_studio.workspace.store.Transaction.save_command", _killed)
        with pytest.raises(Kill):
            first.send(project, sent)
    with sqlite3.connect(first.queue.path) as db:  # as a process that is gone
        db.execute("UPDATE jobs SET owner = 999999")
    monkeypatch.setattr(jobs, "_owner_alive", lambda pid: pid != 999999)
    selected[0] = "b" * 40  # the model that is selected has changed since
    worker = Worker()
    worker.go.clear()
    second = Bench(tmp_path / "data", projects, worker)
    said = second.send(project, sent).result
    assert said.status == "applied"
    assert worker.started.wait(10)
    second.jobs.keep(project)  # sweeps, and ends nothing of this service's
    assert second.queue.get(1)["status"] == "running"
    run = Runs(project).read(said.refs[1].uri.rsplit("/", 1)[1])
    assert run.models[0].uri.endswith("b" * 40)
    worker.go.set()
    until(lambda: second.queue.commanded(1).recorded)  # type: ignore[union-attr]
    first.close()
    second.close()


def test_a_job_of_another_folder_with_the_same_integer_is_not_this_projects(
    service: tuple[Projects, Project], tmp_path: Path
) -> None:
    projects, project = service
    worker = Worker()
    worker.go.clear()
    bench = Bench(tmp_path / "data", projects, worker)
    kept = Commanded("0" * 32, "c", "d", "{}")  # a folder that had the integer
    job = bench.queue.hold(
        "models.predict", PREDICT, "cpu", project.project_id, commanded=kept
    )
    ref = f"isd://{project.uuid}/job/{job}"
    said = bench.send(project, command("jobs.cancel", ref)).result
    assert said.error is not None and said.error.code == "not_found"
    bench.queue.drop(job)
    bench.close()


# What is recorded, and when -------------------------------------------------------------


def test_a_cancelled_job_lists_what_it_had_saved(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    saved = threading.Event()

    def train(parameters: dict[str, Any], context: JobContext) -> Any:
        head = tmp_path / "head.json"
        head.write_text("{}", encoding="utf-8")
        workspace.save_experiment(
            context.project_id or 0,
            parameters["dataset_id"],
            "Probe",
            [("Probe", "probe", head)],
            actor=Actor(kind="studio"),
        )
        saved.set()
        end = time.monotonic() + 15
        while time.monotonic() < end:
            context.checkpoint()
            time.sleep(0.02)
        return {}

    monkeypatch.setitem(runtime.JOB_HANDLERS, "models.train_probe", train)
    dataset = lab.window.dataset(lab.number, lab.uuid)
    wanted = {
        "dataset_id": number_of(dataset.partition("?v=")[0]),
        "task": "regression",
    }
    said = lab.person(submit(wanted, dataset, operation="models.train_probe"))[1]
    job_ref, run_ref = (ref["uri"] for ref in said["refs"])
    assert saved.wait(10)
    assert lab.person(command("jobs.cancel", job_ref))[1]["status"] == "applied"
    lab.finished(number_of(job_ref))
    run = Runs(lab.project).read(run_ref.rsplit("/", 1)[1])
    assert run.status == "cancelled"
    assert {pin.uri.split("/")[3] for pin in run.outputs} == {"experiment", "artifact"}


def bench_of_one(
    service: tuple[Projects, Project], tmp_path: Path, worker: Worker
) -> Bench:
    projects, project = service
    bench = Bench(tmp_path / "data", projects, worker)
    assert bench.send(project, submit()).result.status == "applied"
    return bench


def test_an_end_that_cannot_be_recorded_is_said_once_and_tried_ever_later(
    service: tuple[Projects, Project],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _, project = service
    worker = Worker()
    worker.go.clear()
    tries: list[float] = []
    finish = Runs.finish
    now = [0.0]
    broken = [True]

    def damaged(self: Runs, *args: Any, **kwargs: Any) -> Any:
        tries.append(now[0])
        if broken[0]:
            raise OSError("The run record is damaged")
        return finish(self, *args, **kwargs)

    monkeypatch.setattr(Runs, "finish", damaged)
    bench = bench_of_one(service, tmp_path, worker)
    bench.jobs.clock = lambda: now[0]
    with caplog.at_level(logging.WARNING, "isd_studio.job_commands"):
        worker.go.set()
        until(lambda: bool(tries))
        for second in range(1, 31):
            now[0] = float(second)
            bench.jobs.keep(project)
    assert tries == [0.0, 2.0, 6.0, 14.0, 30.0]
    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 1
    job = bench.queue.get(1)  # a success stays one, and is not yet recorded
    assert job["status"] == "succeeded" and not bench.queue.commanded(1).recorded  # type: ignore[union-attr]
    broken[0] = False
    now[0] = 1000.0
    bench.jobs.keep(project)
    assert bench.queue.commanded(1).recorded  # type: ignore[union-attr]
    assert _revisions(project) == ["jobs.submit", "jobs.finish"]
    bench.close()


def test_a_run_that_another_thread_is_ending_is_not_taken_as_recorded(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, project = service
    worker = Worker()
    worker.go.clear()
    finish = Runs.finish
    called: list[bool] = []

    def taken(self: Runs, *args: Any, **kwargs: Any) -> Any:
        if not called:
            called.append(True)
            raise RunOver("A run that is succeeded cannot end as succeeded")
        return finish(self, *args, **kwargs)

    monkeypatch.setattr(Runs, "finish", taken)
    bench = bench_of_one(service, tmp_path, worker)
    worker.go.set()
    until(lambda: bool(called))
    bench.queue.close()  # the worker is through
    assert not bench.queue.commanded(1).recorded  # type: ignore[union-attr]
    bench.jobs.keep(project)
    assert bench.queue.commanded(1).recorded  # type: ignore[union-attr]


def test_a_run_whose_record_was_lost_while_its_job_ran_still_succeeds(
    service: tuple[Projects, Project], tmp_path: Path
) -> None:
    _, project = service
    worker = Worker()
    worker.go.clear()
    bench = bench_of_one(service, tmp_path, worker)
    assert worker.started.wait(10)
    (run,) = Runs(project).ids()
    shutil.rmtree(project.folder / ".isd" / "runs" / run)
    worker.go.set()
    until(lambda: bench.queue.commanded(1).recorded)  # type: ignore[union-attr]
    assert Runs(project).read(run).status == "succeeded"
    bench.close()


def test_an_empty_folder_left_of_a_run_does_not_stop_its_job(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, project = service
    monkeypatch.setattr(job_commands, "new_ulid", lambda: "01" + "A" * 24)
    (project.folder / ".isd" / "runs" / ("01" + "A" * 24)).mkdir(parents=True)
    bench = bench_of_one(service, tmp_path, Worker())
    until(lambda: bench.queue.commanded(1).recorded)  # type: ignore[union-attr]
    assert Runs(project).read("01" + "A" * 24).status == "succeeded"
    bench.close()


def _killed_without_ending(*args: object, **kwargs: object) -> None:
    raise OSError("The folder is busy")


def test_a_service_that_only_reads_the_project_records_nothing(
    service: tuple[Projects, Project],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _, project = service
    monkeypatch.setattr(Runs, "finish", _killed_without_ending)
    worker = Worker()
    bench = bench_of_one(service, tmp_path, worker)
    until(lambda: bench.queue.get(1)["status"] == "succeeded")
    bench.queue.close()
    other = Projects(tmp_path / "data", port=4101, detector=lambda folder: [])
    reading = Bench(tmp_path / "data", other, Worker())
    seen = other.get(project.project_id)
    assert not seen.owner
    caplog.clear()
    with caplog.at_level(logging.WARNING, "isd_studio"):
        reading.jobs.keep(seen)
    assert not [r for r in caplog.records if "not recorded" in r.getMessage()]
    reading.close()
    other.close()


def test_the_upkeep_goes_on_where_the_jobs_cannot_be_looked_after(
    desktop: None,
    worker: Worker,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    looked_at_often(monkeypatch)

    def broken(*args: object) -> None:
        raise sqlite3.DatabaseError("database disk image is malformed")

    monkeypatch.setattr(job_commands.ProjectJobs, "keep", broken)
    with window() as ask:
        lab = Lab(ask)
        ask.follow(lab.number, "s1")
        assert ask.followed(lab.number) == "s1"
        revoked_elsewhere(data_dir(), lab.uuid, "s1")
        until(lambda: ask.followed(lab.number) is None)


# The dictionary -------------------------------------------------------------------------


def test_the_run_of_a_look_up_names_the_dictionary(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(runtime.JOB_HANDLERS, "atlas.inspect", lambda p, c: {})
    sae = "RiboLoop-SAE-10M16X-Final"
    wanted = {"sae": sae, "feature": 0, "sequence": "GGGAAACCC"}
    said = lab.person(submit(wanted, operation="atlas.inspect"))[1]
    job_ref, run_ref = (ref["uri"] for ref in said["refs"])
    lab.finished(number_of(job_ref))
    models = [
        pin.uri for pin in Runs(lab.project).read(run_ref.rsplit("/", 1)[1]).models
    ]
    assert models[-1] == f"isd:sae/{sae}?v={library.dictionary(sae).revision}"
