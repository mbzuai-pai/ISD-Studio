"""Local scientific jobs with durable results and cancellable worker processes."""

import json
import logging
import os
import sqlite3
import subprocess
import sys
import threading
from collections import Counter
from collections.abc import Callable, Iterator, Mapping, Sequence
from concurrent.futures import CancelledError, ThreadPoolExecutor
from concurrent.futures import thread as pool_threads
from contextlib import (
    AbstractContextManager,
    closing,
    contextmanager,
    nullcontext,
    suppress,
)
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path
from typing import Final, get_args

from isd_studio.core.provider import JsonValue
from isd_studio.external import external_dll_search, external_env
from isd_studio.messages import bounded
from isd_studio.workspace.database_files import one_at_a_time
from isd_workspace_protocol import Actor, ActorKind


class JobContext:
    def __init__(
        self, device: str, project_id: int | None, report: Callable[[float, str], None]
    ) -> None:
        self.device = device
        self.project_id = project_id
        self._report = report
        self._lock = threading.Lock()
        self._cancelled = threading.Event()
        self._process: subprocess.Popen[str] | None = None

    def checkpoint(self) -> None:
        if self._cancelled.is_set():
            raise CancelledError()

    def progress(self, fraction: float, message: str = "") -> None:
        self.checkpoint()
        if not 0 <= fraction <= 1:
            raise ValueError("Job progress must be between 0 and 1")
        self._report(fraction, message)

    def cancel(self) -> None:
        with self._lock:
            self._cancelled.set()
            if self._process is not None and self._process.poll() is None:
                self._process.kill()

    def run_process(
        self,
        argv: list[str],
        *,
        input_text: str = "",
        env: dict[str, str] | None = None,
        timeout: float | None = None,
    ) -> str:
        with self._lock, external_dll_search():
            self.checkpoint()
            process = subprocess.Popen(
                argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                env=external_env() if env is None else env,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            self._process = process
        try:
            try:
                stdout, stderr = process.communicate(input_text, timeout=timeout)
            except subprocess.TimeoutExpired:
                process.kill()
                process.communicate()
                raise
            self.checkpoint()
            if process.returncode:
                raise RuntimeError(
                    stderr.strip()[-2000:]
                    or f"Worker exited with code {process.returncode}"
                )
            return stdout
        finally:
            with self._lock:
                self._process = None


JobHandler = Callable[[dict[str, JsonValue], JobContext], JsonValue]
# Checks a job's parameters and project before it is queued; raises ValueError.
JobCheck = Callable[[dict[str, JsonValue], int | None], None]


def _owner_alive(pid: int) -> bool:
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if not handle:
            return (
                ctypes.get_last_error() == 5
            )  # Access denied to another live process.
        try:
            kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            return bool(kernel.WaitForSingleObject(handle, 0) == 0x102)
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass
    return True


INTERRUPTED = "Runtime stopped before completion"
NOT_STARTED = "Studio could not start this job, and did not run it"

# How long the queue's database is waited for. A command that holds its project while it
# asks the queue waits less.
WAIT: Final[ContextVar[float]] = ContextVar("isd_job_wait", default=15)


@dataclass(frozen=True)
class Commanded:
    """The command of a version 2.0 project that asks for a job (ADR 0023)."""

    project: str  # its UUID
    command: str
    digest: str  # of what was sent
    run: str  # the run's record, as the job is submitted


@dataclass(frozen=True)
class CommandedJob(Commanded):
    """A job that a command asked for, as the queue keeps it."""

    job: int
    recorded: bool  # its project has the end of it


class CommandReused(ValueError):
    """The command ID was used already, with another body or by another."""


@dataclass(frozen=True)
class Note:
    """A command that the queue carries out alone, and what is kept of it until its
    project has stored it (ADR 0023)."""

    project: str  # its UUID
    command: str
    digest: str  # of what was sent
    stored: Callable[[], str | None]  # the digest of what the project has under the ID
    text: Callable[[bool], str]  # what is to be stored: was anything left to do?


_LOOKS: Final = 5  # how often a cancel asks its project before it says "busy"

_CANCEL: Final = (
    "UPDATE jobs SET message='Cancellation requested',"
    "status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END WHERE id=?"
)


class Jobs:
    def __init__(
        self,
        path: Path,
        handlers: Mapping[str, JobHandler],
        checks: Mapping[str, JobCheck] | None = None,
    ) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self.handlers = handlers
        self.checks = checks or {}
        self._lock = threading.RLock()
        self._contexts: dict[int, JobContext] = {}
        self._given_up: set[int] = set()  # these record nothing more of themselves
        self._over: set[int] = set()  # these have ended, and their row may not say so
        self._forgets: Counter[str] = Counter()  # by project: the notes forgotten
        self._closing = threading.Event()
        # by job: what a held job is to run, until it is released to the worker
        self._held: dict[int, tuple[str, dict[str, JsonValue], JobContext]] = {}
        self._closed = False
        # Set by what keeps the runs of projects. ``running`` is held round a job's
        # handler; ``ended`` is told of a job that is over and says why it could not be
        # recorded, if it could not.
        self.running: Callable[[int], AbstractContextManager[None]] = lambda job_id: (
            nullcontext()
        )
        self.ended: Callable[[int], str | None] = lambda job_id: None
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="isd-job")
        with self._db() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS jobs (
                id INTEGER PRIMARY KEY, project_id INTEGER, operation TEXT NOT NULL,
                device TEXT NOT NULL, parameters TEXT NOT NULL, owner INTEGER NOT NULL,
                status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0,
                message TEXT NOT NULL DEFAULT '', result TEXT, error TEXT)""")
            # Who submitted a job (ADR 0006, section 10). A table of its own, so that a
            # job's record, which version 1's routes return whole, keeps its fields, in
            # this version and in version 1.0 run over the same queue. A version 1 job
            # has no row: who submitted it is not known.
            db.execute("""CREATE TABLE IF NOT EXISTS job_submitters (
                job_id INTEGER PRIMARY KEY, kind TEXT NOT NULL, session TEXT)""")
            # A number is given again once its job is gone, and must not bring a name.
            db.execute("""CREATE TRIGGER IF NOT EXISTS job_submitter_goes_with_its_job
                AFTER DELETE ON jobs
                BEGIN DELETE FROM job_submitters WHERE job_id = OLD.id; END""")
            # The command that asked for a job of a project in a folder: one job for
            # each project and command ID.
            db.execute("""CREATE TABLE IF NOT EXISTS job_commands (
                job_id INTEGER PRIMARY KEY, project TEXT NOT NULL, command TEXT NOT NULL,
                digest TEXT NOT NULL, run TEXT NOT NULL,
                released INTEGER NOT NULL DEFAULT 0, recorded INTEGER NOT NULL DEFAULT 0,
                UNIQUE (project, command))""")
            db.execute("""CREATE TRIGGER IF NOT EXISTS job_command_goes_with_its_job
                AFTER DELETE ON jobs
                BEGIN DELETE FROM job_commands WHERE job_id = OLD.id; END""")
            # A command that was carried out here and that its project has yet to store.
            db.execute("""CREATE TABLE IF NOT EXISTS job_notes (
                project TEXT NOT NULL, command TEXT NOT NULL, digest TEXT NOT NULL,
                note TEXT NOT NULL, PRIMARY KEY (project, command))""")
        self.sweep()

    def sweep(self) -> None:
        """Record as interrupted what a process that is gone left queued or running, and as
        not started what this one holds for nobody: a command's job that it could neither
        give to the worker nor end, as on a full disk."""
        with self._lock, self._db() as db:
            owners = db.execute(
                "SELECT DISTINCT owner FROM jobs WHERE status IN ('running','queued')"
            )
            for (pid,) in owners.fetchall():
                if not _owner_alive(pid):
                    db.execute(
                        """UPDATE jobs SET status='failed',error=?
                        WHERE owner=? AND status IN ('running','queued')""",
                        (INTERRUPTED, pid),
                    )
            held = db.execute(
                """SELECT j.id FROM jobs j JOIN job_commands c ON c.job_id = j.id
                WHERE j.status='queued' AND j.owner=? AND c.released=0""",
                (os.getpid(),),
            )
            db.executemany(
                "UPDATE jobs SET status='failed',error=? WHERE id=?",
                [
                    (NOT_STARTED, job_id)
                    for (job_id,) in held.fetchall()
                    if job_id not in self._contexts
                ],
            )

    @contextmanager
    def _turn(self) -> Iterator[None]:
        """The queue's own lock, waited for no longer than its database is: another
        thread can hold it while it waits for the database."""
        if not self._lock.acquire(timeout=WAIT.get()):
            raise sqlite3.OperationalError("The list of jobs is busy")
        try:
            yield
        finally:
            self._lock.release()

    @contextmanager
    def _db(self) -> Iterator[sqlite3.Connection]:
        wait = WAIT.get()
        with (
            one_at_a_time(self.path, wait),
            closing(sqlite3.connect(self.path, timeout=wait)) as db,
            db,
        ):
            db.row_factory = sqlite3.Row
            yield db

    @staticmethod
    def _record(row: sqlite3.Row) -> dict[str, JsonValue]:
        record: dict[str, JsonValue] = dict(row)
        record.pop("owner")
        record["parameters"] = json.loads(row["parameters"])
        record["result"] = (
            json.loads(row["result"]) if row["result"] is not None else None
        )
        return record

    @classmethod
    def read(cls, path: Path, job_id: int) -> dict[str, JsonValue]:
        """Read a durable job without creating another queue or recovering live jobs."""
        uri = path.resolve().as_uri() + "?mode=ro"
        wait = WAIT.get()
        with (
            one_at_a_time(path, wait),
            closing(sqlite3.connect(uri, uri=True, timeout=wait)) as db,
        ):
            db.row_factory = sqlite3.Row
            row = db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if row is None:
            raise KeyError(job_id)
        return cls._record(row)

    def get(self, job_id: int) -> dict[str, JsonValue]:
        return self.read(self.path, job_id)

    def submitter(self, job_id: int) -> Actor | None:
        """Who submitted a job, or ``None`` where that was not recorded."""
        with self._db() as db:
            row = db.execute(
                "SELECT kind, session FROM job_submitters WHERE job_id=?", (job_id,)
            ).fetchone()
        return None if row is None else Actor(**dict(row))

    def list(self, project_id: int | None = None) -> list[dict[str, JsonValue]]:
        query = "SELECT * FROM jobs"
        args = () if project_id is None else (project_id,)
        if project_id is not None:
            query += " WHERE project_id=?"
        with self._db() as db:
            return [
                self._record(row)
                for row in db.execute(query + " ORDER BY id DESC", args)
            ]

    def check(
        self,
        operation: str,
        parameters: dict[str, JsonValue],
        project_id: int | None,
    ) -> None:
        """Refuse a job that cannot run, now and not when it is run; nothing is written."""
        if operation not in self.handlers:
            raise ValueError(f"Unknown job operation: {operation}")
        check = self.checks.get(operation)
        if check is None:
            return
        try:
            check(parameters, project_id)
        except TypeError as exc:
            raise ValueError(str(exc)) from exc
        except OSError as exc:
            # The request may be fine: the service could not read its own files.
            # Refuse it with a reason (HTTP 503), not an internal error.
            name = exc.filename or "a file in the Studio data folder"
            reason = exc.strerror or type(exc).__name__
            raise RuntimeError(
                bounded(
                    f"Studio could not check this request because it could not "
                    f"read {name} ({reason}). Check that the Studio data folder "
                    "is readable, then submit the request again."
                )
            ) from exc

    def submit(
        self,
        operation: str,
        parameters: dict[str, JsonValue],
        device: str,
        project_id: int | None = None,
        *,
        submitter: Actor | None = None,
    ) -> dict[str, JsonValue]:
        """Queue a job. ``submitter`` is who asked, as the caller's credential says;
        leave it out where the credential does not say."""
        self.check(operation, parameters, project_id)
        with self._lock:
            job_id = self.hold(
                operation, parameters, device, project_id, submitter=submitter
            )
            self.release(job_id)
        return self.get(job_id)

    def hold(
        self,
        operation: str,
        parameters: dict[str, JsonValue],
        device: str,
        project_id: int | None = None,
        *,
        submitter: Actor | None = None,
        commanded: Commanded | None = None,
    ) -> int:
        """Queue a job that no worker gets until :meth:`release`, and return its number.

        There is one job for a command of a project. Where an earlier try of the same
        command left one that never reached a worker, that one is held again; one that
        did reach it is returned as it is, and :meth:`release` and :meth:`drop` leave
        it alone."""
        if submitter is not None and submitter.kind not in get_args(ActorKind):
            raise ValueError(f"Unknown actor kind: {submitter.kind}")
        with self._turn():
            if self._closed:
                raise RuntimeError("The runtime is shutting down")
            with self._db() as db:
                job_id = None
                if commanded is not None:
                    noted = db.execute(
                        "SELECT 1 FROM job_notes WHERE project=? AND command=?",
                        (commanded.project, commanded.command),
                    ).fetchone()
                    if noted is not None:
                        raise CommandReused(commanded.command)
                    earlier = db.execute(
                        """SELECT job_id, digest, released, kind, session
                        FROM job_commands LEFT JOIN job_submitters USING (job_id)
                        WHERE project=? AND command=?""",
                        (commanded.project, commanded.command),
                    ).fetchone()
                    if earlier is not None:
                        who: tuple[str | None, str | None] = (None, None)
                        if submitter is not None:
                            who = (submitter.kind, submitter.session)
                        was = (earlier["digest"], earlier["kind"], earlier["session"])
                        if was != (commanded.digest, *who):
                            raise CommandReused(commanded.command)
                        job_id = int(earlier["job_id"])
                        if earlier["released"]:
                            return job_id
                        if job_id in self._held:  # the other try has yet to end
                            raise RuntimeError(
                                "The same command is still being applied; send it again"
                            )
                        db.execute(
                            """UPDATE jobs SET status='queued',owner=?,device=?,
                            progress=0,message='',error=NULL WHERE id=?""",
                            (os.getpid(), device, job_id),
                        )
                        db.execute(
                            "UPDATE job_commands SET run=? WHERE job_id=?",
                            (commanded.run, job_id),
                        )
                if job_id is None:
                    cursor = db.execute(
                        """INSERT INTO jobs
                        (project_id,operation,device,parameters,owner,status)
                        VALUES (?,?,?,?,?,'queued')""",
                        (
                            project_id,
                            operation,
                            device,
                            json.dumps(parameters, allow_nan=False),
                            os.getpid(),
                        ),
                    )
                    assert cursor.lastrowid is not None
                    job_id = cursor.lastrowid
                    if submitter is not None:  # in the same transaction as the job
                        db.execute(
                            "INSERT INTO job_submitters(job_id, kind, session) "
                            "VALUES (?,?,?)",
                            (job_id, submitter.kind, submitter.session),
                        )
                    if commanded is not None:
                        db.execute(
                            "INSERT INTO job_commands"
                            "(job_id, project, command, digest, run) "
                            "VALUES (?,?,?,?,?)",
                            (
                                job_id,
                                commanded.project,
                                commanded.command,
                                commanded.digest,
                                commanded.run,
                            ),
                        )

            def report(fraction: float, message: str) -> None:
                # progress that cannot be written is dropped: it ends no job
                with suppress(sqlite3.Error, OSError), self._db() as db:
                    db.execute(
                        "UPDATE jobs SET progress=?,message=? WHERE id=? AND status='running'",
                        (fraction, message, job_id),
                    )

            context = JobContext(device, project_id, report)
            self._contexts[job_id] = context
            self._held[job_id] = (operation, parameters, context)
        return job_id

    def release(self, job_id: int) -> None:
        """Give a held job to the worker."""
        with self._lock:
            held = self._held.pop(job_id, None)
            if held is None:
                return
            operation, parameters, context = held
            try:
                with self._db() as db:
                    db.execute(
                        "UPDATE job_commands SET released=1 WHERE job_id=?", (job_id,)
                    )
            except sqlite3.Error:  # its command is stored, so it runs all the same
                logging.getLogger(__name__).exception("Job %d was not marked", job_id)
            if self._closed:
                self._contexts.pop(job_id, None)
                self.record_interrupted([job_id])
                return
            self._pool.submit(
                self._run, job_id, self.handlers[operation], parameters, context
            )

    def drop(self, job_id: int) -> None:
        """Take a held job out of the queue: what asked for it was not stored."""
        with self._lock:
            if job_id not in self._held:
                return
            try:
                with self._db() as db:
                    db.execute("DELETE FROM jobs WHERE id=?", (job_id,))
            finally:  # a row that stays is ended by the next sweep
                del self._held[job_id]
                self._contexts.pop(job_id, None)

    def abandon(self, job_id: int, why: str) -> None:
        """End a held job that cannot be started, as failed."""
        with self._lock:
            if job_id not in self._held:
                return
            try:
                with self._db() as db:
                    db.execute(
                        "UPDATE jobs SET status='failed',error=? WHERE id=?",
                        (why, job_id),
                    )
                    db.execute(
                        "UPDATE job_commands SET released=1 WHERE job_id=?", (job_id,)
                    )
            finally:  # a row that stays is ended by the next sweep
                del self._held[job_id]
                self._contexts.pop(job_id, None)

    def commanded(self, job_id: int) -> CommandedJob | None:
        """The command that asked for a job, or None where none did."""
        with self._db() as db:
            row = db.execute(
                "SELECT * FROM job_commands WHERE job_id=?", (job_id,)
            ).fetchone()
        if row is None:
            return None
        return CommandedJob(
            project=row["project"],
            command=row["command"],
            digest=row["digest"],
            run=row["run"],
            job=job_id,
            recorded=bool(row["recorded"]),
        )

    def unrecorded(self, project: str) -> Sequence[int]:
        """The ended jobs of a project's commands whose end the project may not have."""
        with self._db() as db:
            rows = db.execute(
                """SELECT c.job_id FROM job_commands c JOIN jobs j ON j.id = c.job_id
                WHERE c.project=? AND c.recorded=0
                AND j.status IN ('succeeded','failed','cancelled') ORDER BY c.job_id""",
                (project,),
            ).fetchall()
        return [row[0] for row in rows]

    def set_recorded(self, job_id: int) -> None:
        with self._db() as db:
            db.execute("UPDATE job_commands SET recorded=1 WHERE job_id=?", (job_id,))

    def notes(self, project: str) -> Sequence[tuple[str, str]]:
        """The commands that were carried out and that a project has yet to store, each as
        its ID and what is to be stored, the oldest first."""
        with self._db() as db:
            rows = db.execute(
                "SELECT command, note FROM job_notes WHERE project=? ORDER BY rowid",
                (project,),
            ).fetchall()
        return [(row[0], row[1]) for row in rows]

    def note(self, project: str, command: str) -> str | None:
        """What was carried out under a command's ID and is yet to be stored."""
        with self._db() as db:
            row = db.execute(
                "SELECT note FROM job_notes WHERE project=? AND command=?",
                (project, command),
            ).fetchone()
        return None if row is None else str(row[0])

    def forget_note(self, project: str, command: str) -> None:
        # under the queue's lock, so that no cancel is between its look at the count
        # and its look at the note
        with self._turn(), self._db() as db:
            self._forgets[project] += 1
            db.execute(
                "DELETE FROM job_notes WHERE project=? AND command=?",
                (project, command),
            )

    def tell_end(self, job_id: int) -> None:
        """Have a job that is over recorded where it belongs; one that succeeded and
        cannot be is recorded as failed, and keeps its result."""
        try:
            why = self.ended(job_id)
        except Exception:
            logging.getLogger(__name__).exception("Job %d was not recorded", job_id)
            return
        if why is not None:
            with self._lock, self._db() as db:
                db.execute(
                    "UPDATE jobs SET status='failed',error=? "
                    "WHERE id=? AND status='succeeded'",
                    (why, job_id),
                )

    def _written(
        self, job_id: int, write: Callable[[sqlite3.Connection], object]
    ) -> bool:
        """Write what becomes of a job, waiting for as long as the queue cannot be
        written, as on a full or busy one: the worker keeps the job, and what it
        computed, until it can. False where the queue closes, the service gives the job
        up, or Python ends, first."""
        pause, said = 0.1, False
        while True:
            try:
                with self._lock:
                    if job_id in self._given_up:
                        return False
                    with self._db() as db:
                        write(db)
                return True
            except (sqlite3.OperationalError, OSError):  # what can pass
                if not said:
                    logging.getLogger(__name__).warning(
                        "Job %d waits until the list of jobs can be written",
                        job_id,
                        exc_info=True,
                    )
                    said = True
                # Python waits for this thread as it ends, closed queue or not
                if pool_threads._shutdown or self._closing.wait(pause):
                    return False
                pause = min(2 * pause, 5.0)

    def _run(
        self,
        job_id: int,
        handler: JobHandler,
        parameters: dict[str, JsonValue],
        ctx: JobContext,
    ) -> None:
        result = error = None
        status = "succeeded"

        def start(db: sqlite3.Connection) -> None:
            ctx.checkpoint()
            db.execute("UPDATE jobs SET status='running' WHERE id=?", (job_id,))

        def end(db: sqlite3.Connection) -> None:
            db.execute(
                """UPDATE jobs SET status=?,result=?,error=?,
                progress=CASE WHEN ?='succeeded' THEN 1 ELSE progress END
                WHERE id=?""",
                (status, result, error, status, job_id),
            )

        try:
            if not self._written(job_id, start):
                raise CancelledError
            with self.running(job_id):
                result = json.dumps(handler(parameters, ctx), allow_nan=False)
        except CancelledError:
            status = "cancelled"
        except Exception as exc:
            logging.getLogger(__name__).exception("Job %d failed", job_id)
            status, error = "failed", str(exc) or type(exc).__name__
        finally:
            with self._lock:
                try:
                    ctx.checkpoint()
                except CancelledError:
                    status, result, error = "cancelled", None, None
                self._over.add(job_id)  # a cancel from here on is too late
            written = False
            try:
                try:
                    written = self._written(job_id, end)
                except (ValueError, sqlite3.Error):
                    # what no waiting mends, as an error text that is no valid text
                    logging.getLogger(__name__).exception(
                        "The end of job %d cannot be stored as it is", job_id
                    )
                    said = error or "Studio could not store what the job gave back"
                    status, result = "failed", None
                    error = said.encode("utf-8", "backslashreplace").decode("utf-8")
                    written = self._written(job_id, end)
            finally:  # whatever the write raised, nothing holds the job now
                with self._lock:
                    if job_id in self._given_up:
                        logging.getLogger(__name__).warning(
                            "Job %d ended after Studio had stopped, and stays recorded "
                            "as interrupted",
                            job_id,
                        )
                    self._contexts.pop(job_id, None)
                    self._over.discard(job_id)
            if written:  # outside the lock: what records it takes the project's
                self.tell_end(job_id)

    def check_cancel(self, job_id: int) -> None:
        """Refuse a cancel that this service cannot carry out, and change nothing."""
        with self._turn():
            status = self.get(job_id)["status"]
            if status in ("queued", "running") and job_id not in self._contexts:
                raise RuntimeError(
                    "Cancel this job in the Studio runtime that submitted it"
                )

    def _live(self, job_id: int) -> bool:
        """Whether there is anything left of a job to cancel. Called under the lock."""
        return (
            job_id in self._contexts
            and job_id not in self._over
            and self.get(job_id)["status"] in ("queued", "running")
        )

    def cancel(self, job_id: int) -> dict[str, JsonValue]:
        """Cancel a job, if it has not ended."""
        with self._turn():
            self.check_cancel(job_id)
            if self._live(job_id):
                self._contexts[job_id].cancel()  # also where the row cannot say so
                with self._db() as db:
                    db.execute(_CANCEL, (job_id,))
        return self.get(job_id)

    def cancel_noted(self, job_id: int, note: Note) -> str | None:
        """Cancel a job for a command, and keep with that, in one write, what its project
        is to store. A job is told only once that is written.

        Returns what is kept under the command's ID, which for a command that is kept
        already is what was kept then; None where the project has it. Raises
        :class:`CommandReused` where the ID is another command's."""
        for _ in range(_LOOKS):
            # The project is asked before the queue's lock is taken: a command holds its
            # project while it waits for that lock, and a folder can stop answering.
            forgot = self._forgets[note.project]
            stored = note.stored()
            with self._turn():
                # a note that went meanwhile may have been this ID's: look again
                if self._forgets[note.project] != forgot:
                    continue
                self.check_cancel(job_id)
                live = self._live(job_id)
                with self._db() as db:
                    of = (note.project, note.command)
                    kept = db.execute(
                        "SELECT digest, note FROM job_notes "
                        "WHERE project=? AND command=?",
                        of,
                    ).fetchone()
                    job = db.execute(
                        "SELECT 1 FROM job_commands WHERE project=? AND command=?", of
                    ).fetchone()
                    if job is not None or (kept and kept["digest"] != note.digest):
                        raise CommandReused(note.command)
                    if kept is not None:
                        return str(kept["note"])
                    if stored is not None:
                        if stored != note.digest:
                            raise CommandReused(note.command)
                        return None
                    text = note.text(live)
                    db.execute(
                        "INSERT INTO job_notes(project, command, digest, note) "
                        "VALUES (?,?,?,?)",
                        (*of, note.digest, text),
                    )
                    if live:
                        db.execute(_CANCEL, (job_id,))
                if live:
                    self._contexts[job_id].cancel()
                return text
        # notes kept going while the project was asked
        raise sqlite3.OperationalError("The list of jobs is busy")

    def kill_processes(self) -> None:
        """Kill the programs that jobs are running, taking no lock and waiting for
        nothing: for an end that cannot wait."""
        for context in list(self._contexts.values()):
            if (process := context._process) is not None:
                process.kill()

    def close(self) -> None:
        self._closing.set()  # what waits to write gives up
        with self._lock:
            self._closed = True
            for ctx in self._contexts.values():
                ctx.cancel()
        self._pool.shutdown(wait=True)

    def give_up(self) -> tuple[int, ...]:
        """Stop waiting for the jobs that have not ended, and return their numbers: each
        is logged, and records nothing more of itself. For a service that stops and cannot
        wait; it takes no lock and writes nothing, so that nothing can hold it up."""
        late = tuple(self._contexts)
        self._given_up.update(late)
        for job_id in late:
            logging.getLogger(__name__).warning(
                "Job %d had not ended when Studio stopped, and is recorded as interrupted",
                job_id,
            )
        return late

    def record_interrupted(self, job_ids: Sequence[int]) -> None:
        """Say of the jobs that were given up what the next start says of a job whose
        process is gone."""
        if not job_ids:
            return
        with self._db() as db:
            db.executemany(
                """UPDATE jobs SET status='failed',error=?
                WHERE id=? AND status IN ('running','queued')""",
                [(INTERRUPTED, job_id) for job_id in job_ids],
            )
