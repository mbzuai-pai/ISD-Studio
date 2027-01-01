"""A project's jobs and runs, as a read answers them (ADR 0003, sections 1 and 6; ADR 0023).

Two places hold them: the queue, in the data folder, which knows how a job stands now and
keeps what its command said it reads, and the run record, in the project folder, which keeps
what was read and made and goes with a copy of the project. ``job/<n>`` is the job of that
number in the queue where it is this project's, and otherwise the newest run that names it.
Another computer numbers its jobs too, so a run that came with a copy names its job only
where ``job/<n>`` reads that run back. A session's run is not read here: what it holds is the
session's log.

The queue is asked before a snapshot of the project is taken, and not for long: a busy queue
holds up nothing else. No log is served, since no job writes one yet. Why a job failed is its
error, which keeps the end of a failed worker's output.

An answer leaves out, as far as it can tell them, places on a computer and what is shaped
like a secret: Studio's own folder and the project's are marked, and any other path is cut
from where it begins to the end of its line or to its closing quote, and only its last name
is left. This is best effort. It does not find a path that does not begin as one (a relative
one, or one written in percent signs or another code), a host or a user's name outside a
path, or a key of a shape that ``isd_agent_bridge.redact`` does not know.
"""

import contextlib
import logging
import math
import os
import re
import sqlite3
from collections.abc import Callable, Iterator, Mapping, Sequence
from datetime import datetime
from functools import cached_property
from pathlib import Path
from typing import Any, Final, NamedTuple

from pydantic import ValidationError

from isd_agent_bridge.eventlog import LogScrubber
from isd_studio import safeguards
from isd_studio.jobs import WAIT, Jobs
from isd_studio.paths import data_directory
from isd_studio.workspace.answering import Unanswered, folder_of
from isd_studio.workspace.projects import Project
from isd_studio.workspace.runs import Pin, Run, RunError, Runs, UnknownRun
from isd_workspace_protocol import Actor
from isd_workspace_protocol.reads import JobInfo, ListedJob
from isd_workspace_protocol.refs import ParsedRef, ResourceRef

__all__ = ["JobReads"]

log = logging.getLogger(__name__)

_SOON: Final = 2.0  # how long a read waits for the queue's database
_OVER: Final = frozenset({"succeeded", "failed", "cancelled"})
_NUMBERS: Final = 10**15  # a job's number is below this, as a reference holds one
_DEEPEST: Final = 100  # the most levels of a result or of parameters that are read

# a URL, whose own slashes begin no path, and the name and password in one
_URL: Final = re.compile(r"""[A-Za-z][A-Za-z0-9+.\-]*://[^\s'"<>]*""")
_USER: Final = re.compile(r"(?<=://)[^\s/?#]*@")
# where a path begins; one from the root by a folder, so that "/help" is no path
_PATH: Final = re.compile(
    r"""(?<![\w./~<>+\\-])/(?=[^\s'"/\\:,;()\[\]{}<>|]+/)   # /a/
    | (?<=-[A-Za-z])/(?=[^\s/'"]+/)             # -L/a/
    | (?<![\w.])~[\w.\-]*/(?=[^\s/'"])          # ~/a, ~ada/a
    | \$\{?\w+\}?/(?=[^\s/'"])                  # $HOME/a
    | (?<![A-Za-z0-9])[A-Za-z]:[\\/]            # C:\a
    | \\\\(?=[^\s\\])                           # \\host\a
    """,
    re.VERBOSE,
)


class _Queued(NamedTuple):
    """A job of the project in the queue."""

    row: Mapping[str, Any]
    command: str | None  # the command that asked for it
    asked: Run | None  # its run as that command wrote it: what it reads, and when
    recorded: bool  # whether the project has its end
    actor: Actor | None


class _Seen(NamedTuple):
    """What was read of a run's record, while its file stays as it was."""

    stamp: tuple[int, ...]
    of_job: bool
    number: int | None


_SEEN: dict[str, dict[str, _Seen]] = {}  # by project folder, then by run


class _Hide:
    """Takes out of a value what an answer must not hold."""

    def __init__(self, project: Path) -> None:
        self._log = LogScrubber(project=project, home=Path.home())
        data = data_directory()
        spelled = {str(data), os.path.realpath(data)}
        self._data = sorted(spelled, key=len, reverse=True)

    def text(self, value: str) -> str:
        value = value.encode("utf-8", "replace").decode()  # half a character is none
        value = safeguards.SECRETS.text(value).replace("file://", "")
        for folder in self._data:
            value = value.replace(folder, "<studio>")
        value = self._log.text(value)  # the shapes of tokens, the project, the home
        return "\n".join(map(_cut, _USER.sub("", value).split("\n")))

    def __call__(self, value: Any) -> Any:
        if isinstance(value, str):
            return self.text(value)
        if isinstance(value, float) and not math.isfinite(value):
            return None  # JSON has no such number
        if isinstance(value, list):
            return [self(item) for item in value]
        if isinstance(value, dict):
            kept: dict[str, Any] = {}
            for key, item in value.items():
                name = self.text(key)
                while name in kept:  # two names that were cut to one: keep both
                    name = f"{name} (again)"
                kept[name] = self(item)
            return kept
        return value


def _cut(line: str) -> str:
    """``line`` with each path in it left as its last name. A folder's name may hold
    spaces, commas or brackets, so a path goes on to its closing quote or the line's end."""
    urls = [found.span() for found in _URL.finditer(line)]
    kept: list[str] = []
    done = 0
    for found in _PATH.finditer(line):
        start = found.start()
        if start < done or any(first <= start < end for first, end in urls):
            continue
        before = line[start - 1 : start]
        closing = None
        if before in ("'", '"'):  # a quote before a letter is an apostrophe
            closing = re.compile(rf"{before}(?!\w)").search(line, start)
        kept.append(line[done:start])
        done = len(line) if closing is None else closing.start()
        kept.append(re.split(r"[/\\]+", line[start:done].rstrip("/\\"))[-1])
    return "".join(kept) + line[done:]


def _time(value: str | None) -> str | None:
    """A time as it stands, or nothing: a record is a file that others can write."""
    if value is not None:
        with contextlib.suppress(ValueError):
            datetime.fromisoformat(value)
            return value
    return None


def _shallow(value: Any) -> bool:
    """Whether a value is nested no deeper than an answer can carry."""
    level = [value]
    for _ in range(_DEEPEST):
        level = [
            item
            for held in level
            if isinstance(held, (dict, list))
            for item in (held.values() if isinstance(held, dict) else held)
        ]
        if not level:
            return True
    return False


class JobReads:
    """The jobs and runs of one project (``isd_studio.workspace.reads.Computations``), for
    one request.

    A run record is a file in the project, which something else than Studio can write: a
    record that is not what Studio writes is left out, and only that one.
    """

    def __init__(self, queue: Jobs, project: Project) -> None:
        self.queue = queue
        self.project = project
        self.runs = Runs(project)
        self._asked: dict[int, _Queued | None] = {}  # what the queue said, by number

    def ready(self, ref: ParsedRef) -> None:
        if len(ref.path) != 1:
            return
        segment = ref.path[0]
        if segment.kind == "job" and segment.id.isdecimal():
            self._ask(int(segment.id))
        elif segment.kind == "run":
            record = self._run(segment.id)
            if record is not None and record.job is not None:
                self._ask(record.job)

    def ready_page(self, after: int, limit: int) -> None:
        for _, number in self._index[after : after + limit]:
            if number is not None:
                self._ask(number)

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
            if job is not None and job.asked is not None:
                record = self._run(job.asked.id)
            else:
                record = self._newest(number, job)
            if job is None and record is None:
                return None
        label = name if number is None else f"Job-{number}"
        return label, lambda: self._info(kind, number, job, record)

    def listed(
        self, db: sqlite3.Connection, after: int, limit: int
    ) -> tuple[list[ListedJob], int]:
        runs = self._index
        page = [self._run(run_id) for run_id, _ in runs[after : after + limit]]
        newest = {number: run_id for run_id, number in runs if number is not None}
        items = [self._listed(db, run, newest.get) for run in page if run is not None]
        return items, len(runs)

    # What the queue holds --------------------------------------------------------------

    def _ask(self, number: int) -> _Queued | None:
        """The queue's job of a number, where it is this project's."""
        if number not in self._asked:
            token = WAIT.set(_SOON)
            try:
                self._asked[number] = self._job(number)
            except (sqlite3.Error, OSError) as exc:
                log.warning("The list of jobs could not be had", exc_info=True)
                raise Unanswered("job_list_busy", self.project.folder, 5) from exc
            finally:
                WAIT.reset(token)
        return self._asked[number]

    def _job(self, number: int) -> _Queued | None:
        try:
            row = self.queue.get(number)
        except KeyError:
            return None
        if row["project_id"] != self.project.project_id:
            return None
        kept = self.queue.commanded(number)
        if kept is not None and kept.project != self.project.uuid:
            return None  # another folder has had the integer since
        actor = self.queue.submitter(number)
        if kept is None:
            return _Queued(row, None, None, True, actor)
        asked = Run.model_validate_json(kept.run)
        return _Queued(row, kept.command, asked, kept.recorded, actor)

    def _queued(self, db: sqlite3.Connection, number: int) -> _Queued | None:
        job = self._ask(number)
        if job is None or job.command is None:
            return job
        stored = db.execute(
            "SELECT status FROM commands WHERE id = ?", (job.command,)
        ).fetchone()
        if stored is None or stored[0] != "applied":
            return None  # held, or never stored: the project does not have it
        return job

    # What the project's folder holds ---------------------------------------------------

    @contextlib.contextmanager
    def _in_folder(self) -> Iterator[None]:
        calls = folder_of(self.project.folder)
        calls.refuse()
        with calls.call():
            yield

    @cached_property
    def _index(self) -> list[tuple[str, int | None]]:
        """The runs of the project's jobs, oldest first, each with the number it names. A
        record is read again only where its file has changed."""
        key = str(self.project.folder)
        before = _SEEN.get(key, {})
        seen: dict[str, _Seen] = {}
        try:
            with self._in_folder():
                for run_id, stamp in self.runs.stamped():
                    known = before.get(run_id)
                    if known is None or known.stamp != stamp:
                        record = self._load(run_id)
                        if record is None:
                            continue
                        known = _Seen(stamp, record.kind == "job", record.job)
                    seen[run_id] = known
        except (RunError, OSError):
            log.warning("The runs of a project could not be listed", exc_info=True)
        _SEEN[key] = seen
        return [(run_id, run.number) for run_id, run in seen.items() if run.of_job]

    def _load(self, run_id: str) -> Run | None:
        """A run as its record has it, or None where there is none that can be read."""
        try:
            with self._in_folder():
                record = self.runs.read(run_id)
        except UnknownRun:
            return None
        except (RunError, OSError, RecursionError):
            log.warning("A run could not be read", exc_info=True)
            return None
        number = record.job
        if number is not None and not 0 < number < _NUMBERS:
            log.warning("Run %s names what is no job's number", record.id)
            return None
        if not math.isfinite(record.progress):
            log.warning("Run %s has a progress that is no number", record.id)
            return None
        return record

    def _run(self, run_id: str) -> Run | None:
        """The run of a job, or None where the project has none that can be read."""
        record = self._load(run_id)
        return record if record is not None and record.kind == "job" else None

    def _newest(self, number: int, job: _Queued | None = None) -> Run | None:
        """The newest run that names a number; of ``job`` where the queue has one."""
        for run_id, named in reversed(self._index):
            if named == number:
                record = self._run(run_id)
                if record is not None and (job is None or _is_of(job, record)):
                    return record
        return None

    def _newest_id(self, number: int) -> str | None:
        runs = reversed(self._index)
        return next((run_id for run_id, named in runs if named == number), None)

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
            with self._in_folder():
                return self.runs.result(record.id)
        except (RunError, OSError, RecursionError):
            log.warning("A run's result could not be read", exc_info=True)
            return None

    # The answers -----------------------------------------------------------------------

    @cached_property
    def _hide(self) -> _Hide:
        return _Hide(self.project.folder)

    def _info(
        self,
        kind: str,
        number: int | None,
        job: _Queued | None,
        record: Run | None,
    ) -> JobInfo:
        if job is not None:  # the queue knows how it stands now
            row = job.row
            operation, status = row["operation"], row["status"]
            progress, message = row["progress"], row["message"]
            parameters, device = row["parameters"], row["device"]
            result, error = row["result"], row["error"]  # only a failed job has one
        else:
            assert record is not None
            error = result = None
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
        # what it reads, and when it was asked: as the queue kept it, where it has it
        asked = record if job is None or job.asked is None else job.asked
        unrecorded = (
            job is not None
            and not job.recorded
            and job.row["status"] in _OVER
            and (record is None or record.status in ("queued", "running"))
        )
        hide = self._hide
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
            queued=None if asked is None else _time(asked.queued),
            started=None if record is None else _time(record.started),
            finished=None if record is None else _time(record.finished),
            device=hide.text(device) if isinstance(device, str) else None,
            inputs=[] if asked is None else _refs(asked.inputs),
            models=[] if asked is None else _refs(asked.models),
            parameters=hide(parameters)
            if isinstance(parameters, dict) and _shallow(parameters)
            else {},
            outputs=[] if record is None else _refs(record.outputs),
            result=hide(result)
            if isinstance(result, dict) and _shallow(result)
            else None,
            unrecorded=unrecorded,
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
        asked = record if job is None or job.asked is None else job.asked
        return ListedJob(
            kind="job",
            ref=run
            if number is None
            else ResourceRef(uri=f"{uri}/job/{number}", label=f"Job-{number}"),
            run=run,
            operation=self._hide.text(record.operation),
            status=self._hide.text(record.status if job is None else job.row["status"]),
            actor=self._actor(job, record),
            queued=_time(asked.queued),
        )

    def _actor(self, job: _Queued | None, record: Run | None) -> Actor:
        """Who asked, as the queue recorded it, else as the run says."""
        if job is not None and job.actor is not None:
            return job.actor
        if record is not None:
            try:
                return Actor.model_validate(record.actor)
            except ValidationError:
                pass
        return Actor(kind="unknown")


def _is_of(job: _Queued, record: Run) -> bool:
    """Whether a run is that of a job of the queue."""
    if job.asked is not None:
        return job.asked.id == record.id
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
