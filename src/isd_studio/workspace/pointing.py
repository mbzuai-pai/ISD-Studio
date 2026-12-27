"""The operations that point at things: ``workspace.select``, ``.dismiss`` and ``.freeze``
(ADR 0003, section 5; ADR 0012, points 6 and 7).

The person's ``select`` is their selection, state that no row of ``commands`` keeps. From
anyone else it is a mark on the resource it was made in, at most one for a resource and
sender, a new one replacing it. ``freeze`` keeps what the person selected as
``selection/<ULID>``. What is made is kept like any command, so that it can be referred to.
"""

import json
from collections.abc import Mapping
from types import MappingProxyType
from typing import Annotated, Any, Final

from pydantic import AfterValidator, Field, StrictBool

from isd_studio.workspace.commands import Applied, Refused, ViewOperation
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.projects import Project
from isd_studio.workspace.store import StateChange, timestamp
from isd_studio.workspace.viewrefs import (
    acted_on,
    found,
    one,
    path_in_project,
    resource_of,
)
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import RequestModel
from isd_workspace_protocol.commands import Target
from isd_workspace_protocol.refs import ParsedRef, ResourceRef, parse_ref
from isd_workspace_protocol.state import Actor, ShapeType

__all__ = [
    "CHAIN_CAP",
    "ITEMS_CAP",
    "RANGES_CAP",
    "SUMMARY_CAP",
    "pointing_operations",
]

ITEMS_CAP: Final = 1000
"""How many items one selection or mark holds, and all the standing marks of one sender."""
RANGES_CAP: Final = 5000
"""How many entries the ``coords`` of one shape have: about what 1,000 items cost to send."""
SUMMARY_CAP: Final = 120
CHAIN_CAP: Final = 64
"""How long a chain's name in an item is. What is inside a resource is not looked up, and a
chain's name is the one thing there that a reference's form does not bound."""

# The largest number that the window counts exactly.
_MOST: Final = 2**53


def _coordinate(value: Any) -> Any:
    """A number, or a point of up to four: each finite, no larger than the window counts
    and no true or false."""
    point = value if isinstance(value, list) else [value]
    if not 1 <= len(point) <= 4 or not all(
        type(n) in (int, float) and -_MOST <= n <= _MOST for n in point
    ):
        raise ValueError("a coordinate is a number or a point")
    return value


_Axis = Annotated[str, Field(min_length=1, max_length=64)]


class _Shape(RequestModel):
    type: ShapeType
    axes: Annotated[list[_Axis], Field(min_length=1, max_length=4)]
    coords: Annotated[
        list[Annotated[Any, AfterValidator(_coordinate)]], Field(min_length=1)
    ]


class _SelectionArgs(RequestModel):
    items: list[Target] = Field(default_factory=list)
    shape: _Shape | None = None
    summary: str = ""


class _DismissArgs(RequestModel):
    dismissed: StrictBool = True
    """False shows the mark again."""


def pointing_operations() -> Mapping[str, ViewOperation]:
    def select(
        change: StateChange,
        project: Project,
        args: _SelectionArgs,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        target = one(targets)
        if actor.kind == "person":
            if not args.items and args.shape is None:  # nothing is selected
                change.put("selection", None)
                return Applied([], "selected")
            selection = _selection("current", project, target, args, actor)
            change.put("selection", selection)
            acted_on(change, path_in_project(resource_of(target)))
            return Applied([_ref(project, "selection/current")], "selected")
        if not args.items or args.shape is not None:
            raise Refused("invalid", say("mark_lists_items"))
        source, items = _checked(project, target, args, actor)
        standing = change.get("marks") or []
        sender = _sender(actor.model_dump(exclude_none=True))
        resource = path_in_project(resource_of(target))
        old = _bounded(standing, resource, sender, len(items), "marks_full")
        mark = {
            "id": new_ulid(),
            "source": {"uri": source},
            "items": items,
            "summary": args.summary,
            "actor": actor.model_dump(exclude_none=True),
        }
        _replace(change, resource, sender)
        change.db.execute(
            "INSERT INTO marks(id, resource, sender, mark) VALUES (?, ?, ?, ?)",
            (mark["id"], resource, sender, json.dumps(mark, sort_keys=True)),
        )
        change.put("marks", [*(m for m in standing if m not in old), mark])
        return Applied([_ref(project, f"mark/{mark['id']}")], "marked")

    def dismiss(
        change: StateChange,
        project: Project,
        args: _DismissArgs,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        target = one(targets)
        if [segment.kind for segment in target.path] != ["mark"]:
            raise Refused("invalid", say("not_a_mark"))
        row = change.db.execute(
            "SELECT resource, sender, mark, dismissed FROM marks WHERE id = ?",
            (target.path[0].id,),
        ).fetchone()
        if row is None:
            raise Refused("not_found", say("mark_not_there"))
        mark = json.loads(row["mark"])
        standing = change.get("marks") or []
        if args.dismissed:
            change.db.execute(
                "UPDATE marks SET dismissed = 1 WHERE id = ?", (mark["id"],)
            )
            change.put("marks", [m for m in standing if m["id"] != mark["id"]])
        elif row["dismissed"]:  # it stands again, in the place of what came after it
            resource, sender = row["resource"], row["sender"]
            count = len(mark["items"])
            old = _bounded(standing, resource, sender, count, "marks_full_shown")
            _replace(change, resource, sender)
            change.db.execute(
                "UPDATE marks SET dismissed = 0, replaced = 0 WHERE id = ?",
                (mark["id"],),
            )
            change.put("marks", [*(m for m in standing if m not in old), mark])
        acted_on(change, row["resource"])
        return Applied([_ref(project, f"mark/{mark['id']}")], "set")

    def freeze(
        change: StateChange,
        project: Project,
        args: _SelectionArgs,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        target = one(targets)
        if not args.items and args.shape is None:
            raise Refused("invalid", say("selection_empty"))
        frozen = new_ulid()
        selection = _selection(frozen, project, target, args, actor)
        change.db.execute(
            "INSERT INTO selections(id, selection, time) VALUES (?, ?, ?)",
            (frozen, json.dumps(selection, sort_keys=True), timestamp()),
        )
        return Applied([_ref(project, f"selection/{frozen}")], "frozen")

    return MappingProxyType(
        {
            "workspace.select": ViewOperation(
                _SelectionArgs, select, keeps=lambda actor: actor.kind != "person"
            ),
            "workspace.dismiss": ViewOperation(_DismissArgs, dismiss),
            "workspace.freeze": ViewOperation(
                _SelectionArgs, freeze, keeps=lambda actor: True
            ),
        }
    )


def _bounded(
    standing: list[dict[str, Any]],
    resource: str,
    sender: str,
    count: int,
    refusal: str,
) -> list[dict[str, Any]]:
    """The standing marks that one of ``count`` items would replace, or the refusal that
    its sender's marks would then hold too much."""
    theirs = [m for m in standing if _sender(m["actor"]) == sender]
    old = [m for m in theirs if _marked(m) == resource]
    held = sum(len(m["items"]) for m in theirs if m not in old)
    if held + count > ITEMS_CAP:
        raise Refused("conflict", say(refusal, count=held, cap=ITEMS_CAP))
    return old


def _replace(change: StateChange, resource: str, sender: str) -> None:
    """Every mark of this sender on this resource, hidden ones too, gives way."""
    change.db.execute(
        "UPDATE marks SET replaced = 1 WHERE resource = ? AND sender = ?",
        (resource, sender),
    )


def _selection(
    name: str, project: Project, target: ParsedRef, args: _SelectionArgs, actor: Actor
) -> dict[str, Any]:
    """The person's selection as it is kept, checked."""
    source, items = _checked(project, target, args, actor)
    shape = None if args.shape is None else args.shape.model_dump(mode="json")
    return {
        "id": name,
        "source": {"uri": source},
        "items": items,
        "shape": shape,
        "summary": args.summary,
    }


def _checked(
    project: Project, target: ParsedRef, args: _SelectionArgs, actor: Actor
) -> tuple[str, list[dict[str, str]]]:
    """The source, pinned, and the items of a selection, a mark or a frozen one. Each
    item's resource is looked for; what is inside it is taken as named."""
    ranges = 0 if args.shape is None else len(args.shape.coords)
    if len(args.items) > ITEMS_CAP or ranges > RANGES_CAP:
        message = say("selection_too_large", items=ITEMS_CAP, ranges=RANGES_CAP)
        raise Refused("invalid", message)
    summary = args.summary
    if not (
        0 < len(summary) <= SUMMARY_CAP
        and summary == summary.strip()
        and summary.isprintable()  # one line, and nothing that hides or reorders it
    ):
        raise Refused("invalid", say("summary_unfit", cap=SUMMARY_CAP))
    parsed = [parse_ref(item.uri) for item in args.items]
    if any(
        part.kind == "residue" and len(part.id.rpartition(":")[0]) > CHAIN_CAP
        for ref in parsed
        for part in ref.path
    ):
        raise Refused("invalid", say("chain_too_long", cap=CHAIN_CAP))
    # One of another project is refused with what is not there.
    named = [resource_of(ref) for ref in parsed]
    resources = {str(resource): resource for resource in named}
    source, *_ = found(project, (target, *resources.values()), actor)
    return source, [{"uri": item.uri} for item in args.items]


def _ref(project: Project, path: str) -> ResourceRef:
    return ResourceRef(uri=f"isd://{project.uuid}/{path}")


def _sender(actor: Mapping[str, Any]) -> str:
    return f"{actor.get('kind')}:{actor.get('session') or ''}"


def _marked(mark: Mapping[str, Any]) -> str:
    """The resource that a mark is on."""
    return path_in_project(resource_of(parse_ref(mark["source"]["uri"])))
