"""A dataset's copy under ``data/`` and its version, as migration and import both make them.

The store is authoritative; the CSV is there for native tools (ADR 0003, section 2). It has
version 1.0's five columns and ``\\n`` line ends, and an empty cell is a value that is empty
or absent.
"""

import csv
import hashlib
import os
import secrets
from collections.abc import Mapping, Sequence
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Any, Final, cast

from isd_studio.workspace.projects import folder_name

if TYPE_CHECKING:
    from isd_studio.workspace import Record

__all__ = [
    "COLUMNS",
    "dataset_file",
    "fingerprint",
    "hash_file",
    "stage_csv",
    "write_csv",
]

COLUMNS: Final = ("id", "sequence", "target", "group", "split")
_BLOCK: Final = 1 << 20


def dataset_file(dataset_id: int, name: str) -> str:
    """The path of a dataset's CSV relative to the project: ``data/<id>-<name>.csv``."""
    return f"data/{dataset_id}-{folder_name(PurePosixPath(name).stem)}.csv"


def fingerprint(rows: Sequence[Mapping[str, Any]]) -> str:
    """A dataset's version: ``bench.dataset_fingerprint`` of its records, so that the same
    records have the same version whichever way they came in."""
    from isd_studio.bench import dataset_fingerprint  # a heavy module, needed here only

    return dataset_fingerprint(cast("list[Record]", list(rows)))


def stage_csv(folder: Path, rows: Sequence[Mapping[str, Any]]) -> Path:
    """Write the CSV whole and flushed under a temporary name in ``folder`` and return it.

    The file is made before the write transaction that names it, because writing and
    flushing a big dataset takes as long as the dataset is big and a transaction holds the
    project's store for all of it; the caller renames the file to its name inside the
    transaction (``os.replace``, which is as quick as a rename), and removes it if the
    transaction fails.
    """
    folder.mkdir(parents=True, exist_ok=True)
    temporary = folder / f".{secrets.token_hex(6)}.tmp"
    try:
        with temporary.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream, lineterminator="\n")
            writer.writerow(COLUMNS)
            for row in rows:
                writer.writerow(
                    ["" if row[key] is None else row[key] for key in COLUMNS]
                )
            stream.flush()
            os.fsync(stream.fileno())
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    return temporary


def write_csv(path: Path, rows: Sequence[Mapping[str, Any]]) -> None:
    """Write the file whole beside its name and rename it over, so a reader sees the old
    file or the new one and a crash leaves one of them."""
    temporary = stage_csv(path.parent, rows)
    try:
        os.replace(temporary, path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def hash_file(path: Path) -> str:
    """``sha256:`` of a file's bytes, the form an artifact's hash and a ``file`` version have."""
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(_BLOCK):
            digest.update(block)
    return "sha256:" + digest.hexdigest()
