"""``jobs.submit`` and ``jobs.cancel``, and what a job of a project leaves in it
(ADR 0003, sections 3 and 6; ADR 0023).

A job is asked for as an operation and its ``parameters``. What it reads of the project is
named in the command's ``targets`` and pinned: a dataset by its fingerprint, a probe by the
hash of its file, and the jobs that a comparison reads by their references. The queue holds
the job until the command is stored, so that a command that was not stored starts nothing;
the run record is then written from what the queue kept with it. The job's end is recorded
in the run, and makes one revision, ``jobs.finish``.

Nothing of a file that the project names is opened before the gate has decided. A cancel is
carried out by the queue, and does not wait for the project's writes to be told of it.

Version 1.0's ``POST /jobs`` and cancel, for a project in a folder, are sent the same way.
"""

import hashlib
import json
import logging
import sqlite3
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager, suppress
from contextvars import ContextVar
from dataclasses import asdict, dataclass, replace
from functools import partial
from pathlib import Path
from typing import Any, Final, Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field, JsonValue, PrivateAttr, ValidationError

from isd_studio.atlas import library
from isd_studio.job_inputs import parsed
from isd_studio.job_reads import read_time
from isd_studio.jobs import (
    WAIT,
    Commanded,
    CommandedJob,
    CommandReused,
    Jobs,
    Note,
)
from isd_studio.jobs_api import select_device
from isd_studio.probe_files import Unread, probe_bytes
from isd_studio.providers import resources, riboloop
from isd_studio.workspace.answering import Unanswered
from isd_studio.workspace.commands import (
    Affected,
    Commands,
    Done,
    Found,
    Operation,
    Plan,
    Refused,
    Reused,
    Sent,
    carried_out,
)
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.jobscope import CURRENT, JobScope
from isd_studio.workspace.projects import Project, ProjectMissing, Projects
from isd_studio.workspace.registry import UnknownProject
from isd_studio.workspace.runs import ModelPin, Pin, Run, RunError, RunOver, Runs
from isd_studio.workspace.store import (
    JOBS_FINISH,
    Maker,
    StoreError,
    Transaction,
    timestamp,
)
from isd_studio.workspace.versions import details_revision, resource_version
from isd_studio.workspace.words import SENTENCES, counted, place, say
from isd_workspace_protocol import Actor
from isd_workspace_protocol.base import RequestModel
from isd_workspace_protocol.commands import Command, Target
from isd_workspace_protocol.jobs import (
    JOB_PARAMETERS,
    ApplyRequest,
    CompareRequest,
    EmbeddingRequest,
    InspectInput,
    PredictionRequest,
    TrainRequest,
)
from isd_workspace_protocol.refs import (
    ParsedRef,
    ResourceRef,
    format_revision,
    parse_ref,
    parse_revision,
)

__all__ = ["ProjectJobs"]

log = logging.getLogger(__name__)

_STUDIO: Final = {"kind": "studio"}
# set while a request of version 1.0's is sent, which carries no pins of its own
_PINNED_BY_STUDIO: Final[ContextVar[bool]] = ContextVar("isd_v1_job", default=False)
_SOON: Final = 2.0  # how long a command waits for the queue's database
MOST: Final = 1000
"""The most jobs that one command names."""
_NAMED_JOBS: Final = 12  # a comparison of more says how many it compares
# between tries to record an end that cannot be recorded: the first pause, and the longest
_PAUSE: Final = 2.0
_LONGEST_PAUSE: Final = 600.0
_NOT_CANCELLED: Final = "job_cancel_busy"  # what a cancel says of a busy queue
# a look that only spares work: what it misses is found under the queue's lock
_GLANCE: Final = 0.5


@dataclass(frozen=True)
class _Ready:
    """What a submission takes that was worked out before the transaction."""

    project: Project
    sent: Sent
    device: str
    request: BaseModel | None  # the parameters, as the operation takes them
    models: list[ModelPin]  # a probe's are added once its file is read


class _Submit(RequestModel):
    operation: str
    parameters: dict[str, JsonValue] = Field(default_factory=dict)
    device: Literal["auto", "cpu", "cuda", "mps"] = "auto"
    _ready: _Ready | None = PrivateAttr(default=None)


class _Cancel(RequestModel):
    _sender: Actor | None = PrivateAttr(default=None)
    _project: Project | None = PrivateAttr(default=None)


class _Recorded(Exception):
    """The job's revision is there already; none is made."""


class _Gone(RuntimeError):
    """The project that a job was submitted in is forgotten, or its folder has another in
    its place."""


@contextmanager
def _queue_at_hand(sentence: str = "job_queue_busy") -> Iterator[None]:
    """Round what a command asks of the queue: a short wait for its database, and one that
    cannot be had is said so, and is no fault of the project's."""
    token = WAIT.set(_SOON)
    try:
        yield
    except (sqlite3.Error, OSError) as exc:
        log.warning("The list of jobs could not be had", exc_info=True)
        raise Refused("unavailable", say(sentence)) from exc
    finally:
        WAIT.reset(token)


class ProjectJobs:
    """The jobs of the projects of one service, over its one queue."""

    def __init__(self, queue: Jobs, projects: Projects) -> None:
        self.queue = queue
        self.projects = projects
        self.commands: Commands  # set by whoever makes them, with these operations
        self.clock = time.monotonic
        # by job whose end could not be recorded: when to try again, the pause and why
        self._late: dict[int, tuple[float, float, str]] = {}
        self._unread: set[tuple[str, str]] = set()  # notes that are said to be unread
        queue.running = self.running
        queue.ended = self.ended
        self.operations: Mapping[str, Operation] = {
            "jobs.submit": Operation(
                _Submit,
                self._find_input,
                self._check_submit,
                self._submit,
                creates=True,
                prepare=self._prepare,
                ask_first=lambda args: args.operation,
                look=self._look,
            ),
            "jobs.cancel": Operation(
                _Cancel,
                self._find_cancelled,
                self._check_cancel,
                self._cancel,
                prepare=self._prepare_cancel,
                at_once=self._cancel_at_once,
            ),
        }

    # jobs.submit -----------------------------------------------------------------------

    def _prepare(
        self,
        project: Project,
        sent: Sent,
        args: _Submit,
        targets: tuple[ParsedRef, ...],
    ) -> None:
        operation, parameters = args.operation, args.parameters
        try:
            if sent.actor.kind == "agent" and operation in self.queue.handlers:
                if operation not in JOB_PARAMETERS:
                    message = say("job_not_for_agents", operation=operation)
                    raise Refused("invalid", message)
                parsed(JOB_PARAMETERS[operation], operation, parameters)
            request = _request(operation, parameters)
            compared = request.job_ids if isinstance(request, CompareRequest) else []
            if max(len(compared), len(targets)) > MOST:
                raise Refused("invalid", say("job_too_many", limit=MOST))
            self.queue.check(operation, parameters, project.project_id)
            json.dumps(parameters, allow_nan=False)
            device = select_device(args.device)
            if sent.actor.kind == "agent" and isinstance(request, ApplyRequest):
                self._refuse_outside(project, request.artifact_id)
            models = _models(request)
        except ValueError as exc:
            raise Refused("invalid", str(exc)) from exc
        except (OSError, RuntimeError) as exc:
            raise Refused("unavailable", str(exc)) from exc
        args._ready = _Ready(project, sent, device, request, models)

    def _refuse_outside(self, project: Project, artifact_id: int) -> None:
        """An agent applies a probe that lies outside the project folder only where it is
        Studio's own: in the folder of the project's probes, and made by a run of this
        project. Nothing of the file is opened."""
        with project.store.read() as db:
            row = db.execute(
                "SELECT path, storage FROM artifacts WHERE id = ?", (artifact_id,)
            ).fetchone()
            if row is None or row["storage"] != "external":
                return
            made = db.execute(
                "SELECT 1 FROM revisions "
                "WHERE op = ? AND instr(refs, ?) > 0 AND instr(refs, ?) > 0",
                (
                    JOBS_FINISH,
                    f'"isd://{project.uuid}/artifact/{artifact_id}?v=',
                    f'"isd://{project.uuid}/run/',
                ),
            ).fetchone()
        probes = self.projects.data_dir / "artifacts" / str(project.project_id)
        if made is None or not Path(row["path"]).resolve().is_relative_to(
            probes.resolve()
        ):
            raise Refused("invalid", say("probe_outside", artifact=artifact_id))

    def _look(self, args: _Submit) -> Callable[[], None] | None:
        """Where the command applies a probe, how its file is read, once the command is
        allowed."""
        ready = args._ready
        assert ready is not None
        request = ready.request
        if not isinstance(request, ApplyRequest) or not _named(request):
            return None

        def read() -> None:
            head = self._probe_head(ready.project, request.artifact_id)
            if head is not None:
                ready.models.append(
                    _model(
                        head["model"], head["model_revision"], head["runtime_revision"]
                    )
                )

        return read

    def _probe_head(self, project: Project, artifact_id: int) -> dict[str, Any] | None:
        """The probe of an artifact, from the bytes that its hash names; None where the
        project has no such artifact, or none with a hash."""
        with project.store.read() as db:
            row = db.execute(
                "SELECT path, storage, hash FROM artifacts WHERE id = ?", (artifact_id,)
            ).fetchone()
        if row is None or row["hash"] is None:
            return None
        try:
            data = probe_bytes(
                project.folder,
                self.projects.data_dir,
                artifact_id,
                row["storage"],
                row["path"],
            )
        except Unread as exc:
            raise Refused(exc.code, str(exc)) from exc
        if "sha256:" + hashlib.sha256(data).hexdigest() != row["hash"]:
            raise Refused("stale", say("probe_changed", artifact=artifact_id))
        try:
            head: dict[str, Any] = json.loads(data)
            head["model"], head["model_revision"], head["runtime_revision"]
        except (ValueError, TypeError, KeyError) as exc:
            refusal = say("probe_not_one", artifact=artifact_id)
            raise Refused("invalid", refusal) from exc
        return head

    def _find_input(self, tx: Transaction, ref: ParsedRef) -> Found | None:
        if len(ref.path) != 1:
            raise Refused("invalid", say("job_inputs"))
        if ref.kind == "job":
            with _queue_at_hand():
                return self._find_job(tx, ref)
        if ref.kind not in ("dataset", "artifact"):
            raise Refused("invalid", say("job_inputs"))
        number = ref.path[0].id
        pin = _pin(tx.db, ref.kind, number)
        if pin is None:
            return None
        resource = f"{ref.kind}/{number}"
        version = None if pin[0] is None else str(pin[0])
        if ref.kind == "artifact" and (ref.version or "").startswith("r"):
            # as a list or a read pins it: the revision, whose file the row's hash names
            lineage = parse_revision(tx.pending_version())[1]
            version = resource_version(tx.db, lineage, "artifact", number)
        if ref.kind == "dataset":
            (maker,) = tx.makers([(resource, "content", version)])
        else:
            lineage = parse_revision(tx.pending_version())[1]
            details = format_revision(details_revision(tx.db, resource), lineage)
            (maker,) = tx.makers([(resource, "details", details)])
        return Found(version, maker)

    @_queue_at_hand()
    def _check_submit(
        self,
        tx: Transaction,
        args: _Submit,
        targets: tuple[ParsedRef, ...],
        affected: tuple[Affected, ...],
    ) -> Plan:
        ready = args._ready
        assert ready is not None
        uuid = ready.project.uuid
        needed = []
        for kind, number in _named(ready.request):
            if kind == "job":
                if self._job_here(uuid, number) is not None:
                    needed.append((kind, str(number)))
                continue
            pin = _pin(tx.db, kind, number)
            if pin is None:
                continue  # the job says so, as in version 1.0
            if pin[0] is None:
                raise Refused("invalid", say("probe_unhashed"))
            needed.append((kind, str(number)))
        pinned = [(ref.kind, ref.path[0].id) for ref in targets]
        if sorted(pinned) != sorted(needed):
            raise Refused("invalid", say("job_inputs"))
        words = _words(args, ready, _held(tx.db, ready.request))
        parsed_one = ready.request
        as_run = {
            "operation": args.operation,
            # what the job will read of what was sent, with what is left to it filled in
            "parameters": {}
            if parsed_one is None
            else _as_read(parsed_one.model_dump(mode="json", exclude_none=True)),
            "device": ready.device,
        }
        return Plan(words, {}, scope=args.operation, as_run=as_run)

    @_queue_at_hand()
    def _submit(
        self,
        tx: Transaction,
        project: Project,
        args: _Submit,
        targets: tuple[ParsedRef, ...],
    ) -> list[ResourceRef]:
        ready = args._ready
        assert ready is not None
        sent = ready.sent
        config: dict[str, Any] = {
            "parameters": args.parameters,
            "device": ready.device,
        }
        if _PINNED_BY_STUDIO.get():
            config["pinned_by"] = "studio"
        record = Run(
            id=new_ulid(),
            actor=sent.actor.model_dump(exclude_none=True),
            operation=args.operation,
            status="queued",
            queued=timestamp(),
            inputs=[Pin(uri=self._read_by(tx, ref)) for ref in targets],
            models=ready.models,
            config=config,
        )
        commanded = Commanded(
            project.uuid, sent.command, sent.digest, record.model_dump_json()
        )
        try:
            job_id = self.queue.hold(
                args.operation,
                args.parameters,
                ready.device,
                project.project_id,
                submitter=sent.actor,
                commanded=commanded,
            )
        except CommandReused as exc:
            raise Reused() from exc
        except RuntimeError as exc:
            raise Refused("unavailable", str(exc)) from exc
        tx.undo(lambda: self.queue.drop(job_id))
        kept = self.queue.commanded(job_id)
        assert kept is not None
        tx.after(lambda: self._start(project, kept))
        uris = _refs_of(kept)
        for uri in uris:
            tx.changed(uri)
        return [ResourceRef(uri=uri) for uri in uris]

    def _read_by(self, tx: Transaction, ref: ParsedRef) -> str:
        """How the run names what a target names: a probe by the hash that the job checks,
        and a job by its run, which stays the same run on another computer."""
        if ref.kind == "artifact":
            pin = _pin(tx.db, "artifact", ref.path[0].id)
            assert pin is not None
            return str(ref.pinned(str(pin[0])))
        if ref.kind == "job":
            kept = self.queue.commanded(int(ref.path[0].id))
            if kept is not None:
                return _refs_of(kept)[1]
        return str(ref)

    def _start(self, project: Project, kept: CommandedJob) -> None:
        """Once the command is stored: write the run, and let the worker have the job."""
        try:
            Runs(project).put(_run_of(kept))
        except Exception as exc:
            log.warning("Job %d was not started", kept.job, exc_info=True)
            self.queue.abandon(kept.job, say("job_not_started", why=str(exc)))
        else:
            self.queue.release(kept.job)

    # jobs.cancel -----------------------------------------------------------------------

    def _find_job(self, tx: Transaction, ref: ParsedRef) -> Found | None:
        """A job that a command names, looked up within :func:`_queue_at_hand`."""
        if len(ref.path) != 1 or ref.kind != "job":
            raise Refused("invalid", say("job_inputs"))
        assert ref.project is not None
        number = ref.path[0].id
        if not number.isdecimal() or self._job_here(ref.project, int(number)) is None:
            return None
        who = self.queue.submitter(int(number))
        if who is None:
            return Found(None, None)  # nobody's own
        actor = who.model_dump(exclude_none=True)
        return Found(None, Maker(actor, 0, "jobs.submit", None))

    def _prepare_cancel(
        self,
        project: Project,
        sent: Sent,
        args: _Cancel,
        targets: tuple[ParsedRef, ...],
    ) -> None:
        if len(targets) != 1:  # refused before any of them is looked up
            raise Refused("invalid", say("job_cancel_one"))
        args._sender, args._project = sent.actor, project

    @_queue_at_hand(_NOT_CANCELLED)
    def _find_cancelled(self, tx: Transaction, ref: ParsedRef) -> Found | None:
        return self._find_job(tx, ref)

    @_queue_at_hand(_NOT_CANCELLED)
    def _check_cancel(
        self,
        tx: Transaction,
        args: _Cancel,
        targets: tuple[ParsedRef, ...],
        affected: tuple[Affected, ...],
    ) -> Plan | None:
        job_id = int(targets[0].path[0].id)
        job = self.queue.get(job_id)
        if job["status"] not in ("queued", "running"):
            return None
        asker = args._sender
        assert asker is not None
        by = affected[0].made_by
        if by is None:
            code = "job_cancel_unknown"
        elif by.actor == asker.model_dump(exclude_none=True):
            code = "job_cancel"
        else:
            code = f"job_cancel_{by.actor['kind']}"
            code = code if code in SENTENCES else "job_cancel_unknown"
        operation, parameters = str(job["operation"]), job["parameters"]
        assert isinstance(parameters, dict)  # as the queue keeps them
        request = _request(operation, parameters)
        model = str(getattr(request, "model", ""))
        does = _does(operation, request, model, _held(tx.db, request))
        words = say(code, job=job_id, does=does[:1].lower() + does[1:])
        shown = {"state": job["status"]}
        if job["status"] == "running" and (started := self._started(args, job_id)):
            shown["started_at"] = started
        return Plan(words, {}, shown=shown)

    def _started(self, args: _Cancel, job_id: int) -> str | None:
        """When a job of a command began to run, as its run has it."""
        kept = self.queue.commanded(job_id)
        if kept is None:
            return None
        assert args._project is not None
        with suppress(RunError, OSError):
            return read_time(Runs(args._project).read(_run_of(kept).id).started)
        return None

    @_queue_at_hand(_NOT_CANCELLED)
    def _cancel(
        self,
        tx: Transaction,
        project: Project,
        args: _Cancel,
        targets: tuple[ParsedRef, ...],
    ) -> list[ResourceRef]:
        job_id = int(targets[0].path[0].id)
        try:
            self.queue.check_cancel(job_id)
        except RuntimeError as exc:
            raise Refused("conflict", str(exc)) from exc

        tx.after(lambda: self.queue.cancel(job_id))
        uri = f"isd://{project.uuid}/job/{job_id}"
        tx.changed(uri)
        return [ResourceRef(uri=uri)]

    @_queue_at_hand(_NOT_CANCELLED)
    def _cancel_at_once(
        self, project: Project, done: Done, targets: tuple[ParsedRef, ...]
    ) -> tuple[Done, Callable[[], None]] | None:
        """Cancel in the queue, which keeps what the project is to store until it is."""

        def stored() -> str | None:
            found = project.store.command(done.command)
            return None if found is None else found.digest

        def text(live: bool) -> str:
            # a job that had ended is not changed, and makes no revision
            return json.dumps(asdict(done if live else replace(done, changed=[])))

        note = Note(project.uuid, done.command, done.digest, stored, text)
        try:
            kept = self.queue.cancel_noted(int(targets[0].path[0].id), note)
        except CommandReused as exc:
            raise Reused() from exc
        except (StoreError, Unanswered):
            raise  # of the project, which the engine answers for
        except RuntimeError as exc:
            raise Refused("conflict", str(exc)) from exc
        if kept is None:
            return None
        before = self._read_note(project.uuid, done.command, kept)
        if before is None:
            raise Refused("unavailable", say(_NOT_CANCELLED))
        return before, partial(self._forget_note, project.uuid, done.command)

    def carried(self, project: Project, command_id: str) -> Done | None:
        """What was carried out under a command's ID and its project has yet to store.
        A queue that cannot be read says nothing here: a command that needs the queue is
        told by what it does with it."""
        token = WAIT.set(_GLANCE)
        try:
            note = self.queue.note(project.uuid, command_id)
        except (sqlite3.Error, OSError):
            return None
        finally:
            WAIT.reset(token)
        return None if note is None else self._read_note(project.uuid, command_id, note)

    def _read_note(self, uuid: str, command: str, note: str) -> Done | None:
        """A note of the queue's, or None for one that this Studio cannot read, as a newer
        one may leave: it is said once and left as it is."""
        try:
            return Done(**json.loads(note))
        except (ValueError, TypeError):
            if (uuid, command) not in self._unread:
                self._unread.add((uuid, command))
                log.warning("What was kept of command %s cannot be read", command)
            return None

    def _forget_note(self, uuid: str, command: str) -> None:
        try:
            self.queue.forget_note(uuid, command)
        except (
            sqlite3.Error,
            OSError,
        ):  # found stored at the next look, then forgotten
            log.warning("A command that is stored was not forgotten", exc_info=True)

    def _store_done(self, project: Project) -> None:
        """Store in a project what was carried out for it and is not stored there yet."""
        for command, note in self.queue.notes(project.uuid):
            done = self._read_note(project.uuid, command, note)
            if done is not None:
                self.commands.store_done(project, done)
                self.queue.forget_note(project.uuid, command)

    def _job_here(self, uuid: str, job_id: int) -> dict[str, Any] | None:
        """A job of the project of ``uuid``, or None."""
        try:
            job = self.queue.get(job_id)
        except KeyError:
            return None
        entry = self.projects.registry.by_uuid(uuid)
        if entry is None or job["project_id"] != entry.project_id:
            return None
        kept = self.queue.commanded(job_id)
        if kept is not None and kept.project != uuid:
            return None  # another folder has had the integer since
        return dict(job)

    # While a job runs, and when it has ended -------------------------------------------

    def _submitted_in(self, uuid: str) -> Project:
        """The project of ``uuid``, where Studio still lists it. Writing it is refused
        where it is done, if this service may no longer."""
        entry = self.projects.registry.by_uuid(uuid)
        if entry is not None and not entry.forgotten:
            project = self.projects.get(entry.project_id)
            if project.uuid == uuid:
                return project
        raise _Gone(say("job_project_gone"))

    @contextmanager
    def running(self, job_id: int) -> Iterator[None]:
        """Held round the handler of a job of a project."""
        kept = self.queue.commanded(job_id)
        if kept is None:
            yield
            return
        record = _run_of(kept)
        runs = Runs(self._submitted_in(kept.project))
        runs.put(record)
        runs.start(record.id)
        pins = {}
        for pin in record.inputs:
            ref = parse_ref(pin.uri)
            if ref.version is not None:
                pins[f"{ref.kind}/{ref.path[0].id}"] = ref.version
        token = CURRENT.set(JobScope(kept.project, _refs_of(kept), pins))
        try:
            yield
        finally:
            CURRENT.reset(token)

    def ended(self, job_id: int) -> str | None:
        """Record a job that is over in its run and in the history, once. Where that
        cannot be had now, it is tried again later, with a longer pause each time. The
        sentence to keep with the job is returned only where its project is gone for good.
        """
        kept = self.queue.commanded(job_id)
        if kept is None or kept.recorded:
            return None
        late = self._late.get(job_id)
        if late is not None and self.clock() < late[0]:
            return None
        try:
            project = self._submitted_in(kept.project)
            self._store_done(project)  # a cancel comes before the end that it made
            stored = project.store.command(kept.command)
            if stored is None or stored.status != "applied":
                return None  # a job whose command was never stored: nothing to record
            self._record_end(project, kept, self.queue.get(job_id))
        except RunOver:  # another thread is recording it
            return None
        except _Gone as exc:
            log.warning("Job %d was not recorded in its project", job_id, exc_info=True)
            return say("job_not_recorded", why=str(exc))
        except Exception as exc:
            why = str(exc) or type(exc).__name__
            pause = _PAUSE if late is None else min(2 * late[1], _LONGEST_PAUSE)
            if late is None or late[2] != why:
                log.warning(
                    "Job %d was not recorded in its project", job_id, exc_info=True
                )
            self._late[job_id] = (self.clock() + pause, pause, why)
            return None
        self._late.pop(job_id, None)
        self.queue.set_recorded(job_id)
        return None

    def _record_end(
        self, project: Project, kept: CommandedJob, job: Mapping[str, Any]
    ) -> None:
        runs = Runs(project)
        record = _run_of(kept)
        runs.put(record)  # where the service stopped before it was written
        job_ref, run_ref = _refs_of(kept)
        status = runs.read(record.id).status
        if status in ("queued", "running"):
            made = _registered(project, run_ref)  # whatever became of the job since
            if job["status"] == "succeeded":
                if status == "queued":
                    runs.start(record.id)
                runs.finish(
                    record.id,
                    "succeeded",
                    result=job["result"],
                    outputs=made,
                    message=job["message"],
                )
            else:
                runs.finish(
                    record.id,
                    job["status"],
                    outputs=made,
                    message=job["error"] or job["message"],
                )
        try:
            with project.store.transaction(_STUDIO, JOBS_FINISH) as tx:
                if _finish_revision(tx.db, run_ref) is not None:
                    raise _Recorded()  # the job saved an experiment, in that revision
                tx.changed(job_ref)
                tx.changed(run_ref)
        except _Recorded:
            pass

    def keep(self, project: Project) -> None:
        """Record what the ended jobs of a project that this service owns still lack."""
        if not project.owner:
            return
        self.queue.sweep()
        self._store_done(project)
        for job_id in self.queue.unrecorded(project.uuid):
            self.queue.tell_end(job_id)

    # Version 1.0's two routes ----------------------------------------------------------

    def _project(self, project_id: int) -> Project | None:
        """The project in a folder that version 1.0 calls ``project_id``, copied there if
        that is yet to be done; None where Studio has no such project."""
        try:
            return self.projects.use(project_id)
        except UnknownProject:
            return None

    def submit_v1(
        self,
        actor: Actor,
        project_id: int,
        operation: str,
        parameters: dict[str, Any],
        device: str,
    ) -> dict[str, Any] | None:
        """``POST /jobs`` with a project: refused in version 1.0's words, then sent as a
        command with the pins taken now. None where there is no project to record it in."""
        try:
            project = self._project(project_id)
        except ProjectMissing as exc:
            raise HTTPException(404, detail=str(exc)) from exc
        if project is None:
            return None
        try:
            device = select_device(device)
            self.queue.check(operation, parameters, project_id)
            json.dumps(parameters, allow_nan=False)
        except ValueError as exc:
            raise HTTPException(422, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(503, detail=str(exc)) from exc
        args = {"operation": operation, "parameters": parameters, "device": device}
        token = _PINNED_BY_STUDIO.set(True)
        try:
            refs = self._send(
                project,
                actor,
                "jobs.submit",
                self._pin_now(project, operation, parameters),
                args,
            )
        finally:
            _PINNED_BY_STUDIO.reset(token)
        return self.queue.get(int(parse_ref(refs[0].uri).path[0].id))

    def cancel_v1(self, actor: Actor, job_id: int) -> dict[str, Any] | None:
        """Version 1.0's cancel of a job that a command asked for. The queue cancels it,
        whatever has become of its project, which is told later. None for any other job.
        """
        try:
            with _queue_at_hand(_NOT_CANCELLED):
                kept = self.queue.commanded(job_id)
                if kept is None:
                    return None
                if self.queue.get(job_id)["status"] in ("queued", "running"):
                    uri = f"isd://{kept.project}/job/{job_id}"
                    command = Command(
                        protocol=1,
                        id=new_ulid(),
                        op="jobs.cancel",
                        targets=[Target(uri=uri)],
                    )
                    done = carried_out(command, actor, changed=True)

                    def text(live: bool) -> str:
                        kept_as = done if live else replace(done, changed=[])
                        return json.dumps(asdict(kept_as))

                    # a new ID, which no project has anything under
                    note = Note(
                        kept.project, command.id, done.digest, lambda: None, text
                    )
                    self.queue.cancel_noted(job_id, note)
                return self.queue.get(job_id)
        except Refused as exc:
            raise HTTPException(503, detail=exc.message) from exc

    def _send(
        self,
        project: Project,
        actor: Actor,
        op: str,
        targets: list[str],
        args: dict[str, Any],
    ) -> list[ResourceRef]:
        command = Command(
            protocol=1,
            id=new_ulid(),
            op=op,
            targets=[Target(uri=uri) for uri in targets],
            args=args,
        )
        reply = self.commands.execute(project, command, actor, can_wait=False)
        if reply.result.error is not None:
            raise HTTPException(reply.status, detail=reply.result.error.message)
        return list(reply.result.refs)

    def _pin_now(
        self, project: Project, operation: str, parameters: dict[str, Any]
    ) -> list[str]:
        uris = []
        for kind, number in _named(_request(operation, parameters))[: MOST + 1]:
            uri = f"isd://{project.uuid}/{kind}/{number}"
            if kind == "job":
                if self._job_here(project.uuid, number) is not None:
                    uris.append(uri)
                continue
            with project.store.read() as db:
                pin = _pin(db, kind, number)
            if pin is not None and pin[0] is not None:
                uris.append(f"{uri}?v={pin[0]}")
        return uris


def _request(operation: str, parameters: dict[str, Any]) -> BaseModel | None:
    """The parameters as the operation takes them; None where the job is to say what is
    wrong with them, as in version 1.0."""
    model = JOB_PARAMETERS.get(operation)
    if model is None:
        return None
    try:
        return model.model_validate(parameters)
    except ValidationError:
        return None


def _named(request: BaseModel | None) -> list[tuple[str, int]]:
    """What of the project the parameters name, each as its kind and number."""
    named: list[tuple[str, int]] = []
    if isinstance(request, TrainRequest):
        named = [("dataset", request.dataset_id)]
    elif isinstance(request, ApplyRequest):
        named = [("artifact", request.artifact_id)]
    elif isinstance(request, CompareRequest):
        named = [("job", number) for number in dict.fromkeys(request.job_ids)]
    # only what a reference can name: the job says what is wrong with another number
    return [(kind, number) for kind, number in named if 0 < number < 10**15]


def _pin(db: Any, kind: str, number: object) -> tuple[Any] | None:
    """What a command pins a dataset or an artifact by, which can be None; None where
    there is no such row."""
    column = "version" if kind == "dataset" else "hash"
    row = db.execute(f"SELECT {column} FROM {kind}s WHERE id = ?", (number,)).fetchone()
    return None if row is None else (row[0],)


def _model(name: str, revision: str, runtime: str | None = None) -> ModelPin:
    return ModelPin(uri=f"isd:model/{name}?v={revision}", runtime_revision=runtime)


def _models(request: BaseModel | None) -> list[ModelPin]:
    """The models and the dictionary that the job would run, as they are now. A probe's
    are read from its file, once the command is allowed (:meth:`ProjectJobs._look`)."""
    if request is None or isinstance(request, ApplyRequest):
        return []
    if isinstance(request, InspectInput):
        spec = library.dictionary(request.sae)
        dictionary = ModelPin(uri=f"isd:sae/{request.sae}?v={spec.revision}")
        return [_model(spec.model, spec.backbone_revision), dictionary]
    name = getattr(request, "model", None)
    if name is None:
        return []
    revision = resources.active_revision(riboloop.data_root(), name)
    return [_model(name, revision, riboloop.RUNTIME_REVISION)]


def _held(db: sqlite3.Connection, request: BaseModel | None) -> int:
    """How many records of its dataset a training reads."""
    if not isinstance(request, TrainRequest):
        return 0
    (held,) = db.execute(
        "SELECT COUNT(*) FROM records WHERE dataset_id = ?", (request.dataset_id,)
    ).fetchone()
    return int(held)


def _does(operation: str, request: BaseModel | None, model: str, held: int) -> str:
    """What a job does, as a sentence without its full stop. ``request`` is None where
    the parameters are not as the operation takes them, and ``held`` is the number of
    records of the dataset that a training reads."""
    fields: dict[str, Any] = {"operation": operation, "model": model}
    code = "job_other"
    if isinstance(request, TrainRequest):
        code = "job_train"
        fields["dataset"], fields["records"] = (
            request.dataset_id,
            counted(held, "record"),
        )
    elif isinstance(request, ApplyRequest):
        code = "job_apply"
        fields["artifact"] = request.artifact_id
        fields["sequences"] = counted(len(request.records), "sequence")
    elif isinstance(request, CompareRequest):
        # a long row of numbers would be cut through one of them; they all stand in
        # the card's details
        if len(request.job_ids) > _NAMED_JOBS:
            code = "job_compare_many"
            fields["jobs"] = counted(len(set(request.job_ids)), "job")
        else:
            code = "job_compare"
            fields["jobs"] = ", ".join(str(number) for number in request.job_ids)
    elif isinstance(request, InspectInput):
        code = "job_inspect"
        fields["sae"], fields["feature"] = request.sae, request.feature
    elif isinstance(request, PredictionRequest | EmbeddingRequest):
        code = "job_predict" if isinstance(request, PredictionRequest) else "job_embed"
        fields["sequences"] = counted(len(request.records), "sequence")
    return say(code, **fields).removesuffix(".")


def _words(args: _Submit, ready: _Ready, held: int) -> str:
    """What the person is asked, which names what would run, what it would read and where
    it would compute."""
    model = ""
    if ready.models:  # the first is the model that computes
        name, _, revision = (
            ready.models[0].uri.removeprefix("isd:model/").partition("?v=")
        )
        model = f"{name} (revision {revision[:8]})"
    does = _does(args.operation, ready.request, model, held)
    return say("job_asked", does=does, place=place(ready.device))


def _as_read(parameters: dict[str, Any]) -> dict[str, Any]:
    """``parameters`` with each sequence as a job reads it: without blanks, and in
    capitals (``riboloop.normalize_sequence``)."""
    for holder in (parameters, *parameters.get("records", [])):
        if "sequence" in holder:
            holder["sequence"] = "".join(holder["sequence"].split()).upper()
    return parameters


def _run_of(kept: CommandedJob) -> Run:
    return Run.model_validate_json(kept.run).model_copy(update={"job": kept.job})


def _refs_of(kept: CommandedJob) -> tuple[str, str]:
    """The job's reference and its run's."""
    run = Run.model_validate_json(kept.run).id
    return (f"isd://{kept.project}/job/{kept.job}", f"isd://{kept.project}/run/{run}")


def _finish_revision(db: Any, run_ref: str) -> str | None:
    """The references of the ``jobs.finish`` revision that names this run, as stored."""
    row = db.execute(
        "SELECT refs FROM revisions WHERE op = ? AND instr(refs, ?) > 0",
        (JOBS_FINISH, f'"{run_ref}"'),
    ).fetchone()
    return None if row is None else str(row[0])


def _registered(project: Project, run_ref: str) -> list[Pin]:
    """What the job registered in the project, from the revision that says so."""
    with project.store.read() as db:
        refs = _finish_revision(db, run_ref)
    if refs is None:
        return []
    return [Pin(uri=ref["uri"]) for ref in json.loads(refs) if "?v=" in ref["uri"]]
