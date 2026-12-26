"""The operations a command can name (ADR 0003, section 3).

``workspace.label`` is the first. It takes one target, pinned as the ADR pins that kind: a
dataset by its fingerprint, an experiment or an artifact by the revision that last changed
it. ``{"label": null}`` removes a label.
"""

import re
from collections.abc import Mapping
from types import MappingProxyType
from typing import Final

from isd_studio.workspace.commands import Found, Operation, Refused
from isd_studio.workspace.projects import Project
from isd_studio.workspace.store import Aspect, Transaction
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import RequestModel
from isd_workspace_protocol.refs import (
    ParsedRef,
    ResourceRef,
    format_revision,
    parse_revision,
)

__all__ = ["OPERATIONS"]

_LONGEST_LABEL: Final = 100
_RESERVED: Final = re.compile(
    r"(dataset|experiment|job|artifact)-[0-9]+", re.IGNORECASE
)
_TABLES: Final = {
    "dataset": "datasets",
    "experiment": "experiments",
    "artifact": "artifacts",
}


class _LabelArgs(RequestModel):
    label: str | None


def _resource(ref: ParsedRef) -> str:
    """The path within the project of a thing that can be labelled."""
    if len(ref.path) != 1 or ref.kind not in _TABLES:
        raise Refused("invalid", say("cannot_label"))
    return f"{ref.kind}/{ref.path[0].id}"


def _find_labelled(tx: Transaction, ref: ParsedRef) -> Found | None:
    resource = _resource(ref)
    kind, number = ref.kind, ref.path[0].id
    row = tx.db.execute(
        f"SELECT * FROM {_TABLES[kind]} WHERE id = ?", (number,)
    ).fetchone()
    if row is None:
        return None
    named = tx.db.execute(
        "SELECT label, rev FROM labels WHERE resource = ?", (resource,)
    ).fetchone()
    lineage = parse_revision(tx.pending_version())[1]
    made: tuple[str, Aspect, str | None]
    if kind == "dataset":
        version = str(row["version"])
        made = (resource, "content", version)
    else:
        changed = tx.db.execute(
            "SELECT rev FROM made WHERE resource = ? AND aspect = 'details'",
            (resource,),
        ).fetchone()
        details = 1 if changed is None else int(changed["rev"])
        version = format_revision(
            max(details, 0 if named is None else int(named["rev"])), lineage
        )
        made = (resource, "details", format_revision(details, lineage))
    label = None if named is None else named["label"]
    made_by, label_set_by = tx.makers([made, (resource, "label", label)])
    return Found(version, made_by, label, label_set_by)


def _label(
    tx: Transaction,
    project: Project,
    args: _LabelArgs,
    targets: tuple[ParsedRef, ...],
) -> list[ResourceRef]:
    if len(targets) != 1:
        raise Refused("invalid", say("arguments_invalid", operation="workspace.label"))
    (ref,) = targets
    resource, label = _resource(ref), args.label
    if label is not None:
        if not _can_be_a_label(label):
            raise Refused("invalid", say("label_invalid", label=label))
        taken = tx.db.execute(
            "SELECT 1 FROM labels WHERE label = ? AND resource != ?", (label, resource)
        ).fetchone()
        if taken is not None:
            raise Refused("conflict", say("label_taken", label=label))
    before = tx.db.execute(
        "SELECT label FROM labels WHERE resource = ?", (resource,)
    ).fetchone()
    changes = label != (None if before is None else before["label"])
    if changes:
        tx.db.execute(
            "INSERT INTO labels(resource, label, rev) VALUES (?, ?, ?) "
            "ON CONFLICT(resource) DO UPDATE SET label = excluded.label, rev = excluded.rev",
            (resource, label, parse_revision(tx.pending_version())[0]),
        )
    if ref.kind == "dataset":
        version = ref.version
    elif changes:
        version = tx.pending_version()
    else:
        version = ref.version
    uri = f"isd://{project.uuid}/{resource}?v={version}"
    # Setting what is there already makes nothing: its setter stays who it was.
    made = changes and label is not None
    tx.changed(uri, label, made=("label",) if made else ())
    return [ResourceRef(uri=uri, label=label)]


def _can_be_a_label(label: str) -> bool:
    return (
        0 < len(label) <= _LONGEST_LABEL
        and label == label.strip()
        and label.isprintable()
        and not label.startswith("@")
        and _RESERVED.fullmatch(label) is None
    )


OPERATIONS: Final[Mapping[str, Operation]] = MappingProxyType(
    {
        "workspace.label": Operation(
            _LabelArgs, "change a label", _find_labelled, _label
        ),
    }
)
