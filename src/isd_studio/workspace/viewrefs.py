"""What the operations that only set the view read of their references."""

from typing import Final

from isd_studio.workspace.commands import Refused
from isd_studio.workspace.projects import Project
from isd_studio.workspace.reads import View, resolve
from isd_studio.workspace.store import head
from isd_studio.workspace.words import say
from isd_workspace_protocol.refs import ParsedRef, ResourceRef
from isd_workspace_protocol.state import Actor

__all__ = ["found", "one", "resource_of"]

# What a reference can name inside a resource.
_PARTS: Final = frozenset({"region", "pair", "residue", "row", "point"})


def resource_of(ref: ParsedRef) -> ParsedRef:
    """The resource that ``ref`` is in: ``ref`` without its pin and the part."""
    path = ref.path
    while path and path[-1].kind in _PARTS:
        path = path[:-1]
    return ParsedRef(ref.project, path, None, ref.unknown)


def one(targets: tuple[ParsedRef, ...]) -> ParsedRef:
    if len(targets) != 1:
        raise Refused("invalid", say("one_target"))
    return targets[0]


def found(project: Project, targets: tuple[ParsedRef, ...], actor: Actor) -> list[str]:
    """Each reference as the project reads it now, pinned where the target is current."""
    with project.store.read() as db:
        lineage, rev = head(db)
        view = View(db, lineage, rev, project.uuid, project.folder, actor)
        resolved = [resolve(view, ResourceRef(uri=str(t))) for t in targets]
    if any(each.state == "unresolved" for each in resolved):
        raise Refused("not_found", say("target_not_there"))
    return [each.ref.uri for each in resolved]
