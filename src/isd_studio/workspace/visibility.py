"""What a client sees of a project's workspace state (ADR 0003, section 5; ADR 0006,
section 4).

The person, ``local`` and the service see all of it. An agent session sees the tabs it
opened itself and the marks; the person's focus, tabs and selection only with the
``workspace.view`` grant; and never a tab that another actor opened and the person has not
visited. Every answer that gives a client the state passes it through :func:`visible`.
"""

from typing import Any

from isd_workspace_protocol.state import Actor, OpenTab, WorkspaceState

__all__ = ["visible", "workspace_state"]

_SEE_ALL = frozenset({"person", "local", "studio"})


def workspace_state(
    lineage: str, rev: int, state_rev: int, rows: dict[str, Any]
) -> WorkspaceState:
    """The state that the store's rows make, one row for each key. A key with no row is
    empty, and a row for a key that this Studio does not know is left out."""
    empty: dict[str, Any] = {
        "focus": None,
        "open": [],
        "follow_agent": None,
        "follow_paused": False,
        "selection": None,
        "marks": [],
    }
    place = {"lineage": lineage, "rev": rev, "state_rev": state_rev}
    return WorkspaceState.model_validate({**empty, **rows, **place})


def visible(state: WorkspaceState, actor: Actor, sees_view: bool) -> WorkspaceState:
    """``state`` as ``actor`` may see it; ``sees_view``: whether an agent session holds
    ``workspace.view`` now. An actor of a kind that is not known sees what a session does."""
    if actor.kind in _SEE_ALL:
        return state
    tabs = [
        tab
        for tab in state.open
        if _opened_by(tab, actor) or (sees_view and _is_the_persons(tab))
    ]
    hidden: dict[str, Any] = {"open": tabs}
    if not sees_view:
        hidden.update(focus=None, selection=None)
    return state.model_copy(update=hidden)


def _opened_by(tab: OpenTab, actor: Actor) -> bool:
    """An agent session opened it, and it is this one."""
    by = tab.opened_by
    if by is None or by.kind != "agent" or actor.session is None:
        return False
    return by.session == actor.session


def _is_the_persons(tab: OpenTab) -> bool:
    """The person opened it, or has had it in front since another actor did."""
    by = tab.opened_by
    return by is None or by.kind == "person" or tab.visited is True
