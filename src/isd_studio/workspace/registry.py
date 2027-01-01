"""The project registry, in ``workspace.sqlite3`` (ADR 0003, section 2, "IDs").

v1's ``projects`` table keeps issuing the integer project IDs that v1 clients use. This
module adds to the same database:

* ``registry_meta``: the high-water mark. The table has no ``AUTOINCREMENT``, and an
  integer must never be reused, because a reused integer would inherit old jobs.
* ``project_lineages``: each lineage the registry followed and left, with the last revision
  it saw there. A lineage this table has never heard of was started by someone else (another
  installation sharing the folder), and is followed as it is; one it has heard of coming
  back is a restore.
* ``project_registry``: for each integer, the project's UUID, its folder, its lineage
  and the last revision seen. The registry's ``last_rev`` is written after the project
  store commits and never before, so it is never ahead of the store; a store whose
  revision is behind it was restored from an older copy.

This is the one place where v2.0 writes to a database that v1.0 made. It creates its own
two tables and adds a ``projects`` row for each project made in v2.0. It never updates or
deletes a row that v1.0 wrote, and it never opens ``jobs.sqlite3``. A rename is kept in
``project_registry`` and read from there first, so v1.0 goes on listing the name it gave
and never sees a change made in v2.0. v1.0 ignores the tables and lists the new
projects, without datasets. ``forget`` keeps the ``projects`` row: v1's datasets
refer to it, and the registry row tells migration that the project was already copied.

The registry has a schema number and numbered steps, as the project store has. ``registry_meta``
holds ``schema`` (the last step applied) and ``writers_from`` (the lowest schema that may still
write): each step names the lowest schema that may write once it is applied, and the registry
keeps the highest of them. A Studio opens the registry, applies the steps it has that the
registry lacks, and carries on. A Studio whose schema is below ``writers_from`` reads the
registry and writes nothing: every write raises :class:`RegistryReadOnly`, which names the
schema it needs. A registry made before the numbers existed has no ``schema`` and counts as 0,
and step 1 makes it what it should be.

The data directory is an argument. Nothing here asks ``paths.data_directory()``.
"""

import os
import sqlite3
import unicodedata
from collections.abc import Callable, Iterable, Iterator, Sequence
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Literal

from isd_studio.workspace.answering import Unanswered, folder_of, looks
from isd_studio.workspace.database_files import one_at_a_time
from isd_studio.workspace.projectfile import ISD_FOLDER
from isd_studio.workspace.store import STORE_FILE
from isd_studio.workspace.v1 import SCHEMA as V1_SCHEMA
from isd_studio.workspace.words import Said

__all__ = [
    "REGISTRY_STEPS",
    "Entry",
    "FolderTaken",
    "Registry",
    "RegistryBusy",
    "RegistryError",
    "RegistryReadOnly",
    "RegistryStep",
    "UnknownProject",
    "is_studio_database",
    "registry_schema_version",
    "same_folder",
]

DATABASE: Final = "workspace.sqlite3"
_JOBS: Final = "jobs.sqlite3"  # which ``jobs.Jobs`` keeps beside it
_BUSY_SECONDS: Final = 10  # how long the registry waits for whoever is in the database
_BUSY: Final = frozenset({5, 6})  # SQLITE_BUSY and SQLITE_LOCKED: someone else is in it


def is_studio_database(path: Path, data_dir: Path) -> bool:
    """Whether ``path`` names a database Studio keeps: a project's ``.isd/studio.sqlite3``, the
    registry, the job queue, or the ``-shm`` file beside one of them.

    Nothing may open such a file by hand, to hash it or to copy it: closing any descriptor of a
    file drops every lock the process holds on it, and SQLite's are such locks. Without them
    another program believes that it is alone with the database (part 3 review, M1).
    """
    try:
        path = path.resolve()
        name = path.name.casefold().removesuffix("-shm")
        if name == STORE_FILE:
            return path.parent.name.casefold() == ISD_FOLDER
        return name in (DATABASE, _JOBS) and os.path.samefile(path.parent, data_dir)
    except (
        OSError,
        RuntimeError,
    ):  # it cannot be followed, so it cannot be opened either
        return False


@dataclass(frozen=True, slots=True)
class RegistryStep:
    """One step of the registry's schema."""

    version: int
    script: str
    """SQL statements, each ended by a semicolon, which must not appear anywhere else."""
    writers_from: int
    """The lowest schema that may write once this step is applied: an older writer is safe
    when the step only adds tables, or columns with defaults, that it never looks at.

    That is half of the rule. The other half is that the newer Studio must also accept what
    an older writer leaves behind: rows with no match in a table the step added, a new
    column's default in the rows the older one inserts, and values the older one does not
    keep up to date. A step that cannot say so for each of those gives itself a
    ``writers_from`` of its own version. And an older Studio's own statements must not undo
    what a newer one has filled in: it updates a row (``ON CONFLICT … DO UPDATE``) and does
    not replace it, because a replace deletes the row and inserts one with the defaults."""


# ``state`` has no CHECK: SQLite cannot add a state to one without rebuilding the table, and
# an older Studio must not take a state it does not know for "registered", so only
# 'registered' is read as registered and every other value is as good as forgotten. An older
# Studio therefore reads a state it does not know as forgotten, and can write over it (forget
# the project, or register its folder for another). A newer Studio that cannot have that gives
# its step a ``writers_from`` above the older one's schema, and the older one writes nothing.
_REGISTRY_1 = """
CREATE TABLE IF NOT EXISTS registry_meta (
    key TEXT PRIMARY KEY, value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_registry (
    project_id INTEGER PRIMARY KEY REFERENCES projects(id),
    uuid TEXT NOT NULL UNIQUE,
    folder TEXT NOT NULL,
    lineage TEXT NOT NULL,
    last_rev INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'registered',
    hazard_warned INTEGER NOT NULL DEFAULT 0,
    name TEXT
);
"""

# Step 2 is a table that every writer has to keep: a Studio without it that changes a
# project's lineage leaves the left lineage unrecorded, and a later restore of it would be
# followed as a stranger's. So an older writer may read the registry and not write it.
_REGISTRY_2 = """
CREATE TABLE IF NOT EXISTS project_lineages (
    project_id INTEGER NOT NULL REFERENCES project_registry(project_id),
    lineage TEXT NOT NULL,
    last_rev INTEGER NOT NULL,
    PRIMARY KEY (project_id, lineage)
);
"""

# Step 3 counts the forgets of each project: a session token is minted against the count, so
# that it is dead after a forget even when the project was opened again before the service that
# minted it looked (ADR 0006, sections 6 and 10). An older writer's forget would not count, so
# it may not write.
_REGISTRY_3 = """
ALTER TABLE project_registry ADD COLUMN forgets INTEGER NOT NULL DEFAULT 0;
"""

REGISTRY_STEPS: Final = (
    RegistryStep(1, _REGISTRY_1, 1),
    RegistryStep(2, _REGISTRY_2, 2),
    RegistryStep(3, _REGISTRY_3, 3),
)
"""The registry's schema, step by step. Append; never edit a step that has been released."""


def registry_schema_version() -> int:
    """The registry schema this Studio writes."""
    return REGISTRY_STEPS[-1].version


def _statements(script: str) -> list[str]:
    return [part.strip() for part in script.split(";") if part.strip()]


class RegistryError(RuntimeError):
    """The registry cannot do what was asked."""


class RegistryReadOnly(RegistryError):
    """A newer Studio upgraded the registry past what this Studio may write.

    Reading works; every write is refused, so that this Studio does not damage what the newer
    one keeps there. ``needs`` is the registry schema a writer must have, ``have`` this
    Studio's.
    """

    def __init__(self, needs: int, have: int) -> None:
        super().__init__(
            f"The project registry was upgraded by a newer Studio (schema {needs}; this "
            f"Studio has {have}) and is read-only here: update Studio to change projects"
        )
        self.needs = needs
        self.have = have


class RegistryBusy(Said, RuntimeError):
    """Another program holds the file the registry is in, and waiting did not help.

    Not a :class:`RegistryError`: nothing was refused, so no handler of a refusal may take
    it for one.
    """


class UnknownProject(Said, RegistryError, LookupError):
    """No registered project has this integer."""

    def __init__(self, project_id: int) -> None:
        super().__init__("unknown_project", project_id=project_id)


class ParentInsideData(Said, RegistryError):
    """The folder chosen for projects is inside Studio's data folder."""


class FolderTaken(Said, RegistryError):
    """Another project, ``name``, is registered at this folder."""

    def __init__(self, folder: Path, name: str, project_id: int) -> None:
        super().__init__(
            "folder_taken",
            folder=folder,
            name=name,
            detail=f"registered for project {project_id}",
        )


@dataclass(frozen=True, slots=True)
class Entry:
    """One registered project."""

    project_id: int
    """The integer v1 clients use."""
    uuid: str
    name: str
    folder: Path
    lineage: str
    last_rev: int
    """The last revision of ``lineage`` that the registry saw."""
    forgotten: bool
    hazard_warned: bool
    """Whether the person was told once about the folder's cloud-synced or network risk."""
    forgets: int
    """How many times the project was forgotten. It never goes down, and opening the project
    again keeps it."""


def same_folder(a: Path, b: Path, *, answer_from: Sequence[Path] = ()) -> bool:
    """Whether two paths name one existing folder, or else spell one path. Each is looked
    at on a thread of its own, for a moment (:func:`~isd_studio.workspace.answering.looks`).
    Where one of them does not answer in that moment:

    - two paths that differ only as a disk without letter case reads them are on one
      drive, and the answer is waited for: taking one folder for two can rewrite what says
      which project it is;
    - others are taken for two, unless the one that did not answer is in ``answer_from``,
      which raises :class:`~isd_studio.workspace.answering.Unanswered`: for a caller that
      changes or closes something on a no."""
    if a == b:
        return True
    first, second = looks([a, b], _status)
    if first is None or second is None:
        if _folded(str(a)) == _folded(str(b)):
            return _one_file(a, b)
        for path, found in ((a, first), (b, second)):
            if found is None and path in answer_from:
                raise Unanswered("folder_not_answering", path, 15)
        return False
    if first is False or second is False:
        return False
    return os.path.samestat(first, second)


def _status(path: Path) -> os.stat_result | Literal[False]:
    """What is at ``path``; False where there is nothing, or it cannot be told."""
    try:
        return os.stat(path)
    except OSError:
        return False


def _one_file(a: Path, b: Path) -> bool:
    """Whether the two paths lead to one folder, waited for as long as it takes. It is
    noted as a call in both, so that others are turned away where it hangs."""
    with folder_of(a).call(), folder_of(b).call():
        try:
            return a.samefile(b)
        except OSError:
            return False


def _those_that_are(folder: Path, listed: Sequence[Path]) -> Callable[[Path], bool]:
    """Look at ``folder`` and at every ``listed`` one, all together and each on a thread of
    its own, and give what says of a listed path whether it is that folder. A path that was
    not looked at, or did not answer, is compared as it is spelled; one that is spelled as
    ``folder`` but for what a disk without letter case ignores is waited for, as in
    :func:`same_folder`. All of that happens here: what is given looks at nothing, and may
    be asked inside a write of the list."""
    target, *found = looks([folder, *listed], os.stat)
    same: dict[str, bool] = {}
    for path, there in zip(listed, found, strict=True):
        if there is not None and target is not None:
            same[str(path)] = os.path.samestat(there, target)
        elif path != folder and _folded(str(path)) == _folded(str(folder)):
            same[str(path)] = _one_file(path, folder)

    def is_it(other: Path) -> bool:
        return other == folder or same.get(str(other), False)

    return is_it


def _realpath(path: Path) -> str:
    return os.path.realpath(path)


def _folded(text: str) -> str:
    """``text`` with neither letter case nor Unicode form left to differ, which is how the
    volumes of macOS and Windows compare names unless they were made otherwise."""
    return unicodedata.normalize("NFD", unicodedata.normalize("NFD", text).casefold())


def _at_one_path(listed: Path, real: str | None, folder: Path) -> bool:
    """Whether the list's folder ``listed``, there or not, is at the path ``folder``, links
    followed: ``real`` is where it leads, or None where it did not answer. On a volume
    that tells ``A`` from ``a`` this says yes to more than is one path, which costs a new
    folder a number after its name and nothing else."""
    there = listed if real is None else Path(real)
    folder = Path(os.path.realpath(folder))
    if _folded(there.name) != _folded(folder.name):
        return False
    if _folded(str(there.parent)) == _folded(str(folder.parent)):
        return True
    return real is not None and same_folder(there.parent, folder.parent)


def inside_data_folder(folder: Path, data_dir: Path) -> bool:
    """Whether ``folder`` is the data folder or in it, after links are followed.

    The paths are compared as text, and then by what they name (device and inode): on a
    volume that ignores letter case, ``DATA`` is ``data``, and ``resolve()`` keeps the case
    that was typed.
    """
    resolved = folder.expanduser().resolve()
    data = data_dir.expanduser().resolve()
    if resolved == data or data in resolved.parents:
        return True
    try:
        there = data.stat()
    except OSError:
        return False  # no data folder yet: nothing but its own name is inside it
    for ancestor in (resolved, *resolved.parents):
        try:
            if os.path.samestat(ancestor.stat(), there):
                return True
        except OSError:
            continue  # not made yet
    return False


class Registry:
    """The registry of one data directory. Each call opens its own connection."""

    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir
        self.path = data_dir / DATABASE

    @contextmanager
    def _connect(self, *, write: bool) -> Iterator[sqlite3.Connection]:
        """A connection for one call, inside one transaction if it writes. A database that
        someone else holds past the wait is :class:`RegistryBusy`, at whichever step."""
        try:
            with self._open_database(write=write) as db:
                yield db
        except sqlite3.OperationalError as exc:
            if (getattr(exc, "sqlite_errorcode", 0) or 0) & 0xFF not in _BUSY:
                raise
            raise RegistryBusy("registry_busy", detail=str(exc)) from exc

    @contextmanager
    def _open_database(self, *, write: bool) -> Iterator[sqlite3.Connection]:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        with (
            one_at_a_time(self.path, _BUSY_SECONDS),
            closing(
                sqlite3.connect(self.path, timeout=_BUSY_SECONDS, isolation_level=None)
            ) as db,
        ):
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys = ON")
            db.executescript(V1_SCHEMA)
            read_only = self._bring_up_to_date(db)
            if read_only is not None:
                if write:
                    raise read_only
                db.execute("PRAGMA query_only = ON")  # nothing below may write
            if not write:
                yield db
                return
            db.execute("BEGIN IMMEDIATE")
            # The check above was made before the write lock was held, and a newer Studio can
            # upgrade the registry between the two: it is made again, with the lock, and
            # nothing is written if the registry has just been closed to this Studio.
            _, writers_from = self._versions(db)
            if writers_from > registry_schema_version():
                db.execute("ROLLBACK")
                raise RegistryReadOnly(writers_from, registry_schema_version())
            try:
                yield db
            except BaseException:
                # SQLite may have rolled back already, as when the disk is full: a ROLLBACK
                # then fails, and its error would take the place of the one that says why.
                if db.in_transaction:
                    db.execute("ROLLBACK")
                raise
            db.execute("COMMIT")

    @staticmethod
    def _versions(db: sqlite3.Connection) -> tuple[int, int]:
        """The registry's ``(schema, writers_from)``; ``(0, 0)`` before any step."""
        has_meta = db.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'registry_meta'"
        ).fetchone()
        if has_meta is None:
            return 0, 0
        seen = {
            row["key"]: row["value"]
            for row in db.execute(
                "SELECT key, value FROM registry_meta "
                "WHERE key IN ('schema', 'writers_from')"
            )
        }

        def number(key: str) -> int:
            try:
                return int(seen.get(key, "0"))
            except ValueError:
                return 0

        return number("schema"), number("writers_from")

    def _bring_up_to_date(self, db: sqlite3.Connection) -> RegistryReadOnly | None:
        """Apply the steps this Studio has and the registry lacks, in one transaction.

        Returns the refusal when the registry needs a newer writer, and then changes nothing.
        """
        ours = registry_schema_version()
        schema, writers_from = self._versions(db)
        if writers_from > ours:
            return RegistryReadOnly(writers_from, ours)
        if schema >= ours:
            return None
        db.execute("BEGIN IMMEDIATE")
        try:
            schema, writers_from = self._versions(
                db
            )  # another process may have done it
            if writers_from > ours:
                db.execute("ROLLBACK")
                return RegistryReadOnly(writers_from, ours)
            for step in REGISTRY_STEPS:
                if step.version <= schema:
                    continue
                for statement in _statements(step.script):
                    db.execute(statement)
                if step.version == 1:
                    self._add_what_early_shapes_lack(db)
                db.execute(
                    "INSERT INTO registry_meta(key, value) VALUES ('schema', ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (str(step.version),),
                )
                # The highest, not the latest: once a step is applied that an older writer
                # would break, a later step that only adds a table does not make it safe.
                db.execute(
                    "INSERT INTO registry_meta(key, value) VALUES ('writers_from', ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = CAST(MAX("
                    "CAST(registry_meta.value AS INTEGER), "
                    "CAST(excluded.value AS INTEGER)) AS TEXT)",
                    (str(step.writers_from),),
                )
        except BaseException:
            if db.in_transaction:
                db.execute("ROLLBACK")
            raise
        db.execute("COMMIT")
        return None

    @staticmethod
    def _add_what_early_shapes_lack(db: sqlite3.Connection) -> None:
        """A ``project_registry`` made before the first numbered step has no ``name``.

        (Its ``state`` may still have the CHECK the first commit gave it: that only refuses
        a state nobody writes yet, and a table is not rebuilt for it.)
        """
        columns = {
            row["name"] for row in db.execute("PRAGMA table_info(project_registry)")
        }
        if "name" not in columns:
            db.execute("ALTER TABLE project_registry ADD COLUMN name TEXT")

    # Reading -------------------------------------------------------------------------

    _SELECT = """
        SELECT r.project_id, r.uuid, COALESCE(r.name, p.name) AS name, r.folder,
               r.lineage, r.last_rev,
               r.state, r.hazard_warned, r.forgets
        FROM project_registry r JOIN projects p ON p.id = r.project_id
    """

    @staticmethod
    def _entry(row: sqlite3.Row) -> Entry:
        return Entry(
            project_id=row["project_id"],
            uuid=row["uuid"],
            name=row["name"],
            folder=Path(row["folder"]),
            lineage=row["lineage"],
            last_rev=row["last_rev"],
            forgotten=row["state"] != "registered",
            hazard_warned=bool(row["hazard_warned"]),
            forgets=int(row["forgets"]),
        )

    def entry(self, project_id: int) -> Entry | None:
        with self._connect(write=False) as db:
            row = db.execute(
                self._SELECT + " WHERE r.project_id = ?", (project_id,)
            ).fetchone()
        return None if row is None else self._entry(row)

    def by_uuid(self, uuid: str) -> Entry | None:
        with self._connect(write=False) as db:
            row = db.execute(self._SELECT + " WHERE r.uuid = ?", (uuid,)).fetchone()
        return None if row is None else self._entry(row)

    def by_folder(self, folder: Path) -> Entry | None:
        """The registered, not forgotten, project whose folder is ``folder``."""
        folder = folder.resolve()
        entries = self.entries()
        is_it = _those_that_are(folder, [entry.folder for entry in entries])
        return next((entry for entry in entries if is_it(entry.folder)), None)

    def free_folders(self, parent: Path, names: Iterable[str]) -> Iterator[Path]:
        """Of ``names`` in ``parent``, in their order, those that are free: nothing is on
        the disk there, and the list has no project there.

        Whatever puts a project in a new folder takes its name from here. The disk alone
        does not say: a project whose folder was moved or deleted is still on the list, and
        a new folder of its name would be taken for that project's."""
        listed = [entry.folder for entry in self.entries()]
        real = looks(listed, _realpath)
        for name in names:
            folder = parent / name
            if not os.path.lexists(folder) and not any(
                _at_one_path(other, there, folder)
                for other, there in zip(listed, real, strict=True)
            ):
                yield folder

    def entries(self, *, forgotten: bool = False) -> list[Entry]:
        """Every registered project by integer; the forgotten ones only if asked."""
        with self._connect(write=False) as db:
            rows = db.execute(self._SELECT + " ORDER BY r.project_id").fetchall()
        return [e for e in map(self._entry, rows) if forgotten or not e.forgotten]

    def read_only(self) -> RegistryReadOnly | None:
        """What every write would be told, or None when this Studio may write the registry.

        A newer Studio that upgraded it past this Studio's schema leaves it to read.
        """
        with self._connect(write=False) as db:
            _, writers_from = self._versions(db)
        ours = registry_schema_version()
        return RegistryReadOnly(writers_from, ours) if writers_from > ours else None

    def listing(self) -> list[tuple[int, str]]:
        """Every project a client may use, by integer: the ``projects`` table that version
        1.0 lists from, without the projects that were forgotten, under the name a rename
        gave (the registry's own column; version 1.0's row is never updated). Projects of
        version 1.0 that have not been migrated are in it, so listing never migrates one."""
        with self._connect(write=False) as db:
            rows = db.execute(
                "SELECT p.id, COALESCE(r.name, p.name) AS name FROM projects p "
                "LEFT JOIN project_registry r ON r.project_id = p.id "
                "WHERE r.state IS NULL OR r.state != 'forgotten' ORDER BY p.id"
            ).fetchall()
        return [(int(row["id"]), str(row["name"])) for row in rows]

    def migration_parent(self) -> Path | None:
        """The folder the person chose for migrated projects, or None."""
        with self._connect(write=False) as db:
            row = db.execute(
                "SELECT value FROM registry_meta WHERE key = 'migration_parent'"
            ).fetchone()
        return None if row is None else Path(row["value"])

    def set_migration_parent(self, folder: Path | None) -> None:
        """Choose the folder that version 1.0 projects are migrated into; None clears it.

        A folder inside the data folder is refused: the data folder is what a person deletes
        "to remove everything" or backs up as one thing, and a project folder in it is lost
        or left out with it, which is what moving projects out of it was for.
        """
        if folder is not None and inside_data_folder(folder, self.data_dir):
            raise ParentInsideData(
                "parent_inside_data", folder=folder, data=self.data_dir
            )
        chosen = None  # looked at before the write, which no folder may hold up
        if folder is not None:
            chosen = str(folder.expanduser().resolve())
        with self._connect(write=True) as db:
            if chosen is None:
                db.execute("DELETE FROM registry_meta WHERE key = 'migration_parent'")
            else:
                db.execute(
                    "INSERT OR REPLACE INTO registry_meta(key, value) VALUES "
                    "('migration_parent', ?)",
                    (chosen,),
                )

    def v1_project(self, project_id: int) -> str | None:
        """The name of a project of version 1.0 or 2.0 with this integer, or None."""
        with self._connect(write=False) as db:
            row = db.execute(
                "SELECT name FROM projects WHERE id = ?", (project_id,)
            ).fetchone()
        return None if row is None else str(row["name"])

    def high_water(self) -> int:
        """The largest integer ever issued, or 0."""
        with self._connect(write=False) as db:
            return self._high_water(db)

    @staticmethod
    def _high_water(db: sqlite3.Connection) -> int:
        row = db.execute(
            "SELECT value FROM registry_meta WHERE key = 'id_high_water'"
        ).fetchone()
        top = db.execute("SELECT MAX(id) FROM projects").fetchone()[0] or 0
        return max(int(row["value"]) if row else 0, top)

    # Writing -------------------------------------------------------------------------

    def new_project(
        self, name: str, uuid: str, folder: Path, lineage: str, last_rev: int = 0
    ) -> Entry:
        """Issue the next integer and register a project made in v2.0.

        The name is stripped and must not be blank, as ``workspace.create_project`` of
        v1.0 has it, because v1.0 lists the name of this row.
        """
        if not name.strip():
            raise ValueError("A project name is required")
        name = name.strip()
        folder = folder.resolve()
        is_it = self._listed_at(folder)
        with self._connect(write=True) as db:
            self._require_free(db, folder, None, is_it)
            project_id = self._high_water(db) + 1
            db.execute(
                "INSERT INTO projects(id, name) VALUES (?, ?)", (project_id, name)
            )
            db.execute(  # an update, not a replace: a replace drops a newer column's value
                "INSERT INTO registry_meta(key, value) VALUES ('id_high_water', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (str(project_id),),
            )
            self._insert(db, project_id, uuid, folder, lineage, last_rev)
            entry = self._written(db, project_id)
        return entry

    def adopt(
        self, project_id: int, uuid: str, folder: Path, lineage: str, last_rev: int
    ) -> Entry:
        """Register a v1 project, under the integer v1 gave it, once it has a folder."""
        folder = folder.resolve()
        is_it = self._listed_at(folder)
        with self._connect(write=True) as db:
            if (
                db.execute(
                    "SELECT 1 FROM projects WHERE id = ?", (project_id,)
                ).fetchone()
                is None
            ):
                raise UnknownProject(project_id)
            self._require_free(db, folder, project_id, is_it)
            self._insert(db, project_id, uuid, folder, lineage, last_rev)
            entry = self._written(db, project_id)
        return entry

    @staticmethod
    def _insert(
        db: sqlite3.Connection,
        project_id: int,
        uuid: str,
        folder: Path,
        lineage: str,
        last_rev: int,
    ) -> None:
        try:
            db.execute(
                "INSERT INTO project_registry(project_id, uuid, folder, lineage, last_rev) "
                "VALUES (?, ?, ?, ?, ?)",
                (project_id, uuid, str(folder), lineage, last_rev),
            )
        except sqlite3.IntegrityError as exc:
            raise RegistryError(
                f"Project {project_id} or UUID {uuid} is already registered"
            ) from exc

    def _listed_at(self, folder: Path) -> Callable[[Path], bool]:
        """What :meth:`_require_free` compares the listed paths with: looked at before the
        write transaction, which no folder may hold up."""
        return _those_that_are(folder, [entry.folder for entry in self.entries()])

    def _require_free(
        self,
        db: sqlite3.Connection,
        folder: Path,
        project_id: int | None,
        is_it: Callable[[Path], bool],
    ) -> None:
        """Refuse a folder that another registered project already has."""
        rows = db.execute(
            "SELECT r.project_id, r.folder, COALESCE(r.name, p.name) AS name "
            "FROM project_registry r JOIN projects p ON p.id = r.project_id "
            "WHERE r.state = 'registered'"
        ).fetchall()
        for row in rows:
            if row["project_id"] != project_id and is_it(Path(row["folder"])):
                raise FolderTaken(folder, row["name"], row["project_id"])

    def _written(self, db: sqlite3.Connection, project_id: int) -> Entry:
        """The entry as the transaction that writes it sees it. A writer returns this and
        does not look again: the second look can find the database in use, and what was
        done would be told as not done."""
        row = db.execute(
            self._SELECT + " WHERE r.project_id = ?", (project_id,)
        ).fetchone()
        if row is None:
            raise UnknownProject(project_id)
        return self._entry(row)

    def relocate(
        self, project_id: int, folder: Path, *, forgets: int | None = None
    ) -> Entry:
        """Point a registered project at the folder it was moved to; register it again.
        ``forgets`` is the count the caller read with what it decided on: where the project
        was forgotten since, :class:`UnknownProject`, and it stays forgotten."""
        folder = folder.resolve()
        is_it = self._listed_at(folder)
        with self._connect(write=True) as db:
            self._require_free(db, folder, project_id, is_it)
            if forgets is not None:
                row = db.execute(
                    "SELECT forgets FROM project_registry WHERE project_id = ?",
                    (project_id,),
                ).fetchone()
                if row is not None and int(row["forgets"]) != forgets:
                    raise UnknownProject(project_id)
            self._update(
                db, project_id, "folder = ?, state = 'registered'", (str(folder),)
            )
            entry = self._written(db, project_id)
        return entry

    def forget(self, project_id: int) -> Entry:
        """Drop the registration; the folder, the ``projects`` row and the integer stay."""
        with self._connect(write=True) as db:
            self._update(
                db, project_id, "state = 'forgotten', forgets = forgets + 1", ()
            )
            entry = self._written(db, project_id)
        return entry

    def rename(self, project_id: int, name: str) -> Entry:
        """Rename a project. The new name is the registry's own: v1's ``projects`` row
        keeps the name v1 gave it, and v1.0 never sees the change."""
        if not name.strip():
            raise ValueError("A project name is required")
        with self._connect(write=True) as db:
            self._update(db, project_id, "name = ?", (name.strip(),))
            entry = self._written(db, project_id)
        return entry

    def followed(self, project_id: int, lineage: str) -> bool:
        """Whether this registry followed ``lineage`` for the project, now or before."""
        with self._connect(write=False) as db:
            return (
                db.execute(
                    "SELECT 1 FROM project_registry WHERE project_id = ? AND lineage = ? "
                    "UNION SELECT 1 FROM project_lineages "
                    "WHERE project_id = ? AND lineage = ?",
                    (project_id, lineage, project_id, lineage),
                ).fetchone()
                is not None
            )

    def whose_lineage(self, lineage: str, *, besides: int | None) -> Entry | None:
        """A project other than ``besides`` whose log ``lineage`` is, now or before."""
        with self._connect(write=False) as db:
            row = db.execute(
                "SELECT project_id FROM project_registry "
                "WHERE lineage = ? AND project_id IS NOT ? "
                "UNION SELECT project_id FROM project_lineages "
                "WHERE lineage = ? AND project_id IS NOT ?",
                (lineage, besides, lineage, besides),
            ).fetchone()
        return None if row is None else self.entry(row["project_id"])

    def set_lineage(self, project_id: int, lineage: str, last_rev: int) -> Entry:
        """Start following another lineage: a restored ``.isd/``, or one that another
        installation started. The lineage left is remembered, so that its coming back is
        found out."""
        with self._connect(write=True) as db:
            self._required_row(db, project_id)
            db.execute(  # an update, not a replace: see ``new_project``
                "INSERT INTO project_lineages(project_id, lineage, last_rev) "
                "SELECT project_id, lineage, last_rev FROM project_registry "
                "WHERE project_id = ? "
                "ON CONFLICT(project_id, lineage) DO UPDATE SET last_rev = excluded.last_rev",
                (project_id,),
            )
            self._update(
                db, project_id, "lineage = ?, last_rev = ?", (lineage, last_rev)
            )
            entry = self._written(db, project_id)
        return entry

    def note_revision(self, uuid: str, lineage: str, rev: int) -> bool:
        """Record that ``rev`` of ``lineage`` exists; never lowers the last revision seen.

        Returns whether the registry changed.
        """
        with self._connect(write=True) as db:
            changed = db.execute(
                "UPDATE project_registry SET last_rev = ? "
                "WHERE uuid = ? AND lineage = ? AND last_rev < ?",
                (rev, uuid, lineage, rev),
            ).rowcount
        return changed > 0

    def mark_warned(self, project_id: int) -> None:
        """Remember that the person was told about the folder's risk."""
        with self._connect(write=True) as db:
            self._update(db, project_id, "hazard_warned = 1", ())

    def _required_row(self, db: sqlite3.Connection, project_id: int) -> None:
        row = db.execute(
            "SELECT 1 FROM project_registry WHERE project_id = ?", (project_id,)
        ).fetchone()
        if row is None:
            raise UnknownProject(project_id)

    def _update(
        self,
        db: sqlite3.Connection,
        project_id: int,
        assignments: str,
        values: tuple[object, ...],
    ) -> None:
        self._required_row(db, project_id)
        db.execute(
            f"UPDATE project_registry SET {assignments} WHERE project_id = ?",
            (*values, project_id),
        )
