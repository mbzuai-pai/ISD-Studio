"""Run records: ``.isd/runs/<run id>/`` (ADR 0003, section 6; the details, "Run record").

Every computation in a project has a run. Its folder holds ``run.json``, ``result.json`` and
the logs, so that a copy of the project keeps them. Only the service that owns the project
writes there, and a job can outlive that: the project closed or taken over, its folder moved,
copied or restored, another project put at its path. So every write holds the project's store
(:meth:`~isd_studio.workspace.store.ProjectStore.writing_beside`), which checks that this
process still owns the project and that the database is the file it opened, and makes
``close`` wait; and it asks whether the folder at the path is still the project's. Nothing
here makes a folder above ``runs/``, and nothing is read or written through a link.

Nothing here writes a revision or a command's result; the caller does.

The migration is the one other writer (:func:`write_past_run`): it builds a project that no
service owns yet.
"""

import json
import os
import re
import secrets
import stat
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, BinaryIO, Final, Literal, TypeVar

from pydantic import BaseModel, ConfigDict

from isd_agent_bridge.host import LogStamp
from isd_studio.workspace.durable import sync_file, sync_folder
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.projectfile import is_link_or_junction, isd_folder, read_info
from isd_studio.workspace.projects import Project
from isd_studio.workspace.store import StoreReadOnly
from isd_studio.workspace.words import Said
from isd_workspace_protocol.refs import parse_ref
from isd_workspace_protocol.state import Actor

__all__ = [
    "LOG_NAMES",
    "ModelPin",
    "Pin",
    "Run",
    "RunError",
    "RunOver",
    "Runs",
    "SessionLog",
    "UnknownRun",
    "write_past_run",
]

LOG_NAMES: Final = ("stdout.txt", "stderr.txt")
EVENTS: Final = "events.jsonl"
"""The event log of a run of kind ``session`` (ADR 0002, section 11)."""

Ending = Literal["succeeded", "failed", "cancelled"]

_RUN_ID: Final = re.compile(r"[0-7][0-9A-HJKMNP-TV-Z]{25}")
_UNVERSIONED: Final = frozenset({"job", "run", "selection", "mark"})
_NO_RESULT: Final = object()


class RunError(Said, RuntimeError):
    """Why a run could not be read or written, as a person is told it."""


class UnknownRun(RunError, LookupError):
    """The project has no run of this ID."""


class RunOver(ValueError):
    """The run is not in a state that can change this way: it has ended, or not begun."""


class Pin(BaseModel):
    """A resource a run read or made, by its pinned reference."""

    model_config = ConfigDict(extra="allow")
    uri: str


class ModelPin(Pin):
    """A model a run used."""

    runtime_revision: str | None = None


_P = TypeVar("_P", bound=Pin)


class Run(BaseModel):
    """``run.json``. A field a newer Studio added is kept when the record is written again."""

    model_config = ConfigDict(extra="allow")
    id: str
    kind: str = "job"
    replayable: bool = True
    actor: dict[str, Any]
    job: int | None = None
    operation: str
    status: str
    progress: float = 0.0
    message: str = ""
    queued: str | None = None
    started: str | None = None
    finished: str | None = None
    inputs: list[Pin] = []
    models: list[ModelPin] = []
    config: dict[str, Any] = {}
    code: list[Pin] = []
    result: str | None = None
    logs: list[str] = []
    events: str | None = None
    outputs: list[Pin] = []


class Runs:
    """The run records of one open project."""

    def __init__(self, project: Project) -> None:
        self.project = project

    # Writing ---------------------------------------------------------------------------

    def create(
        self,
        operation: str,
        *,
        actor: Actor,
        job: int | None = None,
        inputs: Sequence[Pin] = (),
        models: Sequence[ModelPin] = (),
        code: Sequence[Pin] = (),
        config: dict[str, Any] | None = None,
    ) -> Run:
        """Record a job that is about to be queued. Every reference is pinned."""
        record = Run(
            id=new_ulid(),
            actor=actor.model_dump(exclude_none=True),
            job=job,
            operation=operation,
            status="queued",
            queued=_now(),
            inputs=_pinned(inputs),
            models=_pinned(models),
            code=_pinned(code),
            config=config or {},
        )
        self._create(record)
        return record

    def put(self, record: Run) -> None:
        """Write a run that was made up elsewhere, as one is kept with a queued job,
        where the project does not have it yet."""
        try:
            self.read(record.id)
        except UnknownRun:
            _pinned(record.inputs), _pinned(record.models), _pinned(record.code)
            self._create(record)

    def _create(self, record: Run) -> None:
        text = _text(record.model_dump())  # refuses a value before any write
        with self._writing() as root:
            runs = root / "runs"
            if not os.path.lexists(runs):
                runs.mkdir(exist_ok=True)
            self._require_folder(runs)
            folder = runs / record.id
            folder.mkdir(exist_ok=True)  # a write that was stopped can leave it empty
            self._require_folder(folder)
            _write(folder / "run.json", text)
            sync_folder(runs)
            sync_folder(runs.parent)

    def create_session(self, *, actor: Actor) -> Run:
        """Record an agent session: a run of kind ``session``, which is not replayable
        and whose events are in ``events.jsonl``. It is ``running`` while Studio holds
        the session open."""
        record = Run(
            id=new_ulid(),
            kind="session",
            replayable=False,
            actor=actor.model_dump(exclude_none=True),
            operation="agent.session",
            status="running",
            started=_now(),
            events=EVENTS,
        )
        self._create(record)
        return record

    def open_session(self, run_id: str, held: bool) -> Run:
        """Say whether Studio holds the session of a run open (``running``) or has
        closed it (``ended``)."""
        with self._writing() as root:
            folder = self._folder(root, run_id)
            record = self._load(folder)
            if record.kind != "session":
                raise RunOver(f"A run of kind {record.kind} is no session")
            record = record.model_copy(
                update={
                    "status": "running" if held else "ended",
                    "finished": None if held else _now(),
                }
            )
            _write(folder / "run.json", _text(record.model_dump()))
        return record

    def session_log(self, run_id: str) -> "SessionLog":
        return SessionLog(self, run_id)

    def start(self, run_id: str) -> Run:
        """Say that the job of a queued run has begun."""
        with self._writing() as root:
            folder = self._folder(root, run_id)
            record = self._load(folder)
            if record.status != "queued":
                raise RunOver(f"A run that is {record.status} cannot be started")
            record = record.model_copy(update={"status": "running", "started": _now()})
            _write(folder / "run.json", _text(record.model_dump()))
        return record

    def finish(
        self,
        run_id: str,
        status: Ending,
        *,
        result: object = _NO_RESULT,
        outputs: Sequence[Pin] = (),
        message: str = "",
    ) -> Run:
        """End a run. Its result is written before the record says that it ended, so a
        record that says ``succeeded`` never lacks what it points at; it cannot end so
        without one."""
        if status not in ("succeeded", "failed", "cancelled"):
            raise ValueError(f"A run does not end as {status!r}")
        if status == "succeeded" and result is _NO_RESULT:
            raise ValueError("A run that succeeded records its result")
        made = _pinned(outputs)
        answer = None if result is _NO_RESULT else _text(result)
        # An error can name a file whose name is not text, and the run must still end.
        message = message.encode("utf-8", "backslashreplace").decode("utf-8")
        with self._writing() as root:
            folder = self._folder(root, run_id)
            record = self._load(folder)
            may_end = ("running",) if status == "succeeded" else ("queued", "running")
            if record.status not in may_end:
                raise RunOver(f"A run that is {record.status} cannot end as {status}")
            changes: dict[str, Any] = {
                "status": status,
                "finished": _now(),
                "message": message,
                "outputs": made,
                "logs": [name for name in LOG_NAMES if _is_file(folder / name)],
            }
            if status == "succeeded":
                changes["progress"] = 1.0
            if answer is not None:
                changes["result"] = "result.json"
            record = record.model_copy(update=changes)
            # Made before either file is written: an output may hold what no file can.
            text = _text(record.model_dump())
            if answer is not None:
                _write(folder / "result.json", answer)
            _write(folder / "run.json", text)
        return record

    def log(self, run_id: str, name: str) -> BinaryIO:
        """A log of the run, opened to be added to. The caller closes it; what it writes
        to the open file is not checked again."""
        if name not in LOG_NAMES:
            raise ValueError(f"A run's logs are {', '.join(LOG_NAMES)}")
        with self._writing() as root:
            path = self._folder(root, run_id) / name
            if os.path.lexists(path) and not _is_file(path):
                raise self._damaged(run_id)
            flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT
            flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
            descriptor = os.open(path, flags, 0o666)
            if os.fstat(descriptor).st_nlink > 1:  # another name for some other file
                os.close(descriptor)
                raise self._damaged(run_id)
            return os.fdopen(descriptor, "ab")

    # Reading ---------------------------------------------------------------------------

    def read(self, run_id: str) -> Run:
        return self._load(self._folder(self._here(), run_id))

    def result(self, run_id: str) -> Any:
        """What the run answered, or None when it recorded nothing."""
        folder = self._folder(self._here(), run_id)
        name = self._load(folder).result
        if name is None:
            return None
        kept = _file(folder / name) if name == Path(name).name else None
        # more than one hard link is another name for a file from elsewhere
        if kept is None or kept.st_nlink > 1:
            raise self._damaged(run_id)
        try:
            return json.loads((folder / name).read_bytes())
        except ValueError as exc:
            raise self._damaged(run_id) from exc

    def ids(self) -> list[str]:
        """The runs the project holds, oldest first."""
        return [run_id for run_id, _ in self.stamped()]

    def stamped(self) -> list[tuple[str, tuple[int, ...]]]:
        """The runs the project holds, oldest first, each with what changes when its
        record does."""
        runs = self._here() / "runs"
        if not os.path.lexists(runs):
            return []
        self._require_folder(runs)
        found: list[tuple[str, tuple[int, ...]]] = []
        for name in sorted(os.listdir(runs)):
            if _RUN_ID.fullmatch(name) and _is_folder(runs / name):
                status = _file(runs / name / "run.json")
                if status is not None:  # else a create that did not finish
                    changed = (status.st_mtime_ns, status.st_ctime_ns)
                    found.append((name, (*changed, status.st_size, status.st_ino)))
        return found

    # What both ask first ---------------------------------------------------------------

    def _here(self) -> Path:
        """``.isd/`` of the project, when the folder at its path is still the project's."""
        project = self.project
        info = read_info(project.folder)
        if info is None or info.uuid != project.uuid:
            raise RunError(
                "project_missing" if info is None else "other_project_here",
                name=project.entry.name,
                folder=project.folder,
            )
        root = isd_folder(project.folder)
        self._require_folder(root)
        return root

    @contextmanager
    def _writing(self) -> Iterator[Path]:
        """``.isd/`` of the project, held for a write by the service that may still make
        it. One record or log is changed at a time, and ``close`` waits for it."""
        self._refuse_read_only()
        root = self._here()  # first, to say that the folder is gone or is another's
        try:
            with self.project.store.writing_beside():
                yield root
        except StoreReadOnly:
            self._refuse_read_only()  # in the project's words
            raise

    def _refuse_read_only(self) -> None:
        refusal = self.project.why_read_only()
        if refusal is not None:
            raise RunError(
                refusal.code,
                name=refusal.name,
                folder=refusal.folder,
                detail=refusal.detail,
                **refusal.fields,
            )

    def _require_folder(self, path: Path) -> None:
        if not _is_folder(path):
            raise RunError(
                "run_folder_not_a_folder",
                name=self.project.entry.name,
                folder=self.project.folder,
                path=path,
            )

    def _folder(self, root: Path, run_id: str) -> Path:
        unknown = UnknownRun("run_unknown", name=self.project.entry.name, run_id=run_id)
        if not _RUN_ID.fullmatch(run_id):
            raise unknown
        runs = root / "runs"
        if not os.path.lexists(runs):
            raise unknown
        self._require_folder(runs)
        folder = runs / run_id
        if not os.path.lexists(folder):
            raise unknown
        self._require_folder(folder)
        return folder

    def _load(self, folder: Path) -> Run:
        path = folder / "run.json"
        if not os.path.lexists(path):
            raise UnknownRun(
                "run_unknown", name=self.project.entry.name, run_id=folder.name
            )
        if not _is_file(path):
            raise self._damaged(folder.name)
        try:
            record = Run.model_validate_json(path.read_bytes())
        except ValueError as exc:
            raise self._damaged(folder.name) from exc
        if record.id != folder.name:
            raise self._damaged(folder.name)
        return record

    def _damaged(self, run_id: str) -> RunError:
        return RunError("run_damaged", name=self.project.entry.name, run_id=run_id)


class SessionLog:
    """``events.jsonl`` of a session's run, as the bridge reads and writes it
    (``isd_agent_bridge.RunLog``), under the checks of this module."""

    def __init__(self, runs: Runs, run_id: str) -> None:
        self.runs = runs
        self.run_id = run_id

    def read(self) -> bytes | None:
        path = self._find(self.runs._here())
        if path is None:
            return None
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
        with os.fdopen(os.open(path, flags), "rb") as file:
            return file.read()

    def stamp(self) -> LogStamp | None:
        path = self._find(self.runs._here())
        return None if path is None else _stamp(path.lstat())

    def append(self, data: bytes) -> LogStamp:
        with self.runs._writing() as root:
            path = self._find(root)
            new = path is None
            path = path or self.runs._folder(root, self.run_id) / EVENTS
            flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT
            flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
            descriptor = os.open(path, flags, 0o666)
            try:
                if os.fstat(descriptor).st_nlink > 1:  # another name for some file
                    raise self.runs._damaged(self.run_id)
                rest = memoryview(data)
                while rest:
                    rest = rest[os.write(descriptor, rest) :]
                sync_file(descriptor)
                stamp = _stamp(os.fstat(descriptor))
            finally:
                os.close(descriptor)
            if new:
                sync_folder(path.parent)
        return stamp

    def mark_altered(self) -> None:
        with self.runs._writing() as root:
            folder = self.runs._folder(root, self.run_id)
            record = self.runs._load(folder).model_copy(update={"altered": True})
            _write(folder / "run.json", _text(record.model_dump()))

    def _find(self, root: Path) -> Path | None:
        """The log where it is a file of its own, None where there is none."""
        path = self.runs._folder(root, self.run_id) / EVENTS
        if not os.path.lexists(path):
            return None
        if not _is_file(path) or path.lstat().st_nlink > 1:
            raise self.runs._damaged(self.run_id)
        return path


def write_past_run(isd: Path, record: Run, result: str | None) -> None:
    """Write a run that is over into ``isd``, the ``.isd/`` of a project being built.

    The migration's way in: no service owns that folder, so nothing is asked, and the
    caller flushes the whole tree before the folder gets its name. What version 1.0 stored
    is kept as it was stored: the text of its result, and a NaN in its parameters, which a
    new run may not have.
    """
    folder = isd / "runs" / record.id
    folder.mkdir(parents=True)
    record = record.model_copy(
        update={"result": None if result is None else "result.json"}
    )
    if result is not None:
        (folder / "result.json").write_text(result, encoding="utf-8", newline="\n")
    text = _text(record.model_dump(), past=True)
    (folder / "run.json").write_text(text, encoding="utf-8", newline="\n")


def _stamp(status: os.stat_result) -> LogStamp:
    return LogStamp(
        status.st_dev,
        status.st_ino,
        status.st_size,
        status.st_mtime_ns,
        status.st_ctime_ns,
    )


def _is_folder(path: Path) -> bool:
    try:
        status = path.lstat()
    except OSError:
        return False
    return stat.S_ISDIR(status.st_mode) and not is_link_or_junction(status)


def _file(path: Path) -> os.stat_result | None:
    """What the file system says of a plain file, or None where there is none."""
    try:
        status = path.lstat()
    except OSError:
        return None
    if not stat.S_ISREG(status.st_mode) or is_link_or_junction(status):
        return None
    return status


def _is_file(path: Path) -> bool:
    return _file(path) is not None


def _pinned(pins: Sequence[_P]) -> list[_P]:
    for pin in pins:
        ref = parse_ref(pin.uri)
        root = ref.path[0] if ref.path else None
        # ``selection/current`` is whatever is selected when it is asked for; a frozen
        # selection has no version either, and does not change.
        current = root is not None and (root.kind, root.id) == ("selection", "current")
        versionless = root is not None and root.kind in _UNVERSIONED
        if current or (ref.version is None and not versionless):
            raise ValueError(
                f"A run records pinned references: {pin.uri} has no version"
            )
    return list(pins)


def _text(value: object, *, past: bool = False) -> str:
    """``value`` as a file of a run holds it. A new record is refused, before any write, if
    it holds a NaN or text that UTF-8 cannot carry. A ``past`` one keeps the NaN that
    version 1.0 stored; such text becomes ``?``, or the project could not be moved."""
    text = json.dumps(value, indent=2, ensure_ascii=False, allow_nan=past) + "\n"
    return text.encode("utf-8", "replace" if past else "strict").decode("utf-8")


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


def _write(path: Path, text: str) -> None:
    """Replace ``path`` with ``text``, whole or not at all."""
    temporary = path.with_name(f".{path.name}-{secrets.token_hex(8)}.tmp")
    try:
        with temporary.open("x", encoding="utf-8", newline="\n") as file:
            file.write(text)
            file.flush()
            sync_file(file.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    sync_folder(path.parent)
