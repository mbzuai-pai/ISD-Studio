"""What a reference names and what a project holds, for a client that asks (ADR 0003,
sections 1 and 3): ``workspace.resolve``, ``workspace.get`` and ``workspace.list``.

``GET /workspace/projects/{project}/resolve?q=<reference or mention>`` answers with what
``q`` names and in what state: one match for a reference, any number for a mention. With
``complete=<n>`` a mention is one that is being typed: the answer is up to ``n`` of what it
may become, best first, and ``more`` says that there is more.

``GET /workspace/projects/{project}/resource?ref=<reference>`` answers with the dataset,
record, experiment, artifact, job or run itself.

``GET /workspace/projects/{project}/resources?kind=<kind>&after=<next>&limit=<n>`` answers
with one page of the datasets, experiments, artifacts or jobs, or, with ``dataset=<id>``,
of the records of a dataset. ``experiment=<id>`` lists the artifacts of one experiment.

``GET /workspace/projects/{project}/versions?ref=<artifact reference>`` lists the versions
that the artifact's file has had, and which of them Studio has a copy of (ADR 0024). It is
closed to session tokens.

All four only read: nothing migrates and nothing is written. The released app includes
them only in a preview (``project_routes.py``).
"""

import contextlib
from collections.abc import Callable, Iterator
from operator import methodcaller
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import ValidationError

from isd_studio.changes_api import Reader, open_to_read, readable
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.reads import (
    Computations,
    View,
    completed,
    get,
    has_json,
    listing,
    mentioned,
    near_names,
    resolve,
    versions_of,
)
from isd_studio.workspace.store import head
from isd_studio.workspace.words import say
from isd_workspace_protocol.reads import (
    ListedKind,
    Listing,
    Resolution,
    Resolved,
    Resource,
    VersionList,
)
from isd_workspace_protocol.refs import ResourceRef

__all__ = [
    "LONGEST_PAGE",
    "LONGEST_QUERY",
    "MOST_COMPLETIONS",
    "PAGE",
    "asked_for",
    "reads_router",
    "view_of",
]

LONGEST_QUERY = 2000
"""Characters of a reference or a mention."""
PAGE = 100
"""Items of a page that no ``limit`` was asked of."""
LONGEST_PAGE = 1000
MOST_COMPLETIONS = 50
"""Matches that ``complete`` can ask for."""

_LAST = 2**63 - 1  # SQLite's largest number
_Id = Annotated[int | None, Query(ge=1, le=_LAST)]

_Query = Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)]
_Complete = Annotated[int | None, Query(ge=1, le=MOST_COMPLETIONS)]


def reads_router(
    projects: Projects,
    reader: Callable[..., Reader],
    computations: Callable[[Project], Computations] | None = None,
) -> APIRouter:
    """The four routes. ``reader`` is the dependency that says who reads, as
    :func:`~isd_studio.changes_api.changes_router` takes it, and ``computations`` gives
    the jobs and runs of a project."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]

    @router.get("/resolve")
    def resolution(
        project: str,
        reading: Reading,
        q: _Query,
        complete: _Complete = None,
        near: bool = False,
    ) -> Resolution:
        mention = q.startswith("@")
        if complete is not None and not mention:
            raise HTTPException(422, "Send 'complete' only with a mention.")
        if near and complete is None:
            raise HTTPException(422, "Send 'near' only with 'complete'.")
        if complete is not None and not has_json():
            raise HTTPException(
                501,
                "Studio cannot complete a mention here: the SQLite of this Python has "
                "no JSON functions. A whole mention is still read.",
            )
        asked = None if mention else asked_for(q)
        typed = q[1:].rstrip(" ")  # a space at the end of a mention counts for nothing
        ahead = None if asked is None else _ready(asked)
        with view_of(projects, project, reading, computations, ahead) as view:
            more = False
            meant: list[Resolved] = []
            if asked is not None:
                matches = [resolve(view, asked)]
            elif complete is None:
                matches = mentioned(view, typed)
            else:
                matches, more = completed(view, typed, complete)
                if near:  # not while somebody types: it takes time of its own
                    meant = near_names(view, typed, matches)
            return Resolution(
                lineage=view.lineage,
                rev=view.rev,
                matches=matches,
                more=more,
                near=meant,
            )

    @router.get("/resource")
    def resource(project: str, reading: Reading, ref: _Query) -> Resource:
        asked = asked_for(ref)
        ahead = _ready(asked)
        with view_of(projects, project, reading, computations, ahead) as view:
            found = get(view, asked.parsed())
        if found is None:
            raise HTTPException(404, say("target_not_there"))
        return found

    @router.get("/versions")
    def versions(project: str, reading: Reading, ref: _Query) -> VersionList:
        asked = asked_for(ref)
        with view_of(projects, project, reading) as view:
            found = versions_of(view, asked.parsed())
        if found is None:
            raise HTTPException(404, say("target_not_there"))
        return found

    @router.get("/resources")
    def resources(
        project: str,
        reading: Reading,
        kind: ListedKind,
        dataset: _Id = None,
        experiment: _Id = None,
        after: Annotated[int, Query(ge=0, le=_LAST)] = 0,
        limit: Annotated[int, Query(ge=1, le=LONGEST_PAGE)] = PAGE,
    ) -> Listing:
        if (dataset is not None) != (kind == "record"):
            raise HTTPException(422, "Send 'dataset' with kind=record, and only then.")
        if experiment is not None and kind != "artifact":
            raise HTTPException(422, "Send 'experiment' only with kind=artifact.")
        ahead = None
        if kind == "job":
            ahead = methodcaller("ready_page", after, limit)
        with view_of(projects, project, reading, computations, ahead) as view:
            page = listing(
                view, kind, within=dataset or experiment, after=after, limit=limit
            )
        if page is None:
            raise HTTPException(404, say("target_not_there"))
        return page

    return router


def asked_for(text: str) -> ResourceRef:
    try:
        return ResourceRef(uri=text)
    except ValidationError as exc:
        raise HTTPException(422, say("reference_unreadable")) from exc


def _ready(asked: ResourceRef) -> Callable[[Computations], None]:
    return methodcaller("ready", asked.parsed())


@contextlib.contextmanager
def view_of(
    projects: Projects,
    name: str,
    reader: Reader,
    computations: Callable[[Project], Computations] | None = None,
    ahead: Callable[[Computations], None] | None = None,
) -> Iterator[View]:
    """One snapshot of the project that the path names, as ``reader`` reads it. ``ahead``
    does first what of its jobs must not be waited for with the snapshot held."""
    found = open_to_read(projects, name)  # a read: nothing migrates
    with readable(found):
        computed = None if computations is None else computations(found)
        if computed is not None and ahead is not None:
            ahead(computed)
        with found.store.read() as db:
            lineage, rev = head(db)
            yield View(
                db,
                lineage,
                rev,
                found.uuid,
                found.folder,
                reader.actor,
                reader.sees_view,
                computed,
            )
