"""``jobs.submit`` and ``jobs.cancel``, and what a job of a project leaves in it
(ADR 0003, sections 3 and 6; ADR 0023).

A job is asked for as an operation and its ``parameters``. What it reads of the project is
named in the command's ``targets`` and pinned: a dataset by its fingerprint, a probe by the
hash of its file, and the jobs that a comparison reads by their references. The queue holds
the job until the command is stored, so that a command that was not stored starts nothing;
the run record is then written from what the queue kept with it. The job's end is recorded
in the run, and makes one revision, ``jobs.finish``.

Version 1.0's ``POST /jobs`` and cancel, for a project in a folder, are sent the same way.
"""

import hashlib
import json
import logging
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, Literal

from fastapi import HTTPException
from pydantic import Field, JsonValue, PrivateAttr, ValidationError

from isd_studio.atlas import library
from isd_studio.job_inputs import parsed
from isd_studio.jobs import Commanded, CommandedJob, CommandReused, Jobs
from isd_studio.jobs_api import select_device
from isd_studio.providers import resources, riboloop
from isd_studio.workspace.commands import (
    Affected,
    Commands,
    Found,
    Operation,
    Plan,
    Refused,
    Sent,
)
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.jobscope import CURRENT, JobScope
from isd_studio.workspace.projects import Project, ProjectMissing, Projects
from isd_studio.workspace.registry import UnknownProject
from isd_studio.workspace.runs import ModelPin, Pin, Run, RunOver, Runs
from isd_studio.workspace.store import JOBS_FINISH, Maker, Transaction, timestamp
from isd_studio.workspace.versions import details_revision
from isd_studio.workspace.words import say
from isd_workspace_protocol import Actor
from isd_workspace_protocol.base import RequestModel
from isd_workspace_protocol.commands import Command, Target
from isd_workspace_protocol.jobs import (
    JOB_PARAMETERS,
    ApplyRequest,
    CompareRequest,
    InspectInput,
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


@dataclass(frozen=True)
class _Ready:
    """What a submission takes that was worked out before the transaction."""

    project: Project
    sent: Sent
    device: str
    models: list[ModelPin]


class _Submit(RequestModel):
    operation: str
    parameters: dict[str, JsonValue] = Field(default_factory=dict)
    device: Literal["auto", "cpu", "cuda", "mps"] = "auto"
    _ready: _Ready | None = PrivateAttr(default=None)


class _Cancel(RequestModel):
    pass


class _Recorded(Exception):
    """The job's revision is there already; none is made."""


class ProjectJobs:
    """The jobs of the projects of one service, over its one queue."""

    def __init__(self, queue: Jobs, projects: Projects) -> None:
        self.queue = queue
        self.projects = projects
        self.commands: Commands  # set by whoever makes them, with these operations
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
            ),
            "jobs.cancel": Operation(
                _Cancel,
                self._find_job,
                self._check_cancel,
                self._cancel,
                quiet=True,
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
            self.queue.check(operation, parameters, project.project_id)
            json.dumps(parameters, allow_nan=False)
            device = select_device(args.device)
            models = _models(project, operation, parameters)
        except ValueError as exc:
            raise Refused("invalid", str(exc)) from exc
        except (OSError, RuntimeError) as exc:
            raise Refused("unavailable", str(exc)) from exc
        args._ready = _Ready(project, sent, device, models)

    def _find_input(self, tx: Transaction, ref: ParsedRef) -> Found | None:
        if len(ref.path) != 1:
            raise Refused("invalid", say("job_inputs"))
        if ref.kind == "job":
            return self._find_job(tx, ref)
        if ref.kind not in ("dataset", "artifact"):
            raise Refused("invalid", say("job_inputs"))
        number = ref.path[0].id
        column = "version" if ref.kind == "dataset" else "hash"
        row = tx.db.execute(
            f"SELECT {column} FROM {ref.kind}s WHERE id = ?", (number,)
        ).fetchone()
        if row is None:
            return None
        resource = f"{ref.kind}/{number}"
        version = None if row[0] is None else str(row[0])
        if ref.kind == "dataset":
            (maker,) = tx.makers([(resource, "content", version)])
        else:
            lineage = parse_revision(tx.pending_version())[1]
            details = format_revision(details_revision(tx.db, resource), lineage)
            (maker,) = tx.makers([(resource, "details", details)])
        return Found(version, maker)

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
        for kind, number in _named(args.operation, args.parameters):
            if kind == "job":
                if self._job_here(uuid, number) is not None:
                    needed.append((kind, str(number)))
                continue
            column = "version" if kind == "dataset" else "hash"
            row = tx.db.execute(
                f"SELECT {column} FROM {kind}s WHERE id = ?", (number,)
            ).fetchone()
            if row is None:
                continue  # the job says so, as in version 1.0
            if row[0] is None:
                raise Refused("invalid", say("probe_unhashed"))
            needed.append((kind, str(number)))
        pinned = [(ref.kind, ref.path[0].id) for ref in targets]
        if sorted(pinned) != sorted(needed):
            raise Refused("invalid", say("job_inputs"))
        return Plan(_words(args, ready), {}, scope=args.operation)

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
            inputs=[Pin(uri=str(ref)) for ref in targets],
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
            raise Refused("invalid", say("command_id_reused")) from exc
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

    def _check_cancel(
        self,
        tx: Transaction,
        args: _Cancel,
        targets: tuple[ParsedRef, ...],
        affected: tuple[Affected, ...],
    ) -> Plan | None:
        if len(targets) != 1:
            raise Refused("invalid", say("job_inputs"))
        job_id = int(targets[0].path[0].id)
        if self.queue.get(job_id)["status"] not in ("queued", "running"):
            return None
        return Plan(say("job_cancel", job=job_id), {})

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
        raise RuntimeError(say("job_project_gone"))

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
        """Record a job that is over in its run and in the history, once. The sentence to
        keep with it where it cannot be recorded, and then it is tried again later."""
        kept = self.queue.commanded(job_id)
        if kept is None or kept.recorded:
            return None
        try:
            project = self._submitted_in(kept.project)
            stored = project.store.command(kept.command)
            if stored is None or stored.status != "applied":
                return None  # a job whose command was never stored: nothing to record
            self._record_end(project, kept, self.queue.get(job_id))
        except RunOver:  # another thread is recording it
            return None
        except Exception as exc:
            log.warning("Job %d was not recorded in its project", job_id, exc_info=True)
            return say("job_not_recorded", why=str(exc))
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
            if job["status"] == "succeeded":
                if status == "queued":
                    runs.start(record.id)
                runs.finish(
                    record.id,
                    "succeeded",
                    result=job["result"],
                    outputs=_registered(project, run_ref),
                    message=job["message"],
                )
            else:
                runs.finish(
                    record.id, job["status"], message=job["error"] or job["message"]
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
        """Version 1.0's cancel of a job of a project that this service owns, sent as a
        command. None for any other job."""
        job = self.queue.get(job_id)
        project_id = job["project_id"]
        if not isinstance(project_id, int):
            return None
        try:
            project = self._project(project_id)
        except RuntimeError:  # a project that cannot be opened keeps no job running
            return None
        if project is None or not project.owner:
            return None
        if self._job_here(project.uuid, job_id) is None:
            return None
        uri = f"isd://{project.uuid}/job/{job_id}"
        self._send(project, actor, "jobs.cancel", [uri], {})
        return self.queue.get(job_id)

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
        for kind, number in _named(operation, parameters):
            uri = f"isd://{project.uuid}/{kind}/{number}"
            if kind == "job":
                if self._job_here(project.uuid, number) is not None:
                    uris.append(uri)
                continue
            column = "version" if kind == "dataset" else "hash"
            with project.store.read() as db:
                row = db.execute(
                    f"SELECT {column} FROM {kind}s WHERE id = ?", (number,)
                ).fetchone()
            if row is not None and row[0] is not None:
                uris.append(f"{uri}?v={row[0]}")
        return uris


def _named(operation: str, parameters: dict[str, Any]) -> list[tuple[str, int]]:
    """What of the project the parameters name, each as its kind and number."""
    model = JOB_PARAMETERS.get(operation)
    if model is None:
        return []
    try:
        request = model.model_validate(parameters)
    except ValidationError:
        return []  # the job says why, as in version 1.0
    named: list[tuple[str, int]] = []
    if isinstance(request, TrainRequest):
        named = [("dataset", request.dataset_id)]
    elif isinstance(request, ApplyRequest):
        named = [("artifact", request.artifact_id)]
    elif isinstance(request, CompareRequest):
        named = [("job", number) for number in dict.fromkeys(request.job_ids)]
    # only what a reference can name: the job says what is wrong with another number
    return [(kind, number) for kind, number in named if 0 < number < 10**15]


def _model(name: str, revision: str, runtime: str | None = None) -> ModelPin:
    return ModelPin(uri=f"isd:model/{name}?v={revision}", runtime_revision=runtime)


def _models(
    project: Project, operation: str, parameters: dict[str, Any]
) -> list[ModelPin]:
    """The models and the dictionary that the job would run, as they are now. For a probe,
    the file is read and is to be the one that the project has."""
    try:
        request = JOB_PARAMETERS[operation].model_validate(parameters)
    except (KeyError, ValidationError):
        return []
    if isinstance(request, ApplyRequest):
        if not _named(operation, parameters):
            return []
        head = _probe_head(project, request.artifact_id)
        if head is None:
            return []
        return [_model(head["model"], head["model_revision"], head["runtime_revision"])]
    if isinstance(request, InspectInput):
        spec = library.dictionary(request.sae)
        dictionary = ModelPin(uri=f"isd:sae/{request.sae}?v={spec.revision}")
        return [_model(spec.model, spec.backbone_revision), dictionary]
    name = getattr(request, "model", None)
    if name is None:
        return []
    revision = resources.active_revision(riboloop.data_root(), name)
    return [_model(name, revision, riboloop.RUNTIME_REVISION)]


def _probe_head(project: Project, artifact_id: int) -> dict[str, Any] | None:
    """The probe of an artifact, from the bytes that its hash names; None where the
    project has no such artifact, or none with a hash."""
    with project.store.read() as db:
        row = db.execute(
            "SELECT path, storage, hash FROM artifacts WHERE id = ?", (artifact_id,)
        ).fetchone()
    if row is None or row["hash"] is None:
        return None
    path = Path(row["path"])
    if row["storage"] == "project":
        path = project.folder / path
    changed = Refused("stale", say("probe_changed", artifact=artifact_id))
    try:
        data = path.read_bytes()
    except OSError as exc:
        raise changed from exc
    if "sha256:" + hashlib.sha256(data).hexdigest() != row["hash"]:
        raise changed
    try:
        head: dict[str, Any] = json.loads(data)
        head["model"], head["model_revision"], head["runtime_revision"]
    except (ValueError, TypeError, KeyError) as exc:
        raise Refused("invalid", say("probe_not_one", artifact=artifact_id)) from exc
    return head


def _words(args: _Submit, ready: _Ready) -> str:
    """What the person is asked, which names what would run and what it would read."""
    request = None
    if args.operation in JOB_PARAMETERS:
        try:
            request = JOB_PARAMETERS[args.operation].model_validate(args.parameters)
        except ValidationError:
            pass
    model = ""
    if ready.models:  # the first is the model that computes
        name, _, revision = (
            ready.models[0].uri.removeprefix("isd:model/").partition("?v=")
        )
        model = f"{name} (revision {revision[:8]})"
    fields: dict[str, Any] = {"device": ready.device, "model": model}
    records = getattr(request, "records", None)
    fields["count"] = len(records) if records is not None else 0
    if isinstance(request, TrainRequest):
        code = "job_train"
        fields["dataset"] = request.dataset_id
    elif isinstance(request, ApplyRequest):
        code = "job_apply"
        fields["artifact"] = request.artifact_id
    elif isinstance(request, CompareRequest):
        code = "job_compare"
        fields["jobs"] = ", ".join(str(number) for number in request.job_ids)
    elif isinstance(request, InspectInput):
        code = "job_inspect"
        fields["sae"], fields["feature"] = request.sae, request.feature
    elif args.operation == "models.predict":
        code = "job_predict"
    elif args.operation == "models.embed":
        code = "job_embed"
    else:
        code = "job_other"
        fields["operation"] = args.operation
    return say(code, **fields)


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
