"""Reading what version 1.0 kept, and nothing else (ADR 0003, section 2, "v1.0 projects").

Migration copies. The data directory of version 1.0 is therefore opened for reading only:
``workspace.sqlite3`` and ``jobs.sqlite3`` through a SQLite URI with ``mode=ro`` and
``query_only``, and ``artifacts/`` by listing and reading files. Nothing in this module
creates, changes, locks or deletes a file in the data directory. A database that needs
recovery before it can be read (a crashed writer left a journal that only a writer can
roll back) is reported as such and not touched.

A project is read in one read transaction, so its datasets, records, experiments and
artifacts come from one moment even if another process writes meanwhile.
"""

import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Final

__all__ = [
    "LegacyArtifact",
    "LegacyDataset",
    "LegacyError",
    "LegacyExperiment",
    "LegacyJob",
    "LegacyProject",
    "LegacyReader",
]

WORKSPACE: Final = "workspace.sqlite3"
JOBS: Final = "jobs.sqlite3"
ARTIFACTS: Final = "artifacts"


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
    """A project as one read transaction saw it. Records are read from the same moment."""

    id: int
    name: str
    datasets: list[LegacyDataset]
    experiments: list[LegacyExperiment]
    artifacts: list[LegacyArtifact]


def _connect(path: Path) -> sqlite3.Connection:
    db = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA query_only = ON")
    return db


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
            with closing(_connect(self.workspace_path)) as db:
                return [r[0] for r in db.execute("SELECT id FROM projects ORDER BY id")]
        except sqlite3.DatabaseError as exc:
            raise LegacyError(f"{self.workspace_path} cannot be read: {exc}") from exc

    @contextmanager
    def read(self, project_id: int) -> Iterator["ProjectView"]:
        """A project and its records, from one read transaction.

        Raises :class:`LegacyError` for a project version 1.0 does not have.
        """
        if not self.workspace_path.is_file():
            raise LegacyError(f"Version 1.0 has no project {project_id}")
        try:
            with closing(_connect(self.workspace_path)) as db:
                db.execute("BEGIN")
                row = db.execute(
                    "SELECT id, name FROM projects WHERE id = ?", (project_id,)
                ).fetchone()
                if row is None:
                    raise LegacyError(f"Version 1.0 has no project {project_id}")
                datasets = [
                    LegacyDataset(r["id"], r["name"], r["source"])
                    for r in db.execute(
                        "SELECT id, name, source FROM datasets WHERE project_id = ? ORDER BY id",
                        (project_id,),
                    )
                ]
                experiments = [
                    LegacyExperiment(r["id"], r["dataset_id"], r["name"])
                    for r in db.execute(
                        "SELECT id, dataset_id, name FROM experiments "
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
                        "FROM artifacts a JOIN experiments e ON e.id = a.experiment_id "
                        "WHERE e.project_id = ? ORDER BY a.id",
                        (project_id,),
                    )
                ]
                project = LegacyProject(
                    row["id"], row["name"], datasets, experiments, artifacts
                )
                yield ProjectView(project, db)
        except sqlite3.DatabaseError as exc:
            raise LegacyError(f"{self.workspace_path} cannot be read: {exc}") from exc

    def jobs(self, project_id: int) -> list[LegacyJob]:
        """The jobs of a project, oldest first. Jobs of no project are not asked for."""
        if not self.jobs_path.is_file():
            return []
        try:
            with closing(_connect(self.jobs_path)) as db:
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
    """What :meth:`LegacyReader.read` hands out, valid inside its block."""

    def __init__(self, project: LegacyProject, db: sqlite3.Connection) -> None:
        self.project = project
        self._db = db

    def records(self, dataset_id: int) -> Iterator[sqlite3.Row]:
        """A dataset's records in their order, with ``position`` as version 1.0 numbered
        it, ``id``, ``sequence``, ``target``, ``group`` and ``split``."""
        yield from self._db.execute(
            "SELECT position, id, sequence, target, "
            '"group" AS "group", split FROM records '
            "WHERE dataset_id = ? ORDER BY position",
            (dataset_id,),
        )
