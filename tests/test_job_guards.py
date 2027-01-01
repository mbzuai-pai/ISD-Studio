"""What the commands of jobs guard: what the person is told, what is opened and when, what
a full disk or a busy database leaves behind, and what waits for what (ADR 0023)."""

# the fixtures of the tests beside this one are imported, and taken as arguments
# ruff: noqa: F811

import json
import logging
import os
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import closing, contextmanager, nullcontext, suppress
from dataclasses import replace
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

from isd_agent_bridge.interface import ApprovalRequest
from isd_studio import (
    job_commands,
    jobs,
    probe_files,
    project_routes,
    runtime,
    workspace,
)
from isd_studio.agent_asks import _card
from isd_studio.atlas import library
from isd_studio.jobs import (
    INTERRUPTED,
    NOT_STARTED,
    Commanded,
    CommandReused,
    JobContext,
    Jobs,
    Note,
)
from isd_studio.policy.state import SettingsStore
from isd_studio.providers import resources
from isd_studio.workspace import reader
from isd_studio.workspace.answering import Unanswered
from isd_studio.workspace.commands import Commands
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.runs import RunOver, Runs
from isd_studio.workspace.store import StoreReadOnly
from isd_studio.workspace.words import place, say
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
    assert words == (
        f"Predict 2 sequences with 10M-Alpha (revision {revision[:8]}), on this "
        "computer's CPU."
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
    number = wanted["dataset_id"]
    listed = f"/workspace/projects/{lab.number}/resources?kind=record&dataset={number}"
    held = lab.window.person("GET", listed)["total"]
    assert held > 1
    trains = f"Train a probe on dataset {number} ({held} records) with 10M-Alpha"
    assert words.startswith(f"{trains} (revision ")
    assert words.endswith("), on this computer's CPU.")
    words = asked(lab, apply(probe))
    assert words == (
        f"Apply the probe in artifact {artifact_of(probe)} to 1 sequence, on this "
        "computer's CPU."
    )


def test_a_cancel_says_how_many_records_the_training_reads(
    lab: Lab, worker: Worker
) -> None:
    dataset = lab.window.dataset(lab.number, lab.uuid)
    number = number_of(dataset.partition("?v=")[0])
    worker.go.clear()
    assert lab.person(submit())[0] == 201  # keeps the training waiting
    wanted = {"dataset_id": number, "task": "regression", "model": "10M-Alpha"}
    sent = submit(wanted, dataset, operation="models.train_probe")
    assert lab.person(sent)[0] == 201
    training = max(int(job["id"]) for job in lab.jobs())
    uri = f"isd://{lab.uuid}/job/{training}"
    stop = {**submit(), "op": "jobs.cancel", "targets": [{"uri": uri}], "args": {}}
    listed = f"/workspace/projects/{lab.number}/resources?kind=record&dataset={number}"
    held = lab.window.person("GET", listed)["total"]
    assert asked(lab, stop) == (
        f"Cancel job {training}, which was submitted from the ISD Studio window: train "
        f"a probe on dataset {number} ({held} records) with 10M-Alpha."
    )
    assert lab.person({**stop, "id": new_ulid()})[0] == 200  # before it can run


@pytest.mark.parametrize(
    ("operation", "parameters", "said"),
    [
        (
            "models.predict",
            {**PREDICT, "records": PREDICT["records"] * 480},
            "Predict 480 sequences with M",
        ),
        (
            "models.embed",
            {"model": "10M-Alpha", "records": PREDICT["records"]},
            "Compute embeddings of 1 sequence with M",
        ),
        (
            "atlas.inspect",
            {"sae": "sae-1", "feature": 12, "sequence": "GGG"},
            "Look up feature 12 of the sae-1 dictionary in one sequence",
        ),
        (
            "models.train_probe",
            {"dataset_id": 7, "task": "regression"},
            "Train a probe on dataset 7 (1 record) with M",
        ),
        (
            "models.apply_probe",
            {"artifact_id": 5, "records": [{"id": "a", "sequence": "GGG"}] * 3},
            "Apply the probe in artifact 5 to 3 sequences",
        ),
        (
            "bench.compare",
            {"job_ids": [3, 12, 40]},
            "Compare the held-out results of jobs 3, 12, 40",
        ),
        ("runtime.check_device", {}, "Run a runtime.check_device job"),
    ],
)
def test_what_each_job_does_is_said(
    operation: str, parameters: dict[str, Any], said: str
) -> None:
    request = job_commands._request(operation, parameters)
    assert job_commands._does(operation, request, "M", 1) == said


@pytest.mark.parametrize(
    ("device", "said"),
    [
        ("cpu", "this computer's CPU"),
        ("mps", "this computer's GPU"),
        ("cuda", "this computer's GPU (cuda)"),
        ("cuda:1", "this computer's GPU (cuda:1)"),
    ],
)
def test_a_device_is_said_as_a_place(device: str, said: str) -> None:
    assert place(device) == said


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
        until(lambda: bool(bench.jobs._late))  # the first pause has its start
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


# A queue that cannot be written while a job is at work ------------------------------------


def a_queue(tmp_path: Path, worker: Worker) -> Jobs:
    return Jobs(tmp_path / "jobs.sqlite3", {"models.predict": worker})


def test_a_job_whose_start_cannot_be_written_waits_and_runs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker = Worker()
    queue = a_queue(tmp_path, worker)
    full = Full(monkeypatch)
    job = queue.hold("models.predict", PREDICT, "cpu")
    full.on = True
    queue.release(job)
    time.sleep(0.5)
    assert queue.get(job)["status"] == "queued" and worker.ran == []
    full.on = False
    until(lambda: queue.get(job)["status"] == "succeeded")
    assert len(worker.ran) == 1
    queue.close()


class Filling(Worker):
    """One whose disk is full by the time it has computed."""

    def __init__(self, full: Full) -> None:
        super().__init__()
        self.full = full

    def __call__(self, parameters: dict[str, Any], context: JobContext) -> Any:
        result = super().__call__(parameters, context)
        self.full.on = True
        return result


def test_what_a_job_computed_is_kept_until_it_can_be_written(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, project = service
    full = Full(monkeypatch)
    worker = Filling(full)
    bench = bench_of_one(service, tmp_path, worker)
    until(lambda: full.on)
    time.sleep(0.5)
    assert bench.queue.get(1)["status"] == "running"
    bench.queue.cancel(1)  # it has ended: this changes nothing, and writes nothing
    full.on = False
    until(lambda: bench.queue.commanded(1).recorded)  # type: ignore[union-attr]
    job = bench.queue.get(1)
    assert (job["status"], job["result"]) == ("succeeded", {"predictions": 1})
    assert Runs(project).read(Runs(project).ids()[0]).status == "succeeded"
    bench.close()


def test_a_job_that_waits_to_be_written_does_not_hold_up_a_stop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    full = Full(monkeypatch)
    queue = a_queue(tmp_path, Filling(full))
    job = queue.submit("models.predict", PREDICT, "cpu")["id"]
    until(lambda: full.on)
    stop = threading.Thread(target=queue.close, daemon=True)
    stop.start()
    stop.join(5)
    stopped = not stop.is_alive()
    full.on = False
    assert stopped
    assert queue.get(int(str(job)))["status"] == "running"  # interrupted, at a restart


def test_progress_that_cannot_be_written_ends_no_job(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    full = Full(monkeypatch)

    class Reports(Worker):
        def __call__(self, parameters: dict[str, Any], context: JobContext) -> Any:
            full.on = True
            context.progress(0.5, "half")
            full.on = False
            return super().__call__(parameters, context)

    queue = a_queue(tmp_path, Reports())
    job = int(str(queue.submit("models.predict", PREDICT, "cpu")["id"]))
    until(lambda: queue.get(job)["status"] not in ("queued", "running"))
    assert queue.get(job)["status"] == "succeeded"
    queue.close()


def test_a_cancel_that_cannot_be_written_is_said_so_and_cancels_nothing(
    lab: Lab, worker: Worker
) -> None:
    worker.go.clear()
    ref = lab.person(submit())[1]["refs"][0]["uri"]
    assert worker.started.wait(10)
    path = runtime.app.state.jobs.path
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(
            "CREATE TRIGGER full BEFORE INSERT ON job_notes "
            "BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END"
        )
    status, said = lab.person(command("jobs.cancel", ref))
    assert (status, said["error"]["code"]) == (503, "unavailable")
    assert said["error"]["message"] == say("job_cancel_busy")
    worker.go.set()
    lab.finished(number_of(ref))
    assert lab.job(number_of(ref))["status"] == "succeeded"  # it was never told
    assert "jobs.cancel" not in [op for op, _, _ in lab.revisions()]


@pytest.mark.parametrize("read", ["submitter", "get", "cancel_noted"])
def test_a_busy_queue_under_a_cancel_is_said_of_the_cancel(
    read: str, lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker.go.clear()
    ref = lab.person(submit())[1]["refs"][0]["uri"]

    def busy(*args: object) -> None:
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(Jobs, read, busy)
    status, said = lab.person(command("jobs.cancel", ref))
    assert (status, said["error"]["message"]) == (503, say("job_cancel_busy"))


def test_nobody_is_asked_about_a_cancel_of_a_job_that_has_ended(
    lab: Lab, worker: Worker
) -> None:
    ref = lab.person(submit())[1]["refs"][0]["uri"]  # not the agent's own
    lab.finished(number_of(ref))
    status, said = lab.agent(command("jobs.cancel", ref))
    assert (status, said["status"], said["rev"]) == (200, "applied", None)
    assert [op for op, _, _ in lab.revisions()] == ["jobs.submit", "jobs.finish"]


def test_a_cancel_that_is_stored_as_it_is_made_leaves_no_note(
    service: tuple[Projects, Project], tmp_path: Path
) -> None:
    _, project = service
    worker = Worker()
    worker.go.clear()
    bench = bench_of_one(service, tmp_path, worker)
    sent = command("jobs.cancel", f"isd://{project.uuid}/job/1")
    assert bench.send(project, sent).result.rev is not None
    assert bench.queue.notes(project.uuid) == []  # no upkeep runs in a Bench
    worker.go.set()
    bench.close()


# One command ID ---------------------------------------------------------------------------


def test_the_queue_holds_one_thing_under_a_command_id(tmp_path: Path) -> None:
    worker = Worker()
    worker.go.clear()
    queue = a_queue(tmp_path, worker)
    job = queue.hold(
        "models.predict", PREDICT, "cpu", 1, commanded=Commanded("u", "c", "d", "{}")
    )
    queue.sweep()  # ends no job that is still held
    assert queue.get(job)["status"] == "queued"
    queue.release(job)
    other = queue.hold("models.predict", PREDICT, "cpu", 1)
    queue.release(other)
    note = Note("u", "c2", "x", lambda: None, lambda live: "{}")
    assert queue.cancel_noted(other, note) == "{}"
    for reused in (
        replace(note, digest="y"),  # the ID of a cancel, with another body
        replace(note, command="c"),  # the ID of a job
        replace(note, command="c3", stored=lambda: "y"),  # of a stored command
    ):
        with pytest.raises(CommandReused):
            queue.cancel_noted(job, reused)
    with pytest.raises(CommandReused):
        queue.hold(
            "models.predict",
            PREDICT,
            "cpu",
            1,
            commanded=Commanded("u", "c2", "d", "{}"),
        )
    # and one that the project has already is carried out no second time
    assert queue.cancel_noted(job, replace(note, command="c4", stored=lambda: "x")) is (
        None
    )
    assert queue.get(job)["status"] == "running"
    worker.go.set()
    queue.close()


def both_at_once(
    monkeypatch: pytest.MonkeyPatch, waits: Callable[[Note, int], bool]
) -> threading.Event:
    """Two cancels are let past the look for their ID before either is carried out, and
    the one that ``waits`` names is carried out once the event is set."""
    both, turn = threading.Barrier(2, timeout=10), threading.Event()
    cancel_noted = Jobs.cancel_noted
    arrived: list[None] = []

    def held(self: Jobs, job_id: int, note: Note) -> str | None:
        arrived.append(None)
        order = len(arrived)
        both.wait()
        if waits(note, order):
            assert turn.wait(20)
        return cancel_noted(self, job_id, note)

    monkeypatch.setattr(Jobs, "cancel_noted", held)
    return turn


@pytest.mark.parametrize("busy", [False, True], ids=["stored", "not yet stored"])
def test_one_id_sent_for_two_jobs_at_once_cancels_one(
    busy: bool, lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker.go.clear()
    refs = [lab.person(submit())[1]["refs"][0]["uri"] for _ in range(2)]
    first = command("jobs.cancel", refs[0])
    second = {**command("jobs.cancel", refs[1]), "id": first["id"]}
    turn = both_at_once(monkeypatch, lambda note, order: order == 2)
    held = another_write(lab.project) if busy else nullcontext()
    with held, ThreadPoolExecutor(2) as pool:
        sent = [pool.submit(lab.person, body) for body in (first, second)]
        wait(sent, timeout=20, return_when=FIRST_COMPLETED)
        turn.set()
        answers = [each.result(20)[1] for each in sent]
    assert sorted(a["status"] for a in answers) == ["applied", "rejected"]
    (refused_,) = [a for a in answers if a["status"] == "rejected"]
    assert refused_["error"]["message"] == say("command_id_reused")
    states = [lab.job(number_of(ref))["message"] for ref in refs]
    assert states.count("Cancellation requested") == 1
    until(lambda: "jobs.cancel" in [op for op, _, _ in lab.revisions()], 30)
    assert [op for op, _, _ in lab.revisions()].count("jobs.cancel") == 1


@pytest.mark.parametrize("busy", [False, True], ids=["stored", "not yet stored"])
def test_another_senders_cancel_of_the_same_id_is_not_answered_for_it(
    busy: bool, lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker.go.clear()
    lab.grant("models.predict")
    ref = lab.agent(submit())[1]["refs"][0]["uri"]  # its own, to cancel unasked
    assert worker.started.wait(10)
    sent = command("jobs.cancel", ref)
    turn = both_at_once(monkeypatch, lambda note, order: '"agent"' in note.text(False))
    held = another_write(lab.project) if busy else nullcontext()
    with held, ThreadPoolExecutor(2) as pool:
        person = pool.submit(lab.person, sent)
        agent = pool.submit(lab.agent, sent)
        assert person.result(20)[1]["status"] == "applied"
        turn.set()
        status, said = agent.result(20)
    assert (status, said["error"]["message"]) == (422, say("command_id_reused"))


def test_an_id_of_a_cancel_that_is_not_stored_yet_is_the_cancels(
    lab: Lab, worker: Worker
) -> None:
    worker.go.clear()
    refs = [lab.person(submit())[1]["refs"][0]["uri"] for _ in range(2)]
    first = command("jobs.cancel", refs[1])
    path = f"{lab.commands}/{first['id']}"
    with another_write(lab.project):
        assert lab.person(first)[1]["rev"] is None
        again = lab.person(first)[1]
        assert (again["replayed"], again["rev"]) == (True, None)
        assert lab.window.person("GET", path)["status"] == "applied"
        assert lab.window.ask(lab.token, "GET", path)[0] == 404  # not the session's
        for other in (
            lab.person({**command("jobs.cancel", refs[0]), "id": first["id"]}),
            lab.agent(first),
        ):
            assert other[1]["error"]["message"] == say("command_id_reused")
        assert lab.job(number_of(refs[0]))["message"] == ""
    until(lambda: "jobs.cancel" in [op for op, _, _ in lab.revisions()], 30)
    assert lab.person(first)[1]["rev"] is not None
    assert lab.project.store.command(first["id"]).status == "applied"  # type: ignore[union-attr]


def test_a_cancel_sent_again_after_a_stop_keeps_its_revision(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    projects, project = service
    worker = Worker()
    worker.go.clear()
    first = Bench(tmp_path / "data", projects, worker)
    ref = first.send(project, submit()).result.refs[0].uri
    assert worker.started.wait(10)
    sent = command("jobs.cancel", ref)
    with monkeypatch.context() as patched:
        patched.setattr(Commands, "store_done", _killed)  # stopped before it stored
        with pytest.raises(Kill):
            first.send(project, sent)
    first.queue.give_up()
    first.close()
    monkeypatch.setattr(jobs, "_owner_alive", lambda pid: False)
    second = Bench(tmp_path / "data", projects, Worker())
    again = second.send(project, sent).result
    assert (again.status, again.replayed, again.rev) == ("applied", True, None)
    second.jobs.keep(project)
    assert _revisions(project) == ["jobs.submit", "jobs.cancel", "jobs.finish"]
    assert second.queue.notes(project.uuid) == []  # forgotten once it is stored
    assert second.send(project, sent).result.rev is not None
    second.close()


def test_a_cancel_of_two_jobs_is_refused_before_either_is_looked_up(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker.go.clear()
    refs = [lab.person(submit())[1]["refs"][0]["uri"] for _ in range(2)]
    seen: list[int] = []
    get = Jobs.get

    def noted(self: Jobs, job_id: int) -> Any:
        seen.append(job_id)
        return get(self, job_id)

    with monkeypatch.context() as patched:
        patched.setattr(Jobs, "get", noted)
        status, said = lab.person(command("jobs.cancel", *refs))
    assert (status, said["error"]["message"]) == (422, say("job_cancel_one"))
    assert seen == []


@pytest.mark.parametrize(
    "raised",
    [
        Unanswered("folder_not_answering", Path("p"), 5),
        StoreReadOnly("closed", "closed", folder=Path("p")),
    ],
    ids=["unanswered", "closed"],
)
def test_a_project_that_cannot_be_read_under_a_cancel_keeps_the_id_free(
    raised: Exception, lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker.go.clear()
    ref = lab.person(submit())[1]["refs"][0]["uri"]
    sent = command("jobs.cancel", ref)

    def cannot(self: Jobs, job_id: int, note: Note) -> str | None:
        raise raised

    with monkeypatch.context() as patched:
        patched.setattr(Jobs, "cancel_noted", cannot)
        status, said = lab.person(sent)
    assert (status, said["error"]["code"]) != (409, "conflict")
    assert lab.project.store.command(sent["id"]) is None
    assert lab.person(sent)[1]["status"] == "applied"


@pytest.mark.parametrize("route", ["command", "version 1"])
def test_a_job_that_ends_just_before_its_cancel_makes_no_cancel_revision(
    route: str, lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker.go.clear()
    ref = lab.person(submit())[1]["refs"][0]["uri"]
    assert worker.started.wait(10)
    cancel_noted = Jobs.cancel_noted

    def late(self: Jobs, job_id: int, note: Note) -> str | None:
        worker.go.set()
        lab.finished(job_id)
        return cancel_noted(self, job_id, note)

    monkeypatch.setattr(Jobs, "cancel_noted", late)
    if route == "command":
        status, said = lab.person(command("jobs.cancel", ref))
        assert (status, said["status"], said["rev"]) == (200, "applied", None)
    else:
        lab.window.person("POST", f"/jobs/{number_of(ref)}/cancel")
        runtime.app.state.project_jobs.keep(lab.project)
    assert [op for op, _, _ in lab.revisions()] == ["jobs.submit", "jobs.finish"]
    assert lab.job(number_of(ref))["status"] == "succeeded"


def test_a_note_that_cannot_be_read_stops_nothing(
    service: tuple[Projects, Project], tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    _, project = service
    worker = Worker()
    worker.go.clear()
    bench = bench_of_one(service, tmp_path, worker)
    with closing(sqlite3.connect(bench.queue.path)) as db, db:  # of a newer Studio
        db.execute(
            "INSERT INTO job_notes VALUES (?, ?, 'x', '{\"new\": 1}')",
            (project.uuid, new_ulid()),
        )
    with caplog.at_level(logging.WARNING, "isd_studio.job_commands"):
        worker.go.set()
        until(lambda: bench.queue.commanded(1).recorded)  # type: ignore[union-attr]
        bench.jobs.keep(project)
        bench.jobs.keep(project)
    assert _revisions(project) == ["jobs.submit", "jobs.finish"]
    assert len([r for r in caplog.records if "cannot be read" in r.getMessage()]) == 1
    assert len(bench.queue.notes(project.uuid)) == 1  # left as it is
    bench.close()


# The upkeep and the locks -----------------------------------------------------------------


@pytest.mark.parametrize("broken", ["follow", "external sessions"])
def test_an_upkeep_step_that_fails_stops_none_of_the_others(
    broken: str,
    desktop: None,
    worker: Worker,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    looked_at_often(monkeypatch)

    def fails(*args: object) -> None:
        raise OSError("The settings cannot be read")

    if broken == "follow":
        monkeypatch.setattr(project_routes._Upkeep, "_end_follow", fails)
    else:
        monkeypatch.setattr(SettingsStore, "standing_externals", fails)
    finish = Runs.finish
    tried: list[bool] = []

    def busy_once(self: Runs, *args: Any, **kwargs: Any) -> Any:
        if not tried:
            tried.append(True)
            raise OSError("The folder is busy")
        return finish(self, *args, **kwargs)

    monkeypatch.setattr(Runs, "finish", busy_once)
    with window() as ask:
        lab = Lab(ask)
        job = number_of(lab.person(submit())[1]["refs"][0]["uri"])
        lab.finished(job)  # the upkeep records it, whatever else it could not do
        assert tried


def test_a_probe_is_read_while_the_project_takes_writes(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    probe, _ = a_probe(lab)
    reading, read_on = threading.Event(), threading.Event()
    content = reader.Reader.content

    def slow(self: reader.Reader, name: str, limit: int) -> bytes | None:
        if name == "probe.json":
            reading.set()
            read_on.wait(20)
        return content(self, name, limit)

    monkeypatch.setattr(reader.Reader, "content", slow)
    with ThreadPoolExecutor(1) as pool:
        sent = pool.submit(lab.person, apply(probe))
        assert reading.wait(10)
        try:
            with lab.project.store.transaction(
                {"kind": "person"}, "test.meanwhile", wait=3
            ):
                pass
        finally:
            read_on.set()
        assert sent.result(20)[1]["status"] == "applied"


def test_the_pause_between_tries_stops_growing(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, project = service
    worker = Worker()
    worker.go.clear()
    tries: list[None] = []
    now = [0.0]

    def never(self: Runs, *args: Any, **kwargs: Any) -> Any:
        tries.append(None)
        raise OSError("The run record is damaged")

    monkeypatch.setattr(Runs, "finish", never)
    bench = bench_of_one(service, tmp_path, worker)
    bench.jobs.clock = lambda: now[0]
    worker.go.set()
    until(lambda: bool(bench.jobs._late))  # the first pause has its start
    for _ in range(14):
        now[0] += job_commands._LONGEST_PAUSE
        before = len(tries)
        bench.jobs.keep(project)
        assert len(tries) == before + 1
    bench.close()


# A project that is slow to say what it has ------------------------------------------------


def two_jobs(
    service: tuple[Projects, Project], tmp_path: Path, worker: Worker
) -> tuple[Bench, list[str]]:
    """One job at work and one behind it."""
    _, project = service
    worker.go.clear()
    bench = bench_of_one(service, tmp_path, worker)
    assert bench.send(project, submit()).result.status == "applied"
    return bench, [f"isd://{project.uuid}/job/{number}" for number in (1, 2)]


def slow_to_say(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[threading.Event, threading.Event]:
    """The first cancel to ask its project is answered only once the test lets it be."""
    asked, answer = threading.Event(), threading.Event()
    cancel_noted = Jobs.cancel_noted

    def slow(self: Jobs, job_id: int, note: Note) -> str | None:
        def stored() -> str | None:
            found = note.stored()
            if not asked.is_set():
                asked.set()
                assert answer.wait(20)
            return found

        return cancel_noted(self, job_id, replace(note, stored=stored))

    monkeypatch.setattr(Jobs, "cancel_noted", slow)
    return asked, answer


def test_a_cancel_that_waits_for_its_project_holds_up_no_other_job(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, project = service
    worker = Worker()
    bench, refs = two_jobs(service, tmp_path, worker)
    asked, answer = slow_to_say(monkeypatch)
    with ThreadPoolExecutor(2) as pool:
        cancel = pool.submit(bench.send, project, command("jobs.cancel", refs[1]))
        assert asked.wait(10)
        other = pool.submit(bench.queue.submit, "models.predict", PREDICT, "cpu")
        done, _ = wait([other], timeout=5)
        answer.set()
        assert done, "the queue was held while the project was asked"
        assert cancel.result(20).result.status == "applied"
    worker.go.set()
    bench.close()


@pytest.mark.parametrize("second", ["the same command", "a cancel of another job"])
def test_a_note_that_goes_while_its_project_is_asked_is_looked_for_again(
    second: str,
    service: tuple[Projects, Project],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, project = service
    worker = Worker()
    bench, refs = two_jobs(service, tmp_path, worker)
    asked, answer = slow_to_say(monkeypatch)
    first = command("jobs.cancel", refs[1])
    same = second == "the same command"
    other = first if same else {**command("jobs.cancel", refs[0]), "id": first["id"]}
    with ThreadPoolExecutor(1) as pool:
        held = pool.submit(bench.send, project, first)
        assert asked.wait(10)
        assert bench.send(project, other).result.rev is not None  # stored, forgotten
        answer.set()
        result = held.result(20).result
    if same:
        assert (result.status, result.replayed) == ("applied", True)
    else:
        assert result.error is not None
        assert result.error.message == say("command_id_reused")
        assert bench.queue.get(2)["status"] == "queued"  # it was never told
    assert _revisions(project).count("jobs.cancel") == 1
    worker.go.set()
    bench.close()


@pytest.mark.parametrize("left", [False, True], ids=["forgotten", "note left behind"])
def test_a_cancel_whose_id_another_command_takes_meanwhile_still_makes_its_revision(
    left: bool,
    service: tuple[Projects, Project],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _, project = service
    worker = Worker()
    bench, refs = two_jobs(service, tmp_path, worker)
    sent = command("jobs.cancel", refs[1])
    cancel_noted = Jobs.cancel_noted

    def meanwhile(self: Jobs, job_id: int, note: Note) -> str | None:
        def stored() -> str | None:
            found = note.stored()  # nothing yet, and then another command is stored
            project.store.record_command(note.command, "another", "applied", {})
            return found

        return cancel_noted(self, job_id, replace(note, stored=stored))

    monkeypatch.setattr(Jobs, "cancel_noted", meanwhile)
    if left:
        monkeypatch.setattr(
            job_commands.ProjectJobs, "_forget_note", lambda *args: None
        )
    with caplog.at_level(logging.WARNING, "isd_studio.workspace.commands"):
        result = bench.send(project, sent).result
        bench.jobs.keep(project)  # a note that stayed is stored no second time
    assert bench.queue.get(2)["status"] == "cancelled"
    assert _revisions(project).count("jobs.cancel") == 1
    with project.store.read() as db:
        row = db.execute(
            "SELECT rev, actor, refs FROM revisions WHERE op = 'jobs.cancel'"
        ).fetchone()
    assert (result.status, result.rev) == ("applied", row[0])
    assert json.loads(row[1]) == {"kind": "person"}
    assert [ref["uri"] for ref in json.loads(row[2])] == [refs[1]]
    assert project.store.command(sent["id"]).digest == "another"  # type: ignore[union-attr]
    assert "another command has" in caplog.text
    assert bench.queue.notes(project.uuid) == []
    worker.go.set()
    bench.close()


# What cannot be written at all ------------------------------------------------------------


def test_a_job_cancelled_while_it_waits_is_not_started(tmp_path: Path) -> None:
    worker = Worker()
    worker.go.clear()
    queue = a_queue(tmp_path, worker)
    jobs_ = [
        int(str(queue.submit("models.predict", PREDICT, "cpu")["id"])) for _ in range(3)
    ]
    assert worker.started.wait(10)
    queue.cancel(jobs_[1])
    worker.go.set()
    until(lambda: queue.get(jobs_[2])["status"] == "succeeded")  # one after another
    assert queue.get(jobs_[1])["status"] == "cancelled"
    assert len(worker.ran) == 2
    queue.close()


class Says(Worker):
    """One that fails with a sentence of the test's."""

    def __init__(self, sentence: str) -> None:
        super().__init__()
        self.sentence = sentence

    def __call__(self, parameters: dict[str, Any], context: JobContext) -> Any:
        super().__call__(parameters, context)
        raise OSError(self.sentence)


def test_an_error_that_is_no_valid_text_is_recorded_all_the_same(
    tmp_path: Path,
) -> None:
    queue = a_queue(tmp_path, Says("No such file: table\udcff.csv"))
    job = int(str(queue.submit("models.predict", PREDICT, "cpu")["id"]))
    until(lambda: queue.get(job)["status"] == "failed")
    assert queue.get(job)["error"] == "No such file: table\\udcff.csv"
    queue.close()


def test_an_end_that_can_never_be_written_is_not_waited_for(tmp_path: Path) -> None:
    queue = a_queue(tmp_path, Worker())
    with closing(sqlite3.connect(queue.path)) as db, db:
        db.execute(
            "CREATE TRIGGER never BEFORE UPDATE OF result ON jobs "
            "WHEN NEW.result IS NOT NULL BEGIN SELECT RAISE(ABORT, 'never'); END"
        )
    first, second = (
        int(str(queue.submit("models.predict", PREDICT, "cpu")["id"])) for _ in "ab"
    )
    until(lambda: queue.get(second)["status"] == "failed")
    job = queue.get(first)
    assert (job["status"], job["result"]) == ("failed", None)
    assert job["error"] == "Studio could not store what the job gave back"
    queue.close()


def test_a_queue_that_was_never_closed_does_not_keep_python_from_ending(
    tmp_path: Path,
) -> None:
    script = tmp_path / "ends.py"
    script.write_text(
        "import shutil, sys, time\n"
        "from pathlib import Path\n"
        "from isd_studio.jobs import Jobs\n"
        "data = Path(sys.argv[1])\n"
        "def job(parameters, context):\n"
        "    shutil.rmtree(data)  # its end has nowhere to be written\n"
        "queue = Jobs(data / 'jobs.sqlite3', {'job': job})\n"
        "queue.release(queue.hold('job', {}, 'cpu'))  # and reads nothing back\n"
        "while data.exists():\n"
        "    time.sleep(0.01)\n"
    )
    data = tmp_path / "queue"
    data.mkdir()
    ran = subprocess.run(
        [sys.executable, str(script), str(data)],
        capture_output=True,
        check=False,
        timeout=30,
    )
    assert ran.returncode == 0, ran.stderr


# A cancel that looks again, and what it leaves behind -------------------------------------


def test_a_cancel_stops_looking_again_and_says_that_the_queue_is_busy(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker.go.clear()
    ref = lab.person(submit())[1]["refs"][0]["uri"]
    cancel_noted = Jobs.cancel_noted
    looks: list[None] = []

    def restless(self: Jobs, job_id: int, note: Note) -> str | None:
        def stored() -> str | None:
            looks.append(None)
            if len(looks) < 50:  # a look that has no end must still fail the test
                self.forget_note(note.project, new_ulid())
            return note.stored()

        return cancel_noted(self, job_id, replace(note, stored=stored))

    monkeypatch.setattr(Jobs, "cancel_noted", restless)
    status, said = lab.person(command("jobs.cancel", ref))
    assert (status, said["error"]["message"]) == (503, say("job_cancel_busy"))
    assert len(looks) == jobs._LOOKS
    assert lab.job(number_of(ref))["message"] == ""  # it was never told


def test_a_note_is_forgotten_under_the_queues_lock(tmp_path: Path) -> None:
    queue = a_queue(tmp_path, Worker())
    with ThreadPoolExecutor(1) as pool:
        with queue._turn():
            forgotten = pool.submit(queue.forget_note, "project", "command")
            assert not wait([forgotten], timeout=0.5).done
        forgotten.result(10)
    queue.close()


def test_a_stored_cancel_whose_note_stayed_makes_no_second_revision(
    service: tuple[Projects, Project], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, project = service
    worker = Worker()
    bench, refs = two_jobs(service, tmp_path, worker)
    with monkeypatch.context() as patched:  # stopped between the store and the forget
        patched.setattr(job_commands.ProjectJobs, "_forget_note", lambda *args: None)
        assert bench.send(project, command("jobs.cancel", refs[1])).result.rev
    assert len(bench.queue.notes(project.uuid)) == 1
    bench.jobs.keep(project)
    assert _revisions(project).count("jobs.cancel") == 1
    assert bench.queue.notes(project.uuid) == []
    worker.go.set()
    bench.close()


@pytest.mark.parametrize(
    "op, job", [("jobs.finish", 2), ("jobs.cancel", 1)], ids=["operation", "job"]
)
def test_another_revision_under_the_id_is_not_taken_for_the_cancels(
    op: str,
    job: int,
    service: tuple[Projects, Project],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, project = service
    worker = Worker()
    bench, refs = two_jobs(service, tmp_path, worker)
    sent = command("jobs.cancel", refs[1])
    cancel_noted = Jobs.cancel_noted

    def meanwhile(self: Jobs, job_id: int, note: Note) -> str | None:
        def stored() -> str | None:
            found = note.stored()  # nothing yet, and then the ID is another's
            kind = {"kind": "studio"}
            with project.store.transaction(kind, op, command=note.command) as tx:
                tx.changed(refs[job - 1])
                tx.save_command(note.command, "another", "applied", {})
            return found

        return cancel_noted(self, job_id, replace(note, stored=stored))

    monkeypatch.setattr(Jobs, "cancel_noted", meanwhile)
    result = bench.send(project, sent).result
    with project.store.read() as db:
        rows = db.execute(
            "SELECT rev, op, refs FROM revisions WHERE command = ? ORDER BY rev",
            (sent["id"],),
        ).fetchall()
    listed = [(row[1], [ref["uri"] for ref in json.loads(row[2])]) for row in rows]
    assert listed == [(op, [refs[job - 1]]), ("jobs.cancel", [refs[1]])]
    assert result.rev == rows[1][0]
    worker.go.set()
    bench.close()


def test_an_end_written_at_the_second_try_is_told_at_once(tmp_path: Path) -> None:
    queue = a_queue(tmp_path, Says("No such file: table\udcff.csv"))
    told: list[int] = []
    queue.ended = lambda job_id: told.append(job_id)  # no upkeep runs here
    job = int(str(queue.submit("models.predict", PREDICT, "cpu")["id"]))
    until(lambda: told == [job])
    queue.close()


class Heard:
    """The cards that a session would be shown, made as the service makes them."""

    def __init__(self) -> None:
        self.cards: list[ApprovalRequest] = []

    def waits(
        self, project: Project, command: str, approval_id: str, request: Any
    ) -> None:
        self.cards.append(_card(approval_id, "s1", request, project.folder))

    def settled(self, approval_id: str) -> None:
        pass


def hear(monkeypatch: pytest.MonkeyPatch) -> Heard:
    heard = Heard()
    commands = runtime.app.state.project_jobs.commands
    monkeypatch.setattr(commands, "listener", heard)
    return heard


def test_a_card_shows_what_the_job_will_read_and_nothing_else(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    probe, _ = a_probe(lab)
    heard = hear(monkeypatch)
    record = {
        "id": "real",
        "sequence": "GGGAAACCC",
        "i\u200bd": "harmless-control",
        "sequ\u200bence": "AAAA",
        "/x/sequence": "CCCC",
        **{f"more{n}": "x" for n in range(30)},
    }
    sent = apply(probe)
    sent["args"]["parameters"]["records"] = [record]
    asked(lab, sent)
    (card,) = heard.cards
    parameters = card.detail["command"]["parameters"]
    assert parameters["records"] == [{"id": "real", "sequence": "GGGAAACCC"}]
    assert "harmless-control" not in json.dumps(card.detail)


def test_a_card_shows_what_was_left_to_studio(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    dataset = lab.window.dataset(lab.number, lab.uuid)
    heard = hear(monkeypatch)
    number = number_of(dataset.partition("?v=")[0])
    wanted = {"dataset_id": number, "task": "regression"}
    asked(lab, submit(wanted, dataset, operation="models.train_probe"))
    shown = heard.cards[0].detail["command"]["parameters"]
    assert (shown["model"], shown["epochs"]) == ("10M-Alpha", 50)


def test_a_training_counts_the_records_of_the_dataset_it_names(lab: Lab) -> None:
    lab.window.dataset(lab.number, lab.uuid)
    body = {"filename": "one.csv", "text": "id,sequence,target\nx,GGGA,1\n"}
    lab.window.person("POST", f"/workspace/projects/{lab.number}/datasets", body)
    listed = f"/workspace/projects/{lab.number}/resources?kind=dataset"
    uris = [str(i["ref"]["uri"]) for i in lab.window.person("GET", listed)["items"]]
    assert len(uris) == 2
    for uri in uris:
        number = number_of(uri.partition("?v=")[0])
        of = f"/workspace/projects/{lab.number}/resources?kind=record&dataset={number}"
        held = lab.window.person("GET", of)["total"]
        wanted = {"dataset_id": number, "task": "regression"}
        words = asked(lab, submit(wanted, uri, operation="models.train_probe"))
        counted_so = "1 record" if held == 1 else f"{held} records"
        assert f"dataset {number} ({counted_so})" in words


def test_a_card_shows_a_sequence_as_the_job_reads_it(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    probe, _ = a_probe(lab)
    heard = hear(monkeypatch)
    sent = apply(probe)
    record = {"id": "r", "sequence": " ggga\taac\nccu "}
    sent["args"]["parameters"]["records"] = [record]
    asked(lab, sent)
    parameters = heard.cards[0].detail["command"]["parameters"]
    assert parameters["records"] == [{"id": "r", "sequence": "GGGAAACCCU"}]
    # an inspection takes its one sequence among the parameters
    assert job_commands._as_read({"sequence": "a c g u"}) == {"sequence": "ACGU"}


@pytest.mark.parametrize(
    ("jobs", "said"),
    [
        (list(range(1, 13)), "of jobs " + ", ".join(map(str, range(1, 13)))),
        (list(range(1, 14)), "of 13 jobs"),
        (list(range(1, 174)), "of 173 jobs"),
        ([3, 12] * 9, "of 2 jobs"),
    ],
)
def test_a_comparison_of_many_jobs_says_how_many(jobs: list[int], said: str) -> None:
    request = job_commands._request("bench.compare", {"job_ids": jobs})
    does = job_commands._does("bench.compare", request, "", 0)
    assert does == f"Compare the held-out results {said}"
