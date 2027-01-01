"""A project's jobs and runs, as a read answers them (ADR 0003, sections 1 and 6; ADR 0023).

Two places hold them: the queue, in the data folder, which knows how a job stands now, and
the run record, in the project folder, which keeps what was read and made and goes with a
copy of the project. ``job/<n>`` is the job of that number in the queue where it is this
project's, and otherwise the newest run that names it. Another computer numbers its jobs
too, so a run that came with a copy names its job only where ``job/<n>`` reads that run
back. A session's run is not read here: what it holds is the session's log.

No log is served, since no job writes one yet. Why a job failed is its error, which keeps
the end of a failed worker's output. Nothing in an answer names a place on a computer
beyond a file's name (Studio's own folder and the project's are marked instead), and what
is shaped like a secret is left out.
"""

import logging
import os
import re
import sqlite3
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any, Final, NamedTuple

from pydantic import ValidationError

from isd_agent_bridge.eventlog import LogScrubber
from isd_studio import safeguards
from isd_studio.jobs import Jobs
from isd_studio.paths import data_directory
from isd_studio.workspace.projects import Project
from isd_studio.workspace.runs import Pin, Run, RunError, Runs, UnknownRun
from isd_workspace_protocol import Actor
from isd_workspace_protocol.reads import JobInfo, ListedJob
from isd_workspace_protocol.refs import ResourceRef

__all__ = ["JobReads"]

log = logging.getLogger(__name__)

_ROOT: Final = r"(?:~?/|[A-Za-z]:[\\/]|\\\\)"
_PART: Final = r"""[^\s'"/\\:,;()\[\]{}<>|]"""
# a text that is a path and nothing else, which may have spaces in it
_WHOLE: Final = re.compile(rf"""{_ROOT}[^\n:'"]*""")
_QUOTED: Final = re.compile(rf"""(['"])({_ROOT}[^'"\n]*)\1""")
# a path in a sentence, of two parts or more; not what follows a mark such as <studio>,
# and not the part of a URL after its host
_WITHIN: Final = re.compile(rf"(?<![\w.~/\\:>-]){_ROOT}(?:{_PART}+[/\\])+{_PART}*")


class _Queued(NamedTuple):
    """A job of the project in the queue."""

    row: Mapping[str, Any]
    run: str | None  # the run of the command that asked for it


class _Hide:
    """Takes out of a value what an answer must not hold."""

    def __init__(self, project: Path) -> None:
        self._log = LogScrubber(project=project, home=Path.home())
        data = data_directory()
        spelled = {str(data), os.path.realpath(data)}
        self._data = sorted(spelled, key=len, reverse=True)

    def text(self, value: str) -> str:
        value = safeguards.SECRETS.text(value).replace("file://", "")
        for folder in self._data:
            value = value.replace(folder, "<studio>")
        value = self._log.text(value)  # the shapes of tokens, the project, the home
        if _WHOLE.fullmatch(value):
            return _name(value)
        value = _QUOTED.sub(lambda m: m[1] + _name(m[2]) + m[1], value)
        return _WITHIN.sub(lambda m: _name(m[0]), value)

    def __call__(self, value: Any) -> Any:
        if isinstance(value, str):
            return self.text(value)
        if isinstance(value, list):
            return [self(item) for item in value]
        if isinstance(value, dict):
            return {self.text(key): self(item) for key, item in value.items()}
        return value


def _name(path: str) -> str:
    return re.split(r"[/\\]+", path.rstrip("/\\"))[-1]


class JobReads:
    """The jobs and runs of one project (``isd_studio.workspace.reads.Computations``).

    A run record is a file in the project, which something else than Studio can write:
    what of it is not what Studio writes is left out, not trusted.
    """

    def __init__(self, queue: Jobs, project: Project) -> None:
        self.queue = queue
        self.project = project
        self.runs = Runs(project)

    def find(
        self, db: sqlite3.Connection, kind: str, name: str
    ) -> tuple[str, Callable[[], JobInfo]] | None:
        if kind == "run":
            record = self._run(name)
            if record is None:
                return None
            number, job = self._job_of(db, record, self._newest_id)
        else:
            number = int(name)
            job = self._queued(db, number)
            if job is not None and job.run is not None:
                record = self._run(job.run)
            else:
                record = self._newest(number, job)
            if job is None and record is None:
                return None
        label = name if number is None else f"Job-{number}"
        return label, lambda: self._info(kind, number, job, record)

    def listed(
        self, db: sqlite3.Connection, after: int, limit: int
    ) -> tuple[list[ListedJob], int]:
        records = [run for run in map(self._run, self._ids()) if run is not None]
        newest = {run.job: run.id for run in records if run.job is not None}
        page = records[after : after + limit]
        return [self._listed(db, run, newest.get) for run in page], len(records)

    # What the two places hold ----------------------------------------------------------

    def _queued(self, db: sqlite3.Connection, number: int) -> _Queued | None:
        try:
            row = self.queue.get(number)
        except KeyError:
            return None
        if row["project_id"] != self.project.project_id:
            return None
        kept = self.queue.commanded(number)
        if kept is None:
            return _Queued(row, None)
        if kept.project != self.project.uuid:
            return None  # another folder has had the integer since
        stored = db.execute(
            "SELECT status FROM commands WHERE id = ?", (kept.command,)
        ).fetchone()
        if stored is None or stored[0] != "applied":
            return None  # held, or never stored: the project does not have it
        return _Queued(row, Run.model_validate_json(kept.run).id)

    def _ids(self) -> list[str]:
        try:
            return self.runs.ids()
        except RunError:
            log.warning("The runs of a project could not be listed", exc_info=True)
            return []

    def _run(self, run_id: str) -> Run | None:
        """The run of a job, or None where the project has none that can be read."""
        try:
            record = self.runs.read(run_id)
        except UnknownRun:
            return None
        except RunError:
            log.warning("A run could not be read", exc_info=True)
            return None
        return record if record.kind == "job" else None

    def _newest(self, number: int, job: _Queued | None = None) -> Run | None:
        """The newest run that names a number; of ``job`` where the queue has one."""
        for run_id in reversed(self._ids()):
            record = self._run(run_id)
            if record is not None and record.job == number:
                if job is not None and not _is_of(job, record):
                    continue
                return record
        return None

    def _newest_id(self, number: int) -> str | None:
        record = self._newest(number)
        return None if record is None else record.id

    def _job_of(
        self,
        db: sqlite3.Connection,
        record: Run,
        newest: Callable[[int], str | None],
    ) -> tuple[int | None, _Queued | None]:
        """The number of a run's job, where ``job/<n>`` reads that run back, and the
        job in the queue where it is there."""
        number = record.job
        if number is None:
            return None, None
        job = self._queued(db, number)
        if job is not None:
            return (number, job) if _is_of(job, record) else (None, None)
        return (number, None) if newest(number) == record.id else (None, None)

    def _kept(self, record: Run) -> Any:
        """What the run kept beside its record, or None."""
        try:
            return self.runs.result(record.id)
        except RunError:
            log.warning("A run's result could not be read", exc_info=True)
            return None

    # The answers -----------------------------------------------------------------------

    def _info(
        self,
        kind: str,
        number: int | None,
        job: _Queued | None,
        record: Run | None,
    ) -> JobInfo:
        error = result = None
        if job is not None:  # the queue knows how it stands now
            row = job.row
            operation, status = row["operation"], row["status"]
            progress, message = row["progress"], row["message"]
            parameters, device = row["parameters"], row["device"]
            result = row["result"]
            if status == "failed":
                error = row["error"]
        else:
            assert record is not None
            operation, status = record.operation, record.status
            progress, message = record.progress, record.message
            parameters = record.config.get("parameters")
            device = record.config.get("device")
            kept = self._kept(record)
            if status == "succeeded":
                result = kept
            elif status == "failed":
                said = kept.get("error") if isinstance(kept, dict) else None
                error = said if isinstance(said, str) else message or None
        hide = _Hide(self.project.folder)
        uri = f"isd://{self.project.uuid}"
        return JobInfo(
            kind="run" if kind == "run" else "job",
            job=None if number is None else ResourceRef(uri=f"{uri}/job/{number}"),
            run=None if record is None else ResourceRef(uri=f"{uri}/run/{record.id}"),
            operation=hide.text(operation),
            status=hide.text(status),
            progress=progress,
            message=hide.text(message),
            error=None if error is None else hide.text(error),
            actor=self._actor(job, record),
            queued=None if record is None else record.queued,
            started=None if record is None else record.started,
            finished=None if record is None else record.finished,
            device=hide.text(device) if isinstance(device, str) else None,
            inputs=[] if record is None else _refs(record.inputs),
            models=[] if record is None else _refs(record.models),
            parameters=hide(parameters) if isinstance(parameters, dict) else {},
            outputs=[] if record is None else _refs(record.outputs),
            result=hide(result) if isinstance(result, dict) else None,
        )

    def _listed(
        self,
        db: sqlite3.Connection,
        record: Run,
        newest: Callable[[int], str | None],
    ) -> ListedJob:
        number, job = self._job_of(db, record, newest)
        uri = f"isd://{self.project.uuid}"
        run = ResourceRef(uri=f"{uri}/run/{record.id}")
        hide = _Hide(self.project.folder)
        return ListedJob(
            kind="job",
            ref=run
            if number is None
            else ResourceRef(uri=f"{uri}/job/{number}", label=f"Job-{number}"),
            run=run,
            operation=hide.text(record.operation),
            status=hide.text(record.status if job is None else job.row["status"]),
            actor=self._actor(job, record),
            queued=record.queued,
        )

    def _actor(self, job: _Queued | None, record: Run | None) -> Actor:
        """Who asked, as the queue recorded it, else as the run says."""
        if job is not None:
            who = self.queue.submitter(job.row["id"])
            if who is not None:
                return who
        if record is not None:
            try:
                return Actor.model_validate(record.actor)
            except ValidationError:
                pass
        return Actor(kind="unknown")


def _is_of(job: _Queued, record: Run) -> bool:
    """Whether a run is that of a job of the queue."""
    if job.run is not None:
        return job.run == record.id
    # no command asked for it, so it has a run only where migration made it one
    return (job.row["operation"], job.row["parameters"]) == (
        record.operation,
        record.config.get("parameters"),
    )


def _refs(pins: Sequence[Pin]) -> list[ResourceRef]:
    refs = []
    for pin in pins:
        try:
            refs.append(ResourceRef(uri=pin.uri))
        except ValidationError:
            log.warning("A run names what is no reference")
    return refs
