"""Opening a project: its identity, its owner and its store (ADR 0003, section 2).

``Projects`` is what a service holds for one data directory. ``open`` registers an existing
folder, with or without ``.isd/``; ``create`` makes a folder for a new project; ``get`` opens
a registered project by the integer v1 clients use; ``locate``, ``forget`` and ``rename``
are the other ``projects.*`` operations. An open project is a :class:`Project`: its registry
entry, its ``project.json``, its store and, when this process owns it, the lock.

**Who writes.** Only the process that holds ``.isd/lock``. Opening a project that someone
else owns gives a read-only project that says who owns it, and writes nothing, not even to
the registry, and the hazard warning waits for an owner to tell. A folder that is not registered here and is owned by someone else is refused
(:class:`~isd_studio.workspace.lock.NotOwner`). Two ``Projects`` in one process conflict
like two processes do; one ``Projects`` opens a folder once and hands out the same object.

**Folder identity** (the ADR's three rules, and what each does on disk). The order of the
writes is chosen so that a crash between any two of them is repeated, not lost, by the
next ``open``:

* *copy*: the registry maps the folder's UUID to another folder that still holds that
  project. The copy gets a new lineage (store), then a new UUID with ``copied_from``
  (``project.json``), then a new integer (registry). A crash after the first leaves the
  folder to be found as a copy again; after the second, it is an unregistered project of
  this installation and is registered with the store's lineage.
* *restore*: the store's lineage is one the registry followed before and left, or the
  registry's own with a revision behind the last one it saw, or the store was deleted and
  made again. A new lineage starts: the store, then the registry.
* *followed*: the store's lineage is one the registry has never heard of. Another
  installation started it (a folder on a share or in a sync client that two computers open in
  turn), or this one did and died before the registry heard. No client of this installation
  saw any of its revisions, so it is followed as it is (``followed``), and the lineage it
  leaves is remembered.
* *move*: the registry maps the UUID to a folder that no longer holds the project. The
  registry row is pointed at the new folder; nothing else changes.
* *another installation's folder*: its UUID stays, this registry issues a new integer, and
  its ``legacy_id`` is ignored. Its lineage is accepted as it is.

``legacy_id`` of this installation's own folder is used when the registry lost the row: the
project is registered again under the integer v1 gave it, if that integer is free.

Nothing in this module reads ``paths.data_directory()``: the data directory is an argument.

**Folders that do not answer** hold up their own project and nothing else. No lock of
``Projects`` is one for all projects while a folder is looked at. A thread takes, outer to
inner: the lock of the *place* (one open of a folder at a time), the *gate* of the project
(open, close and the look that a held one is still ours), then the store's own locks. The
*table* of what is held is locked only to read and change it. Whoever waits for a place or
a gate waits through the folder (:mod:`~isd_studio.workspace.answering`), which turns
them away where it does not answer; a close waits for as long as it takes, and a project
leaves the table only after its close has returned, so that no second store is made beside
a stuck one. The way out of the list, :meth:`Projects.forget`, writes the list first and
leaves the close to a thread.

The module is ``projects``, not ``project``: v1's ``workspace.project`` is a function that
the package exports, and importing a submodule named ``project`` would replace it.
"""

import errno
import logging
import os
import re
import sqlite3
import stat
import sys
import threading
import time
import unicodedata
import uuid as uuidlib
from collections.abc import Callable, Iterator
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final, Literal

from isd_studio import paths
from isd_studio.workspace.answering import (
    LOOK,
    Folder,
    Unanswered,
    folder_of,
    looks,
)
from isd_studio.workspace.hazard import Hazard, detect, uses_network_journal
from isd_studio.workspace.installation import installation_id
from isd_studio.workspace.lock import (
    LOCK_FILE,
    IdentityLock,
    LockFileRefused,
    LockUnavailable,
    NotOwner,
    Owner,
    OwnerLock,
)
from isd_studio.workspace.projectfile import (
    ISD_FOLDER,
    ProjectFileError,
    ProjectInfo,
    create_layout,
    is_link_or_junction,
    leftover_names,
    project_json,
    read_info,
    remove_leftovers,
    update_info,
    write_info,
)
from isd_studio.workspace.registry import (
    Entry,
    FolderTaken,
    Registry,
    RegistryBusy,
    RegistryError,
    RegistryReadOnly,
    UnknownProject,
    same_folder,
)
from isd_studio.workspace.snapshots import Snapshots, job_outputs
from isd_studio.workspace.store import (
    STORE_FILE,
    NeedsMigration,
    NotAStore,
    ProjectStore,
    StoredRevision,
    StoreError,
    StoreHasOtherNames,
    StoreInterrupted,
    StoreLeftHalfClosed,
    StoreReadOnly,
    damaged,
    kept_logs,
    new_lineage,
    peek,
)
from isd_studio.workspace.watcher import Watcher
from isd_studio.workspace.words import WHY_NOT_ADDED, Notice, Said, say, who

__all__ = [
    "Event",
    "Project",
    "ProjectError",
    "ProjectMissing",
    "ProjectTooNew",
    "Projects",
    "RegistryTooNew",
    "folder_name",
    "unique_folder",
]

if TYPE_CHECKING:
    from isd_studio.workspace.migrate import Migrator

log = logging.getLogger(__name__)

Event = Literal[
    "created",
    "registered",
    "reregistered",
    "copied",
    "restored",
    "followed",
    "moved",
    "caught_up",
    "migrated",
]
"""What opening a project had to do about its identity, for a caller that tells the person."""

_FORBIDDEN: Final = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')
_RESERVED: Final = frozenset(
    {"con", "prn", "aux", "nul"}
    | {f"com{n}" for n in range(1, 10)}
    | {f"lpt{n}" for n in range(1, 10)}
)
_NAME_LIMIT: Final = 80
_NAME_BYTES: Final = 200
"""Most bytes of UTF-8 in a folder name that is made from a name. Linux file systems (ext4,
XFS, Btrfs) take 255 bytes in a name, and a number (`` 17``) or an extension may follow."""


class ProjectError(Said, RuntimeError):
    """A project cannot be opened or changed as asked. ``code`` says why, and the text is the
    sentence for the person, which also says whether anything changed (``words.py``)."""

    @classmethod
    def of(cls, error: Said) -> "ProjectError":
        """The same sentence, as an error of a project."""
        return cls(
            error.code,
            name=error.name,
            folder=error.folder,
            detail=error.detail,
            **error.fields,
        )


class ProjectTooNew(ProjectError):
    """The folder was made by a newer Studio and is not registered here."""


class RegistryTooNew(ProjectError):
    """A newer Studio upgraded the project registry past what this Studio may write.

    Projects that are registered open for reading only (``registry_newer``); making,
    renaming, relocating and forgetting a project, and registering a folder, are refused
    with a message that names the newer Studio. Nothing was changed.
    """

    def __init__(self, detail: str) -> None:
        super().__init__("registry_newer", detail=detail)


class ProjectMissing(ProjectError):
    """A registered project's folder is gone; ``locate`` points the registry at it again."""

    def __init__(self, entry: Entry) -> None:
        super().__init__("project_missing", name=entry.name, folder=entry.folder)
        self.entry = entry


class ProjectsFolderMissing(ProjectError):
    """The folder chosen for projects is not there."""


def ready_projects_folder(parent: Path, *, name: str, make: bool) -> None:
    """Have the folder for projects ready for the project ``name``.

    ``make`` says that ``parent`` is Studio's default folder, which is made when it is not
    there. A folder that was chosen is never made: when it is missing, its drive may not be
    connected, and a folder made in its place would be a second, empty one
    (:class:`ProjectsFolderMissing`). A path that is there and is no folder raises
    :class:`OSError`.
    """
    if not make:
        try:
            parent.stat()
        except FileNotFoundError:
            raise ProjectsFolderMissing(
                "projects_folder_missing", name=name, folder=parent
            ) from None
        except OSError:
            pass  # a file in the way, or a folder that may not be looked into: said below
        if parent.is_dir():
            return
    parent.mkdir(parents=True, exist_ok=True)


def _visible(text: str) -> bool:
    """Whether ``text`` has a character that a person can see: not a space, a control or a
    format character (``U+200B`` and its kind make a name that looks blank)."""
    return any(unicodedata.category(c)[0] not in "ZC" for c in text)


def fit_bytes(text: str, limit: int = _NAME_BYTES) -> str:
    """``text`` cut at the last character that keeps it within ``limit`` bytes of UTF-8."""
    if len(text.encode("utf-8")) <= limit:
        return text
    return text.encode("utf-8")[:limit].decode("utf-8", errors="ignore")


def folder_name(name: str) -> str:
    """A folder name for a project name: no separators, no characters Windows refuses, no
    reserved device names, no leading dot, no trailing dot or space, at most 80 characters
    and 200 bytes of UTF-8 (cut on a character, not in the middle of one). A name that has
    no visible character is blank, and so is ``Project``: asked of the name, and again of the
    text that is left when the forbidden characters, the leading dots and the spaces are
    gone, because a dot and a zero-width space leave a folder that cannot be seen. A cut can split an emoji
    sequence joined with ``U+200D``; it is not made to keep one whole."""
    if not _visible(name):  # control characters would become "-", which can be seen
        return "Project"
    text = _FORBIDDEN.sub("-", name).strip().lstrip(".")
    text = fit_bytes(text[:_NAME_LIMIT]).rstrip(". ")
    if not _visible(text) or text.split(".")[0].lower() in _RESERVED:
        return "Project"
    return text


def unique_folder(parent: Path, name: str, registry: Registry) -> Path:
    """Make a new empty folder named after ``name`` in ``parent``; ``Name 2`` if the disk
    or the list of ``registry`` has that name (see :meth:`Registry.free_folders`).

    The folder is made, not just named, so that two processes cannot get the same one.
    """
    parent.mkdir(parents=True, exist_ok=True)
    base = folder_name(name)
    names = (base if n == 1 else f"{base} {n}" for n in range(1, 10_000))
    for path in registry.free_folders(parent, names):
        try:
            path.mkdir()
        except FileExistsError:
            continue
        return path
    raise ProjectError("no_new_folder", name=name, folder=parent)


def _what_to_say_about(folder: Path, error: ProjectFileError) -> str:
    """The code of what the person is told about a ``project.json`` that cannot be read,
    decided by *why* it could not be, so that the sentence says what to do about it.

    - A file that was read and is damaged (not JSON, not an object, a key missing, or not a
      regular file), or one that a crash left half written where there is no hard link to
      write it through: by what is beside it. With no store, which is when ``lstat`` of
      ``studio.sqlite3`` says there is none (``FileNotFoundError``), the folder never became
      a project and its ``.isd`` can go (``setup_unfinished``). With one, the file is
      restored and not deleted (``identity_damaged_keep``).
    - A ``PermissionError``, on the file or on ``.isd/``: the file is whole, this account may
      not read it, and the person is told that and nothing else. A folder whose permissions
      came from another account (a copy from another computer, a restore under another user
      ID) looks exactly like this and holds a real project.
    - ``.isd`` that is not a folder: it may be a file of the person's own. Move it aside.
    - Any other ``OSError``, and an ``lstat`` of the store that fails for another reason:
      nothing is known, so nothing is advised.
    """
    if error.code not in ("identity_damaged", "identity_unread"):
        return error.code
    cause = error.__cause__
    if isinstance(cause, PermissionError):
        return "identity_no_access"
    if isinstance(cause, NotADirectoryError):
        return "isd_not_a_folder"
    if isinstance(cause, OSError):
        return "identity_unread"
    try:
        os.lstat(folder / ISD_FOLDER / STORE_FILE)
    except FileNotFoundError:
        return "setup_unfinished"
    except OSError:
        return "identity_damaged"
    return "identity_damaged_keep"


def _read_identity(folder: Path) -> ProjectInfo | None:
    """``read_info``, with the sentence that says what to do when it cannot be read."""
    try:
        return read_info(folder)
    except ProjectFileError as exc:
        raise ProjectFileError(
            _what_to_say_about(folder, exc),
            folder=folder,
            detail=exc.detail or str(exc.__cause__),
        ) from exc


def _shared_files(folder: Path, *, project_json_too: bool) -> list[str]:
    """The files of ``.isd/`` that have other names on this disk: the store, and
    ``project.json`` when ``project_json_too``.

    A copy of a folder made with hard links shares them, and so one database has two
    journals and a change through one name is a change to the other. The lock file's other
    names are another case, with another advice (``lock.py``).

    ``project_json_too`` is asked only where no one can be writing ``project.json``: the
    first one is made by linking a temporary file to its name, so for the moment between the
    link and the removal it has two names, and a writer holds the owner lock. Those places
    are after this process took the lock and removed the leftovers, and when the lock file
    is refused (no one can then take the lock to write). A temporary name that a killed
    writer left is not another copy: it is not counted there either. The store has no such
    moment: SQLite creates it, it does not link it.
    """
    isd = folder / ISD_FOLDER
    shared = []
    for name, path in (
        ("project.json", project_json(folder)),
        (STORE_FILE, isd / STORE_FILE),
    ):
        if name == "project.json" and not project_json_too:
            continue
        try:
            status = os.lstat(path)
        except OSError:
            continue
        if not stat.S_ISREG(status.st_mode):
            continue
        ours = 0
        if name == "project.json":
            for leftover in leftover_names(folder):
                try:
                    if os.path.samestat(os.lstat(leftover), status):
                        ours += 1
                except OSError:
                    continue
        if status.st_nlink - ours > 1:
            shared.append(name)
    return shared


def _on_a_read_only_disk(folder: Path) -> bool:
    """Whether the disk of ``folder`` is mounted read-only. Windows does not say this way."""
    if sys.platform == "win32":
        return False
    try:
        return bool(os.statvfs(folder).f_flag & os.ST_RDONLY)
    except OSError:
        return False


# How SQLite says that there is no room, as met by filling a small volume: the data cannot
# be written, the log's index cannot be grown (an I/O error of its own), or the log or the
# journal cannot be made. No other I/O error is one: a disk that dropped is not full.
_DISK_REFUSALS: Final = frozenset(
    {"SQLITE_FULL", "SQLITE_IOERR_SHMSIZE", "SQLITE_CANTOPEN"}
)


@contextmanager
def _writing_in(folder: Path) -> Iterator[None]:
    """Say in a sentence that the disk of ``folder`` is full or read-only, at whichever
    write in that folder met it. Only writes in the folder go inside: the list is in
    Studio's data folder, which may be on another disk."""
    try:
        yield
    except OSError as exc:
        if exc.errno not in (errno.ENOSPC, errno.EDQUOT, errno.EROFS):
            raise
        raise ProjectError("cannot_write_disk", folder=folder, detail=str(exc)) from exc
    except sqlite3.OperationalError as exc:  # the same, as SQLite says it
        name = getattr(exc, "sqlite_errorname", "")
        if name not in _DISK_REFUSALS and not name.startswith("SQLITE_READONLY"):
            raise
        raise ProjectError("cannot_write_disk", folder=folder, detail=str(exc)) from exc


def _shares_its_files(folder: Path, names: list[str]) -> ProjectError:
    """The refusal of a folder that shares its files with another copy: the cause, and the
    way out, which is a copy that shares nothing and keeps the folder's name, so that a
    registered project stays the one it is. It says nothing about deleting: a name is the
    same file as the other copy's, and what the person made is in both."""
    listed = " and ".join(f".isd/{name}" for name in names)
    return ProjectError(
        "shared_files", folder=folder, detail=f"{listed}: other names on this disk"
    )


def _left_behind() -> dict[str, Any]:
    """The error of a command whose question was asked in the original of a copied
    folder, as a result keeps it."""
    return {"code": "expired", "message": say("question_copied"), "current": None}


class _Follower:
    """Tells the registry the revision a store has committed, after the commit.

    An owner that opened its project before a newer Studio upgraded the registry past this
    one keeps the project until it closes, and what it writes is safe: the newer Studio
    catches up from the store at its next open. The registry then refuses to be told, and
    that is said once for the project, as a warning, and not at every commit with a
    traceback.
    """

    def __init__(self, registry: Registry, uuid: str, folder: Path) -> None:
        self.registry = registry
        self.uuid = uuid
        self.folder = folder
        self._said = False

    def __call__(self, revision: StoredRevision) -> None:
        try:
            self.registry.note_revision(self.uuid, revision.lineage, revision.rev)
        except RegistryReadOnly as refused:
            if not self._said:
                self._said = True
                log.warning(
                    "%s: a newer Studio upgraded the registry, so revisions of this "
                    "project are no longer reported to it from here (%s); this project "
                    "stays open and writable until it is closed, and the newer Studio "
                    "catches up from the store",
                    self.folder,
                    refused,
                )


class _Refusal:
    """Why this process cannot take the owner lock of a folder."""

    def __init__(
        self,
        reason: str,
        detail: str | None,
        *,
        owned: NotOwner | None = None,
        code: str | None = None,
        fields: dict[str, object] | None = None,
    ) -> None:
        self.reason = reason
        self.code = code or reason
        """The sentence's code, where one reason has more than one."""
        self.fields = fields or {}
        self.detail = detail
        """What was found, for the log."""
        self._owned = owned

    @classmethod
    def owned(cls, refused: NotOwner) -> "_Refusal":
        return cls("not_owner", None, owned=refused)

    @classmethod
    def unwritable(cls, folder: Path, exc: OSError) -> "_Refusal":
        disk = exc.errno == errno.EROFS or _on_a_read_only_disk(folder)
        return cls(
            "read_only_folder",
            f"This account cannot write {folder / ISD_FOLDER} ({exc.strerror or exc})",
            code="read_only_disk" if disk else None,
        )

    @classmethod
    def data_folder(cls, lock_file: Path, exc: OSError) -> "_Refusal":
        """The project's own lock, ``lock_file`` in Studio's data folder, cannot be had."""
        if isinstance(exc, LockFileRefused) and exc.shared:
            return cls(
                "no_lock_data",
                str(exc),
                code="no_lock_data_linked",
                fields={"file": lock_file},
            )
        return cls(
            "no_lock_data", str(exc), fields={"data_folder": lock_file.parent.parent}
        )

    @property
    def owner(self) -> Owner | None:
        return None if self._owned is None else self._owned.owner

    def notice(self, folder: Path, name: str) -> Notice | None:
        """What to tell the person when nobody owns the project, at every open."""
        if self._owned is not None:
            return None
        return Notice(
            self.code, name=name, folder=folder, detail=self.detail, **self.fields
        )

    def error(self, folder: Path, name: str) -> Exception:
        """What to raise for a folder that is not registered here as it is: it cannot be
        registered without writing ``project.json``."""
        if self._owned is not None:
            return NotOwner(
                folder, self._owned.owner, name=name, code="add_open_elsewhere"
            )
        return ProjectError(
            "cannot_add",
            folder=folder,
            detail=self.detail,
            why=WHY_NOT_ADDED[self.code].format(**self.fields),
        )


@dataclass(frozen=True)
class _Asked:
    """What a call for an open says of it, beside the folder."""

    explicit: bool = True
    """Someone asked for this folder, which alone brings a forgotten project back."""
    copy_of: str | None = None
    """The project that the folder was seen to be a copy of, on the way in: that answer
    stays. Asked again, after the original had been moved in between, it would make the
    copy the owner without the lock of the project."""
    noted: int = 0
    """How many projects this service had forgotten when the open began: one that is
    forgotten later stays forgotten."""


class Project:
    """An open project."""

    def __init__(
        self,
        entry: Entry,
        info: ProjectInfo,
        store: ProjectStore,
        lock: OwnerLock | None,
        *,
        hazards: list[Hazard],
        owner: Owner | None,
        events: list[Event],
        warnings: list[Notice],
        reason: str = "not_owner",
        identity: IdentityLock | None = None,
        why: Notice | None = None,
    ) -> None:
        self._why = why
        """What its open said of why it can only be read, when it said something."""
        self.entry = entry
        self.info = info
        self.store = store
        self.kept = Snapshots(entry.folder)
        """What writes the copies of earlier versions in ``.isd/snapshots/``; one for
        all who write, which its lock needs."""
        self.lock = lock
        """The folder's lock, when this process owns the project."""
        self.identity = identity
        """The project's own lock, held with the folder's."""
        self.hazards = hazards
        """Cloud-synced or network folder risks Studio recognised, whether told or not."""
        self.owner_info = owner
        """Who owns the project, when this process does not."""
        self.events = events
        """What opening it did about its identity (a copy got a new UUID, and so on)."""
        self.warnings = warnings
        """What to tell the person: hazard warnings that were new at this open, and why the
        project is open for reading only when that is because nothing could be locked."""
        self._reason = reason
        self.watcher: Watcher | None = None
        """What records the changes in the folder outside Studio's commands, when a
        service that watches holds the project."""

    @property
    def folder(self) -> Path:
        return self.entry.folder

    @property
    def project_id(self) -> int:
        return self.entry.project_id

    @property
    def uuid(self) -> str:
        return self.entry.uuid

    @property
    def owner(self) -> bool:
        """Whether this process owns the project and may write it."""
        return self.lock is not None and self.store.owner

    @property
    def read_only_reason(self) -> str | None:
        """Why this process cannot write the project, or None. Without the owner lock it is
        ``not_owner`` (someone else owns it), ``no_lock`` (the file system cannot hold the
        lock, so nobody can be told apart from an owner), ``read_only_folder`` (this
        account may not write the folder) or ``registry_newer`` (a newer Studio upgraded
        the registry past this one, which then opens no project for writing: one that it
        already owns stays open until it closes, and writes safely); the store's own
        reasons otherwise."""
        if self.lock is None:
            return self._reason
        return self.store.read_only_reason

    def why_read_only(self) -> Notice | None:
        """The sentence that says why this process cannot write the project, or None."""
        reason = self.read_only_reason
        if reason is None:
            return None
        if self._why is not None and reason == self._reason:
            return self._why
        if reason == "not_owner":
            holder = self.owner_info
            if holder is not None:
                return Notice(
                    "open_elsewhere",
                    name=self.entry.name,
                    folder=self.folder,
                    who=who(holder.pid, holder.host),
                )
            code = "read_only_here"
        elif reason in ("replaced", "modified"):
            code = "unreadable_now" if self.store.unreadable else "changed_underneath"
        else:
            code = {"newer": "newer_used_here"}.get(reason, reason)
        return Notice(code, name=self.entry.name, folder=self.folder)

    def watch(self, data_dir: Path) -> None:
        """Start the watcher of a project this process owns. It leaves the Studio data
        directory alone, wherever that is."""
        self.watcher = Watcher(
            self.store,
            self.uuid,
            keep_out=(data_dir,),
            kept=self.kept,
            jobs=job_outputs(data_dir, self.project_id),
        )
        self.watcher.start()

    def close(self) -> None:
        """Stop the watcher, checkpoint the store, then give the project up."""
        try:
            if self.watcher is not None:
                self.watcher.stop()  # it reads and writes the store
            self.store.close()
        finally:
            self._release()

    def release_lock(self) -> None:
        """Release the locks of a project this Studio can only read, and say why it does."""
        self._reason = self.store.read_only_reason or self._reason
        self._release()
        self.lock = self.identity = None

    def _release(self) -> None:
        # The project's lock first: who takes the folder's next must find it free.
        try:
            if self.identity is not None:
                self.identity.release()
        finally:
            if self.lock is not None:
                self.lock.release()

    def set_port(self, port: int) -> None:
        """Say in the locks which port the owning service listens on."""
        for held in (self.lock, self.identity):
            if held is not None:
                held.set_port(port)


def _said_port(project: Project, port: int) -> None:
    try:
        with folder_of(project.folder).call():
            project.set_port(port)
    except Exception:
        log.warning("%s: its lock was not told the port", project.folder, exc_info=True)


def _join(threads: list[threading.Thread], until: float | None) -> None:
    """Wait for the threads, all of them until ``until`` (``time.monotonic``) at the
    latest."""
    for thread in threads:
        thread.join(None if until is None else max(0.0, until - time.monotonic()))


class Projects:
    """The projects of one data directory, as one service holds them."""

    def __init__(
        self,
        data_dir: Path,
        *,
        port: int | None = None,
        detector: Callable[[Path], list[Hazard]] = detect,
        own_run: str | None = None,
        vet: Callable[[Path], None] | None = None,
        watch: bool = False,
    ) -> None:
        """``vet`` is asked of every folder that is about to be opened or made a project
        in, and raises to refuse it: what a preview keeps off the account's own. With
        ``watch``, as a service has it, each project that is held records what changes in
        its folder outside Studio's commands."""
        self.data_dir = data_dir
        self.registry = Registry(data_dir)
        self.installation = installation_id(data_dir)
        self.port = port
        self._detect = detector
        self._own_run = own_run  # what this service's record says of this run, if any
        self._vet = vet
        self._watch = watch
        # Over what follows it, down to ``_migrator``. Nothing is taken, looked at or
        # waited for under it, but for what is put here.
        self._table = threading.Condition()
        self._live: dict[
            int, Project
        ] = {}  # those held: the open ones, and the closing
        self._closing: set[int] = set()
        self._opening = 0  # opens that are under way
        self._gates: dict[str, threading.RLock] = {}  # by the project's UUID
        self._places: dict[str, threading.RLock] = {}  # by folder
        self._forgets = 0  # projects forgotten since this began
        self._forgotten: dict[int, int] = {}  # and at which of those each last was
        self._shut_down = False
        self._lock = threading.Lock()  # one migrator is made
        self._migrator: Migrator | None = None

    # The projects.* operations ---------------------------------------------------------

    def entries(self) -> list[Entry]:
        """The registered projects, forgotten ones excluded."""
        return self.registry.entries()

    def hazards_of(self, folder: Path) -> list[Hazard]:
        """The risks Studio recognises for a place, without making anything there: a window
        asks before it creates a project, so that it can offer another folder first
        (ADR 0003). Best effort: a detector that fails finds nothing."""
        try:
            return self._detect(folder)
        except Exception:  # detection is best effort and never refuses
            log.warning(
                "Could not tell whether %s is synced or on a network",
                folder,
                exc_info=True,
            )
            return []

    def create(self, name: str, parent: Path) -> Project:
        """Make a folder for a new project in ``parent``, which must exist, and open it."""
        name = name.strip()
        if not name:
            raise ValueError("A project name is required")
        self._require_writable_registry()
        into = folder_of(parent)
        into.refuse()
        with into.call():
            parent = parent.resolve()
            if not parent.is_dir():
                raise ProjectError(
                    "folder_is_a_file" if parent.exists() else "parent_missing",
                    folder=parent,
                )
            if self._vet is not None:
                self._vet(parent)  # before anything is made in it
            hazards = self.hazards_of(parent)  # before anything is made
            try:
                folder = unique_folder(parent, name, self.registry)
            except PermissionError as exc:
                raise ProjectError(
                    "parent_not_writable", folder=parent, detail=str(exc)
                ) from exc
            except OSError as exc:
                full = exc.errno in (errno.ENOSPC, errno.EDQUOT)
                code = "no_room_for_a_folder" if full else "no_new_folder"
                raise ProjectError(
                    code, name=name, folder=parent, detail=str(exc)
                ) from exc
        with self._doors(folder) as calls, calls.call():
            try:
                return self._open(folder, name, hazards)
            except NotOwner:
                raise  # another Studio found the new folder and has it
            except BaseException:
                self._take_back(folder)
                raise

    def _take_back(self, folder: Path) -> None:
        """Remove what a :meth:`create` that failed had made, so that no empty folder is
        left to be taken for a project, or to make the next try ``Name 2``.

        Only the files that Studio writes in a new folder go, one by one, and then the two
        folders, each only when it is empty: never a recursive delete. A project that was
        registered before the failure is kept, and so is a folder of which that cannot be
        told.
        """
        isd = folder / ISD_FOLDER
        try:
            if self.registry.by_folder(folder) is not None:
                return
            if is_link_or_junction(isd.lstat()):
                return  # not what create made, and not to be written through
        except FileNotFoundError:
            pass  # the failure came before there was an ``.isd``
        except Exception:
            log.warning("%s is left as it is", folder, exc_info=True)
            return
        database = isd / STORE_FILE
        made = [isd / ".gitignore", isd / LOCK_FILE, project_json(folder), database]
        made += [
            database.with_name(STORE_FILE + end) for end in ("-wal", "-shm", "-journal")
        ]
        try:
            made += leftover_names(folder)
            for path in made:
                path.unlink(missing_ok=True)
        except OSError:
            log.warning("Not all of %s could be removed", isd, exc_info=True)
        for made_folder in (isd, folder):
            try:
                made_folder.rmdir()
            except FileNotFoundError:
                pass
            except OSError:  # not empty: it holds something that Studio did not write
                log.warning("%s is left as it is", made_folder, exc_info=True)

    def open(self, folder: Path) -> Project:
        """Register an existing folder, with or without ``.isd/``, and open it."""
        asked = folder_of(Path(folder))
        asked.refuse()
        with asked.call():
            folder = Path(folder).resolve()
            if not folder.is_dir():
                raise ProjectError(
                    "folder_is_a_file" if folder.exists() else "folder_gone",
                    folder=folder,
                )
        with self._doors(folder) as calls:
            with calls.call():
                uuid, copy = self._seen_in(folder)
            # The gate of a project that is closed here to be opened at this folder is kept
            # until it has been: between the two nothing is to take it for let go.
            again: list[threading.RLock] = []
            try:
                for live in self._moved():
                    # Renamed or replaced while it was open: it still holds the lock of
                    # the folder it was, which may be the one that is being opened. One
                    # that is busy is left as it is.
                    gate = self._gate(live.uuid)
                    if gate.acquire(blocking=False):
                        opened_here = live.uuid == uuid and not copy
                        if opened_here:
                            again.append(gate)
                        try:
                            self._close_live(live.project_id)
                        finally:
                            if not opened_here:
                                gate.release()
                for live in self.held():
                    if same_folder(live.folder, folder):
                        gate = self._gate(live.uuid)
                        with calls.waited(gate), calls.call():
                            if self._still_ours(live):
                                return live
                            if live.uuid == uuid and not copy:
                                gate.acquire()  # ours already, so at once
                                again.append(gate)
                # A copy becomes a project of its own, and is not to wait for the
                # original.
                behind = (
                    nullcontext()
                    if uuid is None or copy
                    else calls.waited(self._gate(uuid))
                )
                with behind, calls.call():
                    return self._open(
                        folder, None, asked=_Asked(copy_of=uuid if copy else None)
                    )
            finally:
                for gate in again:
                    gate.release()

    def _seen_in(self, folder: Path) -> tuple[str | None, bool]:
        """The UUID of the project that ``folder`` says it is, or None, and whether the
        folder is a copy of it: what says whose gate an open of the folder takes."""
        try:
            info = read_info(folder)
        except (ProjectFileError, OSError):
            return None, False  # the open says what is wrong
        if info is None:
            return None, False
        entry = self.registry.by_uuid(info.uuid)
        return info.uuid, self._is_elsewhere(entry, folder, info.uuid)

    def _moved(self) -> list[Project]:
        """The held projects whose lock files are no longer at their paths. A folder that
        does not answer is not said to have moved."""
        held = {project.folder: project for project in self.held()}
        in_place = looks(
            list(held),
            lambda folder: self._locks_in_place(held[folder]),
            # one that is still out answers for the projects it was asked of, and no others
            kind=("in place", *map(id, held.values())),
        )
        return [
            project
            for project, stays in zip(held.values(), in_place, strict=True)
            if stays is False
        ]

    def get(self, project_id: int) -> Project:
        """Open a registered project by its integer ID.

        Raises :class:`~isd_studio.workspace.registry.UnknownProject` for an integer that
        is not registered or was forgotten, :class:`ProjectMissing` when its folder is
        gone, and :class:`~isd_studio.workspace.answering.Unanswered` when its folder does
        not answer.
        """
        known: Project | Entry | None = self._at(project_id)
        if known is None:
            known = self.registry.entry(project_id)
            if known is None or known.forgotten:
                raise UnknownProject(project_id)
        with self._doors(known.folder, known.uuid) as calls, calls.call():
            live = self._at(project_id)
            if live is not None and self._still_ours(live):
                return live
            entry = self.registry.entry(project_id)
            if entry is None or entry.forgotten:
                raise UnknownProject(project_id)
            if not entry.folder.is_dir():
                raise ProjectMissing(entry)
            return self._open(entry.folder, None, asked=_Asked(explicit=False))

    def live(self, project_id: int) -> Project | None:
        """The project as this service holds it open at this moment, or None. Only a
        project it owns is held: one it only reads is opened anew by every :meth:`get`.
        Nothing is checked, opened or waited for, so a caller whose store was closed under
        it can tell whether the project was opened again since."""
        with self._table:
            if project_id in self._closing:
                return None
            return self._live.get(project_id)

    def settled(self, project: Project) -> Project | None:
        """:meth:`live`, once what is being closed or opened behind the doors of
        ``project`` has been: one whose files were replaced is closed and opened again
        there, and is not held between the two. Nothing is opened. Raises
        :class:`~isd_studio.workspace.answering.Unanswered` when its folder does not
        answer."""
        with self._doors(project.folder, project.uuid):
            return self.live(project.project_id)

    def let_go(self, uuid: str) -> bool:
        """Whether the project of ``uuid`` is no longer held and is not about to be held
        again. Asked behind its gate, which a project that is closed to be opened again
        keeps: where that is busy the answer is no, for another time. Nothing is waited
        for."""
        gate = self._gate(uuid)
        if not gate.acquire(blocking=False):
            return False
        try:
            return all(project.uuid != uuid for project in self.held())
        finally:
            gate.release()

    def held(self) -> list[Project]:
        """The projects that this service owns and holds open at this moment. Nothing is
        checked, opened or waited for."""
        with self._table:
            return [
                project
                for project_id, project in self._live.items()
                if project_id not in self._closing
            ]

    def _at(self, project_id: int) -> Project | None:
        """What is held for ``project_id``, one that is closing too."""
        with self._table:
            return self._live.get(project_id)

    def _gate(self, uuid: str) -> threading.RLock:
        with self._table:
            return self._gates.setdefault(uuid, threading.RLock())

    @contextmanager
    def _doors(self, folder: Path, uuid: str | None = None) -> Iterator[Folder]:
        """The lock of the place ``folder`` and, with ``uuid``, the gate of that project,
        for the block; refused where the folder does not answer. Gives the folder's calls,
        which the block's own reading and writing is noted in."""
        calls = folder_of(folder)
        calls.refuse()
        with self._table:
            place = self._places.setdefault(str(folder).casefold(), threading.RLock())
        with calls.waited(place):
            if uuid is None:
                yield calls
                return
            with calls.waited(self._gate(uuid)):
                yield calls

    def use(self, project_id: int) -> Project:
        """Open a project by the integer v1 clients use, migrating it first if it is one
        of version 1.0's that has not been migrated yet.

        This is what a v1 route calls: the first use of a project of version 1.0 copies it
        into a folder (see ``migrate.py``), and every later use opens that folder.
        Listing projects does not migrate them, and ``get`` does not either.
        """
        self._require_running()  # nothing is migrated for a service that has stopped
        migrated = None
        try:
            unregistered = (
                self._at(project_id) is None and self.registry.entry(project_id) is None
            )
        except RegistryBusy as busy:  # nothing has been done yet, and that can be said
            raise RegistryBusy(
                "project_busy", project_id=project_id, detail=busy.detail
            ) from busy
        if unregistered:
            # No lock of this object is held: migrating one project can take a while, and
            # the migration's own lock keeps two callers from building it twice.
            migrated = self._migration().migrate(
                project_id,
                self.migration_parent(),
                make_parent=self.projects_folder_is_the_default(),
            )
        project = self.get(project_id)
        if migrated is not None and migrated.created:
            project.events.append("migrated")
            project.warnings.extend(migrated.warnings)
        return project

    def migration_parent(self) -> Path:
        """The folder version 1.0's projects are migrated into and new projects are made in:
        the one the person chose, else ``ISD_STUDIO_PROJECTS_DIR``, else ``ISD Studio
        Projects`` in the home folder."""
        return self.registry.migration_parent() or paths.projects_directory()

    def projects_folder_is_the_default(self) -> bool:
        """Whether :meth:`migration_parent` is Studio's default folder, which is made when it
        is not there. One that was chosen, in Studio or with ``ISD_STUDIO_PROJECTS_DIR``,
        is never made."""
        return (
            self.registry.migration_parent() is None
            and paths.chosen_projects_directory() is None
        )

    def _migration(self) -> "Migrator":
        from isd_studio.workspace.migrate import Migrator  # which imports this module

        with self._lock:
            if self._migrator is None:
                self._migrator = Migrator(
                    self.data_dir,
                    installation=self.installation,
                    registry=self.registry,
                    detector=self._detect,
                    own_run=self._own_run,
                )
            return self._migrator

    def locate(self, project_id: int, folder: Path) -> Entry:
        """Point a registered project at the folder it was moved to.

        The folder must hold this project (its ``project.json`` has the project's UUID), and
        the folder that is registered must no longer: a project that is still where it was
        has not moved, and one whose folder does not answer is taken to be there still.
        Nothing in either folder changes.
        """
        asked = folder_of(Path(folder))
        asked.refuse()
        with asked.call():
            folder = Path(folder).resolve()
        self._require_writable_registry()
        entry = self.registry.entry(project_id)
        if entry is None:
            raise UnknownProject(project_id)
        with self._doors(folder) as calls:
            with calls.call():
                try:
                    info = _read_identity(folder)
                except ProjectFileError as exc:
                    raise self._identity_error(folder, exc) from exc
                if info is None or info.uuid != entry.uuid:
                    raise ProjectError("wrong_folder", name=entry.name, folder=folder)
                # Asked before the project's gate is taken: what is still where it was
                # keeps its own.
                if not same_folder(entry.folder, folder) and (
                    self._holds(entry.folder, entry.uuid) is not False
                ):
                    raise ProjectError(
                        "still_at_its_folder",
                        name=entry.name,
                        folder=folder,
                        old=entry.folder,
                    )
            with calls.waited(self._gate(entry.uuid)), calls.call():
                self._close_live(project_id)
                try:
                    identity = self._claim(entry.uuid, folder)
                except NotOwner as refused:
                    raise NotOwner(
                        folder,
                        refused.owner,
                        name=entry.name,
                        code="locate_open_elsewhere",
                    ) from refused
                except OSError as exc:  # the open that follows says so, and only reads
                    log.warning(
                        "The lock of project %s cannot be had: %s", project_id, exc
                    )
                    return self.registry.relocate(
                        project_id, folder, forgets=entry.forgets
                    )
                try:
                    return self.registry.relocate(
                        project_id, folder, forgets=entry.forgets
                    )
                finally:
                    identity.release()

    def forget(self, project_id: int) -> Entry:
        """Drop a project's registration; its folder is not touched.

        The list is written first and the project is closed on a thread of its own, which
        is waited for :data:`~isd_studio.workspace.answering.LOOK` seconds: a folder that
        does not answer keeps nobody from taking its project off the list.
        """
        self._require_writable_registry()
        entry = self.registry.forget(project_id)
        with self._table:
            # An open that is under way publishes nothing for it now.
            self._forgets += 1
            self._forgotten[project_id] = self._forgets
            held = project_id in self._live
        if held:
            closing = self._closer(project_id, [])
            closing.join(LOOK)
        return entry

    def rename(self, project_id: int, name: str) -> Project:
        """Rename a project: ``project.json`` first, then the registry's own name.

        v1's ``projects`` row keeps the name v1 gave it: v1 clients never see a rename.

        No actor is passed here and no revision is written. **The caller records who did
        it**: a revision of the project's store with ``made=("label",)`` on the project's
        reference. Without it ``makers`` does not know who set the new name, and after a
        rename back to an earlier name it gives whoever set that one the first time.
        """
        name = name.strip()
        if not name:
            raise ValueError("A project name is required")
        self._require_writable_registry()
        project = self.get(project_id)
        with self._doors(project.folder, project.uuid) as calls:
            project = self.get(project_id)  # behind the doors, so that it stays
            if project.owner_info is not None:
                raise NotOwner(
                    project.folder, project.owner_info, name=project.entry.name
                )
            refused = None if project.owner else project.why_read_only()
            if refused is not None:
                raise ProjectError(
                    refused.code,
                    name=refused.name,
                    folder=refused.folder,
                    detail=refused.detail,
                    **refused.fields,
                )
            with calls.call(), _writing_in(project.folder):
                project.info = update_info(project.folder, name=name)
            project.entry = self.registry.rename(project_id, name)
            return project

    def set_port(self, port: int) -> None:
        """Say which port this service listens on, to the projects it owns and later ones.
        Each project is told on a thread of its own, and all are waited for together."""
        with self._table:
            self.port = port
        told = []
        for project in self.held():
            telling = threading.Thread(
                target=_said_port, args=(project, port), daemon=True
            )
            telling.start()
            told.append(telling)
        _join(told, time.monotonic() + LOOK)

    def close(self) -> None:
        """Close every open project: checkpoint each store and release each lock.

        Each is closed on a thread of its own, so that none waits for another's folder.
        One project that fails to close does not keep the others open and locked: each is
        closed, each failure is logged, and the first one is raised after the last project.
        """
        self._close_all(None)

    def _close_all(self, until: float | None) -> None:
        """:meth:`close`, waiting until ``until`` (``time.monotonic``) at the latest, or
        for as long as it takes. Nothing is left in the table then: what is being opened
        or closed when this begins is waited for too, and closed."""
        failures: list[Exception] = []
        closers: list[threading.Thread] = []
        told: dict[int, Project] = {}  # what a closer was started for
        while True:
            with self._table:
                new = {
                    project_id: project
                    for project_id, project in self._live.items()
                    if told.get(project_id) is not project
                }
                if not new:
                    if not self._live and not self._opening:
                        break
                    left = None if until is None else until - time.monotonic()
                    if left is not None and left <= 0:
                        break
                    self._table.wait(left)
                    continue
            told.update(new)
            closers += [self._closer(project_id, failures) for project_id in new]
        _join(closers, until)  # each has said what failed once it has ended
        with self._table:
            left_open = [project.folder for project in self._live.values()]
        if left_open:
            log.warning(
                "Not closed, because their folders do not answer: %s",
                ", ".join(map(str, left_open)),
            )
        if failures:
            raise failures[0]

    def _closer(self, project_id: int, failures: list[Exception]) -> threading.Thread:
        """A thread that closes what is held for ``project_id``, started. What it raises
        is logged and added to ``failures``."""

        def close() -> None:
            try:
                self._close_live(project_id)
            except Exception as exc:
                log.exception("Project %s could not be closed cleanly", project_id)
                failures.append(exc)

        closing = threading.Thread(target=close, name="isd-close", daemon=True)
        closing.start()
        return closing

    def _still_ours(self, live: Project) -> bool:
        """Whether the open project may be handed out again. It is closed when the list no
        longer says that this folder is this project (another service forgot it or pointed it
        elsewhere), and when its store was replaced or overwritten behind its owner (a backup
        restored over it): that one writes nothing more, and the next open looks at the folder
        again, finds the restore by its lineage and revision, and starts a new lineage.

        The caller holds the project's gate and notes this in its folder's calls."""
        entry = self.registry.entry(live.project_id)
        if (
            entry is not None
            and not entry.forgotten
            # no answer closes nothing: it is raised, and the project stays as it is
            and same_folder(
                entry.folder, live.folder, answer_from=(entry.folder, live.folder)
            )
            and self._locks_in_place(live)
            and live.store.check() in (None, "newer")
        ):
            return True
        self._close_live(live.project_id)
        return False

    @staticmethod
    def _locks_in_place(live: Project) -> bool:
        """Whether the lock files that an open project holds are still the ones at their
        paths. A folder that was renamed or replaced took its own along; a lock file in
        Studio's data folder that someone deleted guards nothing, since another Studio can
        make a new one and own the same project."""
        return all(
            lock is None or lock.in_place() for lock in (live.lock, live.identity)
        )

    def _is_elsewhere(self, entry: Entry | None, folder: Path, uuid: str) -> bool:
        """Whether the list has the project ``uuid`` at another folder that still holds it,
        which makes ``folder`` a copy of it.

        A copy is given a new identity, so this is not guessed: where either folder does
        not answer, :class:`~isd_studio.workspace.answering.Unanswered` names it. The
        listed one may be ``folder`` itself under a path that has gone stale."""
        if entry is None or entry.forgotten:
            return False
        if same_folder(entry.folder, folder, answer_from=(entry.folder, folder)):
            return False
        held = self._holds(entry.folder, uuid)
        if held is None:
            raise Unanswered("folder_not_answering", entry.folder, 15)
        return held

    def _identity_error(self, folder: Path, error: ProjectFileError) -> ProjectError:
        """What to say of a ``project.json`` that cannot be read. For a damaged one of a
        folder that the list has, with the database of that project in it, deleting it is
        safe: Studio writes it again from the list."""
        if error.code == "identity_damaged_keep":
            entry = self.registry.by_folder(folder)
            if entry is not None and self._is_its_database(folder, entry):
                return ProjectError(
                    "identity_damaged_listed",
                    name=entry.name,
                    folder=folder,
                    detail=error.detail,
                )
        return ProjectError.of(error)

    def _is_its_database(self, folder: Path, entry: Entry) -> bool:
        """Whether the database in ``folder`` is of a lineage that the list has followed for
        ``entry``. A folder can hold another project than the one the list has at its place,
        as after two folders are renamed, and writing ``project.json`` from the list would
        then give that project the other's UUID and number."""
        try:
            found = peek(folder)
        except (StoreError, OSError):
            return False
        return found is not None and self.registry.followed(
            entry.project_id, found.lineage
        )

    def _claim(self, uuid: str, folder: Path) -> IdentityLock:
        """Take the lock of the project ``uuid``, for the folder that is it here. Raises
        :class:`NotOwner` when another service holds it, and ``OSError`` when it cannot be
        told."""
        identity = IdentityLock(self.data_dir, uuid, folder)
        identity.acquire(port=self.port)
        return identity

    def shutdown(self, until: float | None = None) -> None:
        """Close every open project for good, as a service that stops does: nothing is
        opened afterwards. :meth:`close` releases the projects and a later call opens them
        again, which a request that is still on a thread would do behind the service.

        ``until`` (``time.monotonic``) is when to stop waiting for them; what is not
        closed by then is named in the log."""
        with self._table:
            self._shut_down = True
        self._close_all(until)

    def _require_running(self) -> None:
        if self._shut_down:
            raise ProjectError("studio_closing")

    def _close_live(self, project_id: int) -> None:
        """Close the held project, if there is one, under its gate, which is waited for
        as long as it takes."""
        project = self._at(project_id)
        if project is None:
            return
        with self._gate(project.uuid):
            with self._table:
                if self._live.get(project_id) is not project:
                    return  # another has closed it meanwhile
                self._closing.add(project_id)
            try:
                with folder_of(project.folder).call():
                    project.close()
            finally:
                # Only now: until the close has returned, no second store is made.
                with self._table:
                    self._closing.discard(project_id)
                    if self._live.get(project_id) is project:
                        del self._live[project_id]
                    self._table.notify_all()

    # Opening -----------------------------------------------------------------------

    def _require_writable_registry(self) -> None:
        refusal = self.registry.read_only()
        if refusal is not None:
            raise RegistryTooNew(str(refusal)) from refusal

    def _open(
        self,
        folder: Path,
        name: str | None,
        hazards: list[Hazard] | None = None,
        *,
        asked: _Asked = _Asked(),
    ) -> Project:
        """Open the folder, and hold the project where this process owns it. The caller is
        behind the folder's doors."""
        with self._table:  # with what ``shutdown`` marks
            self._require_running()
            self._opening += 1
            noted, port = self._forgets, self.port
        try:
            project = self._open_and_say(
                folder, name, hazards, replace(asked, noted=noted)
            )
            if project.lock is not None:  # only an owned project is kept open
                self._publish(project, noted, port)
            return project
        finally:
            with self._table:
                self._opening -= 1
                self._table.notify_all()

    def _publish(self, project: Project, noted: int, port: int | None) -> None:
        """Hold the project that was opened, unless the service has begun to stop or the
        project was forgotten since the open began (``noted``): then it is closed."""
        if self._watch:  # only a project that holds the owner lock gets this far
            project.watch(self.data_dir)  # before it can be closed, which stops it
        with self._table:
            stopped = self._shut_down
            forgotten = self._forgotten.get(project.project_id, 0) > noted
            if not stopped and not forgotten:
                self._live[project.project_id] = project
                self._table.notify_all()  # a close that is under way closes it too
            now = self.port
        if stopped or forgotten:
            project.close()
            self._require_running()
            raise UnknownProject(project.project_id)
        if now is not None and now != port:  # said while the open was under way
            project.set_port(now)

    def _open_and_say(
        self,
        folder: Path,
        name: str | None,
        hazards: list[Hazard] | None,
        asked: _Asked,
    ) -> Project:
        """:meth:`_open_folder`, with a sentence for whatever refuses."""
        if self._vet is not None:
            self._vet(folder)
        try:
            return self._open_folder(folder, name, hazards, asked)
        except ProjectFileError as exc:
            log.warning("%s: %s", folder, exc.detail or exc)
            raise self._identity_error(folder, exc) from exc
        except StoreHasOtherNames as exc:  # a reader's or an owner's, whichever met it
            raise _shares_its_files(
                folder,
                _shared_files(folder, project_json_too=False) or [STORE_FILE],
            ) from exc
        except RegistryReadOnly as exc:
            # Upgraded by a newer Studio between the check and the write.
            raise RegistryTooNew(str(exc)) from exc
        except (ProjectError, StoreReadOnly, UnknownProject, FolderTaken):
            raise  # already said
        except StoreError as exc:
            log.warning("%s: %s", folder, exc)
            code = "store_unusable"
            if isinstance(exc, NotAStore):
                code = "store_damaged"
            elif isinstance(exc, StoreInterrupted | StoreLeftHalfClosed):
                code = "store_interrupted"
            raise ProjectError(code, folder=folder, detail=str(exc)) from exc
        except RegistryError as exc:  # another Studio registered it in between
            raise ProjectError(
                "cannot_add",
                folder=folder,
                detail=str(exc),
                why=WHY_NOT_ADDED["at_the_same_moment"],
            ) from exc

    def _open_folder(
        self,
        folder: Path,
        name: str | None,
        hazards: list[Hazard] | None,
        asked: _Asked,
    ) -> Project:
        info = _read_identity(folder)
        if info is not None and info.newer:
            return self._open_newer(folder, info)
        if hazards is None:
            hazards = self.hazards_of(folder)
        newer_registry = self.registry.read_only()
        if newer_registry is not None:
            # Nothing can be registered, moved or followed, so nothing is owned: the project
            # is read if it is registered here as it is, and the person is told why.
            return self._open_reader(
                folder, hazards, _Refusal("registry_newer", str(newer_registry))
            )
        if info is None:
            try:
                create_layout(folder)
            except PermissionError as exc:
                raise ProjectError(
                    "cannot_write_folder", folder=folder, detail=str(exc)
                ) from exc
            except OSError as exc:
                raise ProjectError(
                    "cannot_write_disk", folder=folder, detail=str(exc)
                ) from exc
        isd = folder / ISD_FOLDER
        if not os.access(isd, os.W_OK | os.X_OK):
            # The lock file may be writable and the folder not: the store needs the folder
            # for its journal, so an owner could not commit.
            refusal = _Refusal.unwritable(
                folder, PermissionError(errno.EACCES, "the folder is not writable")
            )
            return self._open_reader(folder, hazards, refusal)
        shared = _shared_files(folder, project_json_too=False)
        if shared:  # before the lock is touched: nothing is written for a refusal
            raise _shares_its_files(folder, shared)
        lock = OwnerLock(folder)
        try:
            lock.acquire(port=self.port)
        except NotOwner as refused:
            return self._open_reader(folder, hazards, _Refusal.owned(refused))
        except LockUnavailable as unavailable:
            return self._open_reader(
                folder, hazards, _Refusal("no_lock", str(unavailable))
            )
        except LockFileRefused as refused:
            if refused.shared:
                # The lock file alone has other names (a tool that links identical files),
                # or the whole folder does (a copy made with hard links): the second needs
                # other advice, and deleting the lock is no part of it.
                shared = _shared_files(folder, project_json_too=True)
                if shared:
                    raise _shares_its_files(folder, shared) from refused
            raise ProjectError.of(refused) from refused
        except NotADirectoryError as exc:
            raise ProjectError("isd_not_a_folder", folder=folder) from exc
        except OSError as exc:
            if isinstance(exc, PermissionError) or exc.errno == errno.EROFS:
                return self._open_reader(
                    folder, hazards, _Refusal.unwritable(folder, exc)
                )
            log.warning("%s: %s", folder / ISD_FOLDER / LOCK_FILE, exc)
            raise ProjectError("lock_unusable", folder=folder, detail=str(exc)) from exc
        try:
            project = self._open_owner(folder, lock, name, hazards, asked)
        except BaseException:
            lock.release()
            raise
        if isinstance(project, _Refusal):
            lock.release()
            return self._open_reader(folder, hazards, project)
        if not project.store.owner:
            # A store that a newer Studio made: this one writes nothing here, and holding the
            # lock would leave a newer Studio on this computer with nothing but a read.
            project.release_lock()
            if project.read_only_reason == "newer":
                notice = Notice("newer", name=project.entry.name, folder=folder)
                log.warning("%s: %s (its store)", folder, notice)
                project.warnings.append(notice)
                project._why = notice  # one state, one sentence
        return project

    def _open_newer(self, folder: Path, info: ProjectInfo) -> Project:
        """A folder a newer Studio made: read it if it is registered, never write it."""
        entry = self.registry.by_uuid(info.uuid)
        if entry is None or entry.forgotten or not same_folder(entry.folder, folder):
            raise ProjectTooNew(
                "newer_folder", folder=folder, detail=f"format {info.format}"
            )
        store = ProjectStore.open_reader(folder)
        notice = Notice("newer", name=entry.name, folder=folder)
        log.warning("%s: %s (format %s)", folder, notice, info.format)
        return Project(
            entry,
            info,
            store,
            None,
            hazards=[],
            owner=None,
            events=[],
            warnings=[notice, *self._left_behind(folder, entry.name)],
            reason="newer",
            why=notice,
        )

    def _open_reader(
        self, folder: Path, hazards: list[Hazard], refusal: "_Refusal"
    ) -> Project:
        """Read the folder if it is registered here as it is, when this process cannot own
        it: someone else does (``not_owner``), its file system cannot hold the lock
        (``no_lock``), or this account may not write it (``read_only_folder``). Nothing is
        written, and when nobody owns it the project's warnings say why, at every open."""
        info = read_info(folder)
        entry = None if info is None else self.registry.by_uuid(info.uuid)
        if (
            info is None
            or entry is None
            or entry.forgotten
            or not same_folder(entry.folder, folder)
        ):
            raise refusal.error(folder, "" if info is None else info.name)
        try:
            store = ProjectStore.open_reader(folder)
        except NeedsMigration as exc:  # only an owner upgrades it
            raise ProjectError(
                "needs_update" if refusal.owner is None else "older_elsewhere",
                name=entry.name,
                folder=folder,
                detail=str(exc),
            ) from exc
        warnings: list[
            Notice
        ] = []  # a reader writes nothing, the registry's flag included
        notice = refusal.notice(folder, entry.name)
        if notice is not None:
            warnings.append(notice)
            log.warning("%s: %s (%s)", folder, notice, refusal.detail)
        warnings += self._left_behind(folder, entry.name)
        return Project(
            entry,
            info,
            store,
            None,
            hazards=hazards,
            owner=refusal.owner,
            events=[],
            warnings=warnings,
            reason=refusal.reason,
            why=notice,
        )

    def _open_owner(
        self,
        folder: Path,
        lock: OwnerLock,
        name: str | None,
        hazards: list[Hazard],
        asked: _Asked,
    ) -> "Project | _Refusal":
        """Open the folder as its owner; the caller holds its lock.

        The owner also holds the lock of the project the folder is, or is about to become.
        When that one cannot be had, nothing is written and the refusal is returned: the
        folder is then read, as when its own lock cannot be had. A folder that is a copy, of
        a project that is still where it was or that another service has open, becomes a
        project of its own.
        """
        remove_leftovers(folder)
        shared = _shared_files(folder, project_json_too=True)  # we hold the lock
        if shared:
            raise _shares_its_files(folder, shared)
        info = read_info(folder)  # again, now that the project is ours
        if info is not None and info.newer:
            raise ProjectTooNew("newer_folder", folder=folder)
        here = self.registry.by_folder(folder)
        if info is not None and here is not None and here.uuid != info.uuid:
            raise ProjectError(
                "other_project_here",
                name=here.name,
                folder=folder,
                detail=f"project {here.project_id} was registered here",
            )
        known = info.uuid if info is not None else None
        if known is None and here is not None:
            known = here.uuid
        original: tuple[str, str] | None = None  # the UUID and name this is a copy of
        identity: IdentityLock | None = None
        if known is not None:
            held_by: NotOwner | None = None
            cannot: OSError | None = None
            entry = self.registry.by_uuid(known)
            # A folder that the list shows to be a copy needs no lock of the original's,
            # and taking it would shut out a service that opens the original just then.
            # That answer stays: asked again, after the original had been moved in between,
            # it made the copy the owner without the lock of the project.
            if entry is not None and (
                known == asked.copy_of or self._is_elsewhere(entry, folder, known)
            ):
                original = (known, entry.name)
            else:
                try:
                    identity = self._claim(known, folder)
                except NotOwner as refused:
                    held_by = refused
                except OSError as exc:
                    cannot = exc
                # What decides is read now: a locate has to hold the lock to move an
                # entry, so what is read with it stays.
                try:
                    entry = self.registry.by_uuid(known)
                    elsewhere = entry is not None and self._is_elsewhere(
                        entry, folder, known
                    )
                except BaseException:  # or the lock is held until the service stops
                    if identity is not None:
                        identity.release()
                    raise
                if entry is not None and elsewhere:
                    original = (known, entry.name)
                    if identity is not None:
                        identity.release()
                        identity = None
                elif cannot is not None:
                    lock_file = IdentityLock(self.data_dir, known, folder).path
                    return _Refusal.data_folder(lock_file, cannot)
                elif held_by is not None:
                    if info is None or (
                        entry is not None
                        and same_folder(entry.folder, folder, answer_from=(folder,))
                    ):
                        return _Refusal.owned(held_by)
                    original = (known, info.name if entry is None else entry.name)
        # A database that is new at this path, to this installation: a copy, one that was
        # moved or brought from another computer, or one without its project.json. Such a
        # database may have been copied while it was written, so it is checked before
        # anything is written or registered.
        try:
            entry = None if known is None else self.registry.by_uuid(known)
            arrived = entry is None or not same_folder(entry.folder, folder)
            if (original is not None or arrived) and damaged(folder):
                if original is None:  # nothing says that it is a copy of anything
                    raise ProjectError("database_damaged", folder=folder)
                raise ProjectError("copy_damaged", name=original[1], folder=folder)
            if original is None and known is not None:  # a copy gets a log of its own
                self._refuse_another_projects_database(folder, entry)
        except BaseException:
            if identity is not None:
                identity.release()
            raise
        if identity is None:
            new = str(uuidlib.uuid4())
            try:
                identity = self._claim(new, folder)
            except OSError as exc:
                lock_file = IdentityLock(self.data_dir, new, folder).path
                return _Refusal.data_folder(lock_file, exc)
        try:
            return self._own(
                folder, lock, name, hazards, info, here, identity, original, asked
            )
        except BaseException:
            identity.release()
            raise

    def _refuse_another_projects_database(
        self, folder: Path, entry: Entry | None
    ) -> None:
        """Refuse a folder that ``project.json``, or the list, says is one project while its
        database is another's that the list knows. It would be taken for a restore, and give
        the one project's name and number to the other's work without a word."""
        found = peek(folder)
        if found is None or (
            entry is not None
            and (
                found.lineage == entry.lineage
                or self.registry.followed(entry.project_id, found.lineage)
            )
        ):
            return
        other = self.registry.whose_lineage(
            found.lineage, besides=None if entry is None else entry.project_id
        )
        if other is not None:
            raise ProjectError(
                "another_projects_database",
                name=other.name,
                folder=folder,
                detail=f"its lineage is project {other.project_id}'s",
            )

    def _own(
        self,
        folder: Path,
        lock: OwnerLock,
        name: str | None,
        hazards: list[Hazard],
        info: ProjectInfo | None,
        here: Entry | None,
        identity: IdentityLock,
        original: tuple[str, str] | None,
        asked: _Asked,
    ) -> Project:
        """Write what opening the folder has to write, with both locks held."""
        events: list[Event] = []
        made_store = peek(folder) is None  # no store yet, or an empty file a crash left
        if info is None:
            with _writing_in(folder):
                if here is not None:  # registered, and the person deleted project.json
                    info = write_info(
                        folder,
                        uuid=here.uuid,
                        name=here.name,
                        installation=self.installation,
                    )
                else:
                    if not made_store:
                        self._separate_store(folder, lock, hazards, identity.uuid)
                    info = write_info(
                        folder,
                        uuid=identity.uuid,
                        name=name or folder.name,
                        installation=self.installation,
                    )
                    events.append("created")
        follower = _Follower(
            self.registry, info.uuid if original is None else identity.uuid, folder
        )
        with _writing_in(folder):
            store = ProjectStore.open_owner(
                folder,
                lock,
                network=uses_network_journal(hazards),
                on_commit=follower,
            )
        try:
            if original is None:
                entry = self._settle(folder, info, store, events, made_store, asked)
            else:
                entry, info = self._copied(folder, original, identity.uuid, store)
                events.append("copied")
        except BaseException:
            store.close()
            raise
        follower.uuid = entry.uuid
        if info.name != entry.name and store.owner:
            entry = self.registry.rename(entry.project_id, info.name)
        return Project(
            entry,
            info,
            store,
            lock,
            hazards=hazards,
            owner=None,
            events=events,
            warnings=[
                *self._warn(entry, hazards),
                *self._left_behind(folder, entry.name),
            ],
            identity=identity,
        )

    def _left_behind(self, folder: Path, name: str) -> list[Notice]:
        """The warning that a close set a log aside here: at every open while the file is
        kept, because it is the only sign the person gets of changes that are not there."""
        kept = kept_logs(folder)
        if not kept:
            return []
        notice = Notice("log_kept", name=name, folder=folder, file=kept[-1].name)
        log.warning("%s: %s", folder, notice)
        return [notice]

    def _separate_store(
        self, folder: Path, lock: OwnerLock, hazards: list[Hazard], uuid: str
    ) -> None:
        """Give a store that has no ``project.json`` a lineage of its own, first.

        Studio writes ``project.json`` before it makes a store, so a store that is here
        without one, in a folder this registry does not know, came from somewhere else: a
        copy to which the file did not come along, or a person who deleted it. Registering
        it with the store's lineage would give a copy the original's, and a version would
        then name two states. The new project gets its own; a crash after this and before
        ``project.json`` repeats the step.
        """
        store = ProjectStore.open_owner(
            folder, lock, network=uses_network_journal(hazards)
        )
        try:
            if not store.owner:
                raise ProjectError("newer_no_identity", folder=folder)
            store.set_lineage(new_lineage())
            store.readdress(uuid)
            store.leave_behind(_left_behind())
        finally:
            store.close()

    def _settle(
        self,
        folder: Path,
        info: ProjectInfo,
        store: ProjectStore,
        events: list[Event],
        made_store: bool,
        asked: _Asked,
    ) -> Entry:
        """Make the registry say that this folder is the project its ``project.json`` says:
        a folder that is no copy."""
        entry = self.registry.by_uuid(info.uuid)
        if entry is None:
            return self._register(folder, info, store, events)
        with self._table:
            since = self._forgotten.get(entry.project_id, 0) > asked.noted
        if since:  # forgotten after this open began, which is not to bring it back
            raise UnknownProject(entry.project_id)
        if same_folder(entry.folder, folder):
            if entry.forgotten:
                if not asked.explicit:  # forgotten, and only its number was asked for
                    raise UnknownProject(entry.project_id)
                entry = self.registry.relocate(
                    entry.project_id, folder, forgets=entry.forgets
                )
                events.append("reregistered")
            return self._reconcile(entry, store, events, made_store)
        entry = self.registry.relocate(entry.project_id, folder, forgets=entry.forgets)
        events.append("moved")
        return self._reconcile(entry, store, events, made_store)

    def _register(
        self, folder: Path, info: ProjectInfo, store: ProjectStore, events: list[Event]
    ) -> Entry:
        """A folder the registry has never seen, or whose registration was lost."""
        lineage, rev = store.lineage, store.rev
        entry = None
        ours = info.installation == self.installation and info.legacy_id is not None
        # A move from version 1.0 that did not finish keeps its marker. Only the move
        # registers such a folder, after asking whether version 1.0's data has changed.
        if ours and not os.path.lexists(folder / ISD_FOLDER / "migrating.json"):
            assert info.legacy_id is not None
            try:  # the integer v1 gave it, if it is still free
                entry = self.registry.adopt(
                    info.legacy_id, info.uuid, folder, lineage, rev
                )
            except RegistryError:
                entry = None
        if entry is None:
            entry = self.registry.new_project(
                info.name, info.uuid, folder, lineage, rev
            )
        if "created" not in events:
            events.append("registered")
        return entry

    def _reconcile(
        self, entry: Entry, store: ProjectStore, events: list[Event], made_store: bool
    ) -> Entry:
        """Compare the store with what the registry saw: follow a lineage it has never
        seen, and start a new one if the store was restored."""
        lineage, rev = store.lineage, store.rev
        if (
            lineage != entry.lineage
            and not made_store
            and not self.registry.followed(entry.project_id, lineage)
        ):
            # Another installation started this lineage, or this one did and died before
            # the registry heard: no client here saw any of its revisions.
            if not store.owner:
                return entry
            # A copy that stopped before project.json got its UUID, and is this project now.
            with _writing_in(entry.folder):
                store.readdress(entry.uuid)
            events.append("followed")
            return self.registry.set_lineage(entry.project_id, lineage, rev)
        if lineage != entry.lineage or rev < entry.last_rev:
            if not store.owner:
                return entry  # read-only: it cannot start a lineage, and says nothing
            fresh = new_lineage()
            with _writing_in(entry.folder):
                store.set_lineage(fresh)
            events.append("restored")
            return self.registry.set_lineage(entry.project_id, fresh, rev)
        if (
            rev > entry.last_rev
        ):  # a crash after the commit, before the registry heard of it
            self.registry.note_revision(entry.uuid, lineage, rev)
            events.append("caught_up")
            return self.registry.entry(entry.project_id) or entry
        return entry

    def _copied(
        self,
        folder: Path,
        original: tuple[str, str],
        uuid: str,
        store: ProjectStore,
    ) -> tuple[Entry, ProjectInfo]:
        """The folder is a copy of a project this registry has: make it a new project,
        ``uuid``."""
        original_uuid, original_name = original
        if not store.owner:
            raise ProjectError("newer_copy", name=original_name, folder=folder)
        fresh = new_lineage()
        with _writing_in(folder):
            store.set_lineage(fresh)  # 1. the log: no revision names two states
            store.readdress(uuid)  # and what the state refers to
            store.leave_behind(_left_behind())
            info = update_info(  # 2. the folder
                folder,
                uuid=uuid,
                copied_from=original_uuid,
                legacy_id=None,
                installation=self.installation,
            )
        entry = self.registry.new_project(  # 3. the registry, with a new integer
            info.name, uuid, folder, fresh, store.rev
        )
        return entry, info

    @staticmethod
    def _holds(folder: Path, uuid: str) -> bool | None:
        """Whether ``folder`` still holds the project ``uuid``; None where it does not
        answer. An unreadable ``project.json`` counts as holding it: a copy is the safer
        mistake."""

        def holds(folder: Path) -> bool:
            try:
                if not folder.is_dir():
                    return False
                found = read_info(folder)
            except (ProjectFileError, OSError):
                return True
            return found is not None and found.uuid == uuid

        [found] = looks([folder], holds, kind=("holds", uuid))
        return found

    def _warn(self, entry: Entry, hazards: list[Hazard]) -> list[Notice]:
        """The hazard warnings that are new, logged and remembered: once per project."""
        if not hazards or entry.hazard_warned:
            return []
        notices = [hazard.notice(entry.folder, entry.name) for hazard in hazards]
        for hazard, notice in zip(hazards, notices, strict=True):
            log.warning("Project %s (%s): %s", entry.project_id, hazard.name, notice)
        self.registry.mark_warned(entry.project_id)
        return notices
