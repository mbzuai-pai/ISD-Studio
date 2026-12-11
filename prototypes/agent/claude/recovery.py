"""Runtime registry and orphan cleanup (ADR 0002, sections 3 and 11).

The service records each runtime's process ID, group and start time in the data
directory. After a restart it ends any runtime still alive from the previous service
before it resumes that session, so an orphan cannot append to a history that a resumed
process also writes. A recycled process ID is told apart by its start time.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from .stream_client import group_alive


@dataclass
class RuntimeRecord:
    session_id: str
    pid: int
    pgid: int
    started: str  # `ps -o lstart=`: the kernel's start time, stable for one process
    service_pid: int


def process_start_time(pid: int) -> str | None:
    """The kernel's start time of a process, or None if there is no such process.

    `ps` prints the time in the time zone and locale of its own environment, so the
    service that records it and the process that later compares it must not each use
    their own: both ask with a fixed one (UTC, the C locale)."""
    out = subprocess.run(
        ["ps", "-o", "lstart=", "-p", str(pid)],
        check=False,
        capture_output=True,
        text=True,
        env={"PATH": "/bin:/usr/bin", "TZ": "UTC", "LC_ALL": "C"},
    ).stdout.strip()
    return out or None


def register(
    registry: Path, session_id: str, pid: int, service_pid: int
) -> RuntimeRecord:
    record = RuntimeRecord(
        session_id, pid, os.getpgid(pid), process_start_time(pid) or "", service_pid
    )
    records = load(registry)
    records.append(record)
    registry.write_text(json.dumps([asdict(r) for r in records]), encoding="utf-8")
    return record


def load(registry: Path) -> list[RuntimeRecord]:
    if not registry.exists():
        return []
    return [RuntimeRecord(**item) for item in json.loads(registry.read_text("utf-8"))]


def reap_orphans(registry: Path, *, grace: float = 2.0) -> list[RuntimeRecord]:
    """End every recorded runtime that is still the same process; return those it ended."""
    ended: list[RuntimeRecord] = []
    for record in load(registry):
        leader = process_start_time(record.pid)
        if leader is not None and leader != record.started:
            continue  # the number was reused by another process
        if not _group_alive(record.pgid):
            continue  # nothing of that runtime is left
        # The leader may be gone while a command it started is not: signal the group.
        for number in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(record.pgid, number)
            except ProcessLookupError:
                break
            deadline = time.monotonic() + grace
            while time.monotonic() < deadline and _group_alive(record.pgid):
                time.sleep(0.05)
            if not _group_alive(record.pgid):
                break
        ended.append(record)
    registry.write_text("[]", encoding="utf-8")
    return ended


def _group_alive(pgid: int) -> bool:
    return group_alive(pgid)
