"""A project's revisions and state, for a client that follows them (ADR 0003, sections 4
and 5).

``GET /workspace/projects/{project}/changes?after=<rev>&lineage=<lineage>&wait=<seconds>``
answers with the revisions after ``after``: at once when there are any, else when the next
one is committed or when the wait is over. With ``state_after=<state_rev>`` it also answers
with the state once that is no longer the state's counter.

Neither way tells a reader when something changed that it may not see: a change of the state
is delivered when what the reader sees of it has changed. The counter still counts every
change, and a long-poll that waited learns of it when its wait ends.

``GET /workspace/projects/{project}/events?after=<rev>&lineage=<lineage>`` is the same as a
stream of server-sent events: the revisions after ``after``, the state, then each as it
changes.

``GET /workspace/projects/{project}/state`` answers with the state.

Each gives a client the state as it may see it (``workspace/visibility.py``). The released
app includes the three only in a preview (``project_routes.py``).
"""

import asyncio
import contextlib
import sqlite3
from collections.abc import AsyncGenerator, Callable, Iterator
from dataclasses import dataclass
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from isd_studio.commands_api import find_project
from isd_studio.workspace.answering import Unanswered
from isd_studio.workspace.commands import Refused
from isd_studio.workspace.feed import ChangeFeed, Waiter
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.registry import Entry, RegistryBusy, RegistryError
from isd_studio.workspace.store import StoreError, StoreReadOnly
from isd_studio.workspace.visibility import visible, workspace_state
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import Lineage
from isd_workspace_protocol.commands import ERROR_HTTP_STATUS
from isd_workspace_protocol.revisions import Changes
from isd_workspace_protocol.state import Actor, WorkspaceState

__all__ = [
    "HEARTBEAT",
    "LONGEST_WAIT",
    "PAGE",
    "RECONNECT",
    "Reader",
    "changes_router",
    "open_to_read",
    "readable",
    "server_sent",
]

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


@dataclass(frozen=True)
class Reader:
    """Who reads, as the credential says."""

    actor: Actor
    sees_view: Callable[[], bool] = lambda: False
    """Whether an agent session holds ``workspace.view``; for any other actor what it says
    is not used. It is called at every read, in a thread, so that a withdrawal is taken up
    (ADR 0006, section 8)."""
    stands: Callable[[], bool] = lambda: True
    """Whether the credential still stands: False once a session's token has ended. It is
    asked after each read of a long-poll and of a stream, in a thread, so that they send
    nothing that was read after the end."""


@dataclass(frozen=True)
class _Follows:
    """What a waiting client has of the state."""

    reader: Reader
    state_rev: int | None  # the counter it has or was passed over, None before any
    saw_view: bool | None = None  # what that was filtered with
    shown: str | None = None  # what it sees of the state, apart from the two counters


def changes_router(projects: Projects, reader: Callable[..., Reader]) -> APIRouter:
    """The three routes, for an application whose ``state.changes`` is a
    :class:`~isd_studio.workspace.feed.ChangeFeed`. ``reader`` is the dependency that says
    who reads."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]

    @router.get("/state")
    def state(project: str, reading: Reading) -> WorkspaceState:
        found = open_to_read(projects, project)  # a read: nothing migrates
        saw_view = reading.sees_view()
        with readable(found):
            if not found.owner:
                _listed(projects, found)
            now = found.store.snapshot()
            whole = workspace_state(now.lineage, now.rev, now.state_rev, now.state)
        return visible(whole, reading.actor, reading.sees_view() and saw_view)

    @router.get("/changes")
    async def changes(
        request: Request,
        project: str,
        reading: Reading,
        after: Annotated[int | None, Query(ge=0, le=_LAST)] = None,
        state_after: Annotated[int | None, Query(ge=0, le=_LAST)] = None,
        lineage: Lineage | None = None,
        wait: Annotated[float, Query(ge=0)] = 0,
    ) -> Changes:
        if after is None and state_after is None:
            raise HTTPException(422, "Send 'after', 'state_after' or both.")
        if (after or state_after) and lineage is None:  # a number of one log only
            raise HTTPException(
                422,
                "With an 'after' or a 'state_after' above 0, send the 'lineage' of its log.",
            )
        asked = None if state_after is None else _Follows(reading, state_after)
        follows = asked
        loop = asyncio.get_running_loop()
        until = loop.time() + min(wait, LONGEST_WAIT)
        feed: ChangeFeed = request.app.state.changes
        # The loop never waits for a file or a lock: what reads runs in the thread pool.
        found = await run_in_threadpool(open_to_read, projects, project)
        gone: asyncio.Task[None] | None = None
        try:
            with feed.waiter() as waiter:
                waiter.listen(found.store)  # before the read: see ``feed``
                while True:
                    found, page, then = await _read(
                        projects, waiter, found, after, lineage, follows, reading
                    )
                    remaining = until - loop.time()
                    if page.reset or page.revisions or page.state is not None:
                        return page
                    if remaining <= 0 or feed.closed:
                        # The wait is over: the counter is said as it is, also where
                        # it rose by changes that the reader does not see.
                        if then is not None and then.state_rev != state_after:
                            _, page, _ = await _read(
                                projects, waiter, found, after, lineage, asked, reading
                            )
                        return page
                    follows = then  # what it has seen, and with which grant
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
        reading: Reading,
        after: Annotated[int, Query(ge=0, le=_LAST)],
        # Needed with ``after=0`` too: a browser that connects again keeps its URL and
        # adds the header, and only the URL can say which log that number was of.
        lineage: Lineage,
        last_event_id: Annotated[int | None, Header(ge=0, le=_LAST)] = None,
    ) -> StreamingResponse:
        found = await run_in_threadpool(open_to_read, projects, project)
        if (
            last_event_id is not None
        ):  # where the client is now; the URL is where it was
            after = last_event_id
        feed: ChangeFeed = request.app.state.changes
        # What cannot be read is said by the status, as the long-poll says it: a stream
        # that has begun can only end, and the client would connect again for ever.
        with feed.waiter() as waiter:
            waiter.listen(found.store)
            follows = _Follows(reading, None)  # the state too, which the stream sends
            found, _, _ = await _read(projects, waiter, found, after, lineage, follows)
        return StreamingResponse(
            _events(projects, feed, found, after, lineage, reading),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store"},
        )

    return router


async def _events(
    projects: Projects,
    feed: ChangeFeed,
    found: Project,
    after: int,
    lineage: str,
    reader: Reader,
) -> AsyncGenerator[str, None]:
    """The stream's text. It ends after a ``reset``, when the service stops, and when the
    project can no longer be read; the next connection is told why."""
    loop = asyncio.get_running_loop()
    # Signals are for the person and ``local`` (ADR 0012, point 5).
    with feed.waiter(hears=reader.actor.kind in ("person", "local")) as waiter:
        waiter.listen(found.store)  # before the read: see ``feed``
        due = loop.time() + HEARTBEAT
        follows: _Follows | None = _Follows(reader, None)
        try:
            while True:
                found, page, then = await _read(
                    projects, waiter, found, after, lineage, follows
                )
                if page.reset:  # no ``id``: the client's place is not in this log
                    retry = f"retry: {round(RECONNECT * 1000)}\n"
                    yield retry + server_sent("reset", page.model_dump_json())
                    return
                for revision in page.revisions:
                    after = revision.rev
                    yield f"id: {after}\n" + server_sent(
                        "revision", revision.model_dump_json()
                    )
                # Once every revision it is of has been sent. It has no ``id``: a client
                # that connects again is sent the state as it is then.
                if after >= page.rev:
                    if page.state is not None:
                        yield server_sent("state", page.state.model_dump_json())
                    follows = then
                for signal in waiter.take():
                    yield server_sent("signal", signal.model_dump_json())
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


def server_sent(name: str, data: str) -> str:
    """One event of a stream: ``data`` is JSON, which is one line."""
    return f"event: {name}\ndata: {data}\n\n"


async def _read(
    projects: Projects,
    waiter: Waiter,
    found: Project,
    after: int | None,
    lineage: str | None,
    follows: _Follows | None,
    reading: Reader | None = None,
) -> tuple[Project, Changes, _Follows | None]:
    """The page after ``after``, from the project as it is held now, and what ``follows``
    is once the page is delivered. ``waiter`` listens to that store from before the read,
    so that what is committed next wakes it."""
    while True:
        waiter.clear()
        if found.store.closed:
            found = await run_in_threadpool(_again, projects, found)
            waiter.listen(found.store)
            continue
        try:
            with readable(found):
                page, then = await run_in_threadpool(
                    _page, projects, found, after, lineage, follows, reading
                )
        except HTTPException:
            if found.store.closed:
                continue  # closed since the look above
            raise
        if page.reset:
            # A reset names the lineage to go on from, and an owner whose database was
            # replaced under it reads the replacement under the old one until it looks.
            now = await run_in_threadpool(_checked, projects, found)
            if now is not found:
                found = now
                waiter.listen(found.store)
                continue
        return found, page, then


@contextlib.contextmanager
def readable(found: Project) -> Iterator[None]:
    """Answer 503, with words, where the project cannot be read."""
    try:
        yield
    except Unanswered as exc:
        raise _later(exc) from exc
    except StoreReadOnly as exc:
        raise HTTPException(503, str(exc)) from exc
    except (StoreError, ValueError, RecursionError, sqlite3.Error, OSError) as exc:
        unreadable = say("unreadable_now", name=found.entry.name)
        raise HTTPException(503, unreadable) from exc


def _later(exc: Unanswered) -> HTTPException:
    return HTTPException(503, str(exc), headers={"Retry-After": str(exc.retry_after)})


def _checked(projects: Projects, found: Project) -> Project:
    """What a request does as it arrives, for one that has been waiting since. An owner
    whose database was replaced under it, by a restored backup, opens the project anew,
    which starts a new lineage, and one whose project another service forgot closes it.
    Nothing else tells a stream that stays open, which looks at every heartbeat. A reader
    looks at the list and the file at every read."""
    if not found.owner or found.store.closed:
        return found
    return open_to_read(projects, str(found.project_id))


async def _until_gone(request: Request) -> None:
    """Return when the client has closed its connection."""
    while (await request.receive())["type"] != "http.disconnect":
        pass


def open_to_read(projects: Projects, name: str) -> Project:
    try:
        return find_project(projects, name, projects.get)  # a read: nothing migrates
    except Unanswered as exc:  # its folder; a stream ends on it, as on any refusal
        raise _later(exc) from exc
    except Refused as refused:
        status = ERROR_HTTP_STATUS[refused.code]
        raise HTTPException(status or 503, refused.message) from refused


def _again(projects: Projects, before: Project) -> Project:
    """The project, after the store that a wait was reading has closed: that of an owner,
    who closed or forgot the project, or opened it anew because its files were replaced.
    The wait goes on with the project opened anew. It opens none itself."""
    try:
        now = projects.settled(before)
    except Unanswered as exc:
        raise _later(exc) from exc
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
    projects: Projects,
    project: Project,
    after: int | None,
    lineage: str | None,
    follows: _Follows | None,
    reading: Reader | None = None,
) -> tuple[Changes, _Follows | None]:
    """``reading``: who reads where ``follows`` is None and so does not say."""
    reader = reading if follows is None else follows.reader
    assert reader is not None
    if not project.owner:
        _listed(projects, project)  # a reader is not told that it was forgotten
    saw_view, known = False, None
    if follows is not None:
        saw_view = follows.reader.sees_view()  # before the read: a change wakes again
        if follows.shown is not None and follows.saw_view == saw_view:
            known = follows.state_rev  # else the state is read and filtered anew
    log = project.store.log_after(
        after or 0,
        0 if after is None else PAGE,
        with_state=follows is not None,
        known_state=known,
    )
    if not reader.stands():  # after the read: an end while it ran is seen
        raise HTTPException(
            401, say("denied_session_closed"), {"WWW-Authenticate": "Bearer"}
        )
    # The log is never cut (ADR 0003), so a revision it lacks is one past its latest. The
    # state's counter only rises, so one past it is not of this state either.
    reset = (
        (after is not None and after > log.rev)
        or (lineage is not None and lineage != log.lineage)
        or (follows is not None and (follows.state_rev or 0) > log.state_rev)
    )
    state, then = None, follows
    if follows is not None and log.state is not None and not reset:
        # Asked once more, after the read, and both answers must be yes: nothing made
        # after a withdrawal is sent, nor what was read while the view was off.
        saw_view = follows.reader.sees_view() and saw_view
        whole = workspace_state(log.lineage, log.rev, log.state_rev, log.state)
        seen = visible(whole, follows.reader.actor, saw_view)
        shown = seen.model_dump_json(exclude={"state_rev", "rev"})
        if follows.shown is None:  # nothing to compare with: the counter says it
            news = follows.state_rev != log.state_rev
        else:
            news = shown != follows.shown
        state = seen if news else None
        then = _Follows(follows.reader, log.state_rev, saw_view, shown)
    page = Changes(
        lineage=log.lineage,
        rev=log.rev,
        revisions=[] if reset else [each.as_protocol() for each in log.revisions],
        reset=reset,
        state=state,
    )
    return page, then
