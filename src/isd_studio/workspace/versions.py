"""What a pin of a dataset, an experiment or an artifact names now (ADR 0003, section 1).

The commands compare pins against this, and a reader that hands out a reference must give
the same text, or what was just read is refused as changed.
"""

import sqlite3
from collections.abc import Collection
from typing import Final, NamedTuple

from isd_workspace_protocol.refs import (
    ParsedRef,
    RefError,
    Segment,
    format_ref,
    format_revision,
)

__all__ = [
    "TABLES",
    "Recorded",
    "details_revision",
    "file_contents",
    "resource_version",
]

TABLES: Final = {
    "dataset": "datasets",
    "experiment": "experiments",
    "artifact": "artifacts",
}
"""The kinds this module knows, each with its table."""


def details_revision(db: sqlite3.Connection, resource: str) -> int:
    """The revision that last changed the details of ``resource``, such as ``artifact/3``.

    A write that changes an experiment's or an artifact's details names ``details`` in
    :meth:`~isd_studio.workspace.store.Transaction.changed`, or a pin that was made before
    it still passes.
    """
    row = db.execute(
        "SELECT rev FROM made WHERE resource = ? AND aspect = 'details'", (resource,)
    ).fetchone()
    return 1 if row is None else int(row[0])


def resource_version(
    db: sqlite3.Connection, lineage: str, kind: str, number: str
) -> str | None:
    """A dataset's fingerprint; for an experiment or an artifact, ``r<N>.<lineage>`` of the
    revision that last changed its details or its label. None where there is no such thing.
    """
    row = db.execute(f"SELECT * FROM {TABLES[kind]} WHERE id = ?", (number,)).fetchone()
    if row is None:
        return None
    if kind == "dataset":
        return str(row["version"])
    resource = f"{kind}/{number}"
    labelled = db.execute(
        "SELECT rev FROM labels WHERE resource = ?", (resource,)
    ).fetchone()
    rev = details_revision(db, resource)
    return format_revision(
        max(rev, 0 if labelled is None else int(labelled[0])), lineage
    )


class Recorded(NamedTuple):
    """The content of a file of the project as the log last has it."""

    rev: int
    content: str | None
    """``sha256:…``, or ``absent`` where the watcher saw the file go."""
    resource: str
    """Whose ``made`` row says so: ``file/<path>``, or ``artifact/<id>``."""


def file_contents(
    db: sqlite3.Connection, project: str, paths: Collection[str]
) -> dict[str, Recorded]:
    """Of each of the project's ``paths`` that has one: what a watcher said of the file, or
    the hash of an artifact that is registered there, whichever is later. ``project`` is its
    UUID."""
    latest: dict[str, Recorded] = {}
    wanted = set(paths)
    for path in wanted:
        try:
            uri = format_ref(ParsedRef(project, (Segment("file", path),), None))
        except RefError:
            continue
        resource = uri.removeprefix(f"isd://{project}/")
        row = db.execute(
            "SELECT rev, version FROM made WHERE resource = ? AND aspect = 'content'",
            (resource,),
        ).fetchone()
        if row is not None:
            latest[path] = Recorded(row[0], row[1], resource)
    # Asked for a few, the rows of those alone are read: a list of artifacts asks for
    # one at a time. The count keeps under what SQLite binds.
    named = tuple(wanted) if len(wanted) <= 500 else ()
    artifacts = db.execute(
        "SELECT a.path, a.hash, COALESCE(c.rev, d.rev, 0), a.id FROM artifacts a "
        "LEFT JOIN made c ON c.resource = 'artifact/' || a.id "
        "AND c.aspect = 'content' "
        "LEFT JOIN made d ON d.resource = 'artifact/' || a.id "
        "AND d.aspect = 'details' "
        "WHERE a.storage = 'project' AND a.hash IS NOT NULL "
        + (f"AND a.path IN ({','.join('?' * len(named))}) " if named else "")
        + "ORDER BY a.id",
        named,
    )
    for path, content, rev, number in artifacts:
        if path in wanted and (path not in latest or rev >= latest[path].rev):
            latest[path] = Recorded(rev, content, f"artifact/{number}")
    return latest
