"""Reading what version 1.0 kept, and nothing else (ADR 0003, section 2, "v1.0 projects").

Migration copies. The data directory of version 1.0 is therefore opened for reading only:
``workspace.sqlite3`` and ``jobs.sqlite3`` through a SQLite URI with ``mode=ro`` and
``query_only``, and ``artifacts/`` by listing and reading files. Nothing in this module
creates, changes, locks or deletes a file in the data directory. A database that needs
recovery before it can be read (a crashed writer left a journal that only a writer can
roll back) is reported as such and not touched.

A project's datasets, records, experiments and artifacts come from one moment even if
another process writes meanwhile: what it holds is read in one transaction, and version 1.0
only appends.

**The read is a copy.** ``workspace.sqlite3`` is also the registry's database, and
version 1.0's own writers use it: a rollback journal lets a reader block every writer for
as long as its transaction is open. Reading a project of millions of records while
building its folder held that lock for 13 seconds. So the rows are only *copied*, as they
are, into a private SQLite file (``ATTACH`` and ``INSERT … SELECT``, which streams:
nothing is held in memory), and what the caller reads afterwards, in either order, comes
from the copy, which only it can see and which is removed when the block ends. The records
are copied batch by batch, and between two batches the file is let go: one thread of this
process has it at a time (:mod:`~isd_studio.workspace.database_files`), and a copy of
400 MB of records would keep it from every request for seconds.
"""

import errno
import os
import shutil
import sqlite3
import tempfile
import time
from collections.abc import Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from isd_studio.workspace.database_files import one_at_a_time
from isd_studio.workspace.store import _uri as read_only_uri

__all__ = [
    "LegacyArtifact",
    "LegacyDataset",
    "LegacyError",
    "LegacyExperiment",
    "LegacyJob",
    "LegacyProject",
    "LegacyReader",
    "ProjectView",
    "copy_folder_prefix",
]

WORKSPACE: Final = "workspace.sqlite3"
JOBS: Final = "jobs.sqlite3"
ARTIFACTS: Final = "artifacts"
_SQLITE_FULL: Final = 13  # the primary result code: the disk or the database is full
_BUSY_SECONDS: Final = 10  # how long a read waits for a program that writes the file
_COPY_PREFIX: Final = "read-"
_COPY_FILE: Final = "project.sqlite3"


def copy_folder_prefix(project_id: int) -> str:
    """How the names of the folders that hold project ``project_id``'s private copy begin,
    so that a caller can remove those a crashed run left."""
    return f"{_COPY_PREFIX}{project_id}-"


class LegacyError(RuntimeError):
    """Version 1.0's data cannot be read as it stands. It is left as it is."""


@dataclass(frozen=True, slots=True)
class LegacyDataset:
    id: int
    name: str
    source: str


@dataclass(frozen=True, slots=True)
class LegacyExperiment:
    id: int
    dataset_id: int
    name: str


@dataclass(frozen=True, slots=True)
class LegacyArtifact:
    id: int
    experiment_id: int
    name: str
    kind: str
    path: str


@dataclass(frozen=True, slots=True)
class LegacyJob:
    id: int
    operation: str
    device: str
    parameters: str
    """The JSON text as version 1.0 stored it."""
    owner: int
    status: str
    progress: float
    message: str
    result: str | None
    """The JSON text as version 1.0 stored it, or None."""
    error: str | None


@dataclass(frozen=True, slots=True)
class LegacyProject:
    """A project as version 1.0 held it at one moment. Its records are of that moment too."""

    id: int
    name: str
    datasets: list[LegacyDataset]
    experiments: list[LegacyExperiment]
    artifacts: list[LegacyArtifact]


_BATCH: Final = 5_000
"""The records copied while version 1.0's file is had: a few megabytes of them, so that
another request waits a moment for the file and not for a whole copy."""


def _give_way() -> None:
    """Let a request that waits for version 1.0's file have it before the next batch."""
    time.sleep(0.001)


@contextmanager
def _connect(path: Path) -> Iterator[sqlite3.Connection]:
    with (
        one_at_a_time(path, _BUSY_SECONDS),
        closing(
            sqlite3.connect(read_only_uri(path, "ro"), uri=True, timeout=_BUSY_SECONDS)
        ) as db,
    ):
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only = ON")
        yield db


_DIGEST_QUERIES: Final = (
    ("SELECT count(*), coalesce(max(id), 0) FROM datasets WHERE project_id = ?"),
    ("SELECT count(*), coalesce(max(id), 0) FROM experiments WHERE project_id = ?"),
    (
        "SELECT count(*), coalesce(max(a.id), 0) FROM artifacts a "
        "JOIN experiments e ON e.id = a.experiment_id WHERE e.project_id = ?"
    ),
)


def _listing(folder: Path) -> tuple[tuple[str, int, int], ...]:
    """Every file and folder under ``folder`` with its size and modification time, without
    following links; what cannot be read is left out."""
    found: list[tuple[str, int, int]] = []
    for current, folders, files in os.walk(folder, followlinks=False):
        for name in sorted(folders) + sorted(files):
            path = Path(current) / name
            try:
                status = path.lstat()
            except OSError:
                continue
            found.append(
                (
                    path.relative_to(folder).as_posix(),
                    status.st_size,
                    status.st_mtime_ns,
                )
            )
    return tuple(sorted(found))


class LegacyReader:
    """Reads one version 1.0 data directory."""

    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir

    @property
    def workspace_path(self) -> Path:
        return self.data_dir / WORKSPACE

    @property
    def jobs_path(self) -> Path:
        return self.data_dir / JOBS

    def artifact_folder(self, project_id: int) -> Path:
        """Where version 1.0 kept the files it made for a project."""
        return self.data_dir / ARTIFACTS / str(project_id)

    def project_ids(self) -> list[int]:
        """The projects version 1.0 has, by integer."""
        if not self.workspace_path.is_file():
            return []
        try:
            with _connect(self.workspace_path) as db:
                return [r[0] for r in db.execute("SELECT id FROM projects ORDER BY id")]
        except sqlite3.DatabaseError as exc:
            raise LegacyError(f"{self.workspace_path} cannot be read: {exc}") from exc

    @contextmanager
    def read(
        self, project_id: int, scratch: Path | None = None
    ) -> Iterator["ProjectView"]:
        """A project and its records, as version 1.0 held them at one moment.

        The project's rows are copied into a private file made in ``scratch`` (the
        system's temporary folder if not given), version 1.0's file is let go, and the view
        reads the copy. The copy is removed when the block ends, however it ends.

        Raises :class:`LegacyError` for a project version 1.0 does not have. A copy that
        cannot be written (a full disk) raises the ``OSError`` as it is.
        """
        if not self.workspace_path.is_file():
            raise LegacyError(f"Version 1.0 has no project {project_id}")
        if scratch is not None:
            scratch.mkdir(parents=True, exist_ok=True)
        folder = Path(
            tempfile.mkdtemp(prefix=copy_folder_prefix(project_id), dir=scratch)
        )
        try:
            copy = folder / _COPY_FILE
            project = self._take_copy(project_id, copy)
            with closing(sqlite3.connect(copy)) as db:
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA query_only = ON")
                yield ProjectView(project, db, copy.stat().st_size)
        finally:
            shutil.rmtree(folder, ignore_errors=True)

    def _take_copy(self, project_id: int, copy: Path) -> LegacyProject:
        """Copy the project's rows into ``copy``: what it holds is read in one transaction
        on version 1.0's file, and the records follow batch by batch, with the file let go
        in between.

        Version 1.0 only appends, and it commits a dataset's records together with the
        dataset, so what a later batch reads is what the first transaction saw. The file is
        had for one batch at a time: another request that needs it, version 1.0's own or one
        for the registry, waits for a batch and not for the copy
        (:mod:`~isd_studio.workspace.database_files`)."""
        try:
            with closing(
                sqlite3.connect(
                    copy, uri=True, timeout=_BUSY_SECONDS, isolation_level=None
                )
            ) as db:
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA journal_mode = OFF")  # the copy is thrown away
                db.execute("PRAGMA synchronous = OFF")
                db.execute(
                    "CREATE TABLE records ("
                    "dataset_id INTEGER NOT NULL, position INTEGER NOT NULL, "
                    "id TEXT NOT NULL, sequence TEXT NOT NULL, target TEXT, "
                    '"group" TEXT, split TEXT, PRIMARY KEY (dataset_id, position)) '
                    "WITHOUT ROWID"
                )
                uri = read_only_uri(self.workspace_path, "ro")
                with self._version_1(db, uri):
                    row = db.execute(
                        "SELECT id, name FROM v1.projects WHERE id = ?", (project_id,)
                    ).fetchone()
                    if row is None:
                        raise LegacyError(f"Version 1.0 has no project {project_id}")
                    datasets = [
                        LegacyDataset(r["id"], r["name"], r["source"])
                        for r in db.execute(
                            "SELECT id, name, source FROM v1.datasets "
                            "WHERE project_id = ? ORDER BY id",
                            (project_id,),
                        )
                    ]
                    experiments = [
                        LegacyExperiment(r["id"], r["dataset_id"], r["name"])
                        for r in db.execute(
                            "SELECT id, dataset_id, name FROM v1.experiments "
                            "WHERE project_id = ? ORDER BY id",
                            (project_id,),
                        )
                    ]
                    artifacts = [
                        LegacyArtifact(
                            r["id"], r["experiment_id"], r["name"], r["kind"], r["path"]
                        )
                        for r in db.execute(
                            "SELECT a.id, a.experiment_id, a.name, a.kind, a.path "
                            "FROM v1.artifacts a JOIN v1.experiments e "
                            "ON e.id = a.experiment_id WHERE e.project_id = ? ORDER BY a.id",
                            (project_id,),
                        )
                    ]
                for dataset in datasets:
                    self._copy_records(db, uri, dataset.id)
                db.execute(
                    "CREATE INDEX records_by_id ON records (dataset_id, id, position)"
                )
                return LegacyProject(
                    row["id"], row["name"], datasets, experiments, artifacts
                )
        except sqlite3.DatabaseError as exc:
            if (getattr(exc, "sqlite_errorcode", 0) or 0) & 0xFF == _SQLITE_FULL:
                # The copy could not be written: that is the disk's, not version 1.0's.
                raise OSError(
                    errno.ENOSPC, os.strerror(errno.ENOSPC), str(copy)
                ) from exc
            raise LegacyError(f"{self.workspace_path} cannot be read: {exc}") from exc

    @contextmanager
    def _version_1(self, db: sqlite3.Connection, uri: str) -> Iterator[None]:
        """Version 1.0's file, attached to ``db`` as ``v1`` inside one read transaction,
        while this thread has the file's turn."""
        with one_at_a_time(self.workspace_path, _BUSY_SECONDS):
            db.execute("ATTACH DATABASE ? AS v1", (uri,))
            try:
                db.execute("BEGIN")  # the first read takes the lock; COMMIT frees it
                yield
                db.execute("COMMIT")
            finally:
                if db.in_transaction:
                    db.execute("ROLLBACK")
                db.execute("DETACH DATABASE v1")

    def _copy_records(self, db: sqlite3.Connection, uri: str, dataset_id: int) -> None:
        after = -1  # positions count from 1
        while True:
            with self._version_1(db, uri):
                moved = db.execute(
                    "INSERT INTO main.records SELECT dataset_id, position, id, "
                    'sequence, target, "group", split FROM v1.records '
                    "WHERE dataset_id = ? AND position > ? ORDER BY position LIMIT ?",
                    (dataset_id, after, _BATCH),
                ).rowcount
            if moved < _BATCH:
                return
            after = db.execute(
                "SELECT max(position) FROM records WHERE dataset_id = ?", (dataset_id,)
            ).fetchone()[0]
            _give_way()

    def digest(self, project_id: int) -> tuple[object, ...]:
        """A cheap fingerprint of what :meth:`read` and :meth:`jobs` would find for a project,
        for telling whether version 1.0 changed it meanwhile; equal digests mean equal data
        for every write version 1.0 makes (it appends, and a file of ``artifacts/`` is
        written once).

        It holds the project's name, the count and the greatest ID of its datasets,
        experiments and artifacts, the ID and status of its jobs, and the name, size and
        modification time of every file and folder under ``artifacts/<project>/``. Records
        are not counted: version 1.0 writes them with the dataset they belong to, never
        after, and counting millions of them would make the digest less cheap than the
        read it guards. One read transaction, which ends at once.
        """
        found: list[object] = []
        if self.workspace_path.is_file():
            try:
                with _connect(self.workspace_path) as db:
                    db.execute("BEGIN")
                    rows = db.execute(
                        "SELECT name FROM projects WHERE id = ?", (project_id,)
                    ).fetchall()
                    found.append(tuple(tuple(row) for row in rows))  # plain data
                    for sql in _DIGEST_QUERIES:
                        found.append(tuple(db.execute(sql, (project_id,)).fetchone()))
            except sqlite3.DatabaseError as exc:
                raise LegacyError(
                    f"{self.workspace_path} cannot be read: {exc}"
                ) from exc
        found.append(tuple((job.id, job.status) for job in self.jobs(project_id)))
        found.append(_listing(self.artifact_folder(project_id)))
        return tuple(found)

    def jobs(self, project_id: int) -> list[LegacyJob]:
        """The jobs of a project, oldest first. Jobs of no project are not asked for."""
        if not self.jobs_path.is_file():
            return []
        try:
            with _connect(self.jobs_path) as db:
                rows = db.execute(
                    "SELECT id, operation, device, parameters, owner, status, progress, "
                    "message, result, error FROM jobs WHERE project_id = ? ORDER BY id",
                    (project_id,),
                ).fetchall()
        except sqlite3.DatabaseError as exc:
            raise LegacyError(f"{self.jobs_path} cannot be read: {exc}") from exc
        return [
            LegacyJob(
                r["id"],
                r["operation"],
                r["device"],
                r["parameters"],
                r["owner"],
                r["status"],
                r["progress"],
                r["message"],
                r["result"],
                r["error"],
            )
            for r in rows
        ]


class ProjectView:
    """What :meth:`LegacyReader.read` hands out, valid inside its block. It reads a private
    copy, so nothing here holds a lock on version 1.0's files or can change them."""

    def __init__(
        self, project: LegacyProject, db: sqlite3.Connection, copy_bytes: int
    ) -> None:
        self.project = project
        self._db = db
        self.copy_bytes = copy_bytes
        """The size of the copy of the records: about what the new store and each CSV
        take, which a caller that checks for room uses."""

    def records(self, dataset_id: int) -> Iterator[sqlite3.Row]:
        """A dataset's records in their order, with ``position`` as version 1.0 numbered
        it, ``id``, ``sequence``, ``target``, ``group`` and ``split``, one at a time."""
        yield from self._db.execute(
            "SELECT position, id, sequence, target, "
            '"group" AS "group", split FROM records '
            "WHERE dataset_id = ? ORDER BY position",
            (dataset_id,),
        )

    def records_by_id(self, dataset_id: int) -> Iterator[sqlite3.Row]:
        """The same records in the order of their ``id`` (then ``position``), which is the
        order a dataset's fingerprint is taken in, one at a time."""
        yield from self._db.execute(
            "SELECT position, id, sequence, target, "
            '"group" AS "group", split FROM records '
            "WHERE dataset_id = ? ORDER BY id, position",
            (dataset_id,),
        )
