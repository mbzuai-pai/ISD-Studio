"""Import local sequence data and reopen projects and their experiment outputs (version 1.0).

This is the module that was ``isd_studio/workspace.py``. ``isd_studio.workspace`` re-exports
its names, so that ``from isd_studio import workspace`` keeps working (ADR 0003, section 7).
"""

import csv
import io
import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import closing, contextmanager
from pathlib import Path
from typing import TextIO, TypedDict

from isd_studio.paths import data_directory
from isd_studio.workspace.database_files import one_at_a_time

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS datasets (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    name TEXT NOT NULL, source TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS records (
    dataset_id INTEGER NOT NULL REFERENCES datasets(id), position INTEGER NOT NULL,
    id TEXT NOT NULL, sequence TEXT NOT NULL, target TEXT, "group" TEXT, split TEXT,
    PRIMARY KEY (dataset_id, position), UNIQUE (dataset_id, id)
);
CREATE TABLE IF NOT EXISTS experiments (
    id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
    dataset_id INTEGER NOT NULL REFERENCES datasets(id), name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS artifacts (
    id INTEGER PRIMARY KEY, experiment_id INTEGER NOT NULL REFERENCES experiments(id),
    name TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL
);
"""
"""v1's tables. The registry (``registry.py``) runs the same statements, so that the
``projects`` table it issues integers from is v1's own."""


class Record(TypedDict):
    id: str
    sequence: str
    target: str | None
    group: str | None
    split: str | None


class NotFound(LookupError):
    """A project, dataset or artifact is unavailable in this workspace."""


@contextmanager
def _database() -> Iterator[sqlite3.Connection]:
    directory = data_directory()
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "workspace.sqlite3"
    with one_at_a_time(path, 10), closing(sqlite3.connect(path, timeout=10)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        db.executescript(SCHEMA)
        with db:
            yield db


def _insert(db: sqlite3.Connection, sql: str, args: Sequence[object]) -> int:
    key = db.execute(sql, args).lastrowid
    assert key is not None
    return key


def _require_project(db: sqlite3.Connection, project_id: int) -> sqlite3.Row:
    row: sqlite3.Row | None = db.execute(
        "SELECT * FROM projects WHERE id=?", (project_id,)
    ).fetchone()
    if row is None:
        raise NotFound(f"Project {project_id} does not exist")
    return row


def _require_dataset(
    db: sqlite3.Connection, project_id: int, dataset_id: int
) -> sqlite3.Row:
    row: sqlite3.Row | None = db.execute(
        "SELECT id,name,source FROM datasets WHERE project_id=? AND id=?",
        (project_id, dataset_id),
    ).fetchone()
    if row is None:
        raise NotFound(f"Dataset {dataset_id} does not exist in project {project_id}")
    return row


def dataset_source(project_id: int, dataset_id: int) -> dict[str, object]:
    """Identify the local input that produced the stored snapshot."""
    with _database() as db:
        return dict(_require_dataset(db, project_id, dataset_id))


def list_projects() -> list[dict[str, object]]:
    with _database() as db:
        return [dict(row) for row in db.execute("SELECT * FROM projects ORDER BY id")]


def create_project(name: str) -> dict[str, object]:
    if not name.strip():
        raise ValueError("A project name is required")
    with _database() as db:
        key = _insert(db, "INSERT INTO projects(name) VALUES (?)", (name.strip(),))
    return {"id": key, "name": name.strip()}


def project(project_id: int) -> dict[str, object]:
    with _database() as db:
        row = _require_project(db, project_id)
        datasets = db.execute(
            """
            SELECT d.id, d.name, d.source, COUNT(r.id) AS record_count
            FROM datasets d LEFT JOIN records r ON r.dataset_id=d.id
            WHERE d.project_id=? GROUP BY d.id ORDER BY d.id
        """,
            (project_id,),
        ).fetchall()
        experiments = []
        for experiment in db.execute(
            "SELECT id, name, dataset_id FROM experiments WHERE project_id=? ORDER BY id",
            (project_id,),
        ):
            artifacts = db.execute(
                "SELECT id,name,kind,path FROM artifacts WHERE experiment_id=? ORDER BY id",
                (experiment["id"],),
            )
            experiments.append(
                {**dict(experiment), "artifacts": [dict(a) for a in artifacts]}
            )
    return {
        **dict(row),
        "datasets": [dict(d) for d in datasets],
        "experiments": experiments,
    }


def _fasta(stream: TextIO, source: str) -> Iterator[Record]:
    record_id = ""
    parts: list[str] = []
    for line_no, line in enumerate(stream, 1):
        line = line.strip()
        if not line:
            continue
        if line.startswith(">"):
            if record_id:
                if not parts:
                    raise ValueError(f"{source}: record {record_id!r} has no sequence")
                yield Record(
                    id=record_id,
                    sequence="".join(parts),
                    target=None,
                    group=None,
                    split=None,
                )
            header = line[1:].split()
            if not header:
                raise ValueError(f"{source}: line {line_no}: empty FASTA identifier")
            record_id, parts = header[0], []
        elif not record_id:
            raise ValueError(
                f"{source}: line {line_no}: expected a FASTA header starting with >"
            )
        else:
            parts.append("".join(line.split()))
    if record_id:
        if not parts:
            raise ValueError(f"{source}: record {record_id!r} has no sequence")
        yield Record(
            id=record_id, sequence="".join(parts), target=None, group=None, split=None
        )


def _table(
    stream: TextIO,
    source: str,
    delimiter: str,
    id_column: str,
    sequence_column: str,
    target_column: str | None,
    group_column: str | None,
    split_column: str | None,
) -> Iterator[Record]:
    reader = csv.DictReader(stream, delimiter=delimiter, strict=True)
    try:
        fields = reader.fieldnames or []
        if len(set(fields)) != len(fields):
            raise ValueError(f"{source}: duplicate column names")
        for key in (
            id_column,
            sequence_column,
            target_column,
            group_column,
            split_column,
        ):
            if key is not None and key not in fields:
                raise ValueError(f"{source}: missing column {key!r}")
        for row in reader:
            if None in row or None in row.values():
                raise ValueError(
                    f"{source}: line {reader.line_num}: wrong number of fields"
                )
            rid, seq = row[id_column].strip(), "".join(row[sequence_column].split())
            if not rid or not seq:
                raise ValueError(
                    f"{source}: line {reader.line_num}: missing ID or sequence"
                )
            yield Record(
                id=rid,
                sequence=seq,
                target=row.get(target_column or "target", "").strip() or None,
                group=row.get(group_column or "group", "").strip() or None,
                split=row.get(split_column or "split", "").strip() or None,
            )
    except csv.Error as exc:
        raise ValueError(f"{source}: line {reader.line_num}: {exc}") from exc


def dataset_input(
    path: Path | None, filename: str | None, text: str | None
) -> tuple[Path, str]:
    """The file an import names and the ``source`` it is stored under.

    A local path, or a filename with its text. Raises ``ValueError`` for anything else
    and for a file of another kind. Shared with version 2.0's content API, so that both
    refuse the same input with the same message.
    """
    if path is not None and filename is None and text is None:
        file = path.expanduser().resolve()
    elif path is None and filename and text is not None:
        file = Path(filename)
    else:
        raise ValueError("Provide a local path or both filename and text")
    suffix = file.suffix.lower()
    if suffix not in {".fa", ".fasta", ".fna", ".faa", ".csv", ".tsv"}:
        raise ValueError(f"{file}: expected a FASTA, CSV or TSV file")
    return file, str(file) if path is not None else file.name


@contextmanager
def open_input(file: Path, text: str | None) -> Iterator[TextIO]:
    """The text of an import, as version 1.0 reads it: UTF-8, a byte order mark dropped."""
    if text is None:
        with file.open(encoding="utf-8-sig", newline="") as stream:
            yield stream
    else:
        with io.StringIO(text.removeprefix("\ufeff"), newline="") as stream:
            yield stream


def parse_records(
    stream: TextIO,
    source: str,
    suffix: str,
    id_column: str = "id",
    sequence_column: str = "sequence",
    target_column: str | None = None,
    group_column: str | None = None,
    split_column: str | None = None,
) -> Iterator[Record]:
    """The records of a FASTA, CSV or TSV file; ``ValueError`` names what is wrong."""
    if suffix in {".csv", ".tsv"}:
        return _table(
            stream,
            source,
            "," if suffix == ".csv" else "\t",
            id_column,
            sequence_column,
            target_column,
            group_column,
            split_column,
        )
    return _fasta(stream, source)


def import_dataset(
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
    suffix = file.suffix.lower()
    with _database() as db:
        _require_project(db, project_id)
        key = _insert(
            db,
            "INSERT INTO datasets(project_id,name,source) VALUES (?,?,?)",
            (project_id, file.name, source),
        )
        try:
            with open_input(file, text) as stream:
                rows = parse_records(
                    stream,
                    source,
                    suffix,
                    id_column,
                    sequence_column,
                    target_column,
                    group_column,
                    split_column,
                )
                count = 0
                for count, record in enumerate(rows, 1):
                    try:
                        db.execute(
                            'INSERT INTO records(dataset_id,position,id,sequence,target,"group",split) VALUES (?,?,?,?,?,?,?)',
                            (
                                key,
                                count,
                                record["id"],
                                record["sequence"],
                                record["target"],
                                record["group"],
                                record["split"],
                            ),
                        )
                    except sqlite3.IntegrityError as exc:
                        raise ValueError(
                            f"{source}: duplicate record ID {record['id']!r}"
                        ) from exc
        except (OSError, UnicodeError) as exc:
            raise ValueError(f"{source}: {exc}") from exc
        if count == 0:
            raise ValueError(f"{source}: no sequence records")
    return {"id": key, "name": file.name, "source": source, "record_count": count}


def records(
    project_id: int, dataset_id: int, *, limit: int | None = None, offset: int = 0
) -> list[Record]:
    with _database() as db:
        _require_dataset(db, project_id, dataset_id)
        rows = db.execute(
            'SELECT id,sequence,target,"group",split FROM records WHERE dataset_id=? ORDER BY position LIMIT ? OFFSET ?',
            (dataset_id, limit if limit is not None else -1, offset),
        )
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


def save_experiment(
    project_id: int,
    dataset_id: int,
    name: str,
    artifacts: Sequence[tuple[str, str, Path]],
) -> tuple[int, list[int]]:
    """Link an experiment and its (name, kind, local path) outputs in one transaction."""
    with _database() as db:
        _require_dataset(db, project_id, dataset_id)
        key = _insert(
            db,
            "INSERT INTO experiments(project_id,dataset_id,name) VALUES (?,?,?)",
            (project_id, dataset_id, name),
        )
        ids = []
        for title, kind, path in artifacts:
            file = path.expanduser().resolve()
            if not file.is_file():
                raise ValueError(f"Artifact file does not exist: {file}")
            ids.append(
                _insert(
                    db,
                    "INSERT INTO artifacts(experiment_id,name,kind,path) VALUES (?,?,?,?)",
                    (key, title, kind, str(file)),
                )
            )
    return key, ids


def artifact(project_id: int, artifact_id: int) -> dict[str, object]:
    with _database() as db:
        row = db.execute(
            """
            SELECT a.id,a.name,a.kind,a.path FROM artifacts a JOIN experiments e ON e.id=a.experiment_id
            WHERE e.project_id=? AND a.id=?
        """,
            (project_id, artifact_id),
        ).fetchone()
        if row is None:
            raise NotFound(
                f"Artifact {artifact_id} does not exist in project {project_id}"
            )
        return dict(row)
