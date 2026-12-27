"""Local scientific jobs with durable results and cancellable worker processes."""

import json
import logging
import os
import sqlite3
import subprocess
import sys
import threading
from collections.abc import Callable, Iterator, Mapping
from concurrent.futures import CancelledError, Future, ThreadPoolExecutor, wait
from contextlib import closing, contextmanager
from pathlib import Path
from typing import get_args

from isd_studio.core.provider import JsonValue
from isd_studio.external import external_dll_search, external_env
from isd_studio.messages import bounded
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
        self._pending: set[Future[None]] = set()
        self._abandoned: set[int] = set()  # recorded as interrupted, and no more
        self._closed = False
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

    @contextmanager
    def _db(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self.path, timeout=15)) as db, db:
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
        with closing(
            sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=15)
        ) as db:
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
        if operation not in self.handlers:
            raise ValueError(f"Unknown job operation: {operation}")
        if submitter is not None and submitter.kind not in get_args(ActorKind):
            raise ValueError(f"Unknown actor kind: {submitter.kind}")
        check = self.checks.get(operation)
        if check is not None:
            # A request that cannot run is refused now, not queued to fail later.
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
        with self._lock:
            if self._closed:
                raise RuntimeError("The runtime is shutting down")
            with self._db() as db:
                cursor = db.execute(
                    """INSERT INTO jobs
                    (project_id,operation,device,parameters,owner,status) VALUES (?,?,?,?,?,'queued')""",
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
                        "INSERT INTO job_submitters(job_id, kind, session) VALUES (?,?,?)",
                        (job_id, submitter.kind, submitter.session),
                    )

            def report(fraction: float, message: str) -> None:
                with self._db() as db:
                    db.execute(
                        "UPDATE jobs SET progress=?,message=? WHERE id=? AND status='running'",
                        (fraction, message, job_id),
                    )

            context = JobContext(device, project_id, report)
            self._contexts[job_id] = context
            pending = self._pool.submit(
                self._run, job_id, self.handlers[operation], parameters, context
            )
            self._pending.add(pending)
            pending.add_done_callback(self._pending.discard)
        return self.get(job_id)

    def _run(
        self,
        job_id: int,
        handler: JobHandler,
        parameters: dict[str, JsonValue],
        ctx: JobContext,
    ) -> None:
        result = error = None
        status = "succeeded"
        try:
            with self._lock, self._db() as db:
                ctx.checkpoint()
                db.execute("UPDATE jobs SET status='running' WHERE id=?", (job_id,))
            result = json.dumps(handler(parameters, ctx), allow_nan=False)
        except CancelledError:
            status = "cancelled"
        except Exception as exc:
            logging.getLogger(__name__).exception("Job %d failed", job_id)
            status, error = "failed", str(exc) or type(exc).__name__
        finally:
            with self._lock:
                if job_id in self._abandoned:
                    logging.getLogger(__name__).warning(
                        "Job %d ended after Studio had stopped, and stays recorded as "
                        "interrupted",
                        job_id,
                    )
                else:
                    with self._db() as db:
                        try:
                            ctx.checkpoint()
                        except CancelledError:
                            status, result, error = "cancelled", None, None
                        db.execute(
                            """UPDATE jobs SET status=?,result=?,error=?,
                            progress=CASE WHEN ?='succeeded' THEN 1 ELSE progress END
                            WHERE id=?""",
                            (status, result, error, status, job_id),
                        )
                self._contexts.pop(job_id, None)

    def cancel(self, job_id: int) -> dict[str, JsonValue]:
        with self._lock:
            record = self.get(job_id)
            if record["status"] in ("queued", "running"):
                ctx = self._contexts.get(job_id)
                if ctx is None:
                    raise RuntimeError(
                        "Cancel this job in the Studio runtime that submitted it"
                    )
                ctx.cancel()
                with self._db() as db:
                    db.execute(
                        """UPDATE jobs SET message='Cancellation requested',
                        status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END WHERE id=?""",
                        (job_id,),
                    )
        return self.get(job_id)

    def kill_processes(self) -> None:
        """Kill the programs that jobs are running, taking no lock and waiting for
        nothing: for an end that cannot wait."""
        for context in list(self._contexts.values()):
            if (process := context._process) is not None:
                process.kill()

    def close(self, within: float | None = None) -> None:
        """Cancel every job and wait for the one that is running, for ``within`` seconds
        where that is given. What has not ended by then is left for :meth:`abandon`."""
        with self._lock:
            self._closed = True
            for ctx in self._contexts.values():
                ctx.cancel()
        self._pool.shutdown(wait=within is None)
        if within is not None:
            wait(list(self._pending), timeout=within)

    def abandon(self) -> None:
        """Record every job that has not ended as interrupted, which is what the next
        start says of a job whose process is gone, and record nothing more of it: for a
        service that stops and cannot wait."""
        with self._lock:
            late = [(job_id,) for job_id in self._contexts]
            if not late:
                return
            for (job_id,) in late:
                self._abandoned.add(job_id)
                logging.getLogger(__name__).warning(
                    "Job %d had not ended when Studio stopped, and is recorded as "
                    "interrupted",
                    job_id,
                )
            with self._db() as db:
                db.executemany(
                    """UPDATE jobs SET status='failed',error=?
                    WHERE id=? AND status IN ('running','queued')""",
                    [(INTERRUPTED, job_id) for (job_id,) in late],
                )
