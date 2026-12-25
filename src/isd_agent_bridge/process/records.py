"""What the bridge records about its runtimes, and how it ends what a service left behind.

ADR 0002, section 3: the bridge records in the data directory each runtime's process ID
and start time and, for Codex, the process group of each command in progress. After a
service restart it ends any runtime left by the previous service whose start time matches
the record, before resuming that session, and then the recorded command groups whose
app-server is gone: the whole group, not only its leader, and only if it is still the group
that was recorded (``commands.py`` decides that, for this cleanup and for the live stop).
Nothing is ended from another boot of the machine.

One record is one file, ``run/processes/<session>.json``, owner-only, replaced as a whole.
On Windows the job object of each runtime (``_windows.py``) already ended everything when
the service exited, so a cleanup there only clears the records.
"""

import asyncio
import contextlib
import dataclasses
import json
import os
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

from isd_agent_bridge.process import _posix, _windows
from isd_agent_bridge.process.commands import (
    COMMAND,
    GONE,
    UNREADABLE,
    CommandGroup,
    may_run,
    why_not,
)
from isd_agent_bridge.process.runtime import EXIT_GRACE, ProcessError, RuntimeProcess

# Version 2: each command group carries its leader's start token and the time it was
# recorded, and a record carries the boot it was written in.
VERSION = 2
_PLAIN = frozenset("abcdefghijklmnopqrstuvwxyz0123456789-_")
MAX_NAME = 180  # characters of an escaped session ID: a file name may be 255 bytes long


@dataclasses.dataclass
class CleanupReport:
    """What a cleanup did, by process and group ID, and what it left alone and why."""

    runtimes_ended: list[int] = dataclasses.field(default_factory=list)
    groups_ended: list[int] = dataclasses.field(default_factory=list)
    skipped: list[str] = dataclasses.field(default_factory=list)
    records_removed: int = 0


@dataclasses.dataclass
class GroupsEnded:
    """What :meth:`ProcessRegistry.end_commands` did with the groups recorded for a session."""

    ended: list[CommandGroup] = dataclasses.field(default_factory=list)
    # alive, still the recorded group, and still alive after the end: the record stays
    left: list[CommandGroup] = dataclasses.field(default_factory=list)
    # not ended, with why: its record is dropped unless the check could not be made
    skipped: list[tuple[CommandGroup, str]] = dataclasses.field(default_factory=list)


@dataclasses.dataclass
class _Record:
    session_id: str
    service: dict[str, Any]  # {"pid", "start"} of the service that wrote it
    boot: str | None
    runtime: dict[str, Any] | None  # {"pid", "start"}, or None once it has exited
    commands: list[CommandGroup]
    written_at: float


class ProcessRegistry:
    """The records of one data directory. Create one when the service starts.

    Every change of a record is read, changed and written again while holding one lock,
    whichever thread makes it, so that two changes that overlap (a group recorded while
    another is ended, an event loop and a worker thread) never write each other's old
    copy back. A record that leaves a group out while it runs is the failure this
    prevents: the group is then not ended when its runtime is.
    """

    def __init__(
        self, data_dir: Path, *, clock: Callable[[], float] = time.time
    ) -> None:
        self.directory = data_dir / "run" / "processes"
        self._clock = clock
        self._lock = threading.RLock()
        self._service = {"pid": os.getpid(), "start": _start_token(os.getpid())}
        self._boot = None if sys.platform == "win32" else _posix.boot_id()

    # ---- writing ----------------------------------------------------------------

    def runtime_started(self, session_id: str, process: RuntimeProcess) -> None:
        """Record a runtime as soon as it has started, before it is given anything to do.

        The groups of commands that an earlier runtime of this session left alive stay
        recorded: they are still to be ended.
        """
        with self._lock:
            existing = self._read(self._path(session_id))
            self._write(
                session_id,
                {"pid": process.pid, "start": process.started},
                commands=existing.commands if existing else [],
            )

    def command_started(
        self, session_id: str, pgid: int, *, kind: str = COMMAND
    ) -> CommandGroup:
        """Record a process group of a runtime, with its leader's start token, and return it.

        ``kind`` says whether it is a command or a helper (``commands.HELPER``); both are
        ended by the same rule. A number that is not an ID a group can have (0, 1, a
        negative, not an integer) is refused: it would be written down and signalled
        later. On macOS this runs ``ps``, before the lock is taken.
        """
        if not _is_id(pgid):
            raise ProcessError(f"{pgid!r} is not the ID of a process group")
        group = CommandGroup.capture(pgid, clock=self._clock, kind=kind)
        with self._lock:
            record = self._require(session_id)
            # a new record of the same number replaces the old: the ID may have been reused
            commands = [g for g in record.commands if g.pgid != pgid] + [group]
            self._write(session_id, record.runtime, commands=commands)
        return group

    def command_ended(self, session_id: str, pgid: int) -> None:
        with self._lock:
            record = self._require(session_id)
            commands = [g for g in record.commands if g.pgid != pgid]
            self._write(session_id, record.runtime, commands=commands)

    def commands(self, session_id: str) -> tuple[CommandGroup, ...]:
        """The groups recorded for a session, to give ``RuntimeProcess.stop``."""
        record = self._read(self._path(session_id))
        return tuple(record.commands) if record else ()

    def runtime_ended(
        self, session_id: str, *, commands_left: Iterable[int] = ()
    ) -> None:
        """Forget a runtime that has exited; keep the command groups that outlived it."""
        left = set(commands_left)
        with self._lock:
            existing = self._read(self._path(session_id))
            known = {g.pgid: g for g in existing.commands} if existing else {}
            kept = [
                known.get(pgid) or CommandGroup.capture(pgid, clock=self._clock)
                for pgid in sorted(left)
                if _is_id(pgid)
            ]
            if kept:
                self._write(session_id, None, commands=kept)
            else:
                self._path(session_id).unlink(missing_ok=True)

    async def end_commands(
        self, session_id: str, *, grace: float = EXIT_GRACE
    ) -> GroupsEnded:
        """End the groups recorded for a session whose runtime is no longer running.

        Each group is ended only if it passes ``commands.why_not``, as at a stop and at a
        restart. The record of one that was ended, or is gone, or whose ID is another
        process's now, is removed; a group that is alive after the end, or that was
        refused and may still be running (``commands.may_run``), stays recorded. Nothing
        is ended on Windows, where the job of each runtime did it.
        """
        report = GroupsEnded()
        if sys.platform == "win32":
            return report
        for group in self.commands(session_id):
            reason = await asyncio.to_thread(why_not, group)
            if reason is None:
                if await _posix.end_group(group.pgid, grace=grace):
                    report.ended.append(group)
                else:
                    report.left.append(group)
                    continue
            elif reason != GONE:
                report.skipped.append((group, reason))
                if may_run(reason):
                    continue
            with contextlib.suppress(ProcessError):
                self.command_ended(session_id, group.pgid)
        return report

    # ---- after a restart --------------------------------------------------------

    async def end_left_by_previous_service(
        self, *, grace: float = EXIT_GRACE
    ) -> CleanupReport:
        """End the runtimes and command groups that an earlier service left, then clear their records.

        Call it once as the service starts and before any session resumes. A record that a
        service still running wrote, this one included, is left alone, and so is one that
        a damaged entry or an error stopped: the others are still handled, and it says why.

        A record kept because the cleanup could not tell keeps its command groups for the next
        start, but its runtime only until the session's next ``runtime_started``, which
        replaces it: a runtime that was kept and is still alive is not looked at again.
        """
        report = CleanupReport()
        await asyncio.to_thread(self._remove_stale_temporaries)
        for path in sorted(self.directory.glob("*.json")):
            record = self._read(path)
            if record is None:
                report.skipped.append(f"{path.name}: unreadable")
                continue
            if await asyncio.to_thread(_service_is_running, record.service):
                report.skipped.append(f"{path.name}: its service is running")
                continue
            try:
                done = await self._end_left(record, report, grace)
            except (
                OSError,
                ValueError,
                KeyError,
                TypeError,
                subprocess.SubprocessError,
                ProcessError,
            ) as error:
                report.skipped.append(f"{path.name}: {type(error).__name__}")
                continue
            if done:
                path.unlink(missing_ok=True)
                report.records_removed += 1
        return report

    async def _end_left(
        self, record: _Record, report: CleanupReport, grace: float
    ) -> bool:
        """End what one record names. True when the record can go: nothing of it is left."""
        if sys.platform == "win32":
            return (
                True  # the job object of each runtime ended everything with the service
            )
        if self._boot is None or record.boot is None:
            report.skipped.append(f"{record.session_id}: this boot is not known")
            return False
        if record.boot != self._boot:
            # nothing of an earlier boot is alive, and an ID now means something else
            report.skipped.append(f"{record.session_id}: written in an earlier boot")
            return True
        clean = True
        runtime = record.runtime
        if runtime is not None and runtime["start"] is None:
            # its start token could not be read when it was recorded, so no process can
            # be told to be it; that cannot change later either
            report.skipped.append(
                f"runtime {runtime['pid']}: no start token was recorded"
            )
        elif runtime is not None:
            pid = int(runtime["pid"])
            if not _posix.may_signal(pid):
                report.skipped.append(f"runtime {pid}: not a process to signal")
            else:
                now = await asyncio.to_thread(_start_token, pid)
                if now == runtime["start"]:
                    # the same process, not a later one with its ID
                    if not _posix.is_session_leader(pid):
                        # every runtime the layer starts leads a session, so this is not one
                        report.skipped.append(f"runtime {pid}: not a session leader")
                    elif await _posix.end_group(pid, grace=grace):
                        report.runtimes_ended.append(pid)
                    else:
                        report.skipped.append(
                            f"runtime {pid}: still alive after SIGKILL"
                        )
                        clean = False
                elif now is None and _posix.process_exists(pid):
                    # something has the ID and its token could not be read (ps failed):
                    # it may be the runtime, so the record stays for the next start
                    report.skipped.append(
                        f"runtime {pid}: its start token could not be read"
                    )
                    clean = False
                else:
                    report.skipped.append(
                        f"runtime {pid}: gone, or its ID is another process's"
                    )
        for group in record.commands:
            reason = await asyncio.to_thread(why_not, group)
            if reason is None:
                if await _posix.end_group(group.pgid, grace=grace):
                    report.groups_ended.append(group.pgid)
                else:
                    report.skipped.append(
                        f"group {group.pgid}: still alive after SIGKILL"
                    )
                    clean = False
            elif reason != GONE:
                report.skipped.append(f"group {group.pgid}: {reason}")
                if reason == UNREADABLE:
                    clean = (
                        False  # it could not be checked, so it is not known to be gone
                    )
        return clean

    # ---- files ------------------------------------------------------------------

    def record_path(self, session_id: str) -> Path:
        """The file of a session's record. Its name is made of the session's ID, escaped.

        Only lowercase letters, digits, ``-`` and ``_`` stand for themselves, so two IDs
        never share a file on a file system that ignores case, and no ID is a path or a
        name Windows keeps for a device (the ``s-`` in front of the name sees to that).
        """
        name = "".join(
            char
            if char in _PLAIN
            else "".join(f"%{byte:02x}" for byte in char.encode("utf-8"))
            for char in session_id
        )
        if len(name) > MAX_NAME:
            raise ProcessError(
                f"the session ID is too long to name a file: {len(name)}"
            )
        return self.directory / f"s-{name}.json"

    _path = record_path

    def _require(self, session_id: str) -> _Record:
        record = self._read(self._path(session_id))
        if record is None:
            raise ProcessError(f"no runtime is recorded for session {session_id!r}")
        return record

    def _read(self, path: Path) -> _Record | None:
        """The record in ``path``, or None if it is not a well-formed record of this version."""
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if raw["version"] != VERSION:
                return None
            service, runtime, boot = raw["service"], raw["runtime"], raw["boot"]
            if not (
                isinstance(service, dict)
                and _is_id(service["pid"])
                and (service["start"] is None or isinstance(service["start"], str))
            ):
                return None
            if runtime is not None and not (
                isinstance(runtime, dict)
                and _is_id(runtime["pid"])
                and (runtime["start"] is None or isinstance(runtime["start"], str))
            ):
                return None
            if boot is not None and not isinstance(boot, str):
                return None
            if not isinstance(raw["commands"], list):
                return None
            commands = [CommandGroup.from_json(entry) for entry in raw["commands"]]
            if any(group is None for group in commands):
                return None
            return _Record(
                session_id=str(raw["session_id"]),
                service=service,
                boot=boot,
                runtime=runtime,
                commands=[group for group in commands if group is not None],
                written_at=float(raw["written_at"]),
            )
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def _write(
        self,
        session_id: str,
        runtime: dict[str, Any] | None,
        *,
        commands: list[CommandGroup],
    ) -> None:
        self._make_directory()
        record = {
            "version": VERSION,
            "session_id": session_id,
            "service": self._service,
            "boot": self._boot,
            "runtime": runtime,
            "commands": [group.to_json() for group in commands],
            "written_at": self._clock(),
        }
        path = self._path(session_id)
        temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(record, handle)
            handle.flush()
            os.fsync(handle.fileno())  # a record that is half-written is not a record
        os.replace(temporary, path)

    def _make_directory(self) -> None:
        """Make ``run/processes``, and ``run``, for their owner only."""
        for folder in (self.directory.parent, self.directory):
            folder.mkdir(exist_ok=True, mode=0o700)
            if sys.platform != "win32":
                folder.chmod(
                    0o700
                )  # mkdir's mode is cut by the umask and not applied to old folders

    def _remove_stale_temporaries(self) -> None:
        """Remove what a service that died between writing and replacing left in the folder."""
        for path in self.directory.glob(".*.tmp"):
            owner = path.name.rsplit(".", 2)[-2]
            if owner.isdigit() and not _service_is_running(
                {"pid": int(owner), "start": None}
            ):
                path.unlink(missing_ok=True)


def _is_id(number: object) -> bool:
    """True for an integer that can be the ID of a process or group this layer would signal."""
    return type(number) is int and number > 1


def _start_token(pid: int) -> str | None:
    return None if sys.platform == "win32" else _posix.start_token(pid)


def _service_is_running(service: dict[str, Any]) -> bool:
    """True if the service that wrote a record may still be running; when unsure, True.

    A record is another service's to end only once that service is gone. The same ID alive
    with a different start token is another process; the same ID alive with no token to
    compare (Windows has none) is taken for the service.
    """
    pid = int(service["pid"])
    if pid == os.getpid():
        return True
    if sys.platform == "win32":
        return _windows.process_is_running(pid)
    now = _start_token(pid)
    if now is None:
        # gone, or ps could not be run: the ID tells which, and when it exists the service
        # may be running, which is what "when unsure" says
        return _posix.process_exists(pid)
    return service.get("start") is None or service["start"] == now
