"""The permission settings of projects, on disk, and the snapshot made from them
(ADR 0006, sections 5, 6 and 8).

Each project has a file, ``permissions/<uuid>.json`` in the data folder, owner-only, and
never in the project folder, which an agent can write. Every reader looks at the files
again before it uses what it read, because two services can share a data folder, and every
writer locks a project's file, reads it again and then replaces it whole. A field that this
version does not know is written back as it was.

A file that cannot be read gives an agent nothing: no session of that project may do
anything, and nothing is written over the file.

What loosens (trust, ``full``, a grant) was given for one folder and holds only there, and a
grant holds only until the project is next forgotten. :func:`_settle` is that rule, and it
is applied to whatever is read and before anything is written, so a forget needs no write
of its own and nothing that was dropped comes back.
"""

import json
import re
import secrets
import stat
import threading
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager, suppress
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Final

from isd_studio import service_secret
from isd_studio.paths import data_directory
from isd_studio.policy.model import Grant, SessionRecord, Snapshot
from isd_studio.policy.trust import Unreadable, trust_files
from isd_studio.workspace.registry import Entry, Registry, RegistryBusy
from isd_studio.workspace.words import Said

__all__ = [
    "IDLE_LIMIT",
    "SCHEMA",
    "TOTAL_LIMIT",
    "VIEW",
    "Draft",
    "ProjectSettings",
    "SessionSettings",
    "SettingsRead",
    "SettingsRefused",
    "SettingsStore",
    "Trust",
    "expiry",
]

SCHEMA: Final = 1
"""The format of a file. A newer Studio that changes what a field means gives it a higher
number; one that only adds fields does not."""
VIEW: Final = Grant("workspace.view")
"""What a session that starts inside Studio has, until the person withdraws it."""
IDLE_LIMIT: Final = timedelta(hours=24)
TOTAL_LIMIT: Final = timedelta(days=30)
"""How long an external session stands without use, and at all (ADR 0006, section 7)."""
_USE_NOTED_EVERY: Final = timedelta(minutes=10)
_LIMIT: Final = 8 * 1024 * 1024  # a larger file is not one that Studio wrote
_FOLDER: Final = "permissions"
_NAME: Final = re.compile(
    r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json"
)
_SESSION: Final = re.compile(r"[A-Za-z0-9_-]{1,64}")
_TEMPORARY: Final = re.compile(r"\.settings-[0-9a-f]{16}\.tmp")
_TEMPORARY_AGE: Final = 60  # seconds after which a temporary file is a crash's leftover


class SettingsRefused(Said):
    """The settings could not be read or written, in a sentence for the person."""


class _Damaged(Exception):
    pass


class _Newer(Exception):
    pass


@dataclass(frozen=True)
class SessionSettings:
    """One session as a file holds it."""

    origin: str
    """``internal``, or ``external``; anything else is treated as ``external``."""
    preset: str
    grants: frozenset[Grant]
    revoked: bool = False
    """The person ended its use of Studio. It stays listed, so that a resume of the
    session does not give it a record that starts again with the defaults."""
    made: datetime | None = None
    last_used: datetime | None = None
    """For an external session: when it was made, and last used."""


@dataclass(frozen=True)
class ProjectSettings:
    """What one project's file says, as this version reads it."""

    folder: str
    """The folder that what loosens was given for."""
    forgets: int
    default_preset: str | None
    full_allowed: bool
    sessions: Mapping[str, SessionSettings]
    trust: Mapping[str, str | None] | None = None
    """What the files that trust covers said when the person trusted the folder; None
    where they have not."""

    @property
    def new_session_preset(self) -> str:
        """What a session starts with. A value that this version does not know is read as
        the tightest."""
        if self.default_preset in (None, "project"):
            return "project"
        return "ask" if self.default_preset == "ask" else "read-only"

    def preset_of(self, session_id: str) -> str:
        """The preset in force: ``full`` only where the project allows it."""
        preset = self.sessions[session_id].preset
        return "project" if preset == "full" and not self.full_allowed else preset


@dataclass(frozen=True)
class SettingsRead:
    """A project's settings as they are kept and as they hold now."""

    entry: Entry
    kept: ProjectSettings
    held: ProjectSettings
    """``kept`` without what was given for another folder or before the last forget."""


@dataclass(frozen=True)
class Trust:
    """Whether the folder is trusted, for what its files say now."""

    files: Mapping[str, str | None] | None
    """What they say now; None where one cannot be read."""
    given: Mapping[str, str | None] | None
    """What they said when the person trusted the folder."""
    unreadable: Path | None = None

    @property
    def trusted(self) -> bool:
        return self.given is not None and self.files == self.given

    @property
    def changed(self) -> list[str]:
        """The names of those that are not as they were when trust was given."""
        if self.given is None or self.files is None:
            return []
        return sorted(
            name
            for name in self.given.keys() | self.files.keys()
            if self.given.get(name) != self.files.get(name)
        )


def expiry(session: SessionSettings, now: datetime) -> str | None:
    """Why an external session has ended by itself, ``idle`` or ``age``; None while it
    stands, and for a session that is not external."""
    if session.origin == "internal":
        return None
    if session.made is None or now - session.made > TOTAL_LIMIT:
        return "age"  # one that does not say when it was made has no days left
    if now - (session.last_used or session.made) > IDLE_LIMIT:
        return "idle"
    return None


class Draft:
    """A project's file while its lock is held, to change. What was given for another
    folder or before the last forget is already gone."""

    def __init__(self, document: dict[str, Any], entry: Entry) -> None:
        self._document = document
        self.entry = entry

    @property
    def settings(self) -> ProjectSettings:
        return _parse(self._document)

    def set_default_preset(self, preset: str | None) -> None:
        if preset is None:
            self._document.pop("default_preset", None)
        else:
            self._document["default_preset"] = preset

    def set_full_allowed(self, allowed: bool) -> None:
        self._document["full_allowed"] = allowed
        if not allowed:  # allowing it again later brings no session back to it
            for session in self._document["sessions"].values():
                if session["preset"] == "full":
                    session["preset"] = "project"

    def add_session(
        self,
        session_id: str,
        *,
        origin: str,
        preset: str,
        grants: frozenset[Grant],
        made: datetime | None = None,
    ) -> None:
        if not _SESSION.fullmatch(session_id):
            raise ValueError("A session ID has letters, digits, '_' and '-' only.")
        if session_id in self._document["sessions"]:
            raise ValueError("This session is already there.")
        record: dict[str, Any] = {
            "origin": origin,
            "preset": preset,
            "grants": _written(grants, []),
        }
        if made is not None:
            record["made"] = made.isoformat()
        self._document["sessions"][session_id] = record

    def set_preset(self, session_id: str, preset: str) -> None:
        self._document["sessions"][session_id]["preset"] = preset

    def set_grants(self, session_id: str, grants: frozenset[Grant]) -> None:
        session = self._document["sessions"][session_id]
        session["grants"] = _written(grants, session["grants"])

    def remove_session(self, session_id: str) -> None:
        self._document["sessions"].pop(session_id, None)

    def revoke(self, session_id: str) -> None:
        self._document["sessions"][session_id]["revoked"] = True

    def set_trust(self, files: Mapping[str, str | None] | None) -> None:
        if files is None:
            self._document.pop("trust", None)
        else:
            kept = self._document.get("trust") or {}
            self._document["trust"] = {**kept, "files": dict(files)}

    def note_used(self, session_id: str, now: datetime) -> None:
        self._document["sessions"][session_id]["last_used"] = now.isoformat()


@dataclass
class _Seen:
    """One file as it was last read."""

    stamp: tuple[int, ...] | None  # None: to be read again, whatever its status says
    document: dict[str, Any] | None  # None: it cannot be read
    held: dict[tuple[str, int], ProjectSettings] = field(default_factory=dict)


class SettingsStore:
    """The settings of the projects that ``registry`` lists, in the data folder. Every
    method may be called from any thread."""

    def __init__(
        self,
        registry: Registry,
        *,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.registry = registry
        self.now = now
        self._lock = threading.RLock()
        self._seen: dict[str, _Seen] = {}
        self._last: tuple[dict[str, SessionRecord], frozenset[str]] = ({}, frozenset())
        self._version = 0

    # -- reading

    def snapshot(self) -> Snapshot:
        """The settings in force now, for ``decide``. Every file is looked at again.

        A project whose file cannot be read is named in ``Snapshot.unreadable`` and has no
        session. Where the list of projects or the folder of files cannot be read at all,
        this raises: an empty snapshot would say that every session was revoked.
        """
        with self._lock:
            entries = {entry.uuid: entry for entry in self.registry.entries()}
            self._look()
            sessions: dict[str, SessionRecord] = {}
            now = self.now()
            twice: set[str] = set()
            unreadable: set[str] = set()
            for uuid, seen in self._seen.items():
                entry = entries.get(uuid)
                if entry is None:  # forgotten, or not of this list
                    continue
                if seen.document is None:
                    unreadable.add(uuid)
                    continue
                held = _held_of(seen, entry)
                for session_id, session in held.sessions.items():
                    if session_id in sessions:
                        twice.add(session_id)
                    sessions[session_id] = SessionRecord(
                        session_id,
                        uuid,
                        held.preset_of(session_id),
                        session.grants,
                        closed=session.revoked or expiry(session, now) is not None,
                    )
            for session_id in twice:  # which of the two is meant cannot be said
                del sessions[session_id]
            found = (sessions, frozenset(unreadable))
            if found != self._last:
                self._last, self._version = found, self._version + 1
            return Snapshot(sessions, self._version, found[1])

    def read(self, project: str) -> SettingsRead:
        """The settings of the project with the UUID ``project``; the defaults where it
        has no file. Raises :class:`SettingsRefused`."""
        entry = self._entry(project)
        with self._folder(entry) as folder:
            document = self._load(folder, entry) or _new(entry)
        held = deepcopy(document)
        _settle(held, entry)
        return SettingsRead(entry, _parse(document), _parse(held))

    def trust(self, project: str) -> Trust:
        """Whether the folder of ``project`` is trusted now. Raises
        :class:`SettingsRefused`."""
        read = self.read(project)
        try:
            files = trust_files(read.entry.folder)
        except Unreadable as exc:
            return Trust(None, read.held.trust, exc.path)
        return Trust(files, read.held.trust)

    def standing_externals(self, project: str) -> list[str]:
        """The external sessions of ``project`` that have not ended: the service that
        comes to own it writes each a new token."""
        now = self.now()
        return [
            session_id
            for session_id, session in self.read(project).held.sessions.items()
            if session.origin != "internal"
            and not session.revoked
            and expiry(session, now) is None
        ]

    # -- writing

    def used(self, project: str, session_id: str) -> None:
        """Note that an external session was used, for its limit without use: at most
        every ten minutes, and nothing else. A session that has been removed or has ended
        is left so. Where it cannot be written the session goes idle sooner."""

        def due(session: SessionSettings | None, now: datetime) -> bool:
            return (
                session is not None
                and session.origin != "internal"
                and not session.revoked
                and expiry(session, now) is None
                and (
                    session.last_used is None
                    or now - session.last_used >= _USE_NOTED_EVERY
                )
            )

        def apply(draft: Draft) -> None:  # under the lock: it may have gone meanwhile
            now = self.now()
            if due(draft.settings.sessions.get(session_id), now):
                draft.note_used(session_id, now)

        with suppress(SettingsRefused, RegistryBusy):
            if due(self.read(project).held.sessions.get(session_id), self.now()):
                self.change(project, apply)

    def change(self, project: str, apply: Callable[[Draft], None]) -> ProjectSettings:
        """Change a project's file under its lock and return what it says afterwards.
        ``apply`` may raise, and then nothing is written. Raises
        :class:`SettingsRefused` where the file cannot be read or written."""
        with self._writing(project) as (entry, document):
            _settle(document, entry)
            apply(Draft(document, entry))
        return _parse(document)

    def start_session(self, project: str, session_id: str) -> ProjectSettings:
        """The record of a session that runs inside Studio. One that is new here gets the
        preset that new sessions start with and the view grant; one that is already here,
        which is being resumed, keeps what it has."""

        def apply(draft: Draft) -> None:
            settings = draft.settings
            if session_id not in settings.sessions:
                draft.add_session(
                    session_id,
                    origin="internal",
                    preset=settings.new_session_preset,
                    grants=frozenset({VIEW}),
                )

        return self.change(project, apply)

    def carry(self, project: str, was: Path) -> None:
        """The person pointed Studio at the folder that ``project`` was moved to
        (``projects.locate``): what was given for ``was``, where it was listed until then,
        holds where it is listed now."""
        with self._writing(project) as (entry, document):
            if document.get("folder") == str(was):
                document["folder"] = str(entry.folder)
            _settle(document, entry)

    # -- within

    def _entry(self, project: str) -> Entry:
        entry = self.registry.by_uuid(project)
        if entry is None or entry.forgotten:
            raise SettingsRefused("project_unknown")
        return entry

    @contextmanager
    def _folder(
        self, entry: Entry | None = None
    ) -> Iterator["service_secret._PosixFolder | service_secret._WindowsFolder"]:
        try:
            folder = service_secret.private_folder(base=_FOLDER)
        except service_secret.UnsafeLocation as exc:
            if entry is None:
                raise
            raise SettingsRefused(
                "settings_not_private", detail=str(exc), data_folder=data_directory()
            ) from exc
        try:
            yield folder
        finally:
            folder.close()

    @contextmanager
    def _writing(self, project: str) -> Iterator[tuple[Entry, dict[str, Any]]]:
        """The entry and the file's document, held under the file's lock and written back
        when the block ends without an error."""
        entry = self._entry(project)
        with self._folder(entry) as folder:
            try:
                with folder.locked(f"{entry.uuid}.lock"):
                    entry = self._entry(project)  # a forget may have come meanwhile
                    document = self._load(folder, entry)
                    before = None if document is None else _encoded(document)
                    document = document or _new(entry)
                    yield entry, document
                    content = _encoded(document)
                    _parse(document)  # never write what this version could not read
                    if content != before:
                        _write(folder, f"{entry.uuid}.json", content)
                        _sweep(folder)
            except OSError as exc:
                raise SettingsRefused(
                    "settings_not_written", name=entry.name, detail=str(exc)
                ) from exc
            finally:
                with self._lock:
                    self._seen.pop(entry.uuid, None)

    def _load(
        self,
        folder: "service_secret._PosixFolder | service_secret._WindowsFolder",
        entry: Entry,
    ) -> dict[str, Any] | None:
        """The file's document, or None where there is no file."""
        name = f"{entry.uuid}.json"
        path = data_directory() / _FOLDER / name
        try:
            status = folder.status(name)
            if status is None:
                return None
            return _document(folder, name, status)
        except _Newer:
            raise SettingsRefused("settings_newer", name=entry.name) from None
        except (_Damaged, OSError) as exc:
            raise SettingsRefused(
                "settings_damaged", name=entry.name, detail=str(exc), path=path
            ) from exc

    def _look(self) -> None:
        """Read again every file that is not as it was."""
        with self._folder() as folder:
            names = {
                found[1]: name
                for name in folder.names()
                if (found := _NAME.fullmatch(name))
            }
            for uuid in self._seen.keys() - names.keys():
                del self._seen[uuid]
            for uuid, name in names.items():
                try:
                    status = folder.status(name)
                    if status is None:  # removed just now: the person's doing
                        self._seen.pop(uuid, None)
                        continue
                    stamp = (
                        status.st_dev,
                        status.st_ino,
                        status.st_mtime_ns,
                        status.st_ctime_ns,
                        status.st_size,
                    )
                    seen = self._seen.get(uuid)
                    if seen is not None and seen.stamp == stamp:
                        continue
                    self._seen[uuid] = _Seen(stamp, _document(folder, name, status))
                except (_Damaged, _Newer):
                    self._seen[uuid] = _Seen(stamp, None)
                except OSError:  # perhaps for a moment only: look again next time
                    self._seen[uuid] = _Seen(None, None)


def _held_of(seen: _Seen, entry: Entry) -> ProjectSettings:
    key = (str(entry.folder), entry.forgets)
    held = seen.held.get(key)
    if held is None:
        assert seen.document is not None
        document = deepcopy(seen.document)
        _settle(document, entry)
        held = seen.held[key] = _parse(document)
    return held


def _new(entry: Entry) -> dict[str, Any]:
    return {
        "schema": SCHEMA,
        "folder": str(entry.folder),
        "forgets": entry.forgets,
        "full_allowed": False,
        "sessions": {},
    }


def _settle(document: dict[str, Any], entry: Entry) -> None:
    """Drop what no longer holds: what was given for another folder, and grants given
    before the project was last forgotten."""
    moved = document.get("folder") != str(entry.folder)
    if moved:
        document["folder"] = str(entry.folder)
        document["full_allowed"] = False
        document.pop("trust", None)
    forgotten = document.get("forgets") != entry.forgets
    if forgotten:
        document["forgets"] = entry.forgets
    for session in document.setdefault("sessions", {}).values():
        if moved or forgotten:
            session["grants"] = []
        if moved and session["preset"] == "full":
            session["preset"] = "project"


def _document(
    folder: "service_secret._PosixFolder | service_secret._WindowsFolder",
    name: str,
    status: Any,
) -> dict[str, Any]:
    """The file ``name``, checked. Raises _Damaged, _Newer or OSError."""
    if not stat.S_ISREG(status.st_mode):  # a pipe would be waited for
        raise _Damaged("not a regular file")
    content = folder.read(name, _LIMIT + 1)
    if content is None:
        raise OSError("the file could not be opened")
    if len(content) > _LIMIT:
        raise _Damaged("too large")
    try:
        document = json.loads(content)
    except (ValueError, RecursionError) as exc:
        raise _Damaged(type(exc).__name__) from None
    _parse(document)
    return dict(document)


def _parse(document: object) -> ProjectSettings:
    """What a document says. Raises _Newer, or _Damaged where a field that this version
    reads is not what it writes."""
    top = _object(document)
    schema = top.get("schema")
    if type(schema) is int and schema > SCHEMA:
        raise _Newer
    if type(schema) is not int or schema != SCHEMA:
        raise _Damaged("schema")
    folder, forgets = top.get("folder"), top.get("forgets")
    full_allowed = top.get("full_allowed", False)
    if not isinstance(folder, str) or type(forgets) is not int:
        raise _Damaged("folder or forgets")
    if type(full_allowed) is not bool:
        raise _Damaged("full_allowed")
    sessions = {}
    for session_id, value in _object(top.get("sessions", {})).items():
        session = _object(value)
        preset, origin = session.get("preset"), session.get("origin")
        grants, revoked = session.get("grants", []), session.get("revoked", False)
        if not isinstance(preset, str) or not isinstance(origin, str):
            raise _Damaged("a session's preset or origin")
        if not isinstance(grants, list) or type(revoked) is not bool:
            raise _Damaged("grants or revoked")
        sessions[session_id] = SessionSettings(
            origin,
            preset,
            frozenset(_grant(one) for one in grants),
            revoked,
            _when(session.get("made")),
            _when(session.get("last_used")),
        )
    return ProjectSettings(
        folder=folder,
        forgets=forgets,
        default_preset=_optional_text(top.get("default_preset")),
        full_allowed=full_allowed,
        sessions=sessions,
        trust=_trust(top.get("trust")),
    )


def _when(value: object) -> datetime | None:
    text = _optional_text(value)
    if text is None:
        return None
    try:
        when = datetime.fromisoformat(text)
    except ValueError:
        raise _Damaged("not a time") from None
    if when.tzinfo is None:
        raise _Damaged("a time with no zone")
    return when


def _trust(value: object) -> dict[str, str | None] | None:
    if value is None:
        return None
    files = _object(_object(value).get("files"))
    return {name: _optional_text(said) for name, said in files.items()}


def _object(value: object) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise _Damaged("not an object")
    return value


def _optional_text(value: object) -> str | None:
    if value is not None and not isinstance(value, str):
        raise _Damaged("not text")
    return value


def _grant(value: object) -> Grant:
    grant = _object(value)
    operation = grant.get("operation")
    if not isinstance(operation, str):
        raise _Damaged("a grant's operation")
    return Grant(operation, _optional_text(grant.get("scope")))


def _written(grants: frozenset[Grant], before: list[Any]) -> list[Any]:
    """``grants`` as a file holds them, each one that was there as it was."""
    kept = {_grant(one): one for one in before}
    written = []
    for grant in sorted(grants, key=lambda g: (g.operation, g.scope or "")):
        new = {"operation": grant.operation}
        if grant.scope is not None:
            new["scope"] = grant.scope
        written.append(kept.get(grant, new))
    return written


def _encoded(document: dict[str, Any]) -> bytes:
    return (json.dumps(document, indent=2) + "\n").encode("ascii")


def _write(
    folder: "service_secret._PosixFolder | service_secret._WindowsFolder",
    name: str,
    content: bytes,
) -> None:
    """Replace ``name`` whole or not at all, owner-only from its first byte, and on the
    disk when this returns: a tightening that a crash loses would loosen."""
    if len(content) > _LIMIT:
        raise OSError("the file would be too large")
    temporary = f".settings-{secrets.token_hex(8)}.tmp"
    folder.create(temporary, content, sync=True)
    try:
        folder.replace(temporary, name)
    except BaseException:
        folder.remove(temporary)
        raise
    folder.sync()


def _sweep(
    folder: "service_secret._PosixFolder | service_secret._WindowsFolder",
) -> None:
    now = time.time()
    for name in folder.names():
        with suppress(OSError):
            if (
                _TEMPORARY.fullmatch(name)
                and now - folder.modified(name) > _TEMPORARY_AGE
            ):
                folder.remove(name)
