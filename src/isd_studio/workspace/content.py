"""What version 1's routes ask of a project, answered from the project store.

``Content`` has the eight functions that ``workspace/v1.py`` has, with the same arguments,
the same return values and the same errors, over ``Projects`` instead of ``workspace.sqlite3``:
``list_projects``, ``create_project``, ``project``, ``import_dataset``, ``records``,
``save_experiment``, ``artifact`` and ``dataset_source``. Each write is one transaction on
the project's store that appends one revision, by the actor ``local``: version 1's routes
carry the service secret, which is what ``local`` is (ADR 0003, section 3).

**What differs from version 1.0, on purpose.**

* A dataset, experiment and artifact ID is the project's own: the first dataset of every
  project is 1, as the ADR has it, where version 1.0 counted across projects. Every
  consumer of those IDs already asks with a project ID.
* A project is a folder. ``create_project`` makes it in the folder migrated projects go to
  (``Projects.migration_parent``), and the first use of a project of version 1.0 copies it
  there (``migrate.py``).
* Only the service that owns a project writes it. A write on a project another service
  owns raises :class:`~isd_studio.workspace.lock.NotOwner`, which the route answers with
  409 where version 1.0 accepted it; reads work from any service. Forwarding such a write
  to its owner is a later piece (C04).
* An artifact is ``project`` storage when its file is inside the project folder and
  ``external`` otherwise, with the hash of the file as it was registered. Version 1.0
  recorded the path only. The ``path`` this API returns is absolute, as it was.
* A dataset also gets ``data/<id>-<name>.csv`` in the project folder (``datafiles.py``).
"""

import logging
import sqlite3
from collections.abc import Sequence
from pathlib import Path
from typing import Any, Final

from isd_studio.workspace.datafiles import (
    dataset_file,
    fingerprint,
    hash_file,
    write_csv,
)
from isd_studio.workspace.lock import NotOwner
from isd_studio.workspace.projectfile import ISD_FOLDER
from isd_studio.workspace.projects import (
    Project,
    ProjectMissing,
    Projects,
)
from isd_studio.workspace.registry import UnknownProject
from isd_studio.workspace.store import StoreReadOnly, timestamp
from isd_studio.workspace.v1 import (
    NotFound,
    Record,
    dataset_input,
    open_input,
    parse_records,
)

__all__ = ["LOCAL", "Content"]

log = logging.getLogger(__name__)

LOCAL: Final = {"kind": "local"}
"""The actor of a v1 route: the service secret, which is what ``local`` names."""


class Content:
    """The content of the projects of one data directory, for version 1's routes."""

    def __init__(self, projects: Projects) -> None:
        self.projects = projects

    def close(self) -> None:
        """Checkpoint every open project and release its lock."""
        self.projects.close()

    # Opening -------------------------------------------------------------------------

    def _open(self, project_id: int, *, unknown: str | None = None) -> Project:
        """The project, migrated first if it is one of version 1.0's.

        Version 1.0 said "Dataset 3 does not exist in project 9" where it looked up a
        dataset or an artifact of a project that is not there, and "Project 9 does not
        exist" elsewhere. ``unknown`` is the first kind of message.
        """
        try:
            return self.projects.use(project_id)
        except UnknownProject as exc:
            raise NotFound(unknown or f"Project {project_id} does not exist") from exc
        except ProjectMissing as exc:
            raise NotFound(str(exc)) from exc

    @staticmethod
    def _writable(project: Project) -> None:
        """Refuse a write this process may not make: another service owns the project, or
        its store is read-only."""
        if project.owner_info is not None:
            raise NotOwner(project.folder, project.owner_info)
        if not project.owner:
            reason = project.read_only_reason or "read-only"
            raise StoreReadOnly(
                reason, f"Project {project.project_id} is read-only here ({reason})"
            )

    # Projects ------------------------------------------------------------------------

    def list_projects(self) -> list[dict[str, object]]:
        """Every project, by integer. Listing migrates none."""
        return [
            {"id": number, "name": name}
            for number, name in self.projects.registry.listing()
        ]

    def create_project(self, name: str) -> dict[str, object]:
        if not name.strip():
            raise ValueError("A project name is required")
        name = name.strip()
        project = self.projects.create(name, self.projects.migration_parent())
        with project.store.transaction(LOCAL, "projects.create") as tx:
            tx.changed(f"isd://{project.uuid}/", name)
        return {"id": project.project_id, "name": name}

    def project(self, project_id: int) -> dict[str, object]:
        project = self._open(project_id)
        with project.store.read() as db:
            datasets = db.execute(
                "SELECT d.id, d.name, d.source, COUNT(r.id) AS record_count "
                "FROM datasets d LEFT JOIN records r ON r.dataset_id = d.id "
                "GROUP BY d.id ORDER BY d.id"
            ).fetchall()
            experiments = []
            for experiment in db.execute(
                "SELECT id, name, dataset_id FROM experiments ORDER BY id"
            ).fetchall():
                artifacts = db.execute(
                    "SELECT id, name, kind, path, storage FROM artifacts "
                    "WHERE experiment_id = ? ORDER BY id",
                    (experiment["id"],),
                ).fetchall()
                experiments.append(
                    {
                        **dict(experiment),
                        "artifacts": [
                            {
                                "id": a["id"],
                                "name": a["name"],
                                "kind": a["kind"],
                                "path": _absolute(project, a["storage"], a["path"]),
                            }
                            for a in artifacts
                        ],
                    }
                )
        return {
            "id": project.project_id,
            "name": project.entry.name,
            "datasets": [dict(d) for d in datasets],
            "experiments": experiments,
        }

    # Datasets ------------------------------------------------------------------------

    def import_dataset(
        self,
        project_id: int,
        *,
        path: Path | None = None,
        filename: str | None = None,
        text: str | None = None,
        id_column: str = "id",
        sequence_column: str = "sequence",
        target_column: str | None = None,
        group_column: str | None = None,
        split_column: str | None = None,
    ) -> dict[str, object]:
        file, source = dataset_input(path, filename, text)
        project = self._open(project_id)
        self._writable(project)
        try:
            with open_input(file, text) as stream:
                records = _collected(
                    parse_records(
                        stream,
                        source,
                        file.suffix.lower(),
                        id_column,
                        sequence_column,
                        target_column,
                        group_column,
                        split_column,
                    ),
                    source,
                )
        except (OSError, UnicodeError) as exc:
            raise ValueError(f"{source}: {exc}") from exc
        if not records:
            raise ValueError(f"{source}: no sequence records")
        version = fingerprint(records)
        with project.store.transaction(LOCAL, "datasets.import") as tx:
            key = tx.db.execute(
                "INSERT INTO datasets(name, source, version, file, created) "
                "VALUES (?, ?, ?, '', ?)",
                (file.name, source, version, timestamp()),
            ).lastrowid
            assert key is not None
            stored = dataset_file(key, file.name)
            tx.db.execute("UPDATE datasets SET file = ? WHERE id = ?", (stored, key))
            tx.db.executemany(
                "INSERT INTO records(dataset_id, position, id, sequence, target, "
                '"group", split) VALUES (?, ?, ?, ?, ?, ?, ?)',
                (
                    (
                        key,
                        position,
                        row["id"],
                        row["sequence"],
                        row["target"],
                        row["group"],
                        row["split"],
                    )
                    for position, row in enumerate(records, 1)
                ),
            )
            write_csv(project.folder / stored, records)
            tx.changed(f"isd://{project.uuid}/dataset/{key}?v={version}", file.name)
        return {
            "id": key,
            "name": file.name,
            "source": source,
            "record_count": len(records),
        }

    def records(
        self,
        project_id: int,
        dataset_id: int,
        *,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Record]:
        project = self._open(project_id, unknown=_no_dataset(project_id, dataset_id))
        with project.store.read() as db:
            _require_dataset(db, project_id, dataset_id)
            rows = db.execute(
                'SELECT id, sequence, target, "group", split FROM records '
                "WHERE dataset_id = ? ORDER BY position LIMIT ? OFFSET ?",
                (dataset_id, limit if limit is not None else -1, offset),
            ).fetchall()
        return [
            Record(
                id=r["id"],
                sequence=r["sequence"],
                target=r["target"],
                group=r["group"],
                split=r["split"],
            )
            for r in rows
        ]

    def dataset_source(self, project_id: int, dataset_id: int) -> dict[str, object]:
        """Identify the local input that produced the stored snapshot."""
        project = self._open(project_id, unknown=_no_dataset(project_id, dataset_id))
        with project.store.read() as db:
            return dict(_require_dataset(db, project_id, dataset_id))

    # Experiments ---------------------------------------------------------------------

    def save_experiment(
        self,
        project_id: int,
        dataset_id: int,
        name: str,
        artifacts: Sequence[tuple[str, str, Path]],
    ) -> tuple[int, list[int]]:
        """Link an experiment and its (name, kind, local path) outputs in one transaction."""
        project = self._open(project_id, unknown=_no_dataset(project_id, dataset_id))
        self._writable(project)
        with project.store.transaction(LOCAL, "experiments.create") as tx:
            _require_dataset(tx.db, project_id, dataset_id)
            now = timestamp()
            key = tx.db.execute(
                "INSERT INTO experiments(dataset_id, name, created) VALUES (?, ?, ?)",
                (dataset_id, name, now),
            ).lastrowid
            assert key is not None
            tx.changed(
                f"isd://{project.uuid}/experiment/{key}?v={tx.pending_version()}", name
            )
            ids = []
            for title, kind, given in artifacts:
                file = given.expanduser().resolve()
                if not file.is_file():
                    raise ValueError(f"Artifact file does not exist: {file}")
                storage, stored = _storage(project, file)
                digest = _hash_or_none(file)
                artifact = tx.db.execute(
                    "INSERT INTO artifacts(experiment_id, name, kind, path, storage, "
                    "state, hash, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        key,
                        title,
                        kind,
                        stored,
                        storage,
                        "present" if digest is not None else "missing",
                        digest,
                        now,
                    ),
                ).lastrowid
                assert artifact is not None
                ids.append(artifact)
                pin = "" if digest is None else f"?v={digest}"
                tx.changed(f"isd://{project.uuid}/artifact/{artifact}{pin}", title)
        return key, ids

    def artifact(self, project_id: int, artifact_id: int) -> dict[str, object]:
        missing = f"Artifact {artifact_id} does not exist in project {project_id}"
        project = self._open(project_id, unknown=missing)
        with project.store.read() as db:
            row = db.execute(
                "SELECT id, name, kind, path, storage FROM artifacts WHERE id = ?",
                (artifact_id,),
            ).fetchone()
        if row is None:
            raise NotFound(missing)
        return {
            "id": row["id"],
            "name": row["name"],
            "kind": row["kind"],
            "path": _absolute(project, row["storage"], row["path"]),
        }


# Helpers -----------------------------------------------------------------------------


def _collected(rows: Any, source: str) -> list[Record]:
    """The records of a parse, with a second record of one ID refused as version 1.0 did."""
    seen: set[str] = set()
    records: list[Record] = []
    for record in rows:
        if record["id"] in seen:
            raise ValueError(f"{source}: duplicate record ID {record['id']!r}")
        seen.add(record["id"])
        records.append(record)
    return records


def _no_dataset(project_id: int, dataset_id: int) -> str:
    return f"Dataset {dataset_id} does not exist in project {project_id}"


def _require_dataset(
    db: sqlite3.Connection, project_id: int, dataset_id: int
) -> sqlite3.Row:
    row: sqlite3.Row | None = db.execute(
        "SELECT id, name, source FROM datasets WHERE id = ?", (dataset_id,)
    ).fetchone()
    if row is None:
        raise NotFound(_no_dataset(project_id, dataset_id))
    return row


def _absolute(project: Project, storage: str, path: str) -> str:
    """An artifact's path as version 1.0's routes return it: absolute."""
    return str(project.folder / path) if storage == "project" else path


def _storage(project: Project, file: Path) -> tuple[str, str]:
    """``project`` storage and a path relative to the folder for a file inside the folder
    (outside ``.isd/``), ``external`` and the absolute path for any other."""
    try:
        relative = file.relative_to(project.folder)
    except ValueError:
        return "external", str(file)
    if not relative.parts or relative.parts[0] == ISD_FOLDER:
        return "external", str(file)
    return "project", "/".join(relative.parts)


def _hash_or_none(file: Path) -> str | None:
    try:
        return hash_file(file)
    except OSError:
        log.warning(
            "Could not read %s to hash it; the artifact is registered as missing", file
        )
        return None
