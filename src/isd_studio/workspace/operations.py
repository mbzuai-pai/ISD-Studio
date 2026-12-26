"""The operations a command can name (ADR 0003, section 3).

``workspace.label`` is the first. It takes one target, pinned as the ADR pins that kind (see
``versions.py``). ``{"label": null}`` removes a label.

A label is kept in NFC, and two that differ only in case, or in how their characters are
composed, are the same label.
"""

import re
import unicodedata
from collections.abc import Mapping
from types import MappingProxyType
from typing import Final

from pydantic import field_validator

from isd_studio.workspace.commands import Affected, Found, Operation, Plan, Refused
from isd_studio.workspace.projects import Project
from isd_studio.workspace.store import Aspect, Transaction
from isd_studio.workspace.versions import TABLES, details_revision, resource_version
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import RequestModel
from isd_workspace_protocol.refs import (
    ParsedRef,
    ResourceRef,
    format_revision,
    parse_revision,
)

__all__ = ["OPERATIONS", "folded_label"]

_LONGEST_LABEL: Final = 100
_RESERVED: Final = re.compile(
    r"(dataset|experiment|job|artifact)-[0-9]+", re.IGNORECASE
)


class _LabelArgs(RequestModel):
    label: str | None

    @field_validator("label")
    @classmethod
    def _composed(cls, value: str | None) -> str | None:
        # NFC takes time with the square of a run of combining marks, and holds the
        # interpreter meanwhile, so the whole service waits. One character is at most four
        # once decomposed: nothing longer than this composes to a label that fits.
        if value is None or len(value) > 4 * _LONGEST_LABEL:
            return value
        return unicodedata.normalize("NFC", value)


def folded_label(label: str) -> str:
    """What two labels that a person cannot tell apart have in common."""
    decomposed = unicodedata.normalize("NFD", label).casefold()
    return unicodedata.normalize("NFC", decomposed)


def _resource(ref: ParsedRef) -> str:
    """The path within the project of a thing that can be labelled."""
    if len(ref.path) != 1 or ref.kind not in TABLES:
        raise Refused("invalid", say("cannot_label"))
    return f"{ref.kind}/{ref.path[0].id}"


def _find_labelled(tx: Transaction, ref: ParsedRef) -> Found | None:
    resource = _resource(ref)
    lineage = parse_revision(tx.pending_version())[1]
    version = resource_version(tx.db, lineage, ref.kind, ref.path[0].id)
    if version is None:
        return None
    made: tuple[str, Aspect, str | None]
    if ref.kind == "dataset":
        made = (resource, "content", version)
    else:
        details = format_revision(details_revision(tx.db, resource), lineage)
        made = (resource, "details", details)
    (made_by,) = tx.makers([made])
    named = tx.db.execute(
        "SELECT label, rev FROM labels WHERE resource = ?", (resource,)
    ).fetchone()
    if named is None:
        return Found(version, made_by)
    setter, kept = tx.label_setter(named["rev"])
    if named["label"] is None and not kept:
        return Found(version, made_by)
    # Not ``made``'s label, which is the name's.
    return Found(version, made_by, named["label"], setter)


def _check_label(
    tx: Transaction,
    args: _LabelArgs,
    targets: tuple[ParsedRef, ...],
    affected: tuple[Affected, ...],
) -> Plan | None:
    if len(targets) != 1:
        raise Refused("invalid", say("arguments_invalid", operation="workspace.label"))
    (ref,), (target,) = targets, affected
    resource, label = _resource(ref), args.label
    if label is not None:
        if not _can_be_a_label(label):
            raise Refused("invalid", say("label_invalid"))
        taken = tx.db.execute(
            "SELECT 1 FROM labels WHERE folded = ? AND resource != ?",
            (folded_label(label), resource),
        ).fetchone()
        if taken is not None:
            raise Refused("conflict", say("label_taken", label=label))
    old = target.label
    if label == old:
        return None
    thing = f"{ref.kind} {ref.path[0].id}"
    if label is None:
        words = say("label_removal", thing=thing, was=old)
    elif old is None:
        words = say("label_new", thing=thing, label=label)
    else:
        words = say("label_change", thing=thing, was=old, label=label)
    return Plan(words, {"label": old})


def _label(
    tx: Transaction,
    project: Project,
    args: _LabelArgs,
    targets: tuple[ParsedRef, ...],
) -> list[ResourceRef]:
    (ref,) = targets
    resource, label = _resource(ref), args.label
    before = tx.db.execute(
        "SELECT label FROM labels WHERE resource = ?", (resource,)
    ).fetchone()
    changes = label != (None if before is None else before["label"])
    if changes:
        tx.db.execute(
            "INSERT INTO labels(resource, label, folded, rev) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(resource) DO UPDATE SET "
            "label = excluded.label, folded = excluded.folded, rev = excluded.rev",
            (
                resource,
                label,
                None if label is None else folded_label(label),
                parse_revision(tx.pending_version())[0],
            ),
        )
    if ref.kind == "dataset" or not changes:
        version = ref.version
    else:
        version = tx.pending_version()
    uri = f"isd://{project.uuid}/{resource}?v={version}"
    tx.changed(uri, label)
    return [ResourceRef(uri=uri, label=label)]


def _can_be_a_label(label: str) -> bool:
    return (
        0 < len(label) <= _LONGEST_LABEL
        and label == label.strip()
        and label.isprintable()  # so a lone surrogate is refused too
        and not label.startswith("@")
        and _RESERVED.fullmatch(label) is None
    )


OPERATIONS: Final[Mapping[str, Operation]] = MappingProxyType(
    {"workspace.label": Operation(_LabelArgs, _find_labelled, _check_label, _label)}
)
