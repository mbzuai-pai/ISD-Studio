"""The operations that open and close tabs (ADR 0003, section 5; ADR 0012).

``open`` in the stored state has one entry for each resource and opener: the person, each
agent session, ``local``. A region of a record, a row of a table or another part of a
resource has no tab of its own: it is the resource's tab, opened at that part. An entry without ``opened_by`` is the person's. The window shows
one tab for a resource, and :func:`~isd_studio.workspace.visibility.visible` says which
entries a reader is sent.

What anyone but the person is answered follows from the command and the caller's own entries
alone, so that a session without ``workspace.view`` learns nothing of the person's view: a
close takes away the caller's own entry and no other, and an ``open`` or ``close`` that is
not refused raises ``state_rev`` once, whatever it changed. The person's close takes a tab
out of their window: it removes their entry, and ``local``'s and those of ended sessions,
and marks those of live sessions ``hidden``, which are then sent to their opener alone.
"""

from collections.abc import Callable, Mapping
from types import MappingProxyType
from typing import Any, Final

from isd_studio.workspace.commands import Applied, Refused, ViewOperation
from isd_studio.workspace.projects import Project
from isd_studio.workspace.reads import View, resolve
from isd_studio.workspace.store import StateChange, head
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import RequestModel
from isd_workspace_protocol.refs import ParsedRef, ResourceRef, parse_ref
from isd_workspace_protocol.state import Actor

__all__ = ["TAB_CAP", "VIEWERS", "view_operations"]

TAB_CAP: Final = 8
"""How many tabs a session, or ``local``, may have opened that the person has not looked at
(ADR 0003, open question 2)."""

# The viewers of the details page, "Viewers", and ``default`` for the one that the window
# picks.
VIEWERS: Final = frozenset(
    {
        "default",
        "code",
        "table",
        "document",
        "figure",
        "plot",
        "sequence",
        "structure-3d",
        "structure-2d",
        "numbers",
        "page",
        "notebook",
        "details",
    }
)

# What a reference can name inside a resource.
_PARTS: Final = frozenset({"region", "pair", "residue", "row", "point"})

_Entry = dict[str, Any]
_Opener = tuple[str, str | None] | None  # a kind and a session; None is the person


class _OpenArgs(RequestModel):
    viewer: str | None = None


class _CloseArgs(RequestModel):
    pass


def view_operations(
    sees_view: Callable[[str], bool], ended: Callable[[str], bool]
) -> Mapping[str, ViewOperation]:
    """``sees_view``: whether an agent session holds ``workspace.view`` now; ``ended``:
    whether it has ended. Both are asked of the session's ID, inside the write."""

    def open_(
        change: StateChange,
        project: Project,
        args: _OpenArgs,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        target = _one(targets)
        if args.viewer is not None and args.viewer not in VIEWERS:
            raise Refused("invalid", say("viewer_unknown"))
        found = _found(project, target, actor)
        entries = _entries(change, ended)
        who = _opener_of(actor)
        same = [e for e in entries if _resource(e) == _tab_of(target)]
        mine = next((e for e in same if _opener(e) == who), None)
        if who is None:
            _persons_open(entries, same, mine, target, args.viewer)
        else:
            blind = not _sees(actor, sees_view)
            before = _counted(entries, who, everything=blind)
            entry: _Entry = {"viewer": args.viewer or "default"}
            if mine is not None:
                entries.remove(mine)  # it becomes the entry opened last
                entry = {**mine, "viewer": args.viewer or mine["viewer"]}
            persons = any(_opener(e) is None for e in same)
            if mine is None or entry.pop("hidden", False):
                entry["visited"] = persons  # in front of the person, or not yet
            entry["ref"] = {"uri": str(target)}
            entry["opened_by"] = actor.model_dump(exclude_none=True)
            entries.append(entry)
            count = _counted(entries, who, everything=blind)
            if count > TAB_CAP and count > before:
                code = "tabs_not_closed" if blind else "tabs_not_looked_at"
                raise Refused("conflict", say(code, count=before, cap=TAB_CAP))
            change.count()
        change.put("open", entries)
        return Applied([ResourceRef(uri=found)], "opened")

    def close(
        change: StateChange,
        project: Project,
        args: _CloseArgs,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        target = _one(targets)
        entries = _entries(change, ended)
        who = _opener_of(actor)
        same = [e for e in entries if _resource(e) == _tab_of(target)]
        if who is None:
            if all(e.get("hidden") for e in same):
                raise Refused("not_found", say("tab_not_open"))
            for entry in same:
                opener = _opener(entry)
                if opener is None or opener[0] != "agent" or ended(opener[1] or ""):
                    entries.remove(entry)
                else:
                    entry["hidden"] = True  # in place: its opener is sent it as before
        else:
            mine = next((e for e in same if _opener(e) == who), None)
            if mine is None:
                raise Refused("not_found", say("tab_not_yours"))
            entries.remove(mine)  # the list differs, so the counter rises
        change.put("open", entries)
        return Applied([ResourceRef(uri=str(target))], "closed")

    return MappingProxyType(
        {
            "workspace.open": ViewOperation(_OpenArgs, open_),
            "workspace.close": ViewOperation(_CloseArgs, close),
        }
    )


def _persons_open(
    entries: list[_Entry],
    same: list[_Entry],
    mine: _Entry | None,
    target: ParsedRef,
    viewer: str | None,
) -> None:
    """The person opens a resource, or brings another's tab to the front."""
    if mine is None:
        shown = [e for e in same if not e.get("hidden")]
        if viewer is None:  # what the tab showed
            viewer = shown[-1]["viewer"] if shown else "default"
        if target.version is None and shown:  # the version that the tab showed
            was = parse_ref(shown[-1]["ref"]["uri"]).version
            target = target if was is None else target.pinned(was)
        entries.append({"ref": {"uri": str(target)}, "viewer": viewer})
    else:
        mine["ref"] = {"uri": str(target)}
        mine["viewer"] = viewer or mine["viewer"]
    for entry in same:
        if _opener(entry) is not None:
            entry["visited"] = True  # it has been in front of its group


def _entries(change: StateChange, ended: Callable[[str], bool]) -> list[_Entry]:
    """The stored entries, without the hidden ones of sessions that have ended."""
    entries: list[_Entry] = change.get("open") or []
    return [
        entry
        for entry in entries
        if not (entry.get("hidden") and ended(entry["opened_by"].get("session") or ""))
    ]


def _one(targets: tuple[ParsedRef, ...]) -> ParsedRef:
    if len(targets) != 1:
        raise Refused("invalid", say("one_target"))
    return targets[0]


def _found(project: Project, target: ParsedRef, actor: Actor) -> str:
    """The reference as the project reads it now, pinned where the target is current."""
    with project.store.read() as db:
        lineage, rev = head(db)
        view = View(db, lineage, rev, project.uuid, project.folder, actor)
        resolved = resolve(view, ResourceRef(uri=str(target)))
    if resolved.state == "unresolved":
        raise Refused("not_found", say("target_not_there"))
    return resolved.ref.uri


def _resource(entry: _Entry) -> str:
    """What an entry is a tab of."""
    return _tab_of(parse_ref(entry["ref"]["uri"]))


def _tab_of(ref: ParsedRef) -> str:
    """The resource that a tab of ``ref`` is of: ``ref`` without its pin and the part."""
    path = ref.path
    while path and path[-1].kind in _PARTS:
        path = path[:-1]
    return str(ParsedRef(ref.project, path, None, ref.unknown))


def _opener(entry: _Entry) -> _Opener:
    by = entry.get("opened_by")
    if by is None or by.get("kind") == "person":
        return None
    return str(by.get("kind")), by.get("session")


def _opener_of(actor: Actor) -> _Opener:
    return None if actor.kind == "person" else (actor.kind, actor.session)


def _sees(actor: Actor, sees_view: Callable[[str], bool]) -> bool:
    """Whether the actor may see the person's view. A kind that is not known may not."""
    if actor.kind in ("local", "studio"):
        return True
    return actor.kind == "agent" and sees_view(actor.session or "")


def _counted(entries: list[_Entry], who: _Opener, *, everything: bool) -> int:
    """How many of the opener's entries the cap counts: those neither visited nor hidden,
    and for one that may not see the person's view, all, since the others would tell it
    what the person did."""
    mine = [e for e in entries if _opener(e) == who]
    if everything:
        return len(mine)
    return sum(1 for e in mine if not e.get("visited") and not e.get("hidden"))
