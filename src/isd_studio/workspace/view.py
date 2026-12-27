"""The operations that only set the view: tabs, the person's focus, Follow and highlights
(ADR 0003, section 5; ADR 0012).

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

``focus`` by anyone else moves the person's view only where the person follows that session
and following is not paused; otherwise it is a signal, which the window may offer.

Follow keeps one tab of its own, ``follow_tab``: an entry of the person's that a followed
``focus`` gave them. The next such ``focus`` that has to give them one takes it away, until
the person does something with that tab, or changes whom they follow: then it is theirs. A
pause that arrives while it is the focused one says that their keyboard is in it.
"""

from collections.abc import Callable, Mapping
from functools import partial
from types import MappingProxyType
from typing import Annotated, Any, Final

from pydantic import Field, StrictBool, model_validator

from isd_studio.workspace.commands import Applied, Refused, ViewOperation
from isd_studio.workspace.pointing import pointing_operations
from isd_studio.workspace.projects import Project
from isd_studio.workspace.store import StateChange
from isd_studio.workspace.viewrefs import (
    acted_on,
    found,
    one,
    path_in_project,
    resource_of,
)
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import RequestModel
from isd_workspace_protocol.commands import Result
from isd_workspace_protocol.refs import ParsedRef, ResourceRef, parse_ref
from isd_workspace_protocol.state import Actor, Signal

__all__ = ["HIGHLIGHT_CAP", "TAB_CAP", "VIEWERS", "end_follow", "view_operations"]

HIGHLIGHT_CAP: Final = 100
"""How many references one highlight takes."""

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

_Entry = dict[str, Any]
_Opener = tuple[str, str | None] | None  # a kind and a session; None is the person


class _OpenArgs(RequestModel):
    viewer: str | None = None


class _NoArgs(RequestModel):
    pass


class _FollowArgs(RequestModel):
    session: Annotated[str, Field(min_length=1, max_length=200)] | None = None
    """The session to follow; null to follow none. Left out, the switch stays."""
    paused: StrictBool | None = None

    @model_validator(mode="after")
    def _says_something(self) -> "_FollowArgs":
        if "session" not in self.model_fields_set and self.paused is None:
            raise ValueError("Say which session to follow, or whether to pause")
        return self


def view_operations(
    sees_view: Callable[[str], bool], ended: Callable[[str, str], bool]
) -> Mapping[str, ViewOperation]:
    """``sees_view``: whether the session that sends holds ``workspace.view`` now, asked
    by its ID. ``ended``: whether a session has ended, asked by the project's UUID and the
    session's ID: one with no record in a project has ended there, as all of the original's
    have in a copy. Both are asked inside the write."""

    def open_(
        change: StateChange,
        project: Project,
        args: _OpenArgs,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        target = one(targets)
        if args.viewer is not None and args.viewer not in VIEWERS:
            raise Refused("invalid", say("viewer_unknown"))
        (pinned,) = found(project, (target,), actor)
        entries = _entries(change, partial(ended, project.uuid))
        who = _opener_of(actor)
        same = [e for e in entries if _resource(e) == _tab_of(target)]
        mine = next((e for e in same if _opener(e) == who), None)
        if who is None:
            _persons_open(entries, same, mine, target, args.viewer)
            acted_on(change, path_in_project(resource_of(target)))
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
        return Applied([ResourceRef(uri=pinned)], "opened")

    def close(
        change: StateChange,
        project: Project,
        args: _NoArgs,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        target = one(targets)
        entries = _entries(change, partial(ended, project.uuid))
        who = _opener_of(actor)
        same = [e for e in entries if _resource(e) == _tab_of(target)]
        if who is None:
            if all(e.get("hidden") for e in same):
                raise Refused("not_found", say("tab_not_open"))
            for entry in same:
                opener = _opener(entry)
                gone = partial(ended, project.uuid)
                if opener is None or opener[0] != "agent" or gone(opener[1] or ""):
                    entries.remove(entry)
                else:
                    entry["hidden"] = True  # in place: its opener is sent it as before
            acted_on(change, path_in_project(resource_of(target)))
            focus = change.get("focus")
            if focus is not None and _tab_of(parse_ref(focus["uri"])) == _tab_of(
                target
            ):
                change.put("focus", None)
                change.put("focus_by", None)
        else:
            mine = next((e for e in same if _opener(e) == who), None)
            if mine is None:
                raise Refused("not_found", say("tab_not_yours"))
            entries.remove(mine)  # the list differs, so the counter rises
        change.put("open", entries)
        return Applied([ResourceRef(uri=str(target))], "closed")

    def focus(
        change: StateChange,
        project: Project,
        args: _NoArgs,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        target = one(targets)
        refs = [ResourceRef(uri=uri) for uri in found(project, (target,), actor)]
        who = _opener_of(actor)
        shown = who is None or _followed(change, actor)
        signal = None
        if shown:
            entries = _entries(change, partial(ended, project.uuid))
            same = [e for e in entries if _resource(e) == _tab_of(target)]
            mine = next((e for e in same if _opener(e) is None), None)
            last = _follows_entry(change, entries)
            # A session that is followed asks for a version, the latest where it names
            # none; the person who brings a tab to the front keeps the one it showed.
            tab = _persons_open(
                entries, same, mine, target, None, keep_version=who is None
            )
            if who is None:
                acted_on(change, path_in_project(resource_of(target)))
            elif mine is None:  # a new one, where Follow's last one was
                if last is not None:
                    entries[entries.index(last)] = entries.pop()
                change.put("follow_tab", tab["ref"])
            elif mine is last:
                change.put("follow_tab", tab["ref"])
            change.put("open", entries)
            change.put("focus", {"uri": str(target)})
            by = None if who is None else actor.model_dump(exclude_none=True)
            change.put("focus_by", by)
        else:
            signal = Signal(kind="focus_request", actor=actor, refs=refs)
        if who is None:
            return Applied(refs, "shown")
        change.count()  # a request that only asks counts too
        effect: str | None = "shown" if shown else "asked"
        if not _sees(actor, sees_view):
            effect = None
        return Applied(refs, effect, signal=signal, recall=as_seen)

    def as_seen(actor: Actor, result: Result) -> Result:
        """Whether a focus was shown is said again only to a caller that may see the
        person's view now."""
        if result.effect is None or _sees(actor, sees_view):
            return result
        return result.model_copy(update={"effect": None})

    def follow(
        change: StateChange,
        project: Project,
        args: _FollowArgs,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        if targets:
            raise Refused("invalid", say("no_target"))
        if "session" in args.model_fields_set:
            _switch_follow(change, args.session)
        if args.paused is not None:
            change.put("follow_paused", args.paused)
        focus = change.get("focus")
        if args.paused and focus is not None:  # their keyboard is in the focused tab
            acted_on(change, path_in_project(resource_of(parse_ref(focus["uri"]))))
        return Applied([], "set")

    def highlight(
        change: StateChange,
        project: Project,
        args: _NoArgs,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        if not 1 <= len(targets) <= HIGHLIGHT_CAP:
            raise Refused("invalid", say("targets_between", cap=HIGHLIGHT_CAP))
        refs = [ResourceRef(uri=uri) for uri in found(project, targets, actor)]
        signal = Signal(kind="highlight", actor=actor, refs=refs)
        return Applied(refs, "highlighted", signal=signal)  # nothing is changed

    return MappingProxyType(
        {
            "workspace.open": ViewOperation(_OpenArgs, open_),
            "workspace.close": ViewOperation(_NoArgs, close),
            "workspace.focus": ViewOperation(_NoArgs, focus),
            "workspace.follow": ViewOperation(_FollowArgs, follow),
            "workspace.highlight": ViewOperation(_NoArgs, highlight),
            **pointing_operations(),
        }
    )


def end_follow(project: Project, session: str) -> None:
    """Switch Follow off where it is on ``session``, which has ended. Nothing runs when a
    session ends, so whoever serves these operations calls this."""
    with project.store.change_state() as change:
        if change.get("follow_agent") == session:
            _switch_follow(change, None)


def _switch_follow(change: StateChange, session: str | None) -> None:
    if session != change.get("follow_agent") and change.get("follow_tab") is not None:
        change.put("follow_tab", None)  # they were looking at it
    change.put("follow_agent", session)


def _persons_open(
    entries: list[_Entry],
    same: list[_Entry],
    mine: _Entry | None,
    target: ParsedRef,
    viewer: str | None,
    *,
    keep_version: bool = True,
) -> _Entry:
    """The person opens a resource, or brings another's tab to the front. Their entry is
    returned; a new one is the last."""
    if mine is None:
        shown = [e for e in same if not e.get("hidden")]
        if viewer is None:  # what the tab showed
            viewer = shown[-1]["viewer"] if shown else "default"
        if keep_version and target.version is None and shown:  # what the tab showed
            was = parse_ref(shown[-1]["ref"]["uri"]).version
            target = target if was is None else target.pinned(was)
        mine = {"ref": {"uri": str(target)}, "viewer": viewer}
        entries.append(mine)
    else:
        mine["ref"] = {"uri": str(target)}
        mine["viewer"] = viewer or mine["viewer"]
    for entry in same:
        if _opener(entry) is not None:
            entry["visited"] = True  # it has been in front of its group
    return mine


def _follows_entry(change: StateChange, entries: list[_Entry]) -> _Entry | None:
    """The person's entry that is Follow's."""
    tab = change.get("follow_tab")
    mine = (e for e in entries if _opener(e) is None and e["ref"] == tab)
    return next(mine, None)


def _entries(change: StateChange, ended: Callable[[str], bool]) -> list[_Entry]:
    """The stored entries, without the hidden ones of sessions that have ended."""
    entries: list[_Entry] = change.get("open") or []
    return [
        entry
        for entry in entries
        if not (entry.get("hidden") and ended(entry["opened_by"].get("session") or ""))
    ]


def _resource(entry: _Entry) -> str:
    """What an entry is a tab of."""
    return _tab_of(parse_ref(entry["ref"]["uri"]))


def _tab_of(ref: ParsedRef) -> str:
    """The resource that a tab of ``ref`` is of."""
    return str(resource_of(ref))


def _opener(entry: _Entry) -> _Opener:
    by = entry.get("opened_by")
    if by is None or by.get("kind") == "person":
        return None
    return str(by.get("kind")), by.get("session")


def _opener_of(actor: Actor) -> _Opener:
    return None if actor.kind == "person" else (actor.kind, actor.session)


def _followed(change: StateChange, actor: Actor) -> bool:
    """Whether the person follows the actor now."""
    if actor.kind != "agent" or change.get("follow_paused"):
        return False
    return bool(actor.session == change.get("follow_agent"))


def _sees(actor: Actor, sees_view: Callable[[str], bool]) -> bool:
    """Whether the actor may see the person's view. A kind that is not known may not."""
    if actor.kind in ("person", "local", "studio"):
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
