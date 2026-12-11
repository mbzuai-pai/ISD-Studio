"""What the bridge records about its runtimes, and how it ends what a service left behind.

ADR 0002, section 3: the bridge records in the data directory each runtime's process ID
and start time and, for Codex, the process group of each command in progress. After a
service restart it ends any runtime left by the previous service whose start time matches
the record, before resuming that session, and then the recorded command groups whose
app-server is gone: the whole group, not only its leader, and only if at least one member
started no later than the last write of the record, since a group's ID is not reused while
any member lives.

One record is one file, ``run/processes/<session>.json``, owner-only, replaced as a whole.
On Windows the job object of each runtime (``_windows.py``) already ended everything when
the service exited, so a cleanup there only clears the records.
"""

import dataclasses
import json
import os
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib.parse import quote

from isd_agent_bridge.process import _posix
from isd_agent_bridge.process.runtime import EXIT_GRACE, ProcessError, RuntimeProcess

VERSION = 1
# The clock of a start time is a second or two coarse, and so is a record's last write.
CLOCK_SLACK = 2.0


@dataclasses.dataclass
class CleanupReport:
    """What a cleanup did, by process and group ID, and what it left alone and why."""

    runtimes_ended: list[int] = dataclasses.field(default_factory=list)
    groups_ended: list[int] = dataclasses.field(default_factory=list)
    skipped: list[str] = dataclasses.field(default_factory=list)
    records_removed: int = 0


class ProcessRegistry:
    """The records of one data directory. Create one when the service starts."""

    def __init__(
        self, data_dir: Path, *, clock: Callable[[], float] = time.time
    ) -> None:
        self.directory = data_dir / "run" / "processes"
        self._clock = clock
        self._service = {"pid": os.getpid(), "start": _start_token(os.getpid())}

    # ---- writing ----------------------------------------------------------------

    def runtime_started(self, session_id: str, process: RuntimeProcess) -> None:
        """Record a runtime as soon as it has started, before it is given anything to do."""
        self._write(
            session_id,
            {"pid": process.pid, "start": process.started},
            commands=[],
        )

    def command_started(self, session_id: str, pgid: int) -> None:
        """Record the group of a command that is in progress.

        A number that is not an ID a group can have (0, 1, a negative, not an integer) is
        refused: it would be written down and signalled later.
        """
        if not _is_id(pgid):
            raise ProcessError(f"{pgid!r} is not the ID of a process group")
        record = self._require(session_id)
        if pgid not in record["commands"]:
            record["commands"].append(pgid)
        self._write(session_id, record["runtime"], commands=record["commands"])

    def command_ended(self, session_id: str, pgid: int) -> None:
        record = self._require(session_id)
        record["commands"] = [g for g in record["commands"] if g != pgid]
        self._write(session_id, record["runtime"], commands=record["commands"])

    def commands(self, session_id: str) -> tuple[int, ...]:
        """The groups recorded for a session, to give ``RuntimeProcess.stop``."""
        record = self._read(self._path(session_id))
        return tuple(record["commands"]) if record else ()

    def runtime_ended(
        self, session_id: str, *, commands_left: tuple[int, ...] = ()
    ) -> None:
        """Forget a runtime that has exited; keep the command groups that outlived it."""
        if commands_left:
            self._write(session_id, None, commands=list(commands_left))
        else:
            self._path(session_id).unlink(missing_ok=True)

    # ---- after a restart --------------------------------------------------------

    async def end_left_by_previous_service(
        self, *, grace: float = EXIT_GRACE
    ) -> CleanupReport:
        """End the runtimes and command groups that an earlier service left, then clear their records.

        Call it once as the service starts and before any session resumes. A record that a
        service still running wrote, this one included, is left alone.
        """
        report = CleanupReport()
        for path in sorted(self.directory.glob("*.json")):
            record = self._read(path)
            if record is None:
                report.skipped.append(f"{path.name}: unreadable")
                continue
            if _service_is_running(record["service"]):
                report.skipped.append(f"{path.name}: its service is running")
                continue
            if sys.platform != "win32":
                await self._end_left(record, report, grace)
            path.unlink(missing_ok=True)
            report.records_removed += 1
        return report

    async def _end_left(
        self, record: dict[str, Any], report: CleanupReport, grace: float
    ) -> None:
        runtime = record["runtime"]
        if runtime is not None and runtime["start"] is not None:
            pid = int(runtime["pid"])
            if not _posix.may_signal(pid):
                report.skipped.append(f"runtime {pid}: not a process to signal")
            elif (
                _start_token(pid) == runtime["start"]
            ):  # the same process, not a later one with its ID
                if not _posix.is_session_leader(pid):
                    # every runtime the layer starts leads a session, so this is not one
                    report.skipped.append(f"runtime {pid}: not a session leader")
                elif await _posix.end_group(pid, grace=grace):
                    report.runtimes_ended.append(pid)
                else:
                    report.skipped.append(f"runtime {pid}: still alive after SIGKILL")
        written_at = float(record["written_at"])
        for pgid in record["commands"]:
            if await self._end_command_group(int(pgid), written_at, grace):
                report.groups_ended.append(int(pgid))

    async def _end_command_group(
        self, pgid: int, written_at: float, grace: float
    ) -> bool:
        if not _posix.may_signal(pgid):
            return False
        members = _posix.group_members(pgid)
        # a group's ID is not reused while any member lives, so a member that started no
        # later than the record's last write shows that this is the recorded group
        if not any(
            (started := _posix.start_time(member)) is not None
            and started <= written_at + CLOCK_SLACK
            for member in members
        ):
            return False
        return await _posix.end_group(pgid, grace=grace)

    # ---- files ------------------------------------------------------------------

    def _path(self, session_id: str) -> Path:
        return self.directory / (quote(session_id, safe="") + ".json")

    def _require(self, session_id: str) -> dict[str, Any]:
        record = self._read(self._path(session_id))
        if record is None:
            raise ProcessError(f"no runtime is recorded for session {session_id!r}")
        return record

    def _read(self, path: Path) -> dict[str, Any] | None:
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
            if (
                record["version"] != VERSION
                or not isinstance(record["commands"], list)
                or not isinstance(record["service"], dict)
            ):
                return None
            float(record["written_at"])
            runtime = record["runtime"]
            if runtime is not None and not (
                isinstance(runtime, dict)
                and _is_id(runtime["pid"])
                and (runtime["start"] is None or isinstance(runtime["start"], str))
            ):
                return None
            if not all(_is_id(number) for number in record["commands"]):
                return None
            if not _is_id(record["service"]["pid"]):
                return None
            return record  # type: ignore[no-any-return]
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def _write(
        self, session_id: str, runtime: dict[str, Any] | None, *, commands: list[int]
    ) -> None:
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        record = {
            "version": VERSION,
            "session_id": session_id,
            "service": self._service,
            "runtime": runtime,
            "commands": commands,
            "written_at": self._clock(),
        }
        path = self._path(session_id)
        temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(record, handle)
        os.replace(temporary, path)


def _is_id(number: object) -> bool:
    """True for an integer that can be the ID of a process or group this layer would signal."""
    return type(number) is int and number > 1


def _start_token(pid: int) -> str | None:
    return None if sys.platform == "win32" else _posix.start_token(pid)


def _service_is_running(service: dict[str, Any]) -> bool:
    if sys.platform == "win32":
        return int(service["pid"]) == os.getpid()
    token = service.get("start")
    return token is not None and _start_token(int(service["pid"])) == token
