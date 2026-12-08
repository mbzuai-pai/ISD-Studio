import sqlite3
import sys
import threading
import time
from pathlib import Path

import pytest

from isd_studio.core.provider import JsonValue
from isd_studio.jobs import JobContext, Jobs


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
