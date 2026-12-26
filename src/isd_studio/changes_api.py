"""A project's revisions, for a client that waits for them (ADR 0003, section 4).

``GET /workspace/projects/{project}/changes?after=<rev>&lineage=<lineage>&wait=<seconds>``
answers with the revisions after ``after``: at once when there are any, else when the next
one is committed or when the wait is over. The released app does not include it yet.
"""

import asyncio
import sqlite3
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request
from starlette.concurrency import run_in_threadpool

from isd_studio.commands_api import find_project
from isd_studio.workspace.commands import Refused
from isd_studio.workspace.feed import ChangeFeed
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.registry import Entry, RegistryBusy, RegistryError
from isd_studio.workspace.store import StoreError, StoreReadOnly
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import Lineage
from isd_workspace_protocol.commands import ERROR_HTTP_STATUS
from isd_workspace_protocol.revisions import Changes

__all__ = ["LONGEST_WAIT", "PAGE", "changes_router"]

PAGE = 500
"""The most revisions of one answer."""
LONGEST_WAIT = 25.0
"""Seconds. A longer ``wait`` is cut to this, so that the answer arrives before the 30
seconds after which the SDK gives a request up."""


def changes_router(projects: Projects) -> APIRouter:
    """The route, for an application whose ``state.changes`` is a
    :class:`~isd_studio.workspace.feed.ChangeFeed`."""
    router = APIRouter(prefix="/workspace/projects/{project}")

    @router.get("/changes")
    async def changes(
        request: Request,
        project: str,
        after: Annotated[int, Query(ge=0, le=2**63 - 1)],
        lineage: Lineage | None = None,
        wait: Annotated[float, Query(ge=0)] = 0,
    ) -> Changes:
        if after and lineage is None:  # a number names a state in one log only
            raise HTTPException(
                422, "With an 'after' above 0, send the 'lineage' of its log."
            )
        loop = asyncio.get_running_loop()
        until = loop.time() + min(wait, LONGEST_WAIT)
        feed: ChangeFeed = request.app.state.changes
        # The loop never waits for a file or a lock: what reads runs in the thread pool.
        found = await run_in_threadpool(_open, projects, project)
        gone: asyncio.Task[None] | None = None
        try:
            with feed.waiter() as waiter:
                waiter.listen(found.store)  # before the read: see ``feed``
                while True:
                    waiter.clear()
                    if found.store.closed:
                        found = await run_in_threadpool(_again, projects, found)
                        waiter.listen(found.store)
                        continue
                    try:
                        page = await run_in_threadpool(
                            _page, projects, found, after, lineage
                        )
                    except StoreReadOnly as exc:
                        if found.store.closed:
                            continue  # closed since the look above
                        raise HTTPException(503, str(exc)) from exc
                    except (StoreError, sqlite3.Error, OSError) as exc:
                        unreadable = say("unreadable_now", name=found.entry.name)
                        raise HTTPException(503, unreadable) from exc
                    remaining = until - loop.time()
                    if page.reset or page.revisions or remaining <= 0 or feed.closed:
                        return page
                    if gone is None:
                        gone = asyncio.create_task(_until_gone(request))
                        gone.add_done_callback(lambda _: waiter.wake())
                    elif gone.done():
                        return page  # nobody will read it
                    await waiter.sleep(remaining)
        finally:
            if gone is not None:
                gone.cancel()

    return router


async def _until_gone(request: Request) -> None:
    """Return when the client has closed its connection."""
    while (await request.receive())["type"] != "http.disconnect":
        pass


def _open(projects: Projects, name: str) -> Project:
    try:
        return find_project(projects, name, projects.get)  # a read: nothing migrates
    except Refused as refused:
        status = ERROR_HTTP_STATUS[refused.code]
        raise HTTPException(status or 503, refused.message) from refused


def _again(projects: Projects, before: Project) -> Project:
    """The project, after the store that a wait was reading has closed: that of an owner,
    who closed or forgot the project, or opened it anew because its files were replaced.
    The wait goes on with the project opened anew. It opens none itself."""
    now = projects.live(before.project_id)
    if now is not None and not now.store.closed:
        return now
    entry = _listed(projects, before)
    raise HTTPException(503, say("closed", name=entry.name))


def _listed(projects: Projects, project: Project) -> Entry:
    """The list's entry of the project; :class:`HTTPException` once it is forgotten."""
    try:
        entry = projects.registry.entry(project.project_id)
    except (RegistryBusy, RegistryError) as exc:
        raise HTTPException(503, str(exc)) from exc
    if entry is None or entry.forgotten:
        raise HTTPException(404, say("project_unknown"))
    return entry


def _page(
    projects: Projects, project: Project, after: int, lineage: str | None
) -> Changes:
    if not project.owner:
        _listed(projects, project)  # a reader is not told that it was forgotten
    log = project.store.log_after(after, PAGE)
    # The log is never cut (ADR 0003), so a revision it lacks is one past its latest.
    reset = after > log.rev or (lineage is not None and lineage != log.lineage)
    return Changes(
        lineage=log.lineage,
        rev=log.rev,
        revisions=[] if reset else [each.as_protocol() for each in log.revisions],
        reset=reset,
    )
