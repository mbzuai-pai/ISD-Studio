"""What the operations that only set the view read of their references."""

from isd_studio.workspace.commands import Refused
from isd_studio.workspace.projects import Project
from isd_studio.workspace.reads import View, path_in_project, resolve, resource_of
from isd_studio.workspace.store import StateChange, head
from isd_studio.workspace.words import say
from isd_workspace_protocol.refs import ParsedRef, ResourceRef, parse_ref
from isd_workspace_protocol.state import Actor

__all__ = ["acted_on", "found", "one", "path_in_project", "resource_of"]


def acted_on(change: StateChange, resource: str) -> None:
    """The person did something with the tab of ``resource``, given as its path in the
    project: where that tab was Follow's, it is theirs now."""
    tab = change.get("follow_tab")
    if tab and path_in_project(resource_of(parse_ref(tab["uri"]))) == resource:
        change.put("follow_tab", None)


def one(targets: tuple[ParsedRef, ...]) -> ParsedRef:
    if len(targets) != 1:
        raise Refused("invalid", say("one_target"))
    return targets[0]


def found(project: Project, targets: tuple[ParsedRef, ...], actor: Actor) -> list[str]:
    """Each reference as the project reads it now, pinned where the target is current.
    A mark or a selection is no target of these operations."""
    if any(t.path and t.path[0].kind in ("mark", "selection") for t in targets):
        raise Refused("not_found", say("target_not_there"))
    with project.store.read() as db:
        lineage, rev = head(db)
        view = View(db, lineage, rev, project.uuid, project.folder, actor)
        resolved = [resolve(view, ResourceRef(uri=str(t))) for t in targets]
    if any(each.state == "unresolved" for each in resolved):
        raise Refused("not_found", say("target_not_there"))
    return [each.ref.uri for each in resolved]
