"""What a read answers of a project's jobs and runs (ADR 0003, sections 1 and 6; ADR 0023).

The harness and the stand-in job are those of ``test_job_commands.py``.
"""

# ruff: noqa: F811 (the fixtures of that module are named again as parameters)

import contextlib
import json
import os
import sqlite3
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from urllib.parse import quote
from uuid import uuid4

import pytest
from test_job_commands import (  # noqa: F401
    PREDICT,
    Lab,
    Worker,
    lab,
    number_of,
    submit,
    worker,
)
from test_project_routes import DESKTOP, desktop, looked_at_often, until  # noqa: F401
from test_workspace_preview import own_folders, previews  # noqa: F401

from isd_studio import job_reads, runtime, safeguards, workspace
from isd_studio.jobs import Commanded, JobContext, Jobs
from isd_studio.paths import data_directory
from isd_studio.workspace import answering
from isd_studio.workspace.runs import Run, RunError, Runs
from isd_studio.workspace.store import ProjectStore
from isd_studio.workspace.words import say
from isd_workspace_protocol import Actor

TOKEN = "sk-" + "a1B2" * 8


def read(lab: Lab, ref: str, credential: str = DESKTOP) -> tuple[int, Any]:
    path = f"/workspace/projects/{lab.number}/resource?ref={quote(ref, safe='')}"
    return lab.window.ask(credential, "GET", path)


def info(lab: Lab, ref: str, credential: str = DESKTOP) -> dict[str, Any]:
    status, said = read(lab, ref, credential)
    assert status == 200, said
    return dict(said["info"])


def state_of(lab: Lab, ref: str, credential: str = DESKTOP) -> str:
    path = f"/workspace/projects/{lab.number}/resolve?q={quote(ref, safe='')}"
    status, said = lab.window.ask(credential, "GET", path)
    assert status == 200, said
    return str(said["matches"][0]["state"])


def label_of(lab: Lab, ref: str) -> str:
    path = f"/workspace/projects/{lab.number}/resolve?q={quote(ref, safe='')}"
    status, said = lab.window.ask(DESKTOP, "GET", path)
    assert status == 200, said
    return str(said["matches"][0]["ref"]["label"])


def listed(lab: Lab, credential: str = DESKTOP, query: str = "") -> dict[str, Any]:
    path = f"/workspace/projects/{lab.number}/resources?kind=job{query}"
    status, said = lab.window.ask(credential, "GET", path)
    assert status == 200, said
    return dict(said)


def started(lab: Lab, **sent: Any) -> tuple[str, str, int]:
    """The references of a job that the person submitted, and its number."""
    status, said = lab.person(submit(**sent))
    assert status == 201 and said["status"] == "applied", said
    job, run = (ref["uri"] for ref in said["refs"])
    return job, run, number_of(job)


def test_a_job_is_read_while_it_runs_and_after(lab: Lab, worker: Worker) -> None:
    lab.grant("models.predict")
    worker.go.clear()
    sent = submit()
    _, said = lab.agent(sent)
    job, run = (ref["uri"] for ref in said["refs"])
    worker.started.wait(5)

    now = info(lab, job, lab.token)
    assert (now["kind"], now["operation"]) == ("job", "models.predict")
    assert now["status"] == "running" and not now["unrecorded"]
    assert now["actor"] == {"kind": "agent", "session": "s1"}
    assert now["queued"] <= now["started"]
    assert (now["finished"], now["result"], now["error"]) == (None, None, None)
    assert now["parameters"] == PREDICT and now["device"] == "cpu"
    assert now["models"][0]["uri"].startswith("isd:model/10M-Alpha?v=")
    assert (now["job"]["uri"], now["run"]["uri"]) == (job, run)
    assert state_of(lab, job, lab.token) == state_of(lab, run) == "current"

    worker.go.set()
    lab.finished(number_of(job))
    after = info(lab, job, lab.token)
    assert after["status"] == "succeeded" and after["result"] == {"predictions": 1}
    assert after["started"] <= after["finished"]
    assert info(lab, run, lab.token) == {**after, "kind": "run"}
    assert after == info(lab, job)  # the person is told the same
    # a job has no versions, so nothing is named by a pinned one
    assert read(lab, f"{job}?v=r1.abcdefgh")[0] == 404


def test_a_running_job_tells_its_progress(lab: Lab, worker: Worker) -> None:
    said, go = threading.Event(), threading.Event()

    def halfway(parameters: dict[str, Any], context: JobContext) -> Any:
        context.progress(0.5, f"Half done, see {Path.home()}/notes/today.txt")
        said.set()
        go.wait(15)
        return {}

    runtime.app.state.jobs.handlers["models.predict"] = halfway
    job, run, number = started(lab)
    assert said.wait(5)
    for ref in (job, run):
        now = info(lab, ref, lab.token)
        assert (now["progress"], now["message"]) == (0.5, "Half done, see today.txt")
    assert listed(lab)["items"][0]["status"] == "running"
    go.set()
    lab.finished(number)


def test_what_was_read_and_made_are_pinned_references(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    def saves(parameters: dict[str, Any], context: JobContext) -> Any:
        report = data_directory() / "report.json"
        report.write_text("{}")
        assert context.project_id is not None
        workspace.save_experiment(
            context.project_id,
            parameters["dataset_id"],
            "Probe",
            [("report.json", "report", report)],
            actor=Actor(kind="studio"),
        )
        return {"artifact_path": str(report), "dataset": {"source": str(report)}}

    monkeypatch.setitem(runtime.JOB_HANDLERS, "models.train_probe", saves)
    runtime.app.state.jobs.handlers["models.train_probe"] = saves
    runtime.app.state.jobs.checks.pop("models.train_probe")
    dataset = lab.window.dataset(lab.number, lab.uuid)
    number = int(dataset.split("/dataset/")[1].split("?")[0])
    parameters = {"dataset_id": number, "task": "classification"}
    status, said = lab.person(
        submit(parameters, dataset, operation="models.train_probe")
    )
    assert status == 201, said
    job = said["refs"][0]["uri"]
    lab.finished(number_of(job))

    now = info(lab, job, lab.token)
    assert [ref["uri"] for ref in now["inputs"]] == [dataset]
    kinds = sorted(ref["uri"].split("/")[3] for ref in now["outputs"])
    assert kinds == ["artifact", "experiment"]
    for ref in now["outputs"]:
        assert state_of(lab, ref["uri"]) == "current"
    # a file that the result names is named, and where it is not
    assert now["result"]["artifact_path"] == "<studio>/report.json"


def test_no_place_on_the_computer_and_no_secret_is_told(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = Path.home()
    folder = lab.project.folder
    known = "k" * 40  # a secret that the service holds, of no shape of its own
    safeguards.SECRETS.add(known)
    said = (
        f'File "/opt/venv/lib/site-packages/m.py", line 3: cannot open '
        f"{folder}/results/a.csv or\n{home}/My Notes/b.csv or\n"
        f"'/Volumes/Acme Data/c.csv' ({data_directory()}/x/y.bin). "
        f"Key {TOKEN}, token {known}. See https://example.org/a/b and\n"
        "file:///private/etc/hosts"
    )

    def fails(parameters: dict[str, Any], context: JobContext) -> Any:
        raise ValueError(said)

    runtime.app.state.jobs.handlers["models.predict"] = fails
    records = [{"id": f"{home}/Lab Book/r.fa", "sequence": "GGGAAACCC"}]
    job, _, number = started(lab, parameters={**PREDICT, "records": records})
    lab.finished(number)

    for credential in (DESKTOP, lab.token):
        now = info(lab, job, credential)
        assert now["status"] == "failed"
        text = json.dumps(now)
        for hidden in (
            str(home),
            str(folder),
            str(data_directory()),
            "Acme",
            "/opt/",
            "/private/",
            TOKEN,
            known,
        ):
            assert hidden not in text, hidden
        for kept in (
            "m.py",
            "<project>/results/a.csv",
            "'c.csv'",
            "<studio>/x/y.bin",
            "https://example.org/a/b",
            "\nb.csv or",
            "\nhosts",
        ):
            assert kept in now["error"], kept
        assert now["parameters"]["records"][0] == {
            "id": "r.fa",  # a text that is a path, spaces and all, is its file's name
            "sequence": "GGGAAACCC",
        }


def test_another_projects_job_and_run_are_not_there(lab: Lab, worker: Worker) -> None:
    job, run, number = started(lab)
    lab.finished(number)
    other = Lab.__new__(Lab)
    other.window = lab.window
    other.number, other.uuid = lab.window.project("Other")
    for ref in (job, run):
        theirs = ref.replace(lab.uuid, other.uuid)
        assert read(other, theirs)[0] == 404
        assert state_of(other, theirs) == "unresolved"
        assert (
            read(other, ref)[0] == 404
        )  # another project's reference is not looked up
    assert listed(other) == {**listed(other), "total": 0, "items": []}
    # the session of one project is no reader of another
    assert read(other, job.replace(lab.uuid, other.uuid), lab.token)[0] == 401
    assert read(lab, f"isd://{lab.uuid}/job/999999")[0] == 404
    assert read(lab, f"isd://{lab.uuid}/run/{'0' * 26}")[0] == 404


def test_a_job_of_version_1_is_read_in_its_own_project_alone(
    lab: Lab, worker: Worker
) -> None:
    queue: Jobs = runtime.app.state.jobs
    other, _ = lab.window.project("Other")
    theirs, nobodys = (
        queue.submit("models.predict", PREDICT, "cpu", owner)["id"]
        for owner in (other, None)
    )
    for number in (theirs, nobodys):
        ref = f"isd://{lab.uuid}/job/{number}"
        assert read(lab, ref)[0] == 404
        assert state_of(lab, ref, lab.token) == "unresolved"


def test_a_job_whose_command_is_not_stored_is_not_there(
    lab: Lab, worker: Worker
) -> None:
    queue: Jobs = runtime.app.state.jobs
    record = Run(
        id="0" * 26,
        actor={"kind": "person"},
        operation="models.predict",
        status="queued",
    )
    held = queue.hold(
        "models.predict",
        PREDICT,
        "cpu",
        lab.number,
        commanded=Commanded(lab.uuid, "C" * 26, "digest", record.model_dump_json()),
    )
    assert read(lab, f"isd://{lab.uuid}/job/{held}")[0] == 404
    queue.drop(held)


def test_a_job_whose_command_still_waits_for_the_person_is_not_there(
    lab: Lab, worker: Worker
) -> None:
    sent = submit()
    assert lab.agent(sent)[1]["status"] == "pending_approval"
    record = Run(
        id="0" * 26,
        actor={"kind": "person"},
        operation="models.predict",
        status="queued",
    )
    queue: Jobs = runtime.app.state.jobs
    held = queue.hold(
        "models.predict",
        PREDICT,
        "cpu",
        lab.number,
        commanded=Commanded(lab.uuid, sent["id"], "digest", record.model_dump_json()),
    )
    assert read(lab, f"isd://{lab.uuid}/job/{held}")[0] == 404
    queue.drop(held)


def test_a_run_that_the_queue_does_not_hold_is_read_from_the_project(
    lab: Lab, worker: Worker
) -> None:
    job, run, number = started(lab)
    lab.finished(number)
    worker.fails = True
    failed_job, _, failed = started(lab)
    lab.finished(failed)
    before = info(lab, job), info(lab, failed_job)
    with runtime.app.state.jobs._db() as db:  # as on another computer
        db.execute("DELETE FROM jobs")

    after = info(lab, job, lab.token), info(lab, failed_job, lab.token)
    assert after[0] == {**before[0], "actor": after[0]["actor"]}
    assert after[0]["actor"] == {"kind": "person", "session": None}
    assert after[1]["status"] == "failed"
    assert after[1]["error"] == before[1]["error"] == "The model could not be run."
    assert info(lab, run)["job"]["uri"] == job
    assert [item["ref"]["uri"] for item in listed(lab)["items"]] == [job, failed_job]


def test_jobs_are_listed_oldest_first_by_pages(lab: Lab, worker: Worker) -> None:
    made = []
    for _ in range(3):
        job, run, number = started(lab)
        lab.finished(number)
        made.append((job, run))
    Runs(lab.project).create_session(actor=Actor(kind="agent", session="s1"))

    first = listed(lab, lab.token, "&limit=2")
    assert (first["total"], first["next"]) == (3, 2)
    rest = listed(lab, lab.token, "&limit=2&after=2")
    assert (rest["total"], rest["next"]) == (3, None)
    items = first["items"] + rest["items"]
    assert [(i["ref"]["uri"], i["run"]["uri"]) for i in items] == made
    assert items[0]["ref"]["label"] == "Job-1"
    assert {i["status"] for i in items} == {"succeeded"}
    assert items[0]["actor"]["kind"] == "person" and items[0]["queued"]
    assert "parameters" not in items[0] and "result" not in items[0]


def test_a_number_that_another_computer_used_is_not_joined(lab: Lab) -> None:
    runs = Runs(lab.project)
    person = Actor(kind="person")
    queue: Jobs = runtime.app.state.jobs
    # a job of version 1 of this project, which no command asked for and no run records
    sent = queue.submit("models.predict", PREDICT, "cpu", lab.number, submitter=person)
    mine = int(str(sent["id"]))
    until(lambda: queue.get(mine)["status"] == "succeeded")
    theirs = runs.create(
        "models.predict", actor=person, job=mine, config={"parameters": {"a": 1}}
    )
    older, newer = (
        runs.create("models.embed", actor=person, job=mine + 7) for _ in range(2)
    )

    ref = f"isd://{lab.uuid}/job/{mine}"
    now = info(lab, ref, lab.token)
    assert (now["run"], now["inputs"], now["queued"]) == (None, [], None)
    assert now["actor"]["kind"] == "person"
    assert now["parameters"] == PREDICT and now["status"] == "succeeded"
    other = info(lab, f"isd://{lab.uuid}/run/{theirs.id}", lab.token)
    assert other["job"] is None and other["parameters"] == {"a": 1}
    assert other["status"] == "queued"  # as its record says, not the queue's job
    # of two runs with a number that the queue does not hold, the newer has it
    assert info(lab, f"isd://{lab.uuid}/job/{mine + 7}")["run"]["uri"].endswith(
        newer.id
    )
    assert info(lab, f"isd://{lab.uuid}/run/{older.id}")["job"] is None
    assert label_of(lab, f"isd://{lab.uuid}/run/{older.id}") == older.id
    asked, own, number = started(lab)
    until(lambda: queue.get(number)["status"] == "succeeded")
    copied = runs.create(
        "models.predict", actor=person, job=number, config={"parameters": PREDICT}
    )
    assert info(lab, f"isd://{lab.uuid}/run/{copied.id}")["job"] is None
    assert info(lab, asked)["run"]["uri"] == own
    refs = [item["ref"]["uri"] for item in listed(lab)["items"]]
    assert refs == [
        f"isd://{lab.uuid}/run/{theirs.id}",
        f"isd://{lab.uuid}/run/{older.id}",
        f"isd://{lab.uuid}/job/{mine + 7}",
        asked,
        f"isd://{lab.uuid}/run/{copied.id}",
    ]

    # the run that migration makes of such a job says what the queue says: they are one
    same = runs.create(
        "models.predict", actor=person, job=mine, config={"parameters": PREDICT}
    )
    assert info(lab, ref)["run"]["uri"].endswith(same.id)
    assert info(lab, f"isd://{lab.uuid}/run/{same.id}")["job"]["uri"] == ref


def test_a_sessions_own_run_is_not_read_here(lab: Lab) -> None:
    record = Runs(lab.project).create_session(actor=Actor(kind="agent", session="s1"))
    ref = f"isd://{lab.uuid}/run/{record.id}"
    assert read(lab, ref)[0] == 404
    assert state_of(lab, ref, lab.token) == "unresolved"


def test_a_run_file_that_something_else_wrote_is_not_trusted(
    lab: Lab, worker: Worker
) -> None:
    _, run, number = started(lab)
    lab.finished(number)
    with runtime.app.state.jobs._db() as db:
        db.execute("DELETE FROM jobs")
    path = lab.project.folder / ".isd" / "runs" / run.rsplit("/", 1)[1] / "run.json"
    record = json.loads(path.read_text())
    record["actor"] = {"kind": "agent"}  # an agent without a session
    record["inputs"] = [{"uri": "/etc/passwd"}]
    record["config"] = {"parameters": ["no", "object"], "device": 7}
    record["operation"] = f"x {TOKEN}"
    record["status"] = "odd"
    record["result"] = "gone.json"  # a result that is not there
    path.write_text(json.dumps(record))

    now = info(lab, run, lab.token)
    assert now["actor"]["kind"] == "unknown"
    assert (now["inputs"], now["parameters"], now["device"]) == ([], {}, None)
    assert TOKEN not in now["operation"] and now["status"] == "odd"

    path.write_text("{")
    assert read(lab, run)[0] == 404
    assert listed(lab)["items"] == []


def test_a_copied_run_says_the_error_that_it_kept(lab: Lab) -> None:
    runs = Runs(lab.project)
    record = runs.create("models.predict", actor=Actor(kind="person"))
    runs.start(record.id)
    kept = {"error": "The whole reason"}  # as a run that migration made keeps it
    runs.finish(record.id, "failed", result=kept, message="In short")
    now = info(lab, f"isd://{lab.uuid}/run/{record.id}")
    assert (now["error"], now["message"], now["result"]) == (
        "The whole reason",
        "In short",
        None,
    )


def test_a_list_tells_how_the_queue_says_that_a_job_stands(
    lab: Lab, worker: Worker
) -> None:
    _, run, number = started(lab)
    lab.finished(number)
    path = lab.project.folder / ".isd" / "runs" / run.rsplit("/", 1)[1] / "run.json"
    path.write_text(json.dumps({**json.loads(path.read_text()), "status": "odd"}))
    assert listed(lab)["items"][0]["status"] == "succeeded"


def test_a_job_of_the_queue_is_read_without_listing_the_runs(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    job, run, number = started(lab)
    lab.finished(number)
    alone = Runs(lab.project).create("models.predict", actor=Actor(kind="person"))

    def unreadable(self: Runs) -> list[str]:
        folder = self.project.folder
        raise RunError(
            "run_folder_not_a_folder", name="Lab", folder=folder, path=folder
        )

    monkeypatch.setattr(Runs, "stamped", unreadable)
    assert info(lab, job)["run"]["uri"] == run
    # and where the runs cannot be listed, what needs no list is still answered
    assert info(lab, f"isd://{lab.uuid}/run/{alone.id}")["job"] is None
    assert listed(lab)["items"] == []


def test_a_job_asked_for_by_another_folder_of_the_number_is_not_there(
    lab: Lab, worker: Worker
) -> None:
    status, said = lab.person(submit())
    assert status == 201, said
    lab.finished(number_of(said["refs"][0]["uri"]))
    queue: Jobs = runtime.app.state.jobs
    record = Run(
        id="0" * 26,
        actor={"kind": "person"},
        operation="models.predict",
        status="queued",
    )
    theirs = Commanded(
        str(uuid4()), said["command"], "digest", record.model_dump_json()
    )
    held = queue.hold("models.predict", PREDICT, "cpu", lab.number, commanded=theirs)
    assert read(lab, f"isd://{lab.uuid}/job/{held}")[0] == 404
    queue.drop(held)


def test_a_result_has_no_place_or_secret_in_its_names(lab: Lab, worker: Worker) -> None:
    folder = lab.project.folder

    def answers(parameters: dict[str, Any], context: JobContext) -> Any:
        return {f"{folder}/results/a.csv": [TOKEN], TOKEN: 1}

    runtime.app.state.jobs.handlers["models.predict"] = answers
    job, _, number = started(lab)
    lab.finished(number)
    result = info(lab, job)["result"]
    assert TOKEN not in json.dumps(result) and str(folder) not in json.dumps(result)
    assert "<project>/results/a.csv" in result


def test_studios_folder_is_known_however_it_is_spelled(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real, link = tmp_path / "real", tmp_path / "link"
    real.mkdir()
    try:
        link.symlink_to(real, target_is_directory=True)
    except OSError:
        pytest.skip("no symbolic links here")
    monkeypatch.setattr(job_reads, "data_directory", lambda: link)
    hide = job_reads._Hide(tmp_path / "project")
    said = f"see {os.path.realpath(real)}{os.sep}a.csv or {link}{os.sep}b.csv now"
    assert hide.text(said) == f"see <studio>{os.sep}a.csv or <studio>{os.sep}b.csv now"


@pytest.mark.parametrize(
    ("said", "told"),
    [
        # no paths
        ("type /help, or see https://example.org/a", None),
        ("FP32/BF16 and/or 1/2 at 3 nt/s, -/+ 0.5, /predict", None),
        ("isd://266be011/run/01 and <studio>/jobs/3/out.json", None),
        # a folder keeps its name
        ("/Volumes/Acme/Data/", "Data"),
        # from where a path begins to the end of its line or to its closing quote
        (
            """No such file: "/Volumes/Ada's Disk/Client Acme/table.csv" (2)""",
            'No such file: "table.csv" (2)',
        ),
        ("cannot load:/Volumes/Ada/Client-Acme/lib.so", "cannot load:lib.so"),
        ("/Volumes/Ada Lovelace/Client Acme/model.pt", "model.pt"),
        ("PATH=/usr/bin:/Volumes/Acme Co/bin", "PATH=bin"),
        ("ld -L/Volumes/Acme Co/lib", "ld -Llib"),
        ("~ada/Acme Co/x.csv", "x.csv"),
        ("$HOME/Acme Co/x.csv", "x.csv"),
        ("ada@host:/home/Acme Co/x.csv", "ada@host:x.csv"),
        ("/Volumes/A (1), b/[Acme]/m.pt", "m.pt"),
        (r"open C:\Users\Ada Lovelace\x.txt", "open x.txt"),
        (r"\\host\Acme share\x.txt", "x.txt"),
        ("'/a/Acme/c' is not /x/Acme/y\nsaid /z/Acme", "'c' is not y\nsaid Acme"),
        ("see https://ada:pw@example.org/a/b", "see https://example.org/a/b"),
        # a path inside a URL is one too
        ("https://example.org/open?f=/Volumes/Acme/x", "https://example.org/open?f=x"),
        # a quote before a letter is an apostrophe
        ("'/Volumes/Ada's Disk/Client Acme/t.csv' (2)", "'t.csv' (2)"),
    ],
)
def test_what_is_and_is_not_taken_for_a_path(
    said: str, told: str | None, tmp_path: Path
) -> None:
    assert job_reads._Hide(tmp_path).text(said) == (told or said)


def record_of(lab: Lab, run: str) -> Path:
    return lab.project.folder / ".isd" / "runs" / run.rsplit("/", 1)[1] / "run.json"


def rewrite(path: Path, **changed: object) -> None:
    path.write_text(json.dumps({**json.loads(path.read_text()), **changed}))


def a_run(lab: Lab, **finished: object) -> str:
    """A finished run that no queue holds, as a copy of a project has it."""
    runs = Runs(lab.project)
    record = runs.create("models.predict", actor=Actor(kind="person"))
    runs.start(record.id)
    runs.finish(record.id, "succeeded", **{"result": {}, **finished})  # type: ignore[arg-type]
    return f"isd://{lab.uuid}/run/{record.id}"


def listed_runs(lab: Lab) -> list[str]:
    said = listed(lab)
    assert said["total"] == len(said["items"])
    return [item["run"]["uri"] for item in said["items"]]


@pytest.mark.parametrize(
    "changed",
    [
        {"job": 9223372036854775808},
        {"job": 10**15},
        {"job": -5},
        {"job": 0},
        {"progress": 1e999},
        {"config": {"parameters": json.loads("[" * 500 + "]" * 500)}},
    ],
    ids=["huge", "long", "negative", "nought", "endless", "deep"],
)
def test_one_bad_record_is_left_out_and_no_other(
    changed: dict[str, Any], lab: Lab
) -> None:
    good, bad = a_run(lab), a_run(lab)
    rewrite(record_of(lab, bad), **changed)
    assert listed_runs(lab) == [good]
    assert read(lab, bad)[0] == 404 and info(lab, good)["status"] == "succeeded"
    assert state_of(lab, bad) == "unresolved"


@pytest.mark.skipif(
    os.name == "nt" or os.geteuid() == 0, reason="every file can be read"
)
def test_a_file_of_a_run_that_cannot_be_read_takes_nothing_else_with_it(
    lab: Lab,
) -> None:
    good, bad = a_run(lab), a_run(lab, result={"a": 1})
    assert listed_runs(lab) == [good, bad]
    record_of(lab, bad).chmod(0)  # after it was read once
    try:
        assert listed_runs(lab) == [good]
        assert read(lab, bad)[0] == 404
    finally:
        record_of(lab, bad).chmod(0o600)
    (record_of(lab, bad).parent / "result.json").chmod(0)
    assert listed_runs(lab) == [good, bad]
    assert info(lab, bad)["result"] is None


@pytest.mark.parametrize("depth", [200, 100_000], ids=["deep", "too deep to read"])
def test_a_result_that_is_nested_too_deeply_is_left_out(depth: int, lab: Lab) -> None:
    run = a_run(lab, result={"a": 1})
    text = '{"a": ' * depth + "1" + "}" * depth
    (record_of(lab, run).parent / "result.json").write_text(text)
    now = info(lab, run)
    assert (now["status"], now["result"]) == ("succeeded", None)


def test_a_value_that_json_or_utf_8_has_none_of_is_left_out(lab: Lab) -> None:
    run = a_run(lab, result={"a": 1})
    text = r"""{"n": 1e999, "s": "half \udcff", "/Volumes/Acme/x": NaN}"""
    (record_of(lab, run).parent / "result.json").write_text(text)
    assert info(lab, run)["result"] == {"n": None, "s": "half ?", "x": None}


def test_a_result_is_not_read_through_a_hard_link(lab: Lab, tmp_path: Path) -> None:
    run = a_run(lab, result={"a": 1})
    kept = record_of(lab, run).parent / "result.json"
    assert info(lab, run)["result"] == {"a": 1}
    outside = tmp_path / "theirs.json"
    outside.write_text('{"secret": 1}')
    kept.unlink()
    try:
        os.link(outside, kept)
    except OSError:
        pytest.skip("no hard links here")
    assert info(lab, run)["result"] is None


def test_what_a_record_says_is_cleaned_wherever_it_stands(lab: Lab) -> None:
    run = a_run(lab)
    place = "/Volumes/Acme Data/x"
    rewrite(
        record_of(lab, run),
        operation=f"{place} {TOKEN}",
        status=place,
        message=place,
        config={"device": place, "parameters": {"/a/x.csv": 1, "/b/x.csv": 2}},
        queued=place,
        started=TOKEN,
        finished="2027-01-01T00:00:00.000+00:00",
    )
    now = info(lab, run, lab.token)
    assert (now["status"], now["message"], now["device"]) == ("x", "x", "x")
    assert now["operation"].startswith("x")
    assert now["parameters"] == {"x.csv": 1, "x.csv (again)": 2}  # both are kept
    assert (now["queued"], now["started"]) == (None, None)
    assert now["finished"] == "2027-01-01T00:00:00.000+00:00"
    item = listed(lab, lab.token)["items"][0]
    assert (item["status"], item["queued"]) == ("x", None)
    assert "Acme" not in json.dumps([now, item])
    assert TOKEN not in json.dumps([now, item])


def test_the_queue_says_who_asked_and_what_the_job_reads(
    lab: Lab, worker: Worker
) -> None:
    job, run, number = started(lab)
    lab.finished(number)
    before = info(lab, job)
    rewrite(
        record_of(lab, run),
        actor={"kind": "agent", "session": "another"},
        inputs=[{"uri": f"isd://{lab.uuid}/dataset/9?v=sha256:{'0' * 64}"}],
        models=[],
        queued="2001-01-01T00:00:00+00:00",
    )
    assert info(lab, job) == before
    assert before["actor"]["kind"] == "person" and before["models"]
    assert listed(lab)["items"][0]["queued"] == before["queued"]
    assert listed(lab)["items"][0]["actor"] == before["actor"]
    record_of(lab, run).unlink()
    gone = info(lab, job)
    assert (gone["run"], gone["models"], gone["queued"]) == (
        None,
        before["models"],
        before["queued"],
    )


def test_an_end_that_the_project_has_not_recorded_is_said_to_be_so(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    finish = Runs.finish

    def full(self: Runs, *args: Any, **kwargs: Any) -> None:
        raise OSError("No space left on device")

    monkeypatch.setattr(Runs, "finish", full)
    job, _, number = started(lab)
    until(lambda: lab.job(number)["status"] == "succeeded")
    now = info(lab, job, lab.token)
    assert (now["status"], now["outputs"], now["finished"]) == ("succeeded", [], None)
    assert now["unrecorded"]

    monkeypatch.setattr(Runs, "finish", finish)
    job, _, number = started(lab)
    lab.finished(number)
    assert not info(lab, job)["unrecorded"] and info(lab, job)["finished"]


def test_a_busy_queue_is_said_and_holds_up_nothing_else(
    lab: Lab, worker: Worker
) -> None:
    job, run, number = started(lab)
    lab.finished(number)
    lab.window.dataset(lab.number, lab.uuid)
    queue: Jobs = runtime.app.state.jobs
    holder = sqlite3.connect(queue.path, isolation_level=None)
    holder.execute("BEGIN EXCLUSIVE")
    answers: list[tuple[int, Any]] = []

    def ask() -> None:
        answers.append(read(lab, job))

    waiting = [threading.Thread(target=ask) for _ in range(5)]
    try:
        began = time.monotonic()
        for thread in waiting:
            thread.start()
        time.sleep(0.5)
        # nothing of the project is held while they wait
        datasets = f"/workspace/projects/{lab.number}/resources?kind=dataset"
        asked = time.monotonic()
        assert lab.window.ask(DESKTOP, "GET", datasets)[0] == 200
        assert time.monotonic() - asked < 1.5
        for thread in waiting:
            thread.join(20)
        for query in (run, f"{job}"):
            status, said = read(lab, query)
            assert status == 503, said
            assert said["detail"] == say("job_list_busy", name="Lab")
        status, said = lab.window.ask(
            DESKTOP, "GET", f"/workspace/projects/{lab.number}/resources?kind=job"
        )
        assert (status, said["detail"]) == (503, say("job_list_busy", name="Lab"))
        assert time.monotonic() - began < 14  # not the queue's own 15 seconds each
    finally:
        holder.execute("ROLLBACK")
        holder.close()
    assert [status for status, _ in answers] == [503] * 5
    assert info(lab, job)["status"] == "succeeded"


def test_a_page_reads_its_own_records_and_the_changed_ones(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    runs = [a_run(lab) for _ in range(5)]
    assert listed_runs(lab) == runs
    read_records: list[str] = []
    really = Runs.read

    def counted(self: Runs, run_id: str) -> Run:
        read_records.append(run_id)
        return really(self, run_id)

    monkeypatch.setattr(Runs, "read", counted)
    said = listed(lab, query="&after=2&limit=1")
    assert [item["run"]["uri"] for item in said["items"]] == [runs[2]]
    assert (said["total"], said["next"]) == (5, 3)
    assert read_records == [runs[2].rsplit("/", 1)[1]]
    # one that is rewritten is read again, wherever it stands
    read_records.clear()
    rewrite(record_of(lab, runs[4]), status="odd")
    listed(lab, query="&after=2&limit=1")
    assert set(read_records) == {run.rsplit("/", 1)[1] for run in (runs[2], runs[4])}
    assert listed(lab, query="&after=4")["items"][0]["status"] == "odd"


def test_the_queue_is_asked_before_a_snapshot_of_the_project_is_held(
    lab: Lab, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    job, run, number = started(lab)
    lab.finished(number)
    holding = threading.local()
    snapshot, get = ProjectStore.read, Jobs.get
    asked: list[bool] = []

    @contextlib.contextmanager
    def held(self: ProjectStore) -> Iterator[sqlite3.Connection]:
        with snapshot(self) as db:
            holding.now = True
            try:
                yield db
            finally:
                holding.now = False

    def seen(self: Jobs, job_id: int) -> dict[str, Any]:
        asked.append(getattr(holding, "now", False))
        return get(self, job_id)

    monkeypatch.setattr(ProjectStore, "read", held)
    monkeypatch.setattr(Jobs, "get", seen)
    for ask in (
        lambda: info(lab, job),
        lambda: info(lab, run),
        lambda: listed(lab),
        lambda: state_of(lab, job),
        lambda: state_of(lab, run),
    ):
        asked.clear()
        ask()
        assert asked and not any(asked), asked


def test_many_records_to_read_are_not_taken_for_a_folder_that_is_stuck(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    for _ in range(5):
        a_run(lab)
    monkeypatch.setattr(answering, "STUCK", 0.6)
    really = Runs.read
    refused: list[Exception] = []

    def another() -> None:
        try:
            answering.folder_of(lab.project.folder).refuse()
        except answering.Unanswered as exc:
            refused.append(exc)

    def slow(self: Runs, run_id: str) -> Run:
        time.sleep(0.2)
        other = threading.Thread(target=another)  # as another request would ask
        other.start()
        other.join()
        return really(self, run_id)

    monkeypatch.setattr(Runs, "read", slow)
    assert listed(lab, query="&limit=1")["total"] == 5
    assert refused == []


@pytest.mark.parametrize("limit", [1, 2])
def test_a_record_that_cannot_be_read_just_then_brings_no_page_back(
    limit: int, lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    runs = [a_run(lab) for _ in range(3)]
    assert listed_runs(lab) == runs  # each record is known now
    bad = runs[1].rsplit("/", 1)[1]
    really = Runs.read

    def failing(self: Runs, run_id: str) -> Run:
        if run_id == bad:
            raise OSError("Input/output error")
        return really(self, run_id)

    monkeypatch.setattr(Runs, "read", failing)
    given: list[str] = []
    after: int | None = 0
    for _ in runs:
        said = listed(lab, query=f"&after={after}&limit={limit}")
        given += [item["run"]["uri"] for item in said["items"]]
        after = said["next"]
        if after is None:
            break
    assert (given, after) == ([runs[0], runs[2]], None)


def test_a_record_that_is_being_read_is_a_call_under_way_in_the_folder(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    a_run(lab)
    monkeypatch.setattr(answering, "STUCK", 0.1)
    really = Runs.read
    refused: list[bool] = []

    def another() -> None:
        try:
            answering.folder_of(lab.project.folder).refuse()
        except answering.Unanswered:
            refused.append(True)
        else:
            refused.append(False)

    def slow(self: Runs, run_id: str) -> Run:
        time.sleep(0.3)
        other = threading.Thread(target=another)  # as another request would ask
        other.start()
        other.join()
        return really(self, run_id)

    monkeypatch.setattr(Runs, "read", slow)
    listed(lab)  # a listing reads the records before it takes the snapshot
    assert refused[0]


def test_no_record_is_read_from_a_folder_that_has_stopped_answering(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    for _ in range(3):
        a_run(lab)
    monkeypatch.setattr(answering, "STUCK", 0.1)
    really = Runs.read
    read_records: list[str] = []
    answers = threading.Event()

    def stuck() -> None:
        with answering.folder_of(lab.project.folder).call():
            answers.wait(20)

    other = threading.Thread(target=stuck)

    def counted(self: Runs, run_id: str) -> Run:
        read_records.append(run_id)
        if len(read_records) == 1:  # the folder stops answering another request now
            other.start()
            time.sleep(0.3)
        return really(self, run_id)

    monkeypatch.setattr(Runs, "read", counted)
    try:
        status, _ = lab.window.ask(
            DESKTOP, "GET", f"/workspace/projects/{lab.number}/resources?kind=job"
        )
    finally:
        answers.set()
        other.join()
    assert (status, len(read_records)) == (503, 1)
