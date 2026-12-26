"""A project's revisions, for a client that waits for them (ADR 0003, section 4).

``GET /workspace/projects/{project}/changes?after=<rev>&lineage=<lineage>&wait=<seconds>``
answers with the revisions after ``after``: at once when there are any, else when the next
one is committed or when the wait is over.

``GET /workspace/projects/{project}/events?after=<rev>&lineage=<lineage>`` is the same as a
stream of server-sent events: those after ``after``, then each as it is committed.

The released app includes neither yet.
"""

import asyncio
import sqlite3
from collections.abc import AsyncGenerator
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool
from starlette.types import Receive, Scope, Send

from isd_studio.commands_api import find_project
from isd_studio.workspace.commands import Refused
from isd_studio.workspace.feed import ChangeFeed, Waiter
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.registry import Entry, RegistryBusy, RegistryError
from isd_studio.workspace.store import StoreError, StoreReadOnly
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import Lineage
from isd_workspace_protocol.commands import ERROR_HTTP_STATUS
from isd_workspace_protocol.revisions import Changes

__all__ = ["HEARTBEAT", "LONGEST_WAIT", "PAGE", "RECONNECT", "changes_router"]

PAGE = 500
"""The most revisions of one answer, and of one read of a stream."""
LONGEST_WAIT = 25.0
"""Seconds. A longer ``wait`` is cut to this, so that the answer arrives before the 30
seconds after which the SDK gives a request up."""
HEARTBEAT = 15.0
"""Seconds between a stream's heartbeats. At each, the stream also looks whether the
project is still as it opened it."""
RECONNECT = 5.0
"""Seconds that a ``reset`` tells a client to wait before it connects again. One that does
not read the event comes back with the same URL, and gets the same answer."""

_LAST = 2**63 - 1  # SQLite's largest number


def changes_router(projects: Projects) -> APIRouter:
    """The two routes, for an application whose ``state.changes`` is a
    :class:`~isd_studio.workspace.feed.ChangeFeed`."""
    router = APIRouter(prefix="/workspace/projects/{project}")

    @router.get("/changes")
    async def changes(
        request: Request,
        project: str,
        after: Annotated[int, Query(ge=0, le=_LAST)],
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
                    found, page = await _read(projects, waiter, found, after, lineage)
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

    @router.get("/events", response_class=StreamingResponse)
    async def events(
        request: Request,
        project: str,
        after: Annotated[int, Query(ge=0, le=_LAST)],
        # Needed with ``after=0`` too: a browser that connects again keeps its URL and
        # adds the header, and only the URL can say which log that number was of.
        lineage: Lineage,
        last_event_id: Annotated[int | None, Header(ge=0, le=_LAST)] = None,
    ) -> StreamingResponse:
        found = await run_in_threadpool(_open, projects, project)
        if (
            last_event_id is not None
        ):  # where the client is now; the URL is where it was
            after = last_event_id
        feed: ChangeFeed = request.app.state.changes
        return _EventStream(_events(projects, feed, found, after, lineage))

    return router


class _EventStream(StreamingResponse):
    """A stream whose generator is closed when the response is over, however it ended:
    for a client that has gone, Starlette leaves it where it stands."""

    def __init__(self, events: AsyncGenerator[str, None]) -> None:
        super().__init__(
            events,
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store"},
        )
        self._events = events

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            await self._events.aclose()


async def _events(
    projects: Projects,
    feed: ChangeFeed,
    found: Project,
    after: int,
    lineage: str,
) -> AsyncGenerator[str, None]:
    """The stream's text. It ends after a ``reset``, when the service stops, and when the
    project can no longer be read; the next connection is told why."""
    loop = asyncio.get_running_loop()
    with feed.waiter() as waiter:
        waiter.listen(found.store)  # before the read: see ``feed``
        due = loop.time() + HEARTBEAT
        try:
            while True:
                found, page = await _read(projects, waiter, found, after, lineage)
                if page.reset:  # no ``id``: the client's place is not in this log
                    retry = f"retry: {round(RECONNECT * 1000)}\n"
                    yield retry + _event("reset", page.model_dump_json())
                    return
                for revision in page.revisions:
                    after = revision.rev
                    yield f"id: {after}\n" + _event(
                        "revision", revision.model_dump_json()
                    )
                if feed.closed:
                    return
                if loop.time() >= due:
                    now = await run_in_threadpool(_checked, projects, found)
                    if now is not found:
                        found = now
                        waiter.listen(found.store)
                    yield ": heartbeat\n\n"
                    due = loop.time() + HEARTBEAT
                elif not page.revisions or after >= page.rev:
                    await waiter.sleep(due - loop.time())
        except HTTPException:
            return  # forgotten, closed or unreadable


def _event(name: str, data: str) -> str:
    """One event: ``data`` is JSON, which is one line."""
    return f"event: {name}\ndata: {data}\n\n"


async def _read(
    projects: Projects,
    waiter: Waiter,
    found: Project,
    after: int,
    lineage: str | None,
) -> tuple[Project, Changes]:
    """The page after ``after``, from the project as it is held now. ``waiter`` listens
    to that store from before the read, so that what is committed next wakes it."""
    while True:
        waiter.clear()
        if found.store.closed:
            found = await run_in_threadpool(_again, projects, found)
            waiter.listen(found.store)
            continue
        try:
            page = await run_in_threadpool(_page, projects, found, after, lineage)
        except StoreReadOnly as exc:
            if found.store.closed:
                continue  # closed since the look above
            raise HTTPException(503, str(exc)) from exc
        except (StoreError, sqlite3.Error, OSError) as exc:
            unreadable = say("unreadable_now", name=found.entry.name)
            raise HTTPException(503, unreadable) from exc
        if page.reset:
            # A reset names the lineage to go on from, and an owner whose database was
            # replaced under it reads the replacement under the old one until it looks.
            now = await run_in_threadpool(_checked, projects, found)
            if now is not found:
                found = now
                waiter.listen(found.store)
                continue
        return found, page


def _checked(projects: Projects, found: Project) -> Project:
    """What a request does as it arrives, for one that has been waiting since. An owner
    whose database was replaced under it, by a restored backup, opens the project anew,
    which starts a new lineage, and one whose project another service forgot closes it.
    Nothing else tells a stream that stays open, which looks at every heartbeat. A reader
    looks at the list and the file at every read."""
    if not found.owner or found.store.closed:
        return found
    return _open(projects, str(found.project_id))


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
