"""What a pin of a dataset, an experiment or an artifact names now (ADR 0003, section 1).

The commands compare pins against this, and a reader that hands out a reference must give
the same text, or what was just read is refused as changed.
"""

import sqlite3
from typing import Final

from isd_workspace_protocol.refs import format_revision

__all__ = ["TABLES", "details_revision", "resource_version"]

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
