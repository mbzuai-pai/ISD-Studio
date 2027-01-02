"""The project store: ``.isd/studio.sqlite3`` (ADR 0003, sections 2, 3 and 5).

One service owns a project (``lock.py``) and writes its store; any other process reads it.
A ``studio.sqlite3`` that has other names on the disk (a folder copied with hard links) is
refused, to the owner and to a reader, before anything is written: one database with two
journals is one of the ways SQLite lists to corrupt it.
:meth:`ProjectStore.open_owner` needs the held :class:`~isd_studio.workspace.lock.OwnerLock`,
:meth:`ProjectStore.open_reader` opens read-only and never changes the file.

**What it holds.** ``meta`` (the lineage, the schema's compatibility, ``state_rev``);
``revisions``, the log, which is never truncated or changed; ``commands``, the result of
every command, which a retry replays as stored; ``state``, the workspace state with one
row for each top-level key. Later issues add tables (datasets, artifacts, labels,
selections, marks, the agent session index) as numbered migrations.

**An older Studio never erases what a newer one wrote.** Rows are updated by column and
stored JSON by key: ``state`` has a row for each key, so changing ``focus`` leaves
``selection`` and ``marks`` byte for byte, and a row for a key this Studio does not know
stays. Inside a key an operation edits the parsed JSON (:meth:`StateChange.edit`), never a
protocol model, which would drop the fields it does not know. Every migration says the
lowest schema version that may still write once it is applied (``writers_from``). A Studio
whose schema is lower opens the project read-only and says why, so it cannot insert a row
that lacks a column it has never heard of.

**Replacement.** Inside each write transaction (after ``BEGIN IMMEDIATE``, so that nothing
slips between the check and the write) the owner checks that the file at the path is the one
it opened (device and inode), that nothing wrote into it, and that no other connection has
committed to it (``PRAGMA data_version`` does not change for the connection's own commits).
"Nothing wrote into it" is a size and a modification time that only the owner's own writes
change; when they differ, the file is compared with what the owner kept from its last write
(the SHA-256 of all of it in WAL mode, a page's worth with a rollback journal; see below).
In WAL mode the owner's only write to the file is its checkpoint, and the owner
makes its own: SQLite's automatic checkpoint is off, the owner checkpoints with truncation
(it waits 50 ms for the readers that are inside the log when it starts, and not for one that
holds an older snapshot) when the log has grown by 1,000 pages, and it takes the stamp
and the digest again after any checkpoint that moved a frame, whatever the stamp says: a file
system whose times count whole seconds does not move them for a write. Just before a
checkpoint it looks for a replaced file and writes nothing into one; a write that lands
between that look and the checkpoint is taken in as the owner's, which no check can prevent.
A reader's snapshot can keep a checkpoint from finishing: the next try waits until the log has
grown by another 1,000 pages, so one reader does not cost a checkpoint, and a read of the
whole store, at every commit. With a rollback journal every commit writes the file, so the
owner takes the stamp again after each commit and keeps, instead of a hash of the file, its
header's fingerprint: the change counter, the page count, the size of the file and the SHA-256
of page 1. Another copy of the store differs in the counter, and a file cut or extended
differs in the size. **A write that leaves page 1 and the size as they were is not seen**,
whatever it wrote: a twin (a copy of the same project that made as many commits since)
written over the owner's, or pages 2 onwards of an older copy written in place
(:func:`_header_fingerprint` has the measured cases). The same bytes with new times are a
``touch``, which a sync client or a backup tool does: the stamp is taken again and the owner
goes on. The stamp is the size, the modification time and the change time, and a difference in
any of them is a reason to compare, not a verdict: an extended attribute, a permission or a
touch changes the times and not the bytes. The change time catches an overwrite that keeps the
size and puts the modification time back, which no program can do to the change time where it
is finer than a second; on HFS+ it counts whole seconds, and an overwrite in the same second
as the owner's last write is not seen there. (On Windows ``st_ctime`` is the creation time,
which a write does not change, and there it is no help.) Other bytes, another file at the
path, or none, and a lock that is no longer
held make the owner write nothing more and report the project read-only
(:class:`StoreReadOnly`); it can still read. When a file that was replaced is closed, the
owner's ``-wal`` is copied aside first (``studio.sqlite3-wal.replaced-<UTC time>``, before
any other connection is made: SQLite deletes the log when a new connection first reads a
database of no pages, which an owner's reads do not do, as they refuse a file with no
content) and never checkpointed into it: a snapshot is held across the close so that SQLite,
which checkpoints when its last connection closes, does not; where the restored file and the
log cannot be read together (it has more pages than the owner's) no snapshot can be held, and
the log is emptied instead. A file that could not be read is looked at again at the close,
and closes as normal if it can be read and is the owner's. An owner that is killed after a
restore cannot do this, and the next one sets the log aside if a kept copy has its bytes
(:class:`StoreLeftHalfClosed`). A reader of
another process that has the deleted ``-shm`` mapped keeps a stale index until it connects again
(``ProjectStore``'s readers connect for each call).

**Commands.** A command's result is stored with the revision it made, in the same
transaction (:meth:`Transaction.save_command`), also for one that waited for approval. A
second use of an ID raises :class:`CommandExists`; the caller reads the stored command and
replays it.

**Threads.** One lock serialises the owner's writes and holds SQLite's write lock for the
caller's whole block of :meth:`ProjectStore.transaction` or
:meth:`ProjectStore.change_state`: prepare outside the block and do no slow work inside it.
Reads use their own connections: under WAL they do not wait for it, and in the rollback
journal of a network folder a read waits for a write that is in progress.

**Journal.** WAL, so that readers do not wait. A project in a folder that Studio recognises
as a network file system uses a rollback journal instead. Both use ``synchronous=FULL``: a
power cut must not drop a commit whose revision number is then issued again under the
same lineage, and commits are small and happen at the pace of a person, so each costs one
sync of the log. On macOS ``fsync`` does not make the drive flush its own cache, so a power
cut could still lose a commit that was reported as made: the store also sets SQLite's
``fullfsync`` and ``checkpoint_fullfsync`` (``F_FULLFSYNC``; ``FULL_FLUSH`` turns it off).
Measured on the internal drive of an Apple-silicon Mac over 200 commits each, the median
commit takes 4.0 ms and the 95th percentile 5.0 ms in WAL mode, and 12.8 ms and 15.0 ms with
a rollback journal, against 0.06 and 0.08 ms, and 0.4 and 0.6 ms, without it; the whole test
suite takes 12 s longer (184 s to 196 s).

**What knowing the file costs.** In WAL mode the owner reads the whole store at open and at
each checkpoint (the log grows by 1,000 pages between two): 0.37 s a GB with the file in
memory and 1.3 s when it has to be read from the drive, on that Mac. The commit that
checkpoints takes that long; at 1 GB the longest of 1,000 commits took 0.38 s, against a
median of 2.6 ms, and 1,000 commits of 4 KB each made 3 reads of the file. With a rollback
journal it reads one page: at 1 GB, 50 commits took a median of 8.5 ms and made none, and
the open took 1 ms, against 372 ms a commit and 1.3 s at open when each hashed the file; a
network share is slower than the drive in both. Closing an owned store checkpoints the WAL with
truncation and leaves WAL mode (a reader of a closed WAL store would leave ``-shm`` and
``-wal`` behind), so that a closed project's state is ``studio.sqlite3`` alone; the next
owner asks for WAL again.
"""

import filecmp
import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import sqlite3
import stat
import sys
import threading
import time
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import AbstractContextManager, closing, contextmanager, nullcontext
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import partial
from pathlib import Path, PurePath, PureWindowsPath
from typing import TYPE_CHECKING, Any, Final, Literal, get_args
from urllib.parse import quote

from isd_studio.workspace.answering import Folder, folder_of
from isd_studio.workspace.database_files import (
    DatabaseFile,
    TurnBusy,
    database_file,
    one_at_a_time,
)
from isd_studio.workspace.durable import sync_file, sync_folder
from isd_studio.workspace.lock import OwnerLock
from isd_studio.workspace.projectfile import ISD_FOLDER
from isd_studio.workspace.words import Said
from isd_workspace_protocol import Actor, ActorKind, Signal, format_revision
from isd_workspace_protocol.refs import LINEAGE_PATTERN

if TYPE_CHECKING:
    from isd_workspace_protocol import Revision

__all__ = [
    "APPLICATION_ID",
    "FULL_FLUSH",
    "JOBS_FINISH",
    "MIGRATIONS",
    "REVISION_REF_CAP",
    "Aspect",
    "CommandExists",
    "Maker",
    "Migration",
    "NeedsMigration",
    "NotAStore",
    "ProjectStore",
    "Snapshot",
    "StateChange",
    "StoreError",
    "StoreHasOtherNames",
    "StoreInfo",
    "StoreInterrupted",
    "StoreReadOnly",
    "StoredCommand",
    "StoredRevision",
    "Transaction",
    "damaged",
    "head",
    "kept_logs",
    "made_in",
    "makers_in",
    "new_lineage",
    "peek",
    "schema_version",
    "timestamp",
]

log = logging.getLogger(__name__)

FULL_FLUSH: bool = True
"""Whether, on macOS, SQLite asks the drive to flush its own cache at each sync (``PRAGMA
fullfsync`` and ``checkpoint_fullfsync``); elsewhere it does nothing. It is a name of its
own so that a test, or a machine whose drive makes it too slow, can turn it off."""
_BUSY_SECONDS: Final = 10
"""How long a connection waits for another's lock, and for the file's turn."""
_MACOS: Final = sys.platform == "darwin"  # a name of its own, so a test can say it is

STORE_FILE: Final = "studio.sqlite3"
APPLICATION_ID: Final = 0x49534453  # "ISDS"
REVISION_REF_CAP: Final = 100
"""References a revision lists; the rest are counted in ``more``. Provisional (ADR 0003,
open question 2: the cap on references per revision event is C02's)."""

Aspect = Literal["content", "details", "label"]
"""What of a resource a write changed. An artifact's content and its details are versioned
apart (ADR 0003, section 1), and its label is a thing of its own."""

StudioWrite = Literal["migration", "watcher", "job"]

JOBS_FINISH: Final = "jobs.finish"
"""The operation under which a finished job registers what it made. Only the service writes
it: it is how a job's output is told from Studio's other writes (:attr:`Maker.studio`), and
no command of the protocol has the name."""
_STUDIO_WRITES: Final[dict[str, StudioWrite]] = {
    "projects.migrate": "migration",
    "files.changed": "watcher",
    JOBS_FINISH: "job",
}
_LINEAGE_ALPHABET: Final = "0123456789abcdefghjkmnpqrstvwxyz"


class StoreError(RuntimeError):
    """The store cannot be opened or used as asked."""


class NotAStore(StoreError):
    """The file at the store's path is not a project store. It is left as it is."""


class StoreHasOtherNames(StoreError):
    """``studio.sqlite3`` is one file with more than one name on this disk, as a copy of the
    folder made with hard links leaves it. SQLite lists several links to one database among
    the ways to corrupt it: the two names have two journals for one database, and a change
    through one is a change to the other."""


class StoreLeftHalfClosed(StoreError):
    """The store's file cannot be read with the ``-wal`` beside it, and that log has the same
    bytes as a copy that a close of a replaced file kept. An owner that was killed after it
    copied the log and before it emptied it left it, beside the file that was restored. The
    next owner of the project removes the log (the copy keeps what it held); a reader only
    says this."""


class StoreInterrupted(StoreError):
    """An owner was interrupted in the middle of a write, and only an owner can undo it.

    On a rollback-journal store (a network folder) a killed writer leaves a hot journal,
    which only a connection that may write can roll back. The next owner does so when it
    opens the project, before it reads anything; a reader can only say this.
    """


class CommandExists(StoreError):
    """A command with this ID is already stored, and storing it again would change it.

    The first writer won. What the caller does next is to read the stored command
    (:meth:`ProjectStore.command`) and replay its result when ``same_digest``, or to answer
    that the ID is taken by another request when it is not. This is how two threads that
    apply one command ID end: one applies it, the other gets this error and nothing of its
    own is written.
    """

    def __init__(self, command_id: str, status: str, same_digest: bool) -> None:
        super().__init__(
            f"command {command_id} is already stored ({status}"
            + ("" if same_digest else ", with another digest")
            + ")"
        )
        self.command_id = command_id
        self.status = status
        self.same_digest = same_digest


class NeedsMigration(StoreError):
    """The store's schema is older than this Studio's, and only its owner upgrades it."""


class StoreReadOnly(Said, StoreError):
    """The store is open for reading only, and ``reason`` says why.

    ``not_owner``: another service owns the project. ``newer``: a newer Studio made the
    schema, and this one may not write it. ``replaced``: the file at the path is not the
    one that was opened. ``modified``: another connection committed to it. ``closed``.
    ``code`` and the text are what a person is told; ``detail`` is what was found.
    """

    def __init__(
        self,
        reason: str,
        code: str,
        *,
        folder: Path,
        name: str = "",
        detail: str | None = None,
    ) -> None:
        super().__init__(code, name=name, folder=folder, detail=detail)
        self.reason = reason


@dataclass(frozen=True, slots=True)
class Migration:
    """One step of the schema."""

    version: int
    script: str
    writers_from: int
    """The lowest schema version that may write once this step is applied: an older
    writer is safe when the step only adds tables and columns with defaults."""


_SCHEMA_1 = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE revisions (
    rev INTEGER PRIMARY KEY,
    time TEXT NOT NULL,
    actor TEXT NOT NULL,
    command TEXT,
    op TEXT NOT NULL,
    refs TEXT NOT NULL DEFAULT '[]',
    more INTEGER NOT NULL DEFAULT 0,
    observed_actor TEXT
);
CREATE TRIGGER revisions_are_never_changed BEFORE UPDATE ON revisions
BEGIN SELECT RAISE(ABORT, 'a revision is never changed'); END;
CREATE TRIGGER revisions_are_never_deleted BEFORE DELETE ON revisions
BEGIN SELECT RAISE(ABORT, 'the revision log is never truncated'); END;
CREATE TABLE commands (
    id TEXT PRIMARY KEY,
    digest TEXT NOT NULL,
    status TEXT NOT NULL,
    rev INTEGER,
    result TEXT NOT NULL,
    time TEXT NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER decided_commands_are_never_changed BEFORE UPDATE ON commands
WHEN OLD.status != 'pending_approval'
BEGIN SELECT RAISE(ABORT, 'a stored result is replayed as stored'); END;
CREATE TRIGGER commands_are_never_deleted BEFORE DELETE ON commands
BEGIN SELECT RAISE(ABORT, 'a stored result is never deleted'); END;
CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
"""

_SCHEMA_2 = """
CREATE TABLE datasets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    source TEXT NOT NULL,
    version TEXT NOT NULL,
    file TEXT,
    created TEXT
);
CREATE TABLE records (
    dataset_id INTEGER NOT NULL REFERENCES datasets(id),
    position INTEGER NOT NULL,
    id TEXT NOT NULL,
    sequence TEXT NOT NULL,
    target TEXT,
    "group" TEXT,
    split TEXT,
    PRIMARY KEY (dataset_id, position),
    UNIQUE (dataset_id, id)
);
CREATE TABLE experiments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dataset_id INTEGER NOT NULL REFERENCES datasets(id),
    name TEXT NOT NULL,
    created TEXT
);
CREATE TABLE artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    experiment_id INTEGER NOT NULL REFERENCES experiments(id),
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    storage TEXT NOT NULL CHECK (storage IN ('project', 'external')),
    state TEXT NOT NULL CHECK (state IN ('present', 'missing')),
    hash TEXT,
    created TEXT
);
"""
"""Schema 2: the content version 1.0 had, with the IDs it issued.

A dataset's ``version`` is its fingerprint (``sha256:…``); ``file`` is its copy under
``data/``. An artifact's ``path`` is relative to the project folder when its ``storage`` is
``project`` and an absolute path when it is ``external``; ``hash`` is of the file's content
when it could be read, and ``state`` says ``missing`` when it could not. ``created`` is null
for what version 1.0 made, which kept no time. IDs are ``AUTOINCREMENT``, so one that has
been issued is never issued again, and a migrated ID is kept. Within a project IDs are
unique, which is all that every consumer of them needs.
"""

_SCHEMA_3 = """
CREATE TABLE made (
    resource TEXT NOT NULL,
    aspect TEXT NOT NULL CHECK (aspect IN ('content', 'details', 'label')),
    version TEXT,
    rev INTEGER NOT NULL REFERENCES revisions(rev),
    PRIMARY KEY (resource, aspect)
) WITHOUT ROWID;
"""
"""Schema 3: who made what is current, one row for each resource and aspect.

``resource`` is its path within the project (:func:`_within`), so that a copy of the folder,
which gets a new UUID, keeps what it knew. ``version`` says what the row speaks of: the
pin of the content or the label's text. It is null for details, whose version is the row's
revision under whatever lineage the log has when it is asked, as every revision's is, so that
a copy of the folder still knows who made them. ``rev`` is the revision that made the row, and
holds the actor, the time and the operation. The list of references
in a revision is capped, and this table is not. A resource with no row was made before the
table was, and who made it is not known. A writer of an older schema would change things and
leave the rows behind, so it does not write (``writers_from``)."""

_SCHEMA_4 = """
CREATE TABLE labels (
    resource TEXT PRIMARY KEY,
    label TEXT,
    folded TEXT UNIQUE,
    rev INTEGER NOT NULL
) WITHOUT ROWID;
"""
"""Schema 4: the labels that ``workspace.label`` gave, at most one for a resource and each
unique in the project (ADR 0003, section 1). A name that version 1.0 gave is not a label.

``resource`` is as in ``made``. ``folded`` is the label with its case and the composition of
its characters taken away, which is what is unique. ``rev`` is the revision that last
changed the label, and ``label`` is null once it was removed, so that the removal still
moves the resource's version on. Who set a label is who made that revision: ``made``'s
``label`` is the resource's name, which is another thing."""

_SCHEMA_5 = """
CREATE TABLE marks (
    number INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    resource TEXT NOT NULL,
    sender TEXT NOT NULL,
    mark TEXT NOT NULL,
    dismissed INTEGER NOT NULL DEFAULT 0,
    replaced INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX marks_of_a_resource ON marks (resource);
CREATE TABLE selections (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    selection TEXT NOT NULL,
    time TEXT NOT NULL
);
"""
"""Schema 5: every mark, and every selection that was frozen (ADR 0003, section 5). Those
that stand are also in the state, under ``marks``.

``mark`` is the ``Mark`` as JSON, ``resource`` its source's resource as in ``made``, and
``sender`` whose it is. ``number`` is the order they were made in. A mark that was ``dismissed`` or ``replaced`` has left the
state and still resolves. ``selection`` is a ``WorkspaceSelection`` as JSON."""

_SCHEMA_6 = """
CREATE TABLE agent_sessions (
    session_id TEXT PRIMARY KEY,
    native_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    runtime_version TEXT,
    title TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    state TEXT NOT NULL,
    model TEXT,
    policy TEXT NOT NULL,
    mcp_servers TEXT NOT NULL DEFAULT '[]',
    use_runtime_config INTEGER NOT NULL DEFAULT 1,
    grants TEXT NOT NULL DEFAULT '[]',
    session_approvals TEXT NOT NULL DEFAULT '[]'
) WITHOUT ROWID;
"""
"""Schema 6: the list of the project's agent sessions (ADR 0002, section 11).

It is for showing them. ``policy``, ``grants`` and ``session_approvals`` say what was
applied and are never read as permission (ADR 0006, ADR 0014): an agent can write the
project folder. It holds no secret."""

_SCHEMA_7 = """
ALTER TABLE agent_sessions ADD COLUMN given_name TEXT;
ALTER TABLE agent_sessions ADD COLUMN opening TEXT DEFAULT '';
"""
"""Schema 7: what a listed session is known by, beside the runtime's ``title``.

``given_name`` is the name that the person gave it. ``opening`` is the first line of the
first message said in it: null while nothing was ever said, and empty where something
was that has no words. A line written before this step, or made by an older Studio,
reads as empty, so that no session is taken for one that was never used. An older Studio
that writes a line this one made leaves its ``opening`` as it was."""

_SCHEMA_8 = """
CREATE TABLE versions (
    id INTEGER PRIMARY KEY,
    storage TEXT NOT NULL CHECK (storage IN ('project', 'external', 'import')),
    path TEXT NOT NULL,
    content TEXT,
    size INTEGER,
    rev INTEGER NOT NULL,
    why_not TEXT
);
CREATE INDEX versions_of_a_file ON versions(storage, path, rev);
CREATE INDEX versions_of_a_content ON versions(content);
CREATE TABLE kept (
    content TEXT PRIMARY KEY,
    size INTEGER NOT NULL
);
"""
"""Schema 8: the versions that registered files, job outputs and imports have had, and the
copies of them (:mod:`~isd_studio.workspace.snapshots`, ADR 0024).

A row of ``versions`` is one version of one file, named by the ``storage`` and ``path`` of
an artifact, or ``import`` and ``dataset/<id>``. ``content`` is null for a change that was
not read, ``rev`` the revision that recorded it, and ``why_not`` why no copy was made.
``kept`` names the contents that have a copy."""

MIGRATIONS: tuple[Migration, ...] = (
    Migration(1, _SCHEMA_1, 1),
    Migration(2, _SCHEMA_2, 1),
    Migration(3, _SCHEMA_3, 3),
    Migration(4, _SCHEMA_4, 3),
    Migration(5, _SCHEMA_5, 3),
    Migration(6, _SCHEMA_6, 3),
    Migration(7, _SCHEMA_7, 3),
    Migration(8, _SCHEMA_8, 3),
)
"""The schema, step by step. Append; never edit a step that has been released."""


def schema_version() -> int:
    """The schema version this Studio writes."""
    return MIGRATIONS[-1].version


def new_lineage() -> str:
    """Eight lowercase Crockford base32 characters, the name of a log."""
    return "".join(secrets.choice(_LINEAGE_ALPHABET) for _ in range(8))


def _json(value: object) -> str:
    """The compact JSON text of a value. ``NaN`` and ``Infinity`` are not JSON, and a strict
    client fails on them, so they are refused (``ValueError``) instead of stored."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _caller(actor: dict[str, Any]) -> dict[str, Any]:
    """``actor`` as it is written: one the protocol's ``Actor`` accepts, of a kind this
    Studio knows. So an agent without a session cannot be written, nor can ``unknown``,
    which says of a maker that there is no record, and is never a caller."""
    checked = Actor.model_validate(actor)
    if checked.kind not in get_args(ActorKind):
        raise ValueError(f"{checked.kind!r} is not a kind of actor")
    return checked.model_dump(exclude_none=True)


def timestamp() -> str:
    """The time as the store writes it: ISO 8601, UTC, to the millisecond."""
    return datetime.now(UTC).isoformat(timespec="milliseconds")


@dataclass(frozen=True, slots=True)
class Maker:
    """Who made what is current of a resource (:meth:`ProjectStore.makers`)."""

    actor: dict[str, Any]
    """As the revision holds it; an agent's has its ``session``."""
    rev: int
    op: str
    studio: StudioWrite | None
    """Which of Studio's own writes it was, when ``actor`` is ``studio``; None for every
    other actor, and for an operation of Studio's that is not one of the three: the policy
    takes that as not knowing who made it."""


@dataclass(frozen=True, slots=True)
class StoredRevision:
    """One row of the log, its JSON parts parsed and not interpreted."""

    rev: int
    lineage: str
    time: str
    actor: dict[str, Any]
    command: str | None
    op: str
    refs: list[dict[str, Any]]
    more: int
    observed_actor: dict[str, Any] | None

    @property
    def version(self) -> str:
        """``r<rev>.<lineage>``, as a reference's ``?v=`` writes it."""
        return format_revision(self.rev, self.lineage)

    def as_protocol(self) -> "Revision":
        """The protocol's model of it, for the stream."""
        from isd_workspace_protocol import Revision

        return Revision.model_validate(
            {
                "rev": self.rev,
                "lineage": self.lineage,
                "time": self.time,
                "actor": self.actor,
                "command": self.command,
                "op": self.op,
                "refs": self.refs,
                "more": self.more,
                "observed_actor": self.observed_actor,
            }
        )


@dataclass(frozen=True, slots=True)
class StoredCommand:
    """A command's stored result."""

    id: str
    digest: str
    status: str
    rev: int | None
    result: dict[str, Any]
    time: str


@dataclass(frozen=True, slots=True)
class Snapshot:
    """The project's state at one moment, with the lineage that says which log it is of."""

    lineage: str
    rev: int
    state_rev: int
    state: dict[str, Any]

    @property
    def version(self) -> str | None:
        """``r<rev>.<lineage>``, or None before the first revision."""
        return None if self.rev == 0 else format_revision(self.rev, self.lineage)


@dataclass(frozen=True, slots=True)
class LogPage:
    """Where the revision log stands, and some of its revisions, from one moment."""

    lineage: str
    rev: int  # the latest, 0 for a log with none
    revisions: list[StoredRevision]
    state_rev: int
    state: dict[str, Any] | None  # the state's rows, where they were asked for


@dataclass(frozen=True, slots=True)
class StoreInfo:
    """What a store file says about itself, read without opening it for writing."""

    lineage: str
    rev: int
    schema_version: int
    writers_from: int


class _HeldFile:
    """The process's own descriptor of one database file, and who holds it."""

    __slots__ = ("descriptors", "file", "holders")

    def __init__(self, file: DatabaseFile) -> None:
        self.file = file
        """Whose :meth:`DatabaseFile.descriptors` is held while one is opened or closed."""
        self.descriptors: list[int] = []
        """One, except where the file at a path changed between the look and the open: a
        second descriptor of a file cannot be closed before the first."""
        self.holders = 0


_HELD_FILES: dict[object, _HeldFile] = {}
"""By device and inode (:func:`_hold_the_file`)."""
_HELD_FILES_LOCK = threading.Lock()
"""Over the table alone: nothing is opened, closed or waited for under it."""


def _file_key(status: os.stat_result) -> object:
    # A file system that has no numbers for its files gives 0, and then nothing says that
    # two looks met one file.
    return (status.st_dev, status.st_ino) if status.st_ino else object()


def _hold_the_file(path: Path) -> tuple[object, int]:
    """A descriptor of the database file at ``path`` for an owner's own reads, and the key
    to give it back by (:func:`_let_the_file_go`).

    There is **one for each file in the process**, whoever asked. A POSIX lock belongs to
    the file and the process, so closing any descriptor of the file drops every lock that
    SQLite holds on it here: a store's own descriptor, closed when the last read of that
    store ended, took the lock of the store that had been opened on the file since. It is
    closed when the last holder lets go, and a holder lets go after its connections.

    The file is opened, and closed, under a lock of its own
    (:meth:`DatabaseFile.descriptors`), so that a folder that does not answer holds up its
    own file and no other, and no descriptor is closed after a later owner of the file has
    connected. Raises :class:`TurnBusy` when another thread's opening or closing of the
    file does not end.
    """
    file = database_file(path)
    with file.descriptors(_BUSY_SECONDS):
        key = _file_key(os.stat(path))
        with _HELD_FILES_LOCK:
            held = _HELD_FILES.get(key)
            if held is not None:
                held.holders += 1
                return key, held.descriptors[0]
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0))
        key = _file_key(os.fstat(descriptor))  # another may have taken the path
        with _HELD_FILES_LOCK:
            held = _HELD_FILES.setdefault(key, _HeldFile(file))
            held.descriptors.append(descriptor)
            held.holders += 1
            return key, held.descriptors[0]


def _let_the_file_go(key: object) -> None:
    with _HELD_FILES_LOCK:
        held = _HELD_FILES.get(key)
        if held is None:
            return  # a forked child's, which forgot them
    # Counted until it is under the file's lock, so the entry stays. A descriptor must be
    # closed, so this waits for as long as it takes.
    with held.file.descriptors(None):
        with _HELD_FILES_LOCK:
            held.holders -= 1
            if held.holders:
                return
            del _HELD_FILES[key]
        for descriptor in held.descriptors:
            os.close(descriptor)


def _hold_for_a_read(path: Path) -> tuple[object, int] | None:
    """The hold of one read connection on the file at ``path`` (:func:`_hold_the_file`), or
    None where there is no file that can be held: the connection then says what is wrong."""
    try:
        return _hold_the_file(path) if path.is_file() else None
    except OSError:
        return None


@contextmanager
def _read_through(
    path: Path,
    held: tuple[object, int] | None,
    *,
    folder: Folder | None = None,
    **how: bool,
) -> Iterator[sqlite3.Connection]:
    """A connection that only reads (:func:`_read_connection`), closed before the read lets go
    of ``held``. While a read holds the file, the process's descriptor of it is not closed,
    whoever else lets go: closing it would drop the lock of this connection, and SQLite would
    go on counting it as held. ``folder`` is the project's, for a read of an open store: it
    waits and is counted as that folder's calls are."""
    try:
        connect = partial(_read_connection, path, **how)
        with database_file(path).read(
            connect,
            _BUSY_SECONDS,
            through=None if folder is None else folder.waited,
            counted=nullcontext if folder is None else folder.call,
        ) as db:
            yield db
    finally:
        if held is not None:
            _let_the_file_go(held[0])


def _forget_held_files_in_child() -> None:
    """A forked child holds no locks, and another thread may have held this one at the
    fork: it starts with an empty table and a lock of its own."""
    global _HELD_FILES_LOCK
    _HELD_FILES_LOCK = threading.Lock()
    _HELD_FILES.clear()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_forget_held_files_in_child)


def _read_at(descriptor: int, count: int, offset: int) -> bytes:
    """``count`` bytes of an open file from ``offset``; fewer only where the file ends.

    The owner reads its database through the one descriptor it keeps for that
    (:attr:`ProjectStore._file`) and never by opening the file again: on macOS and Linux,
    closing **any** descriptor of a file drops **every** POSIX lock the process holds on it,
    SQLite's included (SQLite, "How To Corrupt", 2.2). Windows has no ``pread``, and no such
    locks: its locks belong to the handle.
    """
    parts = []
    while count > 0:
        if hasattr(os, "pread"):
            part = os.pread(descriptor, count, offset)
        else:
            os.lseek(descriptor, offset, os.SEEK_SET)
            part = os.read(descriptor, count)
        if not part:
            break
        parts.append(part)
        offset += len(part)
        count -= len(part)
    return b"".join(parts)


def _sha256(descriptor: int) -> str:
    """The SHA-256 of an open file's bytes."""
    digest = hashlib.sha256()
    offset = 0
    while block := _read_at(descriptor, 1 << 20, offset):
        digest.update(block)
        offset += len(block)
    return digest.hexdigest()


def _header_fingerprint(descriptor: int) -> str:
    """What a rollback journal's owner keeps of its file instead of a hash of all of it: the
    file change counter (bytes 24 to 27 of the header), the page count (28 to 31), the size
    of the file and the SHA-256 of page 1. SQLite raises the counter at every commit, so
    another copy of the store, an older one above all, differs in it; a touch keeps all of
    them. Reading it costs one page, where the hash costs the file. (The counter and the page
    count are on page 1, so its hash holds them too; they are kept so that a difference can be
    told by name.)

    The size is in it because a file cut or extended by another process keeps the counter,
    the page count and page 1 as they were, and the owner would take the change for a touch
    and fail at the next ``PRAGMA data_version``. With a rollback journal only the owner's own
    commits change the size, and each takes the fingerprint again.

    **What it does not see:** any write by another process that leaves page 1 and the size as
    they were. Two cases were measured. A twin, a copy of the same project that made as many
    commits since, has the same counter and the same page count, and its bytes replace the
    owner's acknowledged commits. Pages 2 onwards of an older copy, written in place, undo the
    owner's newest values. Both leave ``PRAGMA integrity_check`` ok. They need another
    process to write the file while its owner is open, which the owner's lock is there to
    prevent; a hash of all of the file would see them, at the price this function was made to
    avoid.
    """
    header = _read_at(descriptor, 100, 0)
    page_size = int.from_bytes(header[16:18], "big")
    first = _read_at(
        descriptor, 65536 if page_size == 1 else max(page_size, len(header)), 0
    )
    size = os.fstat(descriptor).st_size
    counter = int.from_bytes(header[24:28], "big")
    pages = int.from_bytes(header[28:32], "big")
    return f"{counter}:{pages}:{size}:{hashlib.sha256(first).hexdigest()}"


_EXTENDED_UNC = re.compile(
    r"\\\\\?\\UNC\\", re.IGNORECASE
)  # \\?\UNC\server\share, in any case
_EXTENDED_DRIVE = re.compile(r"\\\\\?\\([A-Za-z]:)")  # \\?\C:


def _file_uri(path: PurePath) -> str:
    r"""A ``file:`` URI that SQLite opens: never with an authority.

    ``PureWindowsPath.as_uri`` gives ``file://server/share/...`` for a UNC path, which SQLite
    refuses (``invalid uri authority``) unless it was built with
    ``SQLITE_ALLOW_URI_AUTHORITY``. The quoted POSIX form with an empty authority,
    ``file:////server/share/...``, is accepted. A path in the extended form that
    ``Path.resolve`` can return (``\\?\UNC\server\share\...`` and ``\\?\C:\...``) is taken
    back to the plain share or drive first: ``as_uri`` turns the ``?`` into a host.
    ``\\?\Volume{GUID}\...``, which ``resolve`` can return for a volume with no drive letter, is
    left as it is: a valid path, and not run. (Not run on Windows; the tests give it Windows
    paths.)

    The URI is put together here: ``PurePath.as_uri`` is deprecated from Python 3.14, and
    the path this is left with on Windows is a pure one.
    """
    if isinstance(path, PureWindowsPath):
        path = _without_the_extended_prefix(path)
    if isinstance(path, PureWindowsPath) and path.drive.startswith("\\\\"):
        share = path.drive[2:].replace("\\", "/")
        rest = "/".join(path.parts[1:])
        return "file://" + quote(f"//{share}/{rest}")
    if not path.is_absolute():
        raise ValueError(f"A relative path has no file: URI: {path}")
    if isinstance(path, PureWindowsPath):  # on a drive: a share was taken above
        return f"file:///{path.drive}" + quote(os.fsencode(path.as_posix()[2:]))
    return "file://" + quote(os.fsencode(str(path)))


def _without_the_extended_prefix(path: PureWindowsPath) -> PureWindowsPath:
    r"""``\\?\UNC\server\share\x`` as ``\\server\share\x`` and ``\\?\C:\x`` as ``C:\x``.

    It reads the whole path as text: how ``pathlib`` splits a lower-case ``\\?\unc\`` into a
    drive and the rest differs between Python versions.
    """
    text = str(path)
    if found := _EXTENDED_UNC.match(text):
        return PureWindowsPath("\\\\" + text[found.end() :])
    if found := _EXTENDED_DRIVE.match(text):
        return PureWindowsPath(found.group(1) + text[found.end() :])
    return path


def _uri(path: Path, mode: str) -> str:
    return f"{_file_uri(path.resolve())}?mode={mode}"


_CANNOT_SHARE_THE_LOG: Final = frozenset(
    {"SQLITE_CANTOPEN", "SQLITE_READONLY", "SQLITE_READONLY_DIRECTORY"}
)


def _read_connection(path: Path, *, needs_content: bool = False) -> sqlite3.Connection:
    """A connection that only reads.

    ``needs_content`` is for a connection made while an owner has the store open: a file with
    no bytes is refused (:class:`StoreError`), and no connection is made. SQLite deletes the
    ``-wal`` beside a database of no pages when a new connection begins its first read, even
    a read-only one, and the owner's log holds the commits that were acknowledged and are
    not in the file yet. The file of an owner is emptied by an interrupted copy over it, as
    the reviewer's case did. (The gap between the check and the connection remains, and it
    is short; the close copies the log aside before any read connection for that.)

    In a folder that this account may not write, SQLite cannot make the ``-shm`` file that
    reading a WAL database needs, and gives up. If there is no log with anything in it, the
    file alone is the whole database, and it is read as it is (``immutable``): no file is
    made and nothing waits. Such a view does not follow what another account writes while
    it is open. A log with content is never ignored, because the file without it can be
    an older state of the project, or none: that stays the error SQLite gave.
    """
    if needs_content:
        try:
            empty = os.stat(path).st_size == 0
        except OSError:
            empty = False  # a file that is gone gives the error SQLite gives
        if empty:
            raise StoreError(
                f"{path} has no content: it was emptied while its owner had it open. "
                "Nothing is read from it, because SQLite deletes the write-ahead log "
                "beside a database with no pages when it is first read, and that log "
                "holds the owner's last commits"
            )
    db = _connect_read(_uri(path, "ro"))
    try:
        db.execute("PRAGMA schema_version").fetchone()
    except sqlite3.OperationalError as exc:
        db.close()
        if getattr(exc, "sqlite_errorname", "") not in _CANNOT_SHARE_THE_LOG:
            raise
        log_file = path.with_name(path.name + "-wal")
        if log_file.exists() and log_file.stat().st_size > 0:
            raise
        return _connect_read(_uri(path, "ro") + "&immutable=1")
    except BaseException:
        db.close()  # "malformed" is not an OperationalError: the handle must not outlive it
        raise
    return db


def _connect_read(uri: str) -> sqlite3.Connection:
    db = sqlite3.connect(uri, uri=True, timeout=_BUSY_SECONDS, isolation_level=None)
    db.row_factory = sqlite3.Row
    return db


def how_to_make_a_real_copy(platform: str = sys.platform) -> str:
    """How a person copies a folder so that the copy has files of its own, in the words of
    their system: Finder is not on Windows, and ``cp`` is not there either."""
    if platform == "win32":
        return "copy and paste it in File Explorer, or run robocopy with /E"
    if platform == "darwin":
        return "Finder's Duplicate, or cp -R"
    return "your file manager's copy, or cp -R"


def _inspect(path: Path) -> StoreInfo | None:
    """The file's identity, or None for a file that has no content yet.

    Raises :class:`NotAStore` for a file that is not ours, and :class:`StoreHasOtherNames`
    for one that is, with other names.
    """
    try:
        status = os.stat(path)
    except FileNotFoundError:
        return None
    if stat.S_ISREG(status.st_mode) and status.st_nlink > 1:
        raise StoreHasOtherNames(
            f"{path} has {status.st_nlink - 1} other "
            f"{'name' if status.st_nlink == 2 else 'names'} on this disk, as a copy of the "
            "folder made with hard links leaves it. A change made through one name is a "
            "change to the others, and opening two of them can damage the store. Make a "
            f"real copy of the folder ({how_to_make_a_real_copy()}) and open that, or remove "
            "the other copy."
        )
    try:
        with _read_through(path, _hold_for_a_read(path)) as db:
            tables = {
                row[0]
                for row in db.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                )
            }
            application = db.execute("PRAGMA application_id").fetchone()[0]
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if not tables and application == 0 and version == 0:
                return None  # created and never filled: a crash while it was made
            if application != APPLICATION_ID or "meta" not in tables:
                raise NotAStore(f"{path} is not a Studio project store")
            meta = {
                row["key"]: row["value"]
                for row in db.execute("SELECT key, value FROM meta")
            }
            top = db.execute("SELECT MAX(rev) FROM revisions").fetchone()[0] or 0
    except sqlite3.DatabaseError as exc:
        raise _unreadable(path, exc) from exc
    try:
        return StoreInfo(
            meta["lineage"], top, version, int(meta.get("writers_from", version))
        )
    except (KeyError, ValueError) as exc:
        raise NotAStore(f"{path} has no usable lineage") from exc


_CHECKPOINT_PAGES: Final = 1000
"""How far the log may grow before the owner checkpoints: SQLite's own number."""
_UNREADABLE: Final = "replaced: the file cannot be read"
"""The reason for a file that could not be read when the owner looked: the file, or SQLite's
read of it, failed, or the look itself raised. It is a reason to stop writing and not proof of
a replacement: the close looks again, and sets the log aside only if it is still so."""
_LOG_REPLACED: Final = (
    "replaced: its write-ahead log was removed or changed for another"
)
"""The log at the path is not the one the owner writes into, so what it wrote next would be
in no file another process can find. Another program, or a sync client that put an older log
back. If the file is still the owner's, the close is the ordinary one and nothing is set
aside: SQLite moves the owner's log, which the owner still has open, into the file when the
owner's is the last connection to it. With another program attached at that moment it does
not, and what the owner wrote since its last checkpoint is lost."""
_LOOKS_AT_CLOSE: Final = 3
_LOOK_PAUSE: Final = 0.5
"""The looks of a close are this far apart, so that they span a second. Two looks with nothing
between them were about 130 microseconds apart, and whatever lasted longer than that (too many
open files, a sharing violation, another tool's permission change) failed both."""
_WAL_HEADER: Final = 32
_FRAME_HEADER: Final = 24
_CLOSE_BUSY_MS: Final = 50
_CHECKPOINT_BUSY_MS: Final = 50
"""How long the owner's truncating checkpoint waits for the readers that are inside the log
when it starts. With no wait, one that is inside a read transaction, even at the latest
snapshot, makes it busy after it has moved every frame; the next commit then starts the log
again inside the old file, which keeps its length, and the floor is set to that length, so
each checkpoint that a reader catches adds ``_CHECKPOINT_PAGES`` to the next interval: 66 MB
over 8,000 commits under a reader that polls as a client of the service does. SQLite waits
only for the readers that are already in the log, and a reader that starts in the meantime
reads from the file. A reader on an older snapshot still makes the checkpoint busy, and the
back-off applies.

A reader that stays inside the log longer than the wait is not helped by it either, and it
need not be on an older snapshot: it began just before the checkpoint, at the latest one,
and is still reading when the wait ends. Reads that last longer than this and come one after
another (a client that polls a long ``revisions()`` or a large ``snapshot()``, two clients
whose reads overlap, a tool that reads in a loop) leave one inside the log at every moment,
and then no checkpoint of any mode can finish: SQLite calls this checkpoint starvation. The
log then grows with everything that is written until the readers leave a gap, and the store
cannot do anything about it. Measured over 8,000 commits, with 80 ms reads and a pause of
1 ms between them the log was never truncated and reached 99 MB; with a pause of 20 ms it
stayed at 3,007 pages, and with 30 ms reads and a pause of 1 ms at 2,001. The wait covers
the short reads that a client that polls makes."""
_CLOSE_TRIES: Final = 10
_CLOSE_PAUSE: Final = 0.05
_MODE_ATTEMPTS: Final = 10
_MODE_PAUSE: Final = 0.1


def _set_journal_mode(db: sqlite3.Connection, wanted: str) -> str:
    """Ask for a journal mode and return the one in effect.

    SQLite answers with the mode it is in, which is not the one asked for on a file system
    without shared memory. Leaving WAL needs the file to itself: a reader that has it open
    makes the change fail at once, and the busy timeout does not apply, so try again for a
    moment, then give up and say which mode the store is in.
    """
    for attempt in range(_MODE_ATTEMPTS):
        try:
            return str(
                db.execute(f"PRAGMA journal_mode = {wanted}").fetchone()[0]
            ).lower()
        except sqlite3.OperationalError:
            if attempt + 1 < _MODE_ATTEMPTS:
                time.sleep(_MODE_PAUSE)
    return str(db.execute("PRAGMA journal_mode").fetchone()[0]).lower()


_NOT_A_DATABASE: Final = frozenset({"SQLITE_NOTADB", "SQLITE_CORRUPT"})
_HOT_JOURNAL: Final = frozenset(
    {"SQLITE_READONLY_ROLLBACK", "SQLITE_READONLY_RECOVERY"}
)


def _kept_copy_of(log_file: Path) -> Path | None:
    """The copy that a close of a replaced file kept of this log, if one is beside it: a file
    named like it with ``.replaced-`` and a time, with the same bytes. A log has salts of its
    own, so the same bytes are the same log."""
    try:
        size = log_file.stat().st_size
        if size == 0:
            return None
        copies = sorted(log_file.parent.glob(log_file.name + ".replaced-*"))
    except OSError:
        return None
    for copy in copies:
        try:
            if copy.stat().st_size == size and filecmp.cmp(
                copy, log_file, shallow=False
            ):
                return copy
        except OSError:
            continue
    return None


def _set_aside_a_log_that_is_kept(path: Path) -> None:
    """Remove the ``-wal`` (and ``-shm``) beside ``path`` when a kept copy has the same
    bytes. An owner that was killed after it copied the log and before it emptied it leaves
    the log beside the restored file, which SQLite then reads as that file's, and finds
    damaged ("malformed") or, where the pages happen to fit, mixes. The copy holds what the
    log held, so nothing is lost. Called by an owner, which holds the project's lock."""
    log_file = path.with_name(path.name + "-wal")
    kept = _kept_copy_of(log_file)
    if kept is None:
        return
    try:
        log_file.unlink()
        path.with_name(path.name + "-shm").unlink(missing_ok=True)
        sync_folder(path.parent)
    except OSError:
        log.exception("Could not remove %s, which %s keeps", log_file, kept.name)
        return
    log.warning(
        "The write-ahead log of %s was left beside a file that was restored, by an owner "
        "that was killed while it set the log aside. %s keeps what it held, so the log is "
        "removed; those commits are not part of the project",
        path.parent.parent,
        kept.name,
    )


def _unreadable(path: Path, exc: sqlite3.DatabaseError) -> StoreError:
    """What a failed read of the store means. Only a file SQLite says is not a database,
    or is damaged, is "not a store"; a file that is locked or cannot be opened is another
    problem, and says what SQLite said. A hot journal is a third thing again."""
    name = getattr(exc, "sqlite_errorname", "")
    if name in _NOT_A_DATABASE:
        kept = _kept_copy_of(path.with_name(path.name + "-wal"))
        if kept is not None:
            return StoreLeftHalfClosed(
                f"{path} cannot be read with the write-ahead log beside it ({exc}). An "
                "owner that was killed while it set the log aside left it, and "
                f"{kept.name} beside it has the same bytes and keeps what it held. The "
                "next owner of the project removes the log when it opens it"
            )
        return NotAStore(f"{path} is not a Studio project store ({exc})")
    if name in _HOT_JOURNAL:
        return StoreInterrupted(
            f"{path} was left half written by an owner that was interrupted, and can "
            "only be repaired by the next owner, when it opens the project"
        )
    return StoreError(f"{path} cannot be read ({exc})")


def _full_flush(db: sqlite3.Connection) -> None:
    """On macOS, ``fsync`` does not make the drive flush its own cache, and a power cut can
    then lose a commit that was reported as made. SQLite's ``F_FULLFSYNC`` does, for the
    journal or log (``fullfsync``) and for a checkpoint into the file (``checkpoint_fullfsync``).
    """
    if _MACOS and FULL_FLUSH:
        db.execute("PRAGMA fullfsync = ON")
        db.execute("PRAGMA checkpoint_fullfsync = ON")


def _roll_back(path: Path) -> None:
    """Roll a hot journal back. Only a connection that may write can; the caller holds the
    owner lock, so no other writer is at the file.

    Raises :class:`StoreError` when it cannot be done (a read-only file or folder, a disk
    that is full): the journal stays, and the next owner that can write will roll it back."""
    held = _hold_for_a_read(path)  # this connection locks the file too
    try:
        with (
            one_at_a_time(path, _BUSY_SECONDS),
            closing(
                sqlite3.connect(
                    _uri(path, "rw"),
                    uri=True,
                    timeout=_BUSY_SECONDS,
                    isolation_level=None,
                )
            ) as db,
        ):
            # The rollback writes the file back, and that must reach the disk.
            _full_flush(db)
            db.execute("SELECT COUNT(*) FROM sqlite_master").fetchone()
    except sqlite3.Error as exc:
        raise StoreError(
            f"{path} was left half written by an owner that was interrupted, and that "
            f"write could not be undone here ({exc}). The write may be partly undone; the "
            "next owner that can write finishes it: the project can be opened for writing "
            "once this account can write the file and its folder."
        ) from exc
    finally:
        if held is not None:
            _let_the_file_go(held[0])
    log.warning("Rolled back a write that an owner of %s did not finish", path)


def _holds_something(path: Path) -> bool:
    try:
        return path.stat().st_size > 0
    except OSError:
        return True  # it cannot be told, so it is counted


def kept_logs(folder: Path) -> list[Path]:
    """The logs that a close set aside in ``folder``, the oldest first
    (:meth:`ProjectStore.close`)."""
    found = (folder / ISD_FOLDER).glob(STORE_FILE + "-wal.replaced-*")
    return sorted(path for path in found if _holds_something(path))


def _has_a_log(path: Path) -> bool:
    """Whether a ``-wal`` that holds something is beside the database ``path``."""
    try:
        return path.with_name(path.name + "-wal").stat().st_size > 0
    except FileNotFoundError:
        return False
    except OSError:
        return True  # it cannot be told, so it is checked as if one were there


def damaged(folder: Path) -> bool:
    """Whether the database of ``folder`` fails SQLite's check of it.

    Asked of a folder whose database is new at its path to this installation: a copy, one
    that was moved or brought from another computer, or one without its ``project.json``. A
    copy made while the owner wrote can hold a file and a log that do not belong together,
    and such a project opened, could be written and failed at its first read. With a
    ``-wal`` that holds something, the check is ``integrity_check``: a log put beside a
    database that it does not fit, as the recovery of a set-aside log can do after more work,
    can leave rows that existed before out of their index while ``quick_check`` says ``ok``.
    Without a log it is ``quick_check``. It reads the whole database, once. The caller holds
    the folder's lock. Raises :class:`StoreError` when it cannot be told, and False for a
    folder with no database.
    """
    path = folder / ISD_FOLDER / STORE_FILE
    try:
        if os.stat(path).st_size == 0:
            return False
    except FileNotFoundError:
        return False
    pragma = "integrity_check" if _has_a_log(path) else "quick_check"
    for attempt in (1, 2):
        try:
            with _read_through(path, _hold_for_a_read(path)) as db:
                found = [row[0] for row in db.execute(f"PRAGMA {pragma}")]
            return found != ["ok"]
        except sqlite3.DatabaseError as exc:
            if getattr(exc, "sqlite_errorname", "") in _HOT_JOURNAL and attempt == 1:
                _roll_back(path)
                continue
            if isinstance(exc, sqlite3.OperationalError):
                raise StoreError(f"{path} cannot be read ({exc})") from exc
            log.warning("%s fails its check: %s", path, exc)
            return True
    raise AssertionError("unreachable")


def peek(folder: Path) -> StoreInfo | None:
    """What the project's store says about itself (its lineage and revision), or None.

    It opens the file read-only and changes nothing, so any process may ask.
    """
    return _inspect(folder / ISD_FOLDER / STORE_FILE)


class Transaction:
    """One write transaction of :meth:`ProjectStore.transaction`."""

    def __init__(self, db: sqlite3.Connection) -> None:
        self.db = db
        """The connection, inside ``BEGIN IMMEDIATE``. Use plain SQL on it."""
        self.refs: list[dict[str, Any]] = []
        self._made: list[tuple[str, Aspect, str | None]] = []
        self._command: tuple[str, str, str, dict[str, Any]] | None = None
        self.revision: StoredRevision | None = None
        """The revision this transaction made; set once it has committed."""
        self._after: list[Callable[[], object]] = []
        self._undo: list[Callable[[], object]] = []

    def after(self, call: Callable[[], object]) -> None:
        """Call ``call`` once this transaction has committed, outside the store's lock."""
        self._after.append(call)

    def undo(self, call: Callable[[], object]) -> None:
        """Call ``call`` if this transaction is not committed."""
        self._undo.append(call)

    def changed(
        self,
        uri: str,
        label: str | None = None,
        *,
        made: tuple[Aspect, ...] = (),
    ) -> None:
        """List a pinned reference this transaction changed, in the revision, and record
        that this revision made the ``made`` aspects of it (:meth:`makers`).

        ``made`` names what was changed: ``content`` as pinned by the reference's ``?v=``,
        ``details`` as of this revision, ``label`` as ``label``. Name only what this write
        made, since naming more gives its actor work that another made. What is not named
        keeps the row it had, and reads as not known once its version has moved on. A run
        never changes and names nothing.
        """
        if not set(made) <= set(get_args(Aspect)):
            raise ValueError(
                f"A resource has no aspect {set(made) - set(get_args(Aspect))}"
            )
        if "label" in made and label is None:
            raise ValueError("The label that was made is not given")
        self.refs.append(
            {"uri": uri} if label is None else {"uri": uri, "label": label}
        )
        reference, _, pin = uri.partition("?v=")
        versions = {"content": pin or None, "details": None, "label": label}
        for aspect in made:
            self._made.append((_within(reference), aspect, versions[aspect]))

    def makers(
        self, targets: Iterable[tuple[str, Aspect, str | None]]
    ) -> list[Maker | None]:
        """:meth:`ProjectStore.makers` inside this write, for a decision that must not be
        overtaken. What this transaction changes is not in it until it has committed."""
        return makers_in(self.db, targets)

    def made_in(self, rev: int) -> Maker | None:
        """Who made the revision ``rev``, for what keeps its own revision as a label does;
        None when the log has no such revision."""
        return made_in(self.db, rev)

    def label_setter(self, rev: int) -> tuple[Maker, bool]:
        """Whose the label counts as that the revision ``rev`` set or took off, and whether
        that was kept from an earlier one: where the person approved a change of a label
        that was protected from its sender, the command holds the revision whose maker the
        label goes on counting as (ADR 0011). What the log or that record cannot tell is
        ``unknown``."""
        row = self.db.execute(
            # as bytes: a text that is not UTF-8 would raise on its way out of SQLite
            "SELECT CAST(commands.result AS BLOB) FROM revisions JOIN commands "
            "ON commands.id = revisions.command WHERE revisions.rev = ?",
            (rev,),
        ).fetchone()
        kept = None if row is None else _label_mark(row[0])
        found = self.made_in(rev if kept is None else kept)
        unknown = Maker({"kind": "unknown"}, 0, "", None)  # no revision is numbered 0
        return found or unknown, kept is not None

    def pending_rev(self) -> int:
        """The number this transaction's revision will have. The transaction holds the
        write lock, so no other revision can come first."""
        row = self.db.execute("SELECT COALESCE(MAX(rev), 0) + 1 FROM revisions")
        return int(row.fetchone()[0])

    def pending_version(self) -> str:
        """The version this transaction's revision will have, ``r<rev>.<lineage>``, for a
        reference to what it changes. The transaction holds the write lock, so no other
        revision can come first."""
        return format_revision(self.pending_rev(), _lineage(self.db))

    def save_command(
        self, command_id: str, digest: str, status: str, result: dict[str, Any]
    ) -> None:
        """Store the command's result, with the revision this transaction makes.

        A command that was recorded as ``pending_approval`` (:meth:`ProjectStore.record_command`)
        and has the same digest is applied in this one transaction: its row takes the
        status, the revision and the result. A command that is stored in any other way, or
        with another digest, raises :class:`CommandExists` when the block ends, and nothing
        is written.
        """
        self._command = (command_id, digest, status, result)


def _after_the_write(call: Callable[[], object]) -> None:
    """What follows a write of this transaction's; what it does is not the write's."""
    try:
        call()
    except Exception:
        log.exception("What follows a write of the project's failed")


def _insert_command(
    db: sqlite3.Connection,
    command_id: str,
    digest: str,
    status: str,
    result: dict[str, Any],
) -> None:
    """Store a result that made no revision."""
    known = db.execute(
        "SELECT digest, status FROM commands WHERE id = ?", (command_id,)
    ).fetchone()
    if known is not None:
        raise CommandExists(command_id, known[1], known[0] == digest)
    db.execute(
        "INSERT INTO commands(id, digest, status, rev, result, time) "
        "VALUES (?, ?, ?, NULL, ?, ?)",
        (command_id, digest, status, _json(result), timestamp()),
    )


class StateChange:
    """A change of the workspace state, by key (:meth:`ProjectStore.change_state`)."""

    def __init__(self, db: sqlite3.Connection) -> None:
        self._db = db
        self.changed = False
        """Whether any row of the state changed; ``state_rev`` rises only then."""

    @property
    def db(self) -> sqlite3.Connection:
        """The connection, inside the write. For the tables that go with the state."""
        return self._db

    def count(self) -> None:
        """Have ``state_rev`` rise though no row changes, where the counter is not to tell
        whether one did (ADR 0012, point 2)."""
        self.changed = True

    def keys(self) -> list[str]:
        return [
            row[0] for row in self._db.execute("SELECT key FROM state ORDER BY key")
        ]

    def keep_command(
        self, command_id: str, digest: str, status: str, result: dict[str, Any]
    ) -> None:
        """Store the result of a command that sets the view and is kept, with what it
        did, in this one write. A known ID raises :class:`CommandExists`."""
        _insert_command(self._db, command_id, digest, status, result)

    def get(self, key: str) -> Any:
        """The parsed value of one key, or None."""
        row = self._db.execute(
            "SELECT value FROM state WHERE key = ?", (key,)
        ).fetchone()
        return None if row is None else json.loads(row[0])

    def put(self, key: str, value: Any) -> None:
        """Replace one key. A value that serialises to the stored text changes nothing."""
        text = _json(value)
        row = self._db.execute(
            "SELECT value FROM state WHERE key = ?", (key,)
        ).fetchone()
        if row is not None and row[0] == text:
            return
        self._db.execute(
            "INSERT INTO state(key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, text),
        )
        self.changed = True

    def edit(self, key: str, change: Callable[[Any], Any]) -> None:
        """Change a key by editing its parsed JSON in place.

        ``change`` gets the value (None when the key is absent) and returns the new one. It
        works on plain ``dict`` and ``list``, so that a field nobody here knows stays.
        """
        self.put(key, change(self.get(key)))


class ProjectStore:
    """One project's ``studio.sqlite3``: the owner's, or a reader's."""

    def __init__(
        self,
        folder: Path,
        db: sqlite3.Connection | None,
        *,
        read_only: str | None,
        on_commit: Callable[[StoredRevision], None] | None,
        lock: OwnerLock | None = None,
        held: tuple[object, int] | None = None,
    ) -> None:
        self.folder = folder
        self._owner_lock = lock
        self.path = folder / ISD_FOLDER / STORE_FILE
        self._db = db
        self._reason = read_only
        self._on_commit = on_commit
        self._lock = threading.RLock()
        self._identity: tuple[int, int] | None = None
        self._stamp: tuple[int, int, int] | None = None
        self._seal: str | None = None
        self._wal_identity: tuple[int, int] | None = None
        self._data_version: int | None = None
        self._wal_mode = False
        self._frame_bytes = 0  # what one page of the log takes in the log file
        self._wal_floor = (
            0  # the log's size when it was last checkpointed, or looked at
        )
        self._log_seen: tuple[bytes, int] | None = (
            None  # which log, how far it was moved
        )
        self._file: int | None = None
        """The owner's descriptor of the database file, for its own reads of it. It is the
        process's one for that file (:func:`_hold_the_file`), and this store lets go of it
        after its own last connection and never before (:func:`_read_at`)."""
        self._file_key: object = None
        if held is not None:
            self._file_key, self._file = held
        self._closed = False  # no read starts once it is (:meth:`_reading`)
        # Kept, not looked up again: the folder may be renamed under an open store.
        self._database_file = database_file(self.path)
        self._answering = folder_of(folder)
        """The calls under way in the folder: what waits for this store waits through it,
        and what does I/O for it is counted there (:mod:`~isd_studio.workspace.answering`).
        A close is never turned away."""
        self._reads_lock = threading.Lock()
        self._listeners: list[Callable[[], None]] = []
        self._hearers: list[Callable[[Signal], None]] = []
        self._listeners_lock = threading.Lock()
        if db is not None:
            try:
                if self._file is None:  # a file that this connection made
                    self._file_key, self._file = _hold_the_file(self.path)
                self._wal_mode = (
                    str(db.execute("PRAGMA journal_mode").fetchone()[0]).lower()
                    == "wal"
                )
                self._frame_bytes = (
                    int(db.execute("PRAGMA page_size").fetchone()[0]) + _FRAME_HEADER
                )
                self._identity = self._stat_identity()
                self._remember_the_file()
                self._wal_identity = self._stat_wal()
                self._wal_floor = self._wal_size()
                self._data_version = self._read_data_version()
            except BaseException:
                db.close()  # first: see ``_file``
                self._let_go_of_the_file()
                raise

    # Opening -------------------------------------------------------------------------

    @classmethod
    def open_owner(
        cls,
        folder: Path,
        lock: OwnerLock,
        *,
        network: bool = False,
        on_commit: Callable[[StoredRevision], None] | None = None,
    ) -> "ProjectStore":
        """Open the store of a project this process owns, making it if it has none.

        ``lock`` is the held lock of ``folder``. ``network`` says that the folder is on a
        file system where WAL is unsafe. ``on_commit`` is called, after the commit, with
        each revision, after the write lock is released (two threads' callbacks can arrive out of
        order); if it fails the failure is logged and the commit stands.
        """
        if not lock.held or lock.folder != folder:
            raise StoreError(f"The lock of {folder} is not held by this process")
        path = folder / ISD_FOLDER / STORE_FILE
        # A log that a close killed after it copied the log left beside a restored file.
        _set_aside_a_log_that_is_kept(path)
        try:
            info = _inspect(path)
        except StoreInterrupted:
            _roll_back(path)
            info = _inspect(path)
        latest = schema_version()
        if (
            info is not None
            and info.schema_version > latest
            and info.writers_from > latest
        ):
            return cls(
                folder,
                None,
                read_only=f"newer: schema {info.schema_version}",
                on_commit=on_commit,
            )
        file = database_file(path)
        with file.one(_BUSY_SECONDS):
            # Held before the first connection: the last read of an earlier store of this
            # file, ending now, would otherwise close the descriptor and drop this one's
            # lock with it.
            held = _hold_the_file(path) if path.is_file() else None
            try:
                db = sqlite3.connect(
                    _uri(path, "rwc"),
                    uri=True,
                    timeout=_BUSY_SECONDS,
                    isolation_level=None,
                    check_same_thread=False,
                )
                db.row_factory = sqlite3.Row
                try:
                    cls._configure(db, network=network)
                    cls._upgrade(db)
                except BaseException:
                    db.close()
                    raise
            except BaseException:
                if held is not None:
                    _let_the_file_go(held[0])
                raise
            store = cls(
                folder,
                db,
                read_only=None,
                on_commit=on_commit,
                lock=lock,
                held=held,
            )
            return store

    @classmethod
    def open_reader(cls, folder: Path) -> "ProjectStore":
        """Open a project's store for reading, whoever owns it. Nothing is written."""
        info = _inspect(folder / ISD_FOLDER / STORE_FILE)
        if info is None:
            raise StoreError(f"{folder} has no project store")
        if info.schema_version < schema_version():
            raise NeedsMigration(
                f"{folder}: schema {info.schema_version} is older than "
                f"{schema_version()}, and only the owner upgrades it"
            )
        return cls(folder, None, read_only="not_owner", on_commit=None)

    @staticmethod
    def _configure(db: sqlite3.Connection, *, network: bool) -> None:
        db.execute("PRAGMA foreign_keys = ON")
        # What is replaced or deleted is overwritten, so that a project folder, which
        # people copy, does not keep what the person looked at before (ADR 0012).
        db.execute("PRAGMA secure_delete = ON")
        # The owner decides when the log is moved into the file (``_checkpoint_when_due``),
        # so that it knows when the file was written. SQLite's own checkpoint at 1,000 pages
        # would write it behind the owner's back.
        db.execute("PRAGMA wal_autocheckpoint = 0")
        # The switch to WAL writes the file's header, and that must reach the drive too.
        _full_flush(db)
        # WAL needs shared memory that network file systems do not give.
        wanted = "delete" if network else "wal"
        mode = _set_journal_mode(db, wanted)
        if mode != wanted:
            # Studio never refuses a folder for this: it goes on in the mode the file has.
            log.warning(
                "The journal mode of a project store is %s, not %s as asked: other "
                "connections have the file open, or its file system does not allow it",
                mode,
                wanted,
            )
        db.execute("PRAGMA synchronous = FULL")

    @staticmethod
    def _upgrade(db: sqlite3.Connection) -> None:
        """Bring the schema up to this Studio's version, in one transaction."""
        db.execute("BEGIN IMMEDIATE")
        try:
            current = db.execute("PRAGMA user_version").fetchone()[0]
            for step in MIGRATIONS:
                if step.version <= current:
                    continue
                for statement in _statements(step.script):
                    db.execute(statement)
                db.execute(f"PRAGMA user_version = {step.version}")
                # The highest, not the latest: once a step is applied that an older writer
                # would break, a later step that only adds a table does not make it safe.
                db.execute(
                    "INSERT INTO meta(key, value) VALUES ('writers_from', ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = CAST(MAX("
                    "CAST(meta.value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)",
                    (str(step.writers_from),),
                )
                if step.version == 1:
                    db.execute(f"PRAGMA application_id = {APPLICATION_ID}")
                    db.execute(
                        "INSERT INTO meta(key, value) VALUES ('lineage', ?), "
                        "('created', ?), ('state_rev', '0')",
                        (new_lineage(), timestamp()),
                    )
        except BaseException:
            db.execute("ROLLBACK")
            raise
        db.execute("COMMIT")

    # What it knows about itself ----------------------------------------------------------

    @property
    def owner(self) -> bool:
        """Whether this store may write, as far as it knows."""
        return self._reason is None

    @property
    def read_only_reason(self) -> str | None:
        """Why the store is read-only (``not_owner``, ``newer``, ``replaced``,
        ``modified``, ``closed``), or None."""
        return None if self._reason is None else self._reason.partition(":")[0]

    @property
    def unreadable(self) -> bool:
        """Whether it stopped writing because its file could not be read."""
        return self._reason == _UNREADABLE

    @property
    def journal_mode(self) -> str:
        with self._reading() as db:
            return str(db.execute("PRAGMA journal_mode").fetchone()[0])

    @property
    def synchronous(self) -> int | None:
        """The owner's ``synchronous`` setting (2 is FULL), None for a reader."""
        with self._lock:
            if self._db is None:
                return None
            with self._for_the_writer():
                return int(self._db.execute("PRAGMA synchronous").fetchone()[0])

    @contextmanager
    def _reading(self) -> Iterator[sqlite3.Connection]:
        """A connection for one read. A read takes its own hold on the file or it is refused:
        a store that was closed starts no read, and one that is under way at the close
        finishes. The file is held before the look, outside the lock: a read that passes
        the look has its hold, and a close that comes after keeps the descriptor for it.
        Raises :class:`~isd_studio.workspace.answering.Unanswered`."""
        self._answering.refuse()
        with self._answering.call():
            held = _hold_for_a_read(self.path)
        with self._reads_lock:
            closed = self._closed
            # An owner's log is its own while it has the store open (``needs_content``).
            needs_content = self._db is not None
        if closed:
            if held is not None:
                _let_the_file_go(held[0])
            raise self._refused("closed")
        with _read_through(
            self.path, held, folder=self._answering, needs_content=needs_content
        ) as db:
            yield db

    @contextmanager
    def _snapshot(self) -> Iterator[sqlite3.Connection]:
        """A read connection inside one read transaction, for reads that must agree."""
        with self._reading() as db:
            db.execute("BEGIN")
            try:
                yield db
            finally:
                db.execute("COMMIT")

    @contextmanager
    def read(self) -> Iterator[sqlite3.Connection]:
        """A read-only connection on the committed state, one snapshot for the block.

        It works for the owner and for a reader alike; a store that was closed starts
        none (:class:`StoreReadOnly`, ``closed``). Plain SQL on the content tables; nothing
        it does can write.
        """
        with self._snapshot() as db:
            yield db

    @property
    def lineage(self) -> str:
        """The name of the log. A client with another lineage must read again."""
        with self._reading() as db:
            return _lineage(db)

    @property
    def rev(self) -> int:
        """The latest revision, 0 for a project with none."""
        with self._reading() as db:
            return int(db.execute("SELECT MAX(rev) FROM revisions").fetchone()[0] or 0)

    @property
    def version(self) -> str | None:
        """The project's latest version, ``r<rev>.<lineage>``; None before revision 1."""
        with self._snapshot() as db:
            rev = db.execute("SELECT MAX(rev) FROM revisions").fetchone()[0]
            return None if rev is None else format_revision(rev, _lineage(db))

    @property
    def state_rev(self) -> int:
        with self._reading() as db:
            return _state_rev(db)

    def makers(
        self, targets: Iterable[tuple[str, Aspect, str | None]]
    ) -> list[Maker | None]:
        """Who made what is current of each target, in one snapshot.

        A target is a reference without ``?v=``, an aspect, and the version that the caller
        found to be current: the content's pin, the revision of the details
        (``r<rev>.<lineage>``) or the label's text. The answer is None, which is "not known",
        when there is no row, when the row speaks of another version (the file changed and
        nothing has recorded it yet), or when no version is given. It takes no lock, so it
        works on :meth:`open_reader`'s store too.
        """
        with self._snapshot() as db:
            return makers_in(db, targets)

    def revisions(
        self, after: int = 0, limit: int | None = None
    ) -> list[StoredRevision]:
        """The revisions after ``after``, oldest first, with the lineage they belong to
        (one snapshot: a commit or a new lineage in between is not mixed in)."""
        with self._snapshot() as db:
            lineage = _lineage(db)
            rows = db.execute(
                "SELECT * FROM revisions WHERE rev > ? ORDER BY rev LIMIT ?",
                (after, -1 if limit is None else limit),
            ).fetchall()
        return [_revision(row, lineage) for row in rows]

    def log_after(
        self,
        after: int,
        limit: int,
        *,
        with_state: bool = False,
        known_state: int | None = None,
    ) -> LogPage:
        """The log's lineage and latest revision, up to ``limit`` of the revisions after
        ``after``, oldest first, and ``state_rev``, in one snapshot. ``with_state`` reads
        the state's rows in the same one, unless ``state_rev`` is ``known_state``."""
        with self._snapshot() as db:
            lineage = _lineage(db)
            top = db.execute("SELECT MAX(rev) FROM revisions").fetchone()[0] or 0
            rows = db.execute(
                "SELECT * FROM revisions WHERE rev > ? ORDER BY rev LIMIT ?",
                (after, limit),
            ).fetchall()
            counter = _state_rev(db)
            wanted = with_state and counter != known_state
            state = _state(db) if wanted else None
        revisions = [_revision(row, lineage) for row in rows]
        return LogPage(lineage, top, revisions, counter, state)

    @property
    def closed(self) -> bool:
        """Whether this store has been closed: it starts no further read."""
        return self._closed

    def listen(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Call ``listener`` after this store commits a revision or a change of its state,
        takes a new lineage or closes, so that whoever waits can look again. It is called in
        the thread that made the change and must not block. A commit by another process is
        not heard. Returns what stops the calls."""
        with self._listeners_lock:
            self._listeners.append(listener)

        def stop() -> None:
            with self._listeners_lock:
                if listener in self._listeners:
                    self._listeners.remove(listener)

        return stop

    def hear(self, hearer: Callable[[Signal], None]) -> Callable[[], None]:
        """Call ``hearer`` with each signal of this project from now on: what is shown at
        once and not kept (ADR 0003, section 4). It is called in the thread that signals
        and must not block. Returns what stops the calls."""
        with self._listeners_lock:
            self._hearers.append(hearer)

        def stop() -> None:
            with self._listeners_lock:
                if hearer in self._hearers:
                    self._hearers.remove(hearer)

        return stop

    def signal(self, signal: Signal) -> None:
        """Tell those who hear this store, which may be nobody."""
        with self._listeners_lock:
            hearers = tuple(self._hearers)
        for hearer in hearers:
            try:
                hearer(signal)
            except Exception:
                log.exception("A signal of %s was not passed on", self.folder)

    def _tell_listeners(self) -> None:
        with self._listeners_lock:
            listeners = tuple(self._listeners)
        for listener in listeners:
            try:
                listener()
            except Exception:
                log.exception("A change of %s was not reported", self.folder)

    def snapshot(self) -> Snapshot:
        """Lineage, revision, ``state_rev`` and the workspace state from one moment.

        A client that is handed the state is handed the lineage with it: after a copy or a
        restore the same revision number names another state, and the client must read
        again rather than go on from its old position.
        """
        with self._reading() as db:
            db.execute("BEGIN")
            try:
                lineage = _lineage(db)
                top = db.execute("SELECT MAX(rev) FROM revisions").fetchone()[0] or 0
                counter = _state_rev(db)
                state = _state(db)
            finally:
                db.execute("COMMIT")
        return Snapshot(lineage, top, counter, state)

    def command(self, command_id: str) -> StoredCommand | None:
        with self._reading() as db:
            row = db.execute(
                "SELECT * FROM commands WHERE id = ?", (command_id,)
            ).fetchone()
        if row is None:
            return None
        return StoredCommand(
            row["id"],
            row["digest"],
            row["status"],
            row["rev"],
            json.loads(row["result"]),
            row["time"],
        )

    # Writing -------------------------------------------------------------------------

    def _stat_identity(self) -> tuple[int, int]:
        info = os.stat(self.path)
        return info.st_dev, info.st_ino

    def _stat_stamp(self) -> tuple[int, int, int]:
        """What the file looked like when this store last wrote it: size, modification time
        and change time. The owner takes it again after each of its own writes (a checkpoint,
        or a commit with a rollback journal), so any difference is somebody else's. It is a
        reason to compare the bytes, and no more: an extended attribute or a permission
        changes the change time and not the bytes."""
        info = os.stat(self.path)
        return info.st_size, info.st_mtime_ns, info.st_ctime_ns

    def _remember_the_file(self) -> None:
        """Keep the stamp of the main file and what the owner knows of its bytes, taken
        together: the SHA-256 of all of them in WAL mode, and the header's fingerprint with a
        rollback journal (:func:`_header_fingerprint`).

        The stamp is read before and after the bytes, and again if it moved, up to three
        times: a write that lands in between is then in neither or in both, and never in the
        digest alone. That holds when a try succeeds. If the file moves under all three, the
        owner keeps the stamp from before the last read and what that read found: the pair
        can disagree, and a write that landed between the last ``stat`` and the last read is
        taken in as the owner's. Under repeated touches the digest is right and the next
        check adopts the touch; under repeated writes the next check says ``replaced``,
        which is right.
        """
        for _ in range(3):
            before = self._stat_stamp()
            seal = self._read_seal()
            if self._stat_stamp() == before:
                break
        self._stamp, self._seal = before, seal

    def _read_seal(self) -> str:
        assert self._file is not None  # an owner's
        return (
            _sha256(self._file) if self._wal_mode else _header_fingerprint(self._file)
        )

    def _let_go_of_the_file(self) -> None:
        """Let go of the owner's hold on its file, after its own last connection. A read that
        is under way has a hold of its own."""
        if self._file is not None:
            self._file = None
            _let_the_file_go(self._file_key)

    def _stat_wal(self) -> tuple[int, int] | None:
        """Device and inode of the write-ahead log, which is the owner's while it is open."""
        try:
            info = os.stat(self.path.with_name(STORE_FILE + "-wal"))
        except FileNotFoundError:
            return None
        return info.st_dev, info.st_ino

    def _wal_size(self) -> int:
        try:
            return os.stat(self.path.with_name(STORE_FILE + "-wal")).st_size
        except OSError:
            return 0

    def _log_generation(self) -> bytes:
        """The log's checkpoint sequence and salts: they change when SQLite starts the log
        again, and then the count of frames moved starts at nought."""
        try:
            with self.path.with_name(STORE_FILE + "-wal").open("rb") as log_file:
                return log_file.read(_WAL_HEADER)[12:24]
        except OSError:
            return b""

    def _after_a_commit(self, db: sqlite3.Connection) -> None:
        """The owner knows when it writes the main file, and does not infer it from the
        times, which a file system that counts whole seconds does not move for a write. In
        WAL mode only its own checkpoint writes the file; with a rollback journal each commit
        does."""
        try:
            if self._wal_mode:
                self._checkpoint_when_due(db)
            else:
                self._remember_the_file()  # every commit wrote the file: one page to read
        except OSError:
            # What it knows of the file is then older than the file, and a later look at the
            # times could take that for the same file.
            log.exception("The file of %s could not be read after a commit", self.path)
            self._reason = _UNREADABLE
        if self._wal_identity is None:
            self._wal_identity = (
                self._stat_wal()
            )  # made by this commit, if it was not there

    def _checkpoint_when_due(self, db: sqlite3.Connection) -> None:
        """Move the log into the file once it has grown by ``_CHECKPOINT_PAGES``, and take
        the stamp and the digest again after any checkpoint that moved a frame.

        Just before it, the file is checked: one that was replaced is not written into. A
        write that lands between that check and the checkpoint is taken in as the owner's,
        and nothing can close that window; the check only makes it short.

        The log is measured by its file's size, and the checkpoint truncates it: after a
        passive checkpoint the file keeps its length, and the size then says nothing of how
        much is in it. The checkpoint waits a moment for the readers that are inside the log
        (``_CHECKPOINT_BUSY_MS``), because one that polls, as the service's clients do, is
        inside it much of the time, and a checkpoint that finds it busy leaves the log as
        long as it was. When a reader's snapshot keeps the log from being truncated, the next
        try waits until the log has grown by another ``_CHECKPOINT_PAGES``, so that one reader
        does not make a checkpoint, and a read of the whole store, at every commit.
        """
        size = self._wal_size()
        # A log that is shorter than it was has been started again, or removed.
        self._wal_floor = min(self._wal_floor, size)
        if size - self._wal_floor < _CHECKPOINT_PAGES * self._frame_bytes:
            return
        reason = self._find_replacement()
        if reason is not None:
            self._reason = reason
            return
        moved = self._checkpoint(db)
        self._wal_floor = self._wal_size()
        if moved:
            self._remember_the_file()

    def _checkpoint(self, db: sqlite3.Connection) -> bool:
        """Checkpoint with truncation, waiting ``_CHECKPOINT_BUSY_MS`` for the readers that
        are inside the log (and not for one that holds an older snapshot, which keeps it
        busy); whether a frame may have been moved into the file."""
        wait = db.execute("PRAGMA busy_timeout").fetchone()[0]
        db.execute(f"PRAGMA busy_timeout = {_CHECKPOINT_BUSY_MS}")
        try:
            busy, _, moved = db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        except sqlite3.Error:
            return True  # how far it got is not known
        finally:
            db.execute(f"PRAGMA busy_timeout = {int(wait)}")
        if not busy:
            self._log_seen = None  # the log is empty, and starts again at nought
            return True
        # A reader keeps the log: the checkpoint moved what the reader's snapshot allowed, and
        # the count is of the log's whole life, so only a count that rose is new.
        seen, self._log_seen = self._log_seen, (self._log_generation(), moved)
        return moved != 0 and seen != self._log_seen

    def _read_data_version(self) -> int:
        assert self._db is not None
        return int(self._db.execute("PRAGMA data_version").fetchone()[0])

    def check(self) -> str | None:
        """Look for a replaced or modified file; return the read-only reason, or None.

        The first problem found is kept: the store writes nothing more. A write that is
        under way has just looked, and is not waited for.
        """
        self._answering.refuse()
        if not self._lock.acquire(blocking=False):
            return self.read_only_reason
        try:
            if self._reason is None and self._db is not None:
                try:
                    with self._answering.call():
                        self._reason = self._find_replacement(waiting=False)
                except TurnBusy:
                    pass  # another use of the file goes on; the next look is soon enough
            return self.read_only_reason
        finally:
            self._lock.release()

    def _find_replacement(self, *, waiting: bool = True) -> str | None:
        try:
            identity = self._stat_identity()
        except FileNotFoundError:
            return "replaced: the file is gone"
        if identity != self._identity:
            return "replaced: another file is at its path"
        try:
            stamp = self._stat_stamp()
            if stamp != self._stamp:
                if self._read_seal() != self._seal:
                    return "replaced: the file was overwritten in place"
                self._stamp = stamp  # a touch: the same bytes with new times
        except FileNotFoundError:
            return "replaced: the file is gone"
        except OSError:
            return _UNREADABLE
        # After the file: a file that was replaced or overwritten is not to be written into,
        # which is what the close of a lost log alone lets SQLite do.
        if self._wal_mode and self._wal_identity is not None:
            try:
                log_identity = self._stat_wal()
            except OSError:
                return _UNREADABLE
            if log_identity != self._wal_identity:
                return _LOG_REPLACED
        # outside the try: a busy turn is no damage
        with self._for_the_writer(waiting=waiting):
            try:
                version = self._read_data_version()
            except sqlite3.DatabaseError:
                # A file cut to fewer pages than its header says, or written over with
                # pages that are not this database's: SQLite's own "malformed" or "I/O
                # error" would otherwise come out of ``check``, of every write and of
                # ``close``.
                return _UNREADABLE
        if version != self._data_version:
            return "modified: another connection wrote to it"
        return None

    def _refused(self, reason: str) -> StoreReadOnly:
        name = reason.partition(":")[0]
        if reason == _UNREADABLE:
            code = "unreadable_now"
        elif name in ("replaced", "modified"):
            code = "changed_underneath"
        elif name == "newer":
            code = "newer_used_here"
        elif reason == "not_owner":  # a reader's
            code = "read_only_here"
        else:
            code = "closed"
        return StoreReadOnly(name, code, folder=self.folder, detail=reason)

    def _the_writers_connection(self) -> sqlite3.Connection:
        """The connection of a store that may still write; :class:`StoreReadOnly` for a
        reader, a closed store and one whose lock was released."""
        if self._reason is not None or self._db is None:
            raise self._refused(self._reason or "closed")
        if self._owner_lock is not None and not self._owner_lock.held:
            # Someone else may own the project now, and its first write would then be
            # refused as "modified" because of ours.
            self._reason = "not_owner: the lock of the project was released"
            raise self._refused(self._reason)
        return self._db

    def _for_the_writer(self, *, waiting: bool = True) -> AbstractContextManager[None]:
        """The writer's turn at its file, which it takes for each use when it has a
        rollback journal (:mod:`~isd_studio.workspace.database_files`). In WAL mode its
        connection holds a lock of its own and takes no turn."""
        if self._wal_mode:
            return nullcontext()
        return self._database_file.one(
            _BUSY_SECONDS if waiting else 0, through=self._answering.waited
        )

    @contextmanager
    def writing_beside(self) -> Iterator[None]:
        """Hold the project for a write to a file beside the database, such as a run
        record.

        The checks of a write are made first, the look for a replaced file among them, and
        the store's lock is held for the block, so that :meth:`close` waits for it. No
        transaction is opened: the block may take its time, and SQLite's write lock is not
        held. Raises :class:`StoreReadOnly`, and
        :class:`~isd_studio.workspace.answering.Unanswered`.
        """
        self._answering.refuse()
        with self._answering.waited(self._lock), self._answering.call():
            self._the_writers_connection()
            self._reason = self._find_replacement()
            if self._reason is not None:
                raise self._refused(self._reason)
            yield

    @contextmanager
    def writing_versions(self) -> Iterator[sqlite3.Connection]:
        """One write transaction for the versions and their copies, where no revision
        records anything: a copy of a version that the log has already. Raises
        :class:`StoreReadOnly`."""
        with self._writing() as db:
            yield db

    @contextmanager
    def writing_sessions(self) -> Iterator[sqlite3.Connection]:
        """One write transaction for the agent session index, ``agent_sessions`` (ADR
        0002, section 11). A session is no resource of the workspace, so it appends no
        revision. Raises :class:`StoreReadOnly`."""
        with self._writing() as db:
            yield db

    @contextmanager
    def _writing(
        self,
        committed: Callable[[], None] | None = None,
        *,
        wait: float | None = None,
    ) -> Iterator[sqlite3.Connection]:
        """The write connection inside ``BEGIN IMMEDIATE``, after the checks.
        ``committed`` is called once the write is kept, whatever follows.

        The checks come after the write lock is taken, not before: inside it no other
        connection can commit, so ``data_version`` is exact, and a commit that landed
        between a check and the lock cannot be built upon.
        """
        self._answering.refuse()
        with self._answering.waited(self._lock, wait):
            db = self._the_writers_connection()
            with self._for_the_writer(), self._answering.call():
                db.execute("BEGIN IMMEDIATE")
                try:
                    self._reason = self._find_replacement()
                    if self._reason is not None:
                        raise self._refused(self._reason)
                    yield db
                    db.execute("COMMIT")
                    if committed is not None:
                        committed()
                except BaseException:
                    # A COMMIT can fail and leave the transaction open: with a rollback
                    # journal it needs the file to itself, and a reader's lock makes it
                    # wait and give up ("database is locked"). The next write would then
                    # find the connection still inside a transaction. Nothing was made, so
                    # nothing is kept.
                    if db.in_transaction:
                        db.execute("ROLLBACK")
                    raise
                self._after_a_commit(db)

    @contextmanager
    def transaction(
        self,
        actor: dict[str, Any],
        op: str,
        *,
        command: str | None = None,
        observed_actor: dict[str, Any] | None = None,
        wait: float | None = None,
    ) -> Iterator[Transaction]:
        """One write transaction that appends one revision when the block ends.

        ``actor`` is the credential's actor, such as ``{"kind": "studio"}``. If the block
        raises, nothing is written and no revision is made.

        The block holds the write lock, so do no slow work inside it (no file or network
        access, nothing that waits for a person). ``on_commit`` is called after the lock is
        released: with two writing threads, the callbacks can arrive out of order. A
        subscriber keeps the highest revision it has seen (``Registry.note_revision`` never
        lowers) and does not assume an order.

        ``wait`` is how long the writes before this one are waited for, after which
        :class:`~isd_studio.workspace.answering.Unanswered` is raised; None waits for as
        long as they go on answering.
        """
        actor = _caller(actor)
        if observed_actor is not None:
            observed_actor = Actor.model_validate(observed_actor).model_dump(
                exclude_none=True
            )
        if op == JOBS_FINISH and actor["kind"] != "studio":
            raise ValueError(f"Only the service writes {JOBS_FINISH}")
        revision: StoredRevision
        tx: Transaction | None = None
        kept: list[bool] = []
        try:
            with self._writing(lambda: kept.append(True), wait=wait) as db:
                tx = Transaction(db)
                yield tx
                waiting = tx._command is not None and _is_waiting(db, *tx._command[:2])
                listed = tx.refs[:REVISION_REF_CAP]
                more = len(tx.refs) - len(listed)
                now = timestamp()
                cursor = db.execute(
                    "INSERT INTO revisions"
                    "(time, actor, command, op, refs, more, observed_actor) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        now,
                        _json(actor),
                        command,
                        op,
                        _json(listed),
                        more,
                        None if observed_actor is None else _json(observed_actor),
                    ),
                )
                rev = cursor.lastrowid
                assert rev is not None
                if tx._made:  # every one of them: the revision's own list is cut
                    db.executemany(
                        "INSERT INTO made(resource, aspect, version, rev) VALUES (?, ?, ?, ?) "
                        "ON CONFLICT(resource, aspect) DO UPDATE SET "
                        "version = excluded.version, rev = excluded.rev",
                        ((*row, rev) for row in tx._made),
                    )
                if tx._command is not None:
                    command_id, digest, status, result = tx._command
                    if waiting:
                        db.execute(
                            "UPDATE commands SET status = ?, rev = ?, result = ? WHERE id = ?",
                            (status, rev, _json(result), command_id),
                        )
                    else:
                        db.execute(
                            "INSERT INTO commands(id, digest, status, rev, result, time) "
                            "VALUES (?, ?, ?, ?, ?, ?)",
                            (command_id, digest, status, rev, _json(result), now),
                        )
                revision = StoredRevision(
                    rev,
                    _lineage(db),
                    now,
                    actor,
                    command,
                    op,
                    listed,
                    more,
                    observed_actor,
                )
                tx.revision = revision
        except Exception:
            for call in () if tx is None else tx._after if kept else tx._undo:
                _after_the_write(call)
            raise
        if self._on_commit is not None:
            try:
                self._on_commit(revision)
            except Exception:
                log.exception(
                    "The commit of revision %s was not reported", revision.rev
                )
        self._tell_listeners()
        for call in tx._after:
            _after_the_write(call)

    @contextmanager
    def change_state(self) -> Iterator[StateChange]:
        """Change the workspace state by key. It makes no revision; ``state_rev`` rises
        by one if any row changed. The block holds the write lock: do no slow work inside it."""
        with self._writing() as db:
            change = StateChange(db)
            yield change
            if change.changed:
                db.execute(
                    "UPDATE meta SET value = CAST(value AS INTEGER) + 1 "
                    "WHERE key = 'state_rev'"
                )
        if change.changed:
            self._tell_listeners()

    def decide_command(
        self, command_id: str, status: str, result: dict[str, Any]
    ) -> None:
        """Store the rejection of a command that was ``pending_approval``: the person
        denied it, or it expired (``rejected`` with the code ``expired``, ADR 0003,
        section 3). Only such a command changes; a decided one is replayed as stored (the
        schema refuses).

        An outcome that makes a revision is not stored here: apply the command in one
        :meth:`transaction` that calls :meth:`Transaction.save_command`, so that the
        revision and the result commit together or not at all.
        """
        if status != "rejected":
            raise ValueError(
                f"{status!r} cannot be decided here: only a rejection makes no revision"
            )
        with self._writing() as db:
            changed = db.execute(
                "UPDATE commands SET status = ?, result = ? WHERE id = ?",
                (status, _json(result), command_id),
            ).rowcount
            if changed != 1:
                raise KeyError(command_id)

    def record_command(
        self,
        command_id: str,
        digest: str,
        status: str,
        result: dict[str, Any],
        *,
        wait: float | None = None,
    ) -> None:
        """Store a result that made no revision: a rejection, or a command awaiting
        approval. A known ID raises :class:`CommandExists`. ``wait`` is as in
        :meth:`transaction`."""
        with self._writing(wait=wait) as db:
            _insert_command(db, command_id, digest, status, result)

    def set_lineage(self, lineage: str) -> None:
        """Start a new lineage: the folder was copied, or ``.isd/`` restored."""
        if not re.fullmatch(LINEAGE_PATTERN, lineage):
            raise ValueError(f"{lineage!r} is not a lineage")
        with self._writing() as db:
            db.execute("UPDATE meta SET value = ? WHERE key = 'lineage'", (lineage,))
        self._tell_listeners()

    def readdress(self, project: str) -> None:
        """Give the references in the state, the marks and the frozen selections the UUID
        that a copy of the folder is getting: what they name came with the folder, so the
        tabs of a copy are the copy's."""
        with self._writing() as db:
            for table, key, column in _WITH_REFERENCES:
                rows = db.execute(f"SELECT {key}, {column} FROM {table}").fetchall()
                for row in rows:
                    db.execute(
                        f"UPDATE {table} SET {column} = ? WHERE {key} = ?",
                        (_in_project(row[column], project), row[key]),
                    )
        self._tell_listeners()

    def leave_behind(self, error: Mapping[str, Any]) -> None:
        """What a copy of the folder does not take over, since it has none of the
        original's sessions: the commands that still wait for the person are rejected with
        ``error``, and Follow is off."""
        with self._writing() as db:
            rows = db.execute(
                "SELECT id, result FROM commands WHERE status = 'pending_approval'"
            ).fetchall()
            for row in rows:
                try:
                    record = json.loads(row["result"])
                    record["result"] = {
                        **record["result"],
                        "status": "rejected",
                        "error": dict(error),
                        "approval_id": None,
                    }
                except (ValueError, KeyError, TypeError, RecursionError):
                    continue  # it says itself that it cannot be read, when it is asked
                db.execute(
                    "UPDATE commands SET status = 'rejected', result = ? WHERE id = ?",
                    (_json(record), row["id"]),
                )
            db.execute(
                "DELETE FROM state "
                "WHERE key IN ('follow_agent', 'follow_paused', 'follow_tab', "
                "'focus_by')"
            )
        self._tell_listeners()

    # Closing -------------------------------------------------------------------------

    def close(self) -> None:
        try:
            self._close()
        finally:
            self._tell_listeners()

    def _close(self) -> None:
        """Checkpoint the WAL with truncation, so that the project is ``studio.sqlite3``
        alone, and close.

        It does not wait for the readers of a WAL database: one that holds an older snapshot
        keeps the WAL from being truncated, which is logged, and the next owner's close
        tries again. In a network folder, where the database has a rollback journal, it does
        wait for a read that is under way, which has the file's turn. It does wait for a
        write that is under way, reads made inside its block included. Once it has the write
        lock the store starts no read; one that is under way finishes.

        A file that was replaced, or overwritten in place, is not the one this WAL belongs
        to, and the WAL must not be written into it, which SQLite does when the last
        connection closes. The owner's log is copied aside first, before any other
        connection is made: a new connection to a file of no pages deletes the log, and the
        copy is what keeps the commits whatever happens after it. Then another read
        transaction is held while the connection closes, so that SQLite does not take its
        connection for the last one, and the log is set aside (under a name SQLite does not
        use) so that no reader pairs it with the restored file. Where no snapshot can be
        held (the restored file has more pages than the log says the owner's has, and a read
        then finds the pair damaged, or it has no content), the log is emptied instead
        (:meth:`_empty_the_wal`).

        A file that could not be read when the owner looked is not taken for a replaced one
        because of that: the close looks again, and closes as normal if the file can be read
        and is the owner's.
        """
        # Waited for as long as it takes, and never turned away: a close that gave up
        # would leave the project half closed.
        with self._lock, self._answering.call():
            # Marked after the write lock is taken: a write that reads inside its own block
            # must not find its store closed while the close is still waiting for it.
            with self._reads_lock:
                self._closed = True
            db = self._db
            if db is None:
                return
            # No other connection is made to the file, or closed, while this one closes.
            with self._database_file.one(None):
                reason = self._the_file_at_close()
                replaced = (
                    reason is not None
                    and reason.startswith("replaced")
                    and reason != _LOG_REPLACED
                )
                wal = self._the_owners_log() if replaced else None
                empty = wal is not None and not _holds_something(wal)
                kept = (
                    self._copy_the_log(wal) if wal is not None and not empty else None
                )
                holder = self._hold_a_snapshot() if replaced else None
                emptied = (
                    wal is not None and holder is None and self._empty_the_wal(wal)
                )
                try:
                    if reason is None and self._truncate_wal(db):
                        self._leave_wal_mode(db)
                finally:
                    self._db = None
                    self._reason = self._reason or "closed"
                    try:
                        db.close()
                    finally:
                        try:
                            if holder is not None:
                                holder.close()
                        finally:
                            self._let_go_of_the_file()  # after the last connection
                if replaced:
                    self._set_the_wal_aside(
                        kept,
                        lost=emptied and kept is None and not empty,
                        empty=empty,
                        reason=reason,
                    )

    def _the_file_at_close(self) -> str | None:
        """What is wrong with the file, as far as the close can tell, or None.

        A replacement or an overwrite of the file that was found while the store was open
        stands. A log that was found lost does not say what the file is now: a person may
        remove the log and then copy a backup over the file, and the file is looked at. A
        file that could not be read is looked at again, and the same for a look that
        failed: the first look of the close raising, whatever it raised (``OSError``, SQLite's
        "database is locked" or "disk I/O error", anything else), is not proof either. It
        was a reason to stop writing (a permission or an access list changed for a moment,
        too many open files, a sharing violation) and setting the log aside for it put five
        acknowledged commits outside the project. The file is looked at up to
        ``_LOOKS_AT_CLOSE`` times, ``_LOOK_PAUSE`` apart (a close can afford a second), and
        what is not found by then is a file that cannot be read: it is not the owner's to
        write into. A failure that lasts through every look is not told apart from a
        replacement, and nor is a file that
        the owner's own checkpoint wrote and that could not be read after it, which has a
        stamp and a digest older than itself and is found overwritten.
        """
        if self._reason not in (None, _UNREADABLE, _LOG_REPLACED):
            return self._reason
        for look in range(_LOOKS_AT_CLOSE):
            if look:
                time.sleep(_LOOK_PAUSE)  # what fails for a moment is given one
            try:
                reason = self._find_replacement()
            except Exception:
                # Whatever the look raised, the close goes on and closes the connection.
                log.exception("The file of %s could not be checked at close", self.path)
                reason = _UNREADABLE
            if reason != _UNREADABLE:
                return reason
        return _UNREADABLE

    def _hold_a_snapshot(self) -> sqlite3.Connection | None:
        """A read-only connection inside a read transaction, or None if there is none to
        have. Whoever holds one keeps another connection's close from checkpointing. None
        for a file of no pages too: a connection to it deletes the log."""
        try:
            db = _read_connection(self.path, needs_content=True)
        except (sqlite3.Error, StoreError):
            return None
        try:
            db.execute("BEGIN")
            db.execute("PRAGMA schema_version").fetchone()
        except sqlite3.Error:
            db.close()
            return None
        return db

    def _the_owners_log(self) -> Path | None:
        """The ``-wal`` at the path if it is the one this owner has had open, and None if
        there is none or it is another (the person restored the log with the file)."""
        wal = self.path.with_name(STORE_FILE + "-wal")
        try:
            info = os.stat(wal)
        except OSError:
            return None
        return wal if self._wal_identity == (info.st_dev, info.st_ino) else None

    def _copy_the_log(self, wal: Path) -> Path | None:
        """Copy the owner's log to the name it is set aside by, and make the copy safe on the
        drive before anything is done to the log. Returns the copy, or None if it could not
        be made (a full disk is the one that happens), without a part of one left behind."""
        aside = self._aside_name(wal)
        try:
            shutil.copyfile(wal, aside)
            with aside.open("rb") as copy:
                sync_file(copy.fileno())
            sync_folder(aside.parent)
        except OSError:
            log.exception("Could not keep a copy of %s", wal)
            try:
                aside.unlink(missing_ok=True)  # a part of the log is not the log
            except OSError:
                log.exception("Could not remove the part of a copy at %s", aside)
            return None
        return aside

    def _empty_the_wal(self, wal: Path) -> bool:
        """Empty the owner's open log. When the last connection closes, SQLite reads the log's
        frames and writes them into the file. For a file that was replaced that must not
        happen, and a held snapshot prevents it only where the pair of file and log can be
        read. An empty log has no frames: the checkpoint finds nothing to read and writes
        nothing. Whether it was emptied."""
        try:
            os.truncate(wal, 0)
        except OSError:
            log.exception("Could not empty %s", wal)
            return False
        return True

    @staticmethod
    def _aside_name(wal: Path) -> Path:
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
        return wal.with_name(f"{wal.name}.replaced-{stamp}")

    def _set_the_wal_aside(
        self, kept: Path | None, *, lost: bool, empty: bool, reason: str | None
    ) -> None:
        """Take the owner's log away from the restored file. ``kept`` is the copy that was
        made first, and the log is then only removed. With no copy the log is moved aside
        whole, unless it was emptied (``lost``): the copy could not be made, and the
        commits are in no file at all. An ``empty`` log held nothing: it is removed, and
        nothing is kept or said. ``reason`` is what the close found, and the warning says
        that: a file that was replaced, or one that could not be read, twice."""
        wal = self.path.with_name(STORE_FILE + "-wal")
        try:
            info = os.stat(wal)
        except FileNotFoundError:
            return
        if self._wal_identity != (info.st_dev, info.st_ino):
            return  # not the owner's own: the person restored the log with the file
        aside: Path | None = kept
        try:
            if kept is None and not lost and not empty:
                aside = self._aside_name(wal)
                os.replace(wal, aside)
            else:
                wal.unlink()  # empty, or its frames are in ``kept``
            wal.with_name(STORE_FILE + "-shm").unlink(missing_ok=True)
            # The new name must outlive a power cut: the next owner would otherwise find
            # the old log beside the restored file, which is round 1's finding 2.
            sync_folder(wal.parent)
        except OSError:
            log.exception("Could not move %s aside", wal)
            return
        if empty:
            return
        if reason == _UNREADABLE:
            # Nothing was found to be replaced: the file could not be read, twice.
            what = (
                "could not be read when it was closed, and was taken for a replaced one"
            )
        else:
            what = "was replaced while it was open"
        if aside is None:
            log.warning(
                "The store of %s %s. What its owner had not yet written to the file could "
                "not be kept: a copy of its write-ahead log could not be made (the error "
                "before this one says why), so those commits are in no file and are not "
                "part of the project",
                self.folder,
                what,
            )
            return
        log.warning(
            "The store of %s %s. What its owner had not yet written to the file is kept "
            "in %s and is not part of the project",
            self.folder,
            what,
            aside.name,
        )

    def _leave_wal_mode(self, db: sqlite3.Connection) -> None:
        """Make the closed project ``studio.sqlite3`` alone for those who only read it.

        A read-only connection to a WAL store makes ``-shm`` and ``-wal`` and cannot remove
        them, and a cloud client syncs them and a copy carries them. In the rollback
        journal mode a reader makes nothing. The owner asks for WAL again when it opens.
        Best effort: with a reader open the change is refused, and the store stays as it is.
        """
        try:
            db.execute("PRAGMA journal_mode = DELETE")
        except sqlite3.OperationalError:
            log.info("%s stays in WAL mode: a reader has it open", self.path)

    def _truncate_wal(self, db: sqlite3.Connection) -> bool:
        # The connection's busy timeout (10 s) applies to each of the tries below while a
        # reader holds an older snapshot: twenty tries then took more than three minutes.
        db.execute(f"PRAGMA busy_timeout = {_CLOSE_BUSY_MS}")
        for _ in range(_CLOSE_TRIES):
            if not db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0]:
                return True
            time.sleep(_CLOSE_PAUSE)
        log.warning(
            "The write-ahead log of %s could not be truncated because a reader holds "
            "it: the project is not studio.sqlite3 alone until it is closed again",
            self.path,
        )
        return False


def _is_waiting(db: sqlite3.Connection, command_id: str, digest: str) -> bool:
    """Whether the command is stored as ``pending_approval`` with this digest, so that its
    row is to be updated; False if it is not stored. Any other stored command raises
    :class:`CommandExists`. Called inside the write transaction, so it cannot race."""
    row = db.execute(
        "SELECT digest, status FROM commands WHERE id = ?", (command_id,)
    ).fetchone()
    if row is None:
        return False
    if row[1] != "pending_approval" or row[0] != digest:
        raise CommandExists(command_id, row[1], row[0] == digest)
    return True


# Where JSON that holds references is kept: the table, its key and the column.
_WITH_REFERENCES: Final = (
    ("state", "key", "value"),
    ("marks", "id", "mark"),
    ("selections", "id", "selection"),
)
# The UUID of the project that a reference is in.
_PROJECT_OF: Final = re.compile(r"(?<=^isd://)[0-9a-f-]{36}(?=$|[/?])")


def _in_project(text: str, project: str) -> str:
    """The JSON ``text`` with every reference under a ``uri`` in ``project``. What cannot
    be read stays as it is, for whoever reads it to say so."""

    def moved(value: dict[str, Any]) -> dict[str, Any]:
        uri = value.get("uri")
        if isinstance(uri, str):
            value["uri"] = _PROJECT_OF.sub(project, uri)
        return value

    try:
        return _json(json.loads(text, object_hook=moved))
    except (ValueError, RecursionError):
        return text


def _lineage(db: sqlite3.Connection) -> str:
    return str(db.execute("SELECT value FROM meta WHERE key = 'lineage'").fetchone()[0])


def _state(db: sqlite3.Connection) -> dict[str, Any]:
    rows = db.execute("SELECT key, value FROM state ORDER BY key").fetchall()
    return {row["key"]: json.loads(row["value"]) for row in rows}


def _state_rev(db: sqlite3.Connection) -> int:
    return int(
        db.execute("SELECT value FROM meta WHERE key = 'state_rev'").fetchone()[0]
    )


def _revision(row: sqlite3.Row, lineage: str) -> StoredRevision:
    observed = row["observed_actor"]
    return StoredRevision(
        row["rev"],
        lineage,
        row["time"],
        json.loads(row["actor"]),
        row["command"],
        row["op"],
        json.loads(row["refs"]),
        row["more"],
        None if observed is None else json.loads(observed),
    )


def _within(reference: str) -> str:
    """A reference without ``?v=`` as ``made`` keys it: the path within the project.

    A store is one project's, so the UUID says nothing here, and it changes when the folder
    is copied. It is not looked at: ask the store of the project that a reference names.
    """
    if not reference.startswith("isd://"):
        return reference
    return reference.removeprefix("isd://").partition("/")[2]


def head(db: sqlite3.Connection) -> tuple[str, int]:
    """The log's lineage and latest revision, for a reader of :meth:`ProjectStore.read`."""
    top = db.execute("SELECT MAX(rev) FROM revisions").fetchone()[0]
    return _lineage(db), 0 if top is None else int(top)


def made_in(db: sqlite3.Connection, rev: int) -> Maker | None:
    """:meth:`Transaction.made_in`, for a reader of :meth:`ProjectStore.read`."""
    row = db.execute("SELECT actor, op FROM revisions WHERE rev = ?", (rev,)).fetchone()
    return None if row is None else _maker(rev, row[0], row[1])


def makers_in(
    db: sqlite3.Connection, targets: Iterable[tuple[str, Aspect, str | None]]
) -> list[Maker | None]:
    """:meth:`ProjectStore.makers`, for a reader of :meth:`ProjectStore.read`."""
    answers: list[Maker | None] = []
    for resource, aspect, version in targets:
        row = db.execute(
            "SELECT m.version, m.rev, r.actor, r.op FROM made m "
            "JOIN revisions r ON r.rev = m.rev WHERE m.resource = ? AND m.aspect = ?",
            (_within(resource), aspect),
        ).fetchone()
        if row is None or version is None:
            answers.append(None)
            continue
        # The details are named as every revision is, under the lineage the log has now.
        current = row[0]
        if aspect == "details":
            current = format_revision(int(row[1]), _lineage(db))
        if current != version:
            answers.append(None)
            continue
        answers.append(_maker(int(row[1]), row[2], row[3]))
    return answers


def _label_mark(result: bytes) -> int | None:
    """The revision that a command's stored result says its label counts as set in; None
    where it says nothing. 0, which numbers no revision, where the result or the mark
    cannot be read: it is in ``.isd/``, so it may hold anything."""
    try:
        record = json.loads(result)
    except (TypeError, ValueError, RecursionError):
        return 0
    if not isinstance(record, dict):
        return 0
    if "label_set_in" not in record:
        return None
    mark = record["label_set_in"]
    # no bool or float, and no number that SQLite cannot hold
    return mark if type(mark) is int and 0 < mark < 2**63 else 0


def _maker(rev: int, actor_text: str, op: str) -> Maker:
    """The maker that one revision's columns say."""
    actor = json.loads(actor_text)
    studio = _STUDIO_WRITES.get(op) if actor.get("kind") == "studio" else None
    return Maker(actor, rev, str(op), studio)


def _statements(script: str) -> Iterator[str]:
    """The statements of a script. A trigger holds ``;`` inside its body, so a statement
    ends where SQLite says it is complete."""
    buffer = ""
    for line in script.splitlines(keepends=True):
        buffer += line
        if sqlite3.complete_statement(buffer):
            yield buffer.strip()
            buffer = ""
    if buffer.strip():
        raise ValueError("The migration ends inside a statement")
