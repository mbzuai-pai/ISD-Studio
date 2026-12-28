"""The permission settings of projects, on disk, and the snapshot made from them
(ADR 0006, sections 5, 6 and 8).

Each project has a file, ``permissions/<uuid>.json`` in the data folder, owner-only, and
never in the project folder, which an agent can write. Every reader looks at the files
again before it uses what it read, because two services can share a data folder, and every
writer locks a project's file, reads it again and then replaces it whole. A field that this
version does not know is written back as it was.

A file that cannot be read gives an agent nothing: no session of that project may do
anything, and nothing is written over the file.

What loosens (trust, ``full``, a grant) is kept with the folder it was given for and holds
only there, and a grant holds only until the project is next forgotten. Nothing is erased
for that: reading leaves out what does not stand, and says what it was given for, so that a
forget needs no write of its own and a page can say why a thing is no longer in use.
"""

import json
import re
import secrets
import stat
import threading
import time
import uuid
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Final

from isd_studio import service_secret
from isd_studio.paths import data_directory
from isd_studio.policy.model import Grant, SessionRecord, Snapshot
from isd_studio.policy.trust import Unreadable, trust_files
from isd_studio.workspace.answering import looks
from isd_studio.workspace.registry import Entry, Registry, RegistryBusy
from isd_studio.workspace.words import Said

__all__ = [
    "IDLE_LIMIT",
    "SCHEMA",
    "TOTAL_LIMIT",
    "VIEW",
    "Draft",
    "Lapsed",
    "ProjectSettings",
    "Resumed",
    "SessionSettings",
    "SettingsRead",
    "SettingsRefused",
    "SettingsStore",
    "Trust",
    "expiry",
    "new_session_id",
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
_NATIVE_LIMIT: Final = 256  # the runtimes' IDs of a conversation are far shorter
_ACROSS: Final = "projects.lock"  # taken before a project's own lock, never after
_TEMPORARY_AGE: Final = 60  # seconds after which a temporary file is a crash's leftover


class SettingsRefused(Said):
    """The settings could not be read or written, in a sentence for the person."""


class _Damaged(Exception):
    pass


class _Newer(Exception):
    pass


@dataclass(frozen=True)
class Lapsed:
    """A grant that no longer stands."""

    grant: Grant
    was: str | None
    """The folder it was given for; None where it was given before the project was last
    forgotten."""


@dataclass(frozen=True)
class SessionSettings:
    """One session as it holds where its project is now."""

    origin: str
    """``internal``, or ``external``; anything else is treated as ``external``."""
    preset: str
    """As it was chosen: :meth:`ProjectSettings.preset_of` says what is in force."""
    grants: frozenset[Grant]
    """Those that stand."""
    revoked: bool = False
    """The person ended its use of Studio. It stays listed, so that a resume of the
    session does not give it a record that starts again with the defaults."""
    made: datetime | None = None
    last_used: datetime | None = None
    """For an external session: when it was made, and last used."""
    lapsed: tuple[Lapsed, ...] = ()
    full_was: str | None = None
    """The other folder for which ``full`` was chosen."""
    native: tuple[str, ...] = ()
    """What the runtime has called this session's conversation, each name it has had."""


@dataclass(frozen=True)
class ProjectSettings:
    """What one project's file says, as this version reads it, where the project is."""

    default_preset: str | None
    full_allowed: bool
    sessions: Mapping[str, SessionSettings]
    trust: Mapping[str, str | None] | None = None
    """What the files that trust covers said when the person trusted the folder; None
    where they have not."""
    full_was: str | None = None
    trust_was: str | None = None
    """The other folder for which ``full`` was allowed, or trust given."""
    begun_again: datetime | None = None
    """When the person had the settings started again, after they could not be read."""

    @property
    def new_session_preset(self) -> str:
        """What a session starts with. A value that this version does not know is read as
        the tightest."""
        if self.default_preset in (None, "project"):
            return "project"
        return "ask" if self.default_preset == "ask" else "read-only"

    def session_of(self, native: str) -> str | None:
        """The session that has the conversation the runtime calls ``native``."""
        native = _conversation(native)
        for session_id, session in self.sessions.items():
            if native in session.native:
                return session_id
        return None

    def preset_of(self, session_id: str) -> str:
        """The preset in force: ``full`` only where the project allows it, and where it
        was chosen for this folder. Without it such a session has what new sessions
        start with, which is never looser than what the person chose for those."""
        session = self.sessions[session_id]
        allowed = self.full_allowed and session.full_was is None
        if session.preset == "full" and not allowed:
            return self.new_session_preset
        return session.preset


@dataclass(frozen=True)
class Resumed:
    """Which session a conversation that is resumed is, here."""

    session_id: str
    fork: bool
    """The conversation is another project's: the runtime forks it and does not go on in
    it."""
    new: bool = False
    """This call made the session's record, with the defaults, which the panel says. Only
    such a record may be taken away again where the resume fails."""


def _conversation(native: str) -> str:
    """``native`` in the one spelling that records hold. A runtime takes a UUID in several
    (Codex: capitals, no hyphens, braces, ``urn:uuid:``), and a record has to be found by
    all of them."""
    try:
        return str(uuid.UUID(native))
    except ValueError:
        return native


def new_session_id() -> str:
    """The ID of a new session, in the form the Agent Bridge gives its own."""
    return f"agent-{uuid.uuid4().hex}"


@dataclass(frozen=True)
class SettingsRead:
    """A project's settings as they hold now."""

    entry: Entry
    held: ProjectSettings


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
    """A project's file while its lock is held, to change. What is given here is given
    for the folder the project is in now."""

    def __init__(self, document: dict[str, Any], entry: Entry) -> None:
        self._document = document
        self.entry = entry

    @property
    def settings(self) -> ProjectSettings:
        return _parse(self._document, self.entry)

    def set_default_preset(self, preset: str | None) -> None:
        if preset is None:
            self._document.pop("default_preset", None)
        else:
            self._document["default_preset"] = preset

    def set_full_allowed(self, allowed: bool) -> None:
        self._document["full_allowed"] = allowed
        if allowed:
            self._document["full_for"] = str(self.entry.folder)
            return
        self._document.pop("full_for", None)
        # a session that had it gets what a new one would, and allowing it again later
        # brings no session back to it
        start = self.settings.new_session_preset
        for session_id, session in self._document["sessions"].items():
            if session["preset"] == "full":
                self.set_preset(session_id, start)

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
        record: dict[str, Any] = {"origin": origin}
        if made is not None:
            record["made"] = made.isoformat()
        self._document["sessions"][session_id] = record
        self.set_preset(session_id, preset)
        record["grants"] = _written(grants, [], self.entry)

    def add_native(self, session_id: str, native: str) -> None:
        """One more name of the session's conversation; the earlier ones stay."""
        if not 0 < len(native) <= _NATIVE_LIMIT:
            raise ValueError("A conversation's ID has between 1 and 256 characters.")
        names = self._document["sessions"][session_id].setdefault("native", [])
        if native not in names:
            names.append(native)

    def set_preset(self, session_id: str, preset: str) -> None:
        session = self._document["sessions"][session_id]
        session["preset"] = preset
        if preset == "full":
            session["preset_for"] = str(self.entry.folder)
        else:
            session.pop("preset_for", None)

    def set_grants(self, session_id: str, grants: frozenset[Grant]) -> None:
        """Give the session these grants and no others, what had lapsed included."""
        session = self._document["sessions"][session_id]
        session["grants"] = _written(grants, session.get("grants", []), self.entry)

    def remove_session(self, session_id: str) -> None:
        self._document["sessions"].pop(session_id, None)

    def revoke(self, session_id: str) -> None:
        self._document["sessions"][session_id]["revoked"] = True

    def set_trust(self, files: Mapping[str, str | None] | None) -> None:
        if files is None:
            self._document.pop("trust", None)
        else:
            kept = self._document.get("trust") or {}
            self._document["trust"] = {
                **kept,
                "files": dict(files),
                "folder": str(self.entry.folder),
            }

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
            document = self._load(folder, entry) or _new()
        return SettingsRead(entry, _parse(document, entry))

    def trust(self, project: str) -> Trust:
        """Whether the folder of ``project`` is trusted now. Raises
        :class:`SettingsRefused`."""
        read = self.read(project)
        # On a thread of its own, for a moment: a folder that does not answer is one
        # whose files cannot be read.
        [found] = looks([read.entry.folder], _files_or_why_not, kind="trust")
        if found is None:
            return Trust(None, read.held.trust, read.entry.folder)
        if isinstance(found, Unreadable):
            return Trust(None, read.held.trust, found.path)
        return Trust(found, read.held.trust)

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
            apply(Draft(document, entry))
        return _parse(document, entry)

    def start_session(self, project: str, session_id: str) -> ProjectSettings:
        """The record of a session that Studio is about to start inside ``project``, with
        the preset that new sessions start with and the view grant. Call it before the
        runtime starts, so that the session's token is known from the first.

        A session that this project holds already keeps what it has. An ID that another
        project holds is not taken over. What a resumed conversation is, is
        :meth:`resume_session`'s to say."""

        def apply(draft: Draft) -> None:
            if session_id in draft.settings.sessions:
                return
            others, _ = self._elsewhere(project)
            if any(other == session_id for other, _ in others):
                raise SettingsRefused("session_id_taken")
            self._add_internal(draft, session_id)

        with self._across(project):
            return self.change(project, apply)

    def resume_session(self, project: str, native: str) -> Resumed:
        """Which session the conversation that the runtime calls ``native`` is in
        ``project``, by what the data folder says and never by an ID from ``.isd/``, which
        an agent can write (ADR 0014).

        A conversation that this project has a record of goes on under that record's ID,
        with what it holds. Any other is from elsewhere: it gets a new ID with the
        defaults, and is forked where another project holds it, or where that cannot be
        told (:meth:`_elsewhere`), so that nothing done here is written into that one's
        conversation. The
        caller then says what the fork is called (:meth:`note_native`). Once the settings
        have been started again, a conversation with no record is refused."""
        native = _conversation(native)
        resumed: list[Resumed] = []

        def apply(draft: Draft) -> None:
            settings = draft.settings
            if (own := settings.session_of(native)) is not None:
                resumed.append(Resumed(own, fork=False))
                return
            if settings.begun_again is not None:
                raise SettingsRefused("session_before_start_again")
            others, unread = self._elsewhere(project)
            fork = unread or any(
                native in record.get("native", []) for _, record in others
            )
            session_id = new_session_id()
            self._add_internal(draft, session_id)
            if not fork:
                draft.add_native(session_id, native)
            resumed.append(Resumed(session_id, fork, new=True))

        with self._across(project):
            self.change(project, apply)
        return resumed[0]

    def note_native(self, project: str, session_id: str, native: str) -> None:
        """Note what the runtime calls a session's conversation: after it starts or forks
        it, and whenever it puts another in its place. A conversation that another session
        has, here or in another project, is refused: it is what a fork would be that came
        back as what it was made from."""
        native = _conversation(native)

        def apply(draft: Draft) -> None:
            sessions = draft.settings.sessions
            if session_id not in sessions:
                raise SettingsRefused("session_unknown")
            if native in sessions[session_id].native:
                return
            others, _ = self._elsewhere(project)
            if any(native in session.native for session in sessions.values()) or any(
                native in record.get("native", []) for _, record in others
            ):
                raise SettingsRefused("conversation_taken")
            draft.add_native(session_id, native)

        with self._across(project):
            self.change(project, apply)

    def carry(self, project: str, was: Path) -> None:
        """The person pointed Studio at the folder that ``project`` was moved to
        (``projects.locate``): what was given for ``was``, where it was listed until then,
        holds where it is listed now."""
        with self._writing(project) as (entry, document):
            old, new = str(was), str(entry.folder)

            def move(holder: dict[str, Any], key: str) -> None:
                if holder.get(key) == old:
                    holder[key] = new

            move(document, "full_for")
            move(document.get("trust") or {}, "folder")
            for session in document["sessions"].values():
                move(session, "preset_for")
                for grant in session.get("grants", []):
                    move(grant, "folder")

    def start_again(self, project: str) -> Path:
        """Start the settings of ``project`` again with the defaults, because they are
        damaged. The file is moved aside, never deleted, and nothing in it is used again.
        Returns where it is now. Raises :class:`SettingsRefused` where the settings can be
        read, where the file could not be opened, and where a newer Studio wrote them; all
        three leave it as it is."""
        entry = self._entry(project)
        name = f"{project}.json"
        aside = f"{project}.damaged-{secrets.token_hex(8)}.json"
        temporary = f".settings-{secrets.token_hex(8)}.tmp"
        with self._folder(entry) as folder:
            try:
                with folder.locked(f"{project}.lock"):
                    entry = self._entry(project)
                    try:
                        self._load(folder, entry)
                    except SettingsRefused as refusal:
                        if refusal.code != "settings_damaged":
                            raise
                    else:
                        raise SettingsRefused("settings_readable", name=entry.name)
                    begun = {**_new(), "begun_again": self.now().isoformat()}
                    # written first: a full disk fails before anything has moved
                    folder.create(temporary, _encoded(begun), sync=True)
                    try:
                        folder.replace(name, aside)
                        try:
                            folder.replace(temporary, name)
                        except BaseException:
                            folder.replace(aside, name)
                            raise
                    finally:
                        folder.remove(temporary)
                    folder.sync()
            except OSError as exc:
                raise SettingsRefused(
                    "settings_not_written", name=entry.name, detail=str(exc)
                ) from exc
            finally:
                with self._lock:
                    self._seen.pop(project, None)
        return data_directory() / _FOLDER / aside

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
    def _across(self, project: str) -> Iterator[None]:
        """Held while what other projects' files say decides what is written in the file
        of ``project``, so that two services do not give two projects the same thing."""
        entry = self._entry(project)
        with self._folder(entry) as folder:
            try:
                with folder.locked(_ACROSS):
                    yield
            except OSError as exc:
                raise SettingsRefused(
                    "settings_not_written", name=entry.name, detail=str(exc)
                ) from exc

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
                    document = document or _new()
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
        except _Damaged as exc:
            raise SettingsRefused(
                "settings_damaged", name=entry.name, detail=str(exc), path=path
            ) from exc
        except OSError as exc:  # it may be good, so it is never moved aside
            raise SettingsRefused(
                "settings_not_opened", name=entry.name, detail=str(exc), path=path
            ) from exc

    def _add_internal(self, draft: Draft, session_id: str) -> None:
        draft.add_session(
            session_id,
            origin="internal",
            preset=draft.settings.new_session_preset,
            grants=frozenset({VIEW}),
        )

    def _elsewhere(self, project: str) -> tuple[list[tuple[str, Any]], bool]:
        """The sessions' records of every project but ``project``, forgotten ones too,
        and whether not all are known: a file cannot be read, or one was started again."""
        with self._lock:
            self._look()
            others: list[tuple[str, Any]] = []
            unread = False
            for name, seen in self._seen.items():
                if name == project:
                    continue
                if seen.document is None:
                    unread = True
                else:
                    # a start-again set aside the records, and what they had with them
                    unread = unread or "begun_again" in seen.document
                    others.extend(seen.document["sessions"].items())
            return others, unread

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


def _files_or_why_not(folder: Path) -> "dict[str, str | None] | Unreadable":
    try:
        return trust_files(folder)
    except Unreadable as exc:
        return exc


def _held_of(seen: _Seen, entry: Entry) -> ProjectSettings:
    key = (str(entry.folder), entry.forgets)
    held = seen.held.get(key)
    if held is None:
        assert seen.document is not None
        held = seen.held[key] = _parse(seen.document, entry)
    return held


def _new() -> dict[str, Any]:
    return {"schema": SCHEMA, "full_allowed": False, "sessions": {}}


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
    return {"sessions": {}, **document}  # which every change goes through


def _parse(document: object, entry: Entry | None = None) -> ProjectSettings:
    """What a document says of the project at ``entry``; without one nothing that loosens
    stands, which serves to check a document. Raises _Newer, or _Damaged where a field
    that this version reads is not what it writes."""
    top = _object(document)
    schema = top.get("schema")
    if type(schema) is int and schema > SCHEMA:
        raise _Newer
    if type(schema) is not int or schema != SCHEMA:
        raise _Damaged("schema")
    here = None if entry is None else str(entry.folder)
    full_allowed = top.get("full_allowed", False)
    if type(full_allowed) is not bool:
        raise _Damaged("full_allowed")
    full_for = _folder_of(top, "full_for", needed=full_allowed)
    sessions = {}
    for session_id, value in _object(top.get("sessions", {})).items():
        if not _SESSION.fullmatch(session_id):  # it may have to name a token's file
            raise _Damaged("a session's ID")
        session = _object(value)
        preset, origin = session.get("preset"), session.get("origin")
        grants, revoked = session.get("grants", []), session.get("revoked", False)
        native = session.get("native", [])
        if not isinstance(native, list) or not all(isinstance(n, str) for n in native):
            raise _Damaged("a session's conversation")
        if not isinstance(preset, str) or not isinstance(origin, str):
            raise _Damaged("a session's preset or origin")
        if not isinstance(grants, list) or type(revoked) is not bool:
            raise _Damaged("grants or revoked")
        chosen_for = _folder_of(session, "preset_for", needed=preset == "full")
        stands, lapsed = [], []
        for grant, folder, forgets in map(_grant, grants):
            forgotten = entry is None or forgets != entry.forgets
            if forgotten or folder != here:
                lapsed.append(Lapsed(grant, None if forgotten else folder))
            else:
                stands.append(grant)
        sessions[session_id] = SessionSettings(
            origin,
            preset,
            frozenset(stands),
            revoked,
            _when(session.get("made")),
            _when(session.get("last_used")),
            tuple(lapsed),
            chosen_for if preset == "full" and chosen_for != here else None,
            tuple(native),
        )
    trust, trust_for = _trust(top.get("trust"))
    return ProjectSettings(
        default_preset=_optional_text(top.get("default_preset")),
        full_allowed=full_allowed and full_for == here,
        sessions=sessions,
        trust=trust if trust_for == here else None,
        full_was=full_for if full_allowed and full_for != here else None,
        trust_was=trust_for if trust_for != here else None,
        begun_again=_when(top.get("begun_again")),
    )


def _folder_of(holder: dict[str, Any], key: str, *, needed: bool) -> str | None:
    """The folder that something was given for."""
    folder = _optional_text(holder.get(key))
    if needed and folder is None:
        raise _Damaged("what it was given for")
    return folder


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


def _trust(value: object) -> tuple[dict[str, str | None] | None, str | None]:
    """What the files said, and the folder that was trusted."""
    if value is None:
        return None, None
    trust = _object(value)
    files = _object(trust.get("files"))
    said = {name: _optional_text(one) for name, one in files.items()}
    return said, _folder_of(trust, "folder", needed=True)


def _object(value: object) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise _Damaged("not an object")
    return value


def _optional_text(value: object) -> str | None:
    if value is not None and not isinstance(value, str):
        raise _Damaged("not text")
    return value


def _grant(value: object) -> tuple[Grant, str, int]:
    """A grant, and the folder and the forget count it was given for."""
    grant = _object(value)
    operation, folder = grant.get("operation"), grant.get("folder")
    forgets = grant.get("forgets")
    if not isinstance(operation, str) or not isinstance(folder, str):
        raise _Damaged("a grant's operation or folder")
    if type(forgets) is not int:
        raise _Damaged("a grant's forgets")
    return Grant(operation, _optional_text(grant.get("scope"))), folder, forgets


def _written(
    grants: frozenset[Grant], before: list[Any], entry: Entry
) -> list[dict[str, Any]]:
    """``grants`` as a file holds them, given now; a field that was there stays."""
    kept = {_grant(one)[0]: one for one in before}
    written = []
    for grant in sorted(grants, key=lambda g: (g.operation, g.scope or "")):
        new = dict(kept.get(grant, {}))
        new["operation"] = grant.operation
        if grant.scope is not None:
            new["scope"] = grant.scope
        new.update(folder=str(entry.folder), forgets=entry.forgets)
        written.append(new)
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
