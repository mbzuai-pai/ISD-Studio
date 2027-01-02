"""What version 1's routes ask of a project, answered from the project store.

``Content`` has the eight functions that ``workspace/v1.py`` has, with the same arguments,
the same return values and the same errors, over ``Projects`` instead of ``workspace.sqlite3``:
``list_projects``, ``create_project``, ``project``, ``import_dataset``, ``records``,
``save_experiment``, ``artifact`` and ``dataset_source``. Each write is one transaction on
the project's store that appends one revision, by the actor its caller names. A route takes
that from the request's credential (ADR 0003, section 3): ``person`` for the desktop,
``local`` for the CLI, SDK, MCP server and REST. A job of Studio's is ``studio``.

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
* A dataset also gets ``data/<id>-<name>.csv`` in the project folder (``datafiles.py``),
  which the revision of its import lists with the dataset, pinned at its content.
* A file of the project that becomes an artifact, or is imported by its path, and what a
  job writes are copied to ``.isd/snapshots/`` (``snapshots.py``, ADR 0024). A copy that
  cannot be made never fails the write. Text that an import sends is not copied.
"""

import errno
import hashlib
import logging
import os
import sqlite3
import unicodedata
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from functools import partial
from pathlib import Path
from typing import Any, TextIO, TypeVar

from isd_studio import probe_files
from isd_studio.workspace.datafiles import (
    dataset_file,
    fingerprint,
    hash_file,
    stage_csv,
)
from isd_studio.workspace.jobscope import CURRENT as JOB
from isd_studio.workspace.lock import NotOwner
from isd_studio.workspace.projectfile import ISD_FOLDER
from isd_studio.workspace.projects import (
    Project,
    ProjectError,
    ProjectMissing,
    Projects,
    ready_projects_folder,
)
from isd_studio.workspace.registry import UnknownProject, is_studio_database
from isd_studio.workspace.snapshots import Copy, Lost, job_outputs, make_room
from isd_studio.workspace.snapshots import record as record_version
from isd_studio.workspace.store import JOBS_FINISH, Aspect, StoreReadOnly, timestamp
from isd_studio.workspace.v1 import (
    NotFound,
    Record,
    dataset_input,
    open_input,
    parse_records,
)
from isd_workspace_protocol import Actor
from isd_workspace_protocol.refs import ParsedRef, Segment, format_ref

__all__ = ["Content", "ProjectsFolderError"]

log = logging.getLogger(__name__)

_Found = TypeVar("_Found")


class ProjectsFolderError(ProjectError):
    """The folder that new projects are made in cannot be written, so no project was made.

    The message says which folder and how to choose another. The route layer chooses the
    status code: version 1.0 had no such error, and a 500 with no body is what the desktop
    would show as a failure to read JSON.
    """

    def __init__(self, name: str, parent: Path, exc: OSError) -> None:
        super().__init__(
            "projects_folder_unusable",
            name=name,
            folder=parent,
            detail=str(exc),
            why=_why(exc),
        )


def _why(exc: OSError) -> str:
    """What a failure to make a folder means, for the errors a person can do something about."""
    if exc.errno in (errno.ENOSPC, errno.EDQUOT):
        return "the disk is full or the account's quota is used up"
    if isinstance(exc, FileExistsError | NotADirectoryError):
        return f"{_in_the_way(exc.filename)} is a file, not a folder"
    reason = exc.strerror or type(exc).__name__
    return f"{reason}: {exc.filename}" if exc.filename else reason


def _in_the_way(path: str | None) -> str:
    """The file that stands where a folder was needed. The system names the folder it was
    making, and the file is often a parent of that."""
    if path is None:
        return "a part of its path"
    for part in (Path(path), *Path(path).parents):
        if part.exists() and not part.is_dir():
            return str(part)
    return path


class Content:
    """The content of the projects of one data directory, for version 1's routes."""

    def __init__(self, projects: Projects) -> None:
        self.projects = projects

    def close(self) -> None:
        """Checkpoint every open project and release its lock."""
        self.projects.close()

    def shutdown(self, until: float | None = None) -> None:
        """:meth:`close`, for good: no project is opened afterwards. ``until`` is as in
        :meth:`~isd_studio.workspace.projects.Projects.shutdown`."""
        self.projects.shutdown(until)

    # Opening -------------------------------------------------------------------------

    def _open(self, project_id: int, *, unknown: str | None = None) -> Project:
        """The project, migrated first if it is one of version 1.0's.

        Version 1.0 said "Dataset 3 does not exist in project 9" where it looked up a
        dataset or an artifact of a project that is not there, and "Project 9 does not
        exist" elsewhere. ``unknown`` is the first kind of message.
        """
        try:
            project = self.projects.use(project_id)
        except UnknownProject as exc:
            raise NotFound(unknown or f"Project {project_id} does not exist") from exc
        except ProjectMissing as exc:
            raise NotFound(str(exc)) from exc
        job = JOB.get()
        if job is not None and project.uuid != job.project:
            raise ProjectError("job_other_project", name=project.entry.name)
        return project

    def _read(
        self,
        project_id: int,
        query: Callable[[Project, sqlite3.Connection], _Found],
        *,
        unknown: str | None = None,
    ) -> _Found:
        """What ``query`` finds in one read of the project.

        Between :meth:`_open` and the read another request can close the store: it found
        the database replaced, or the project was forgotten. The read is then refused as
        ``closed``, which no version 1.0 client has been told, so the project is asked for
        once more: one that was opened anew is read, and one that was forgotten is not
        found. Only a read is asked twice; a write that meets ``closed`` is refused."""
        project = self._open(project_id, unknown=unknown)
        try:
            with project.store.read() as db:
                return query(project, db)
        except StoreReadOnly as refused:
            if refused.code != "closed":
                raise
        project = self._open(project_id, unknown=unknown)
        with project.store.read() as db:
            return query(project, db)

    @staticmethod
    def _writable(project: Project) -> None:
        """Refuse a write this process may not make: another service owns the project, or
        its store is read-only."""
        name = project.entry.name
        if project.owner_info is not None:
            raise NotOwner(project.folder, project.owner_info, name=name)
        if not project.owner:
            why = project.why_read_only()
            raise StoreReadOnly(
                project.read_only_reason or "closed",
                "closed" if why is None else why.code,
                folder=project.folder,
                name=name,
            )

    # Projects ------------------------------------------------------------------------

    def list_projects(self) -> list[dict[str, object]]:
        """Every project, by integer. Listing migrates none."""
        return [
            {"id": number, "name": name}
            for number, name in self.projects.registry.listing()
        ]

    def create_project(self, name: str, *, actor: Actor) -> dict[str, object]:
        if not name.strip():
            raise ValueError("A project name is required")
        name = name.strip()
        parent = self.projects.migration_parent()
        try:
            # Only the default folder is Studio's to make; ``create`` makes no parent.
            ready_projects_folder(
                parent, name=name, make=self.projects.projects_folder_is_the_default()
            )
            project = self.projects.create(name, parent)
        except OSError as exc:  # the folder for projects cannot be made or written
            raise ProjectsFolderError(name, parent, exc) from exc
        except ProjectError as exc:
            if not isinstance(exc.__cause__, OSError):
                raise
            raise ProjectsFolderError(name, parent, exc.__cause__) from exc.__cause__
        with project.store.transaction(_written(actor), "projects.create") as tx:
            tx.changed(f"isd://{project.uuid}/", name, made=("label",))
        return {"id": project.project_id, "name": name}

    def project(self, project_id: int) -> dict[str, object]:
        def read(project: Project, db: sqlite3.Connection) -> dict[str, object]:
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

        return self._read(project_id, read)

    # Datasets ------------------------------------------------------------------------

    def import_dataset(
        self,
        project_id: int,
        *,
        actor: Actor,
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
        # A file of the project that is named by its path is copied first and the records
        # are read from the copy, so that what is kept is what was imported. Nothing else
        # is copied: the columns that were not imported are not to be readable from the
        # folder. That goes for sent text too, since the window and the SDK send a chosen
        # file so, from wherever it lies.
        if text is not None:
            data = text.encode("utf-8", "surrogatepass")
            digest = "sha256:" + hashlib.sha256(data).hexdigest()
            original = Copy(digest, len(data), why_not="outside")
        elif (found := _storage(project, file))[0] == "project":
            original = project.kept.copy_once(project.folder, found[1], None)
        else:
            seen = _signature(file)
            original = Copy(None, None if seen is None else seen[0], why_not="outside")
        try:
            return self._imported(
                project,
                file,
                source,
                text,
                original,
                actor,
                (id_column, sequence_column, target_column, group_column, split_column),
            )
        finally:
            project.kept.discard(original)

    def _imported(
        self,
        project: Project,
        file: Path,
        source: str,
        text: str | None,
        original: Copy,
        actor: Actor,
        columns: tuple[str, str, str | None, str | None, str | None],
    ) -> dict[str, object]:
        if text is not None:
            records = _read_records(file, None, text, source, columns)
        else:
            try:
                with project.kept.reading(original) as descriptor:
                    records = _read_records(file, descriptor, None, source, columns)
            except Lost:
                # ``.isd/`` was written meanwhile: what is there is not what was hashed.
                project.kept.discard(original)
                original = replace(original, staged=None, why_not="failed")
                records = _read_records(file, None, None, source, columns)
        version = fingerprint(records)
        # The CSV is written and flushed before the transaction, which holds the store for
        # as long as it lasts; inside it the file only gets its name, which is one rename.
        staged = stage_csv(project.folder / "data", records)
        published: Path | None = None
        try:
            copy = hash_file(staged)  # read before the store is held
            with project.kept.lock:
                original = project.kept.put(original)
                with project.store.transaction(
                    _written(actor), "datasets.import"
                ) as tx:
                    key = tx.db.execute(
                        "INSERT INTO datasets(name, source, version, file, created) "
                        "VALUES (?, ?, ?, '', ?)",
                        (file.name, source, version, timestamp()),
                    ).lastrowid
                    assert key is not None
                    stored = dataset_file(key, file.name)
                    tx.db.execute(
                        "UPDATE datasets SET file = ? WHERE id = ?", (stored, key)
                    )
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
                    os.replace(staged, project.folder / stored)
                    published = project.folder / stored
                    tx.changed(
                        f"isd://{project.uuid}/dataset/{key}?v={version}",
                        file.name,
                        made=("content", "label"),
                    )
                    # The copy is pinned too, as all that Studio stores is (ADR 0003), so
                    # that it is known to be what a command wrote.
                    written = (Segment("file", stored),)
                    pinned = format_ref(ParsedRef(project.uuid, written, copy))
                    tx.changed(pinned, stored, made=("content",))
                    rev = tx.pending_rev()
                    record_version(tx.db, "import", f"dataset/{key}", original, rev)
                    gone = make_room(tx.db, project.folder)
                    tx.after(partial(project.kept.remove_all, gone))
        except BaseException:
            staged.unlink(missing_ok=True)
            if published is not None:
                # A dataset that was not made has no file.
                published.unlink(missing_ok=True)
            raise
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
        def read(_: Project, db: sqlite3.Connection) -> list[sqlite3.Row]:
            _require_dataset(db, project_id, dataset_id)
            return db.execute(
                'SELECT id, sequence, target, "group", split FROM records '
                "WHERE dataset_id = ? ORDER BY position LIMIT ? OFFSET ?",
                (dataset_id, limit if limit is not None else -1, offset),
            ).fetchall()

        rows = self._read(project_id, read, unknown=_no_dataset(project_id, dataset_id))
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
        return self._read(
            project_id,
            lambda _, db: dict(_require_dataset(db, project_id, dataset_id)),
            unknown=_no_dataset(project_id, dataset_id),
        )

    # Experiments ---------------------------------------------------------------------

    def save_experiment(
        self,
        project_id: int,
        dataset_id: int,
        name: str,
        artifacts: Sequence[tuple[str, str, Path]],
        *,
        actor: Actor,
    ) -> tuple[int, list[int]]:
        """Link an experiment and its (name, kind, local path) outputs in one transaction.

        ``actor`` is who asked. ``studio`` says that a job of Studio's wrote the files in
        the same operation, and only then does their content have a maker: Studio, under
        :data:`JOBS_FINISH`. Otherwise the files existed before, so their details and label
        are the caller's and their content stays unknown (ADR 0006, section 4): registering
        a person's file must not make it the caller's to replace unasked. A job's names are
        not Studio's choice, so who set its labels stays unknown, which counts as the person.
        """
        op = "experiments.create"
        made: tuple[Aspect, ...] = ("details", "label")
        if actor.kind == "studio":
            op = JOBS_FINISH
            made = ("content", "details")
        project = self._open(project_id, unknown=_no_dataset(project_id, dataset_id))
        self._writable(project)
        # Every file is looked at and hashed before the transaction, which holds the store
        # for as long as it lasts; inside it each file is looked at again and hashed again
        # only if it changed in between.
        data_dir = self.projects.data_dir
        prepared = [_prepare(project, given, data_dir) for _, _, given in artifacts]
        # Copied before the store is held too.
        with project.kept.readers() as read:
            copies = [_copied(project, item, data_dir, read) for item in prepared]
        try:
            with project.kept.lock:
                copies = [None if c is None else project.kept.put(c) for c in copies]
                return self._saved(
                    project,
                    dataset_id,
                    name,
                    artifacts,
                    list(zip(prepared, copies, strict=True)),
                    actor,
                    op,
                    made,
                )
        finally:
            for copy in copies:
                if copy is not None:
                    project.kept.discard(copy)

    def _saved(
        self,
        project: Project,
        dataset_id: int,
        name: str,
        artifacts: Sequence[tuple[str, str, Path]],
        found: Sequence[tuple["_Prepared", Copy | None]],
        actor: Actor,
        op: str,
        made: tuple[Aspect, ...],
    ) -> tuple[int, list[int]]:
        """:meth:`save_experiment` in its one transaction, with the lock of the copies
        held."""
        project_id = project.project_id
        with project.store.transaction(_written(actor), op) as tx:
            _require_dataset(tx.db, project_id, dataset_id)
            job = JOB.get()
            if job is not None and op == JOBS_FINISH:
                # This revision is the job's one: it says that the job made it.
                for uri in job.refs:
                    tx.changed(uri)
            now = timestamp()
            key = tx.db.execute(
                "INSERT INTO experiments(dataset_id, name, created) VALUES (?, ?, ?)",
                (dataset_id, name, now),
            ).lastrowid
            assert key is not None
            tx.changed(
                f"isd://{project.uuid}/experiment/{key}?v={tx.pending_version()}",
                name,
                made=tuple(a for a in made if a != "content"),
            )
            ids = []
            rev = tx.pending_rev()
            for (title, kind, _), (item, copy) in zip(artifacts, found, strict=True):
                _, storage, stored, digest = item.settled()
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
                tx.changed(
                    f"isd://{project.uuid}/artifact/{artifact}{pin}",
                    title,
                    made=made,
                )
                if digest is not None:
                    if copy is None or copy.content != digest:  # written meanwhile
                        copy = Copy(digest, None, why_not="changed")
                    record_version(tx.db, storage, stored, copy, rev)
            gone = make_room(tx.db, project.folder)
            tx.after(partial(project.kept.remove_all, gone))
        return key, ids

    def artifact(self, project_id: int, artifact_id: int) -> dict[str, object]:
        missing = f"Artifact {artifact_id} does not exist in project {project_id}"

        def read(project: Project, db: sqlite3.Connection) -> dict[str, object]:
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

        return self._read(project_id, read, unknown=missing)

    def probe_bytes(self, project_id: int, artifact_id: int) -> bytes:
        """The file of an artifact that is a probe, read as one is
        (:mod:`~isd_studio.probe_files`)."""
        missing = f"Artifact {artifact_id} does not exist in project {project_id}"

        def read(project: Project, db: sqlite3.Connection) -> tuple[Path, str, str]:
            row = db.execute(
                "SELECT path, storage FROM artifacts WHERE id = ?", (artifact_id,)
            ).fetchone()
            if row is None:
                raise NotFound(missing)
            return project.folder, row["storage"], row["path"]

        folder, storage, path = self._read(project_id, read, unknown=missing)
        return probe_files.probe_bytes(
            folder, self.projects.data_dir, artifact_id, storage, path
        )


# Helpers -----------------------------------------------------------------------------


def _written(actor: Actor) -> dict[str, Any]:
    """``actor`` as the store takes it."""
    return actor.model_dump(exclude_none=True)


def _read_records(
    file: Path,
    descriptor: int | None,
    text: str | None,
    source: str,
    columns: tuple[str, str, str | None, str | None, str | None],
) -> list[Record]:
    """The records of an import: of ``text``, else of the checked copy that ``descriptor``
    reads, else of ``file``."""

    def taken(stream: TextIO) -> list[Record]:
        rows = parse_records(stream, source, file.suffix.lower(), *columns)
        return _collected(rows, source)

    try:
        if descriptor is None:
            with open_input(file, text) as stream:
                records = taken(stream)
        else:  # as ``open_input`` reads a file
            with open(
                descriptor, encoding="utf-8-sig", newline="", closefd=False
            ) as stream:
                records = taken(stream)
    except (OSError, UnicodeError) as exc:
        raise ValueError(f"{source}: {exc}") from exc
    if not records:
        raise ValueError(f"{source}: no sequence records")
    return records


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
    parts = _as_the_disk_spells(project.folder, relative.parts)
    if not parts or parts[0] == ISD_FOLDER:
        return "external", str(file)
    return "project", "/".join(parts)


def _as_the_disk_spells(folder: Path, names: tuple[str, ...]) -> tuple[str, ...]:
    """``names``, under ``folder``, as the folders there have them. A disk that ignores
    case, or how an accented letter is composed, opens a file under another spelling too,
    and the watcher knows it by the disk's."""
    at, found = folder, []
    for name in names:
        try:
            with os.scandir(at) as entries:
                there = [entry.name for entry in entries]
            if name not in there:
                asked = os.lstat(at / name)
                name = next(
                    one
                    for one in there
                    if _folded(one) == _folded(name)
                    and os.path.samestat(os.lstat(at / one), asked)
                )
        except (OSError, StopIteration):
            return names
        found.append(name)
        at /= name
    return tuple(found)


def _folded(name: str) -> str:
    return unicodedata.normalize("NFD", name).casefold()


@dataclass
class _Prepared:
    """An artifact's file as it was found before the transaction: where it is, how it is
    stored, its hash, and what it looked like when it was hashed."""

    file: Path
    failure: Exception | None = None
    storage: str = "external"
    stored: str = ""
    digest: str | None = None
    seen: tuple[int, int] | None = None

    def settled(self) -> tuple[Path, str, str, str | None]:
        """What goes in the artifact's row, checked inside the transaction: the error a
        file that is not there raises as version 1.0 raised it, and a hash again for a file
        that is not the one that was hashed (its size or modification time changed)."""
        if self.failure is not None:
            raise self.failure
        if not self.file.is_file():
            raise ValueError(f"Artifact file does not exist: {self.file}")
        if _signature(self.file) != self.seen:
            self.seen = _signature(self.file)
            self.digest = _hash_or_none(self.file)
        return self.file, self.storage, self.stored, self.digest


def _prepare(project: Project, given: Path, data_dir: Path) -> _Prepared:
    try:
        file = given.expanduser().resolve()
    except (RuntimeError, OSError) as exc:  # raised where version 1.0 raised it
        return _Prepared(given, failure=exc)
    if is_studio_database(file, data_dir):
        # Not read, here or in ``settled``: closing it would drop SQLite's locks.
        refused = ValueError(f"Studio's own database cannot be an artifact: {file}")
        return _Prepared(file, failure=refused)
    storage, stored = _storage(project, file)
    if not file.is_file():
        # ``settled`` says so, after the dataset is looked for; a file that is made in
        # between is hashed there, as one that changed.
        return _Prepared(file, None, storage, stored)
    seen = _signature(file)  # before the hash: a change while it is read is a change
    return _Prepared(file, None, storage, stored, _hash_or_none(file), seen)


def _copied(
    project: Project,
    item: _Prepared,
    data_dir: Path,
    read: Callable[[Path, str, str | None], Copy],
) -> Copy | None:
    """A copy of an artifact's file, waiting to be put in place; None where there is no
    file that was hashed. A file outside the project is copied only where a job wrote it,
    in its folder of job outputs (ADR 0024)."""
    if item.failure is not None or item.digest is None or item.seen is None:
        return None
    root, within = project.folder, item.stored
    if item.storage != "project":
        jobs = job_outputs(data_dir, project.project_id).resolve()
        if not item.file.is_relative_to(jobs):
            return Copy(item.digest, item.seen[0], why_not="outside")
        root, within = jobs, item.file.relative_to(jobs).as_posix()
    return read(root, within, item.digest)


def _signature(file: Path) -> tuple[int, int] | None:
    """Size and modification time: what tells a file that was hashed from one that changed."""
    try:
        status = file.stat()
    except OSError:
        return None
    return status.st_size, status.st_mtime_ns


def _hash_or_none(file: Path) -> str | None:
    try:
        return hash_file(file)
    except OSError:
        log.warning(
            "Could not read %s to hash it; the artifact is registered as missing", file
        )
        return None
