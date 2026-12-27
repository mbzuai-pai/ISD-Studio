"""What a client sees of a project's workspace state (ADR 0003, section 5; ADR 0006,
section 4).

The person, ``local`` and the service see all of it but the hidden entries, which are sent
to their opener alone. An agent session sees the tabs it opened itself and the marks; and
with the ``workspace.view`` grant the person's focus, selection and tabs, which are those
the person has an entry for. Without the grant it is also not told which of its own tabs the
person has looked at, nor anything of Follow (ADR 0012, point 5). No session is told which of the
person's tabs is Follow's. Every answer that gives a
client the state passes it through :func:`visible`.
"""

from typing import Any

from isd_workspace_protocol.state import Actor, OpenTab, WorkspaceState

__all__ = ["visible", "workspace_state"]

SEE_ALL = frozenset({"person", "local", "studio"})
"""Who sees the person's view without a grant."""


def workspace_state(
    lineage: str, rev: int, state_rev: int, rows: dict[str, Any]
) -> WorkspaceState:
    """The state that the store's rows make, one row for each key. A key with no row is
    empty, and a row for a key that this Studio does not know is left out."""
    empty: dict[str, Any] = {
        "focus": None,
        "focus_by": None,
        "open": [],
        "follow_agent": None,
        "follow_paused": False,
        "follow_tab": None,
        "selection": None,
        "marks": [],
    }
    place = {"lineage": lineage, "rev": rev, "state_rev": state_rev}
    return WorkspaceState.model_validate({**empty, **rows, **place})


def visible(state: WorkspaceState, actor: Actor, sees_view: bool) -> WorkspaceState:
    """``state`` as ``actor`` may see it; ``sees_view``: whether an agent session holds
    ``workspace.view`` now. An actor of a kind that is not known sees what a session does."""
    if actor.kind in SEE_ALL:
        return state.model_copy(
            update={"open": [t for t in state.open if not t.hidden]}
        )
    tabs = [
        tab
        for tab in state.open
        if _opened_by(tab, actor) or (sees_view and _is_the_persons(tab))
    ]
    if sees_view:
        return state.model_copy(update={"open": tabs, "follow_tab": None})
    held_back: dict[str, Any] = {
        "open": [tab.model_copy(update={"visited": None}) for tab in tabs],
        "focus": None,
        "focus_by": None,
        "selection": None,
        "follow_agent": None,
        "follow_paused": False,
        "follow_tab": None,
    }
    return state.model_copy(update=held_back)


def _opened_by(tab: OpenTab, actor: Actor) -> bool:
    """An agent session opened it, and it is this one."""
    by = tab.opened_by
    if by is None or by.kind != "agent" or actor.session is None:
        return False
    return by.session == actor.session


def _is_the_persons(tab: OpenTab) -> bool:
    """The person's own entry: what they opened or brought to the front."""
    by = tab.opened_by
    return by is None or by.kind == "person"
