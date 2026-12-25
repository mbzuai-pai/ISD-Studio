import sqlite3
import sys
import threading
import time
from contextlib import closing
from pathlib import Path

import pytest

from isd_studio.core.provider import JsonValue
from isd_studio.jobs import JobContext, Jobs
from isd_workspace_protocol import Actor


def wait(jobs: Jobs, job_id: int, states: set[str]) -> dict[str, JsonValue]:
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        record = jobs.get(job_id)
        if record["status"] in states:
            return record
        time.sleep(0.02)
    raise AssertionError(jobs.get(job_id))


def test_results_failures_and_project_history_survive_reopen(tmp_path: Path) -> None:
    def process(params: dict[str, JsonValue], context: JobContext) -> JsonValue:
        context.progress(0.4, "Computing")
        if params.get("bad"):
            raise ValueError("Invalid label")
        return {"value": params["value"], "device": context.device}

    path = tmp_path / "jobs.sqlite3"
    jobs = Jobs(path, {"test": process})
    try:
        a = jobs.submit("test", {"value": 2}, "cpu", 3)
        b = jobs.submit("test", {"bad": True}, "cpu", 3)
        assert isinstance(a["id"], int) and isinstance(b["id"], int)
        assert wait(jobs, a["id"], {"succeeded"})["result"] == {
            "value": 2,
            "device": "cpu",
        }
        assert wait(jobs, b["id"], {"failed"})["error"] == "Invalid label"
    finally:
        jobs.close()
    second = Jobs(path, {})
    try:
        assert [j["id"] for j in second.list(3)] == [b["id"], a["id"]]
        assert second.list(4) == []
        with pytest.raises(ValueError, match="Unknown"):
            second.submit("unregistered", {}, "cpu")
    finally:
        second.close()


def test_cancel_running_child_and_queued_job(tmp_path: Path) -> None:
    ready = threading.Event()

    def work(params: dict[str, JsonValue], context: JobContext) -> JsonValue:
        context.progress(0.2, "Waiting")
        ready.set()
        return context.run_process(
            [sys.executable, "-c", "import time; time.sleep(60)"]
        )

    jobs = Jobs(tmp_path / "jobs.sqlite3", {"wait": work})
    try:
        first = jobs.submit("wait", {}, "cpu")["id"]
        assert ready.wait(5) and isinstance(first, int)
        queued = jobs.submit("wait", {}, "cpu")["id"]
        assert isinstance(queued, int) and jobs.cancel(queued)["status"] == "cancelled"
        jobs.cancel(first)
        assert wait(jobs, first, {"cancelled"})["result"] is None
    finally:
        jobs.close()


def test_abrupt_owner_loss_recovers_on_open(tmp_path: Path) -> None:
    path = tmp_path / "jobs.sqlite3"
    Jobs(path, {}).close()
    with sqlite3.connect(path) as db:
        db.execute(
            "INSERT INTO jobs (operation,device,parameters,owner,status) VALUES ('work','cpu','{}',2147483647,'running')"
        )
    jobs = Jobs(path, {})
    try:
        assert jobs.get(1)["status"] == "failed"
        assert "stopped" in str(jobs.get(1)["error"])
    finally:
        jobs.close()


V1_ANSWER = {
    "id",
    "project_id",
    "operation",
    "device",
    "parameters",
    "status",
    "progress",
    "message",
    "result",
    "error",
}
"""The keys of a job's record, which version 1.0's routes return as it is."""


def nothing(params: dict[str, JsonValue], context: JobContext) -> JsonValue:
    return None


def test_the_queue_records_who_submitted_and_version_1s_answer_does_not_change(
    tmp_path: Path,
) -> None:
    path = tmp_path / "jobs.sqlite3"
    jobs = Jobs(path, {"test": nothing})
    actors = [
        Actor(kind="person"),
        Actor(kind="local"),
        Actor(kind="agent", session="s-1"),
    ]
    try:
        for actor in actors:
            made = jobs.submit("test", {}, "cpu", 3, submitter=actor)
            assert set(made) == V1_ANSWER
            key = made["id"]
            assert isinstance(key, int) and jobs.submitter(key) == actor
        unknown = jobs.submit("test", {}, "cpu", 3)["id"]  # a version 1.0 route
        assert isinstance(unknown, int) and jobs.submitter(unknown) is None
        assert all(set(record) == V1_ANSWER for record in jobs.list())
        assert set(Jobs.read(path, unknown)) == V1_ANSWER
    finally:
        jobs.close()
    again = Jobs(path, {})  # it is kept
    try:
        assert again.submitter(1) == actors[0]
        assert again.submitter(99) is None
    finally:
        again.close()


def test_a_submitter_of_a_kind_this_studio_does_not_know_is_not_recorded(
    tmp_path: Path,
) -> None:
    """The model accepts any kind, for reading what a newer Studio wrote."""
    jobs = Jobs(tmp_path / "jobs.sqlite3", {"test": nothing})
    try:
        with pytest.raises(ValueError, match="actor kind"):
            jobs.submit("test", {}, "cpu", submitter=Actor(kind="robot"))
        assert jobs.list() == []
    finally:
        jobs.close()


def test_a_queue_from_version_1_is_read_and_its_jobs_have_no_submitter(
    tmp_path: Path,
) -> None:
    path = tmp_path / "jobs.sqlite3"
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("""CREATE TABLE jobs (
            id INTEGER PRIMARY KEY, project_id INTEGER, operation TEXT NOT NULL,
            device TEXT NOT NULL, parameters TEXT NOT NULL, owner INTEGER NOT NULL,
            status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0,
            message TEXT NOT NULL DEFAULT '', result TEXT, error TEXT)""")
        db.execute(
            "INSERT INTO jobs(project_id, operation, device, parameters, owner, status) "
            "VALUES (3, 'test', 'cpu', '{}', 1, 'succeeded')"
        )
    jobs = Jobs(path, {"test": nothing})
    try:
        assert jobs.submitter(1) is None and set(jobs.get(1)) == V1_ANSWER
        made = jobs.submit("test", {}, "cpu", 3, submitter=Actor(kind="local"))
        assert made["id"] == 2 and jobs.submitter(2) == Actor(kind="local")
    finally:
        jobs.close()


def test_a_job_that_is_taken_out_of_the_queue_takes_its_submitter_with_it(
    tmp_path: Path,
) -> None:
    """A job's number can be given again, and ``jobs.cancel`` reads who submitted it."""
    path = tmp_path / "jobs.sqlite3"
    jobs = Jobs(path, {"test": nothing})
    try:
        agent = Actor(kind="agent", session="s-1")
        first = jobs.submit("test", {}, "cpu", submitter=agent)["id"]
    finally:
        jobs.close()
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("DELETE FROM jobs")  # nothing in Studio does; a hand or a tool may
    jobs = Jobs(path, {"test": nothing})
    try:
        second = jobs.submit("test", {}, "cpu")["id"]
        assert second == first and isinstance(second, int)
        assert jobs.submitter(second) is None
    finally:
        jobs.close()
