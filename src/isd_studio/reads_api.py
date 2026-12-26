"""What a reference names, for a client that asks (ADR 0003, sections 1 and 3):
``workspace.resolve`` and ``workspace.get``.

``GET /workspace/projects/{project}/resolve?q=<reference or mention>`` answers with what
``q`` names and in what state: one match for a reference, any number for a mention.

``GET /workspace/projects/{project}/resource?ref=<reference>`` answers with the dataset,
record, experiment or artifact itself.

Both only read: nothing migrates and nothing is written. The released app includes neither
yet.
"""

import contextlib
from collections.abc import Callable, Iterator
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import ValidationError

from isd_studio.changes_api import Reader, open_to_read, readable
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.reads import View, get, mentioned, resolve
from isd_studio.workspace.store import head
from isd_studio.workspace.words import say
from isd_workspace_protocol.reads import Resolution, Resource
from isd_workspace_protocol.refs import ResourceRef
from isd_workspace_protocol.state import Actor

__all__ = ["LONGEST_QUERY", "reads_router"]

LONGEST_QUERY = 2000
"""Characters of a reference or a mention."""

_Query = Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)]


def reads_router(projects: Projects, reader: Callable[..., Reader]) -> APIRouter:
    """The two routes. ``reader`` is the dependency that says who reads, as
    :func:`~isd_studio.changes_api.changes_router` takes it."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]

    @router.get("/resolve")
    def resolution(project: str, reading: Reading, q: _Query) -> Resolution:
        mention = q.startswith("@")
        asked = None if mention else _reference(q)
        with _view(projects, project, reading.actor) as view:
            matches = (
                mentioned(view, q[1:]) if asked is None else [resolve(view, asked)]
            )
            return Resolution(lineage=view.lineage, rev=view.rev, matches=matches)

    @router.get("/resource")
    def resource(project: str, reading: Reading, ref: _Query) -> Resource:
        asked = _reference(ref)
        with _view(projects, project, reading.actor) as view:
            found = get(view, asked.parsed())
        if found is None:
            raise HTTPException(404, say("target_not_there"))
        return found

    return router


def _reference(text: str) -> ResourceRef:
    try:
        return ResourceRef(uri=text)
    except ValidationError as exc:
        raise HTTPException(422, say("reference_unreadable")) from exc


@contextlib.contextmanager
def _view(projects: Projects, name: str, actor: Actor) -> Iterator[View]:
    """One snapshot of the project that the path names, as ``actor`` reads it."""
    found = open_to_read(projects, name)  # a read: nothing migrates
    with readable(found), found.store.read() as db:
        lineage, rev = head(db)
        yield View(db, lineage, rev, found.uuid, found.folder, actor)
