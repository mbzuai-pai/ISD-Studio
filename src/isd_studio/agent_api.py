"""The routes of the agent sessions and their event stream (ADR 0002, section 1).

No application includes them yet: what starts a runtime, and whatever else only the
service knows, is :class:`Agents`, which the wiring is to implement.

Reading a session takes either secret and changing anything is the person's alone
(``policy/v1.py``); no session's token opens any of these. A refusal answers
``AgentError``, whose codes are one closed list (``isd_agent_bridge.wire``).

``GET /agent/sessions/{session_id}/events?after=<seq>`` is a stream of server-sent events
in the form of a project's (``changes_api``): ``agent`` for each of the session's events
from the one after ``after``, with its number as the ``id``; ``reset`` for a number that
the session never gave; and ``end`` once nothing more will come, after which a client
does not connect again. The numbers are one session's and never start over (ADR 0007),
so there is no lineage to name.
"""

import asyncio
from collections.abc import AsyncGenerator, Callable, Coroutine, Iterator
from typing import Annotated, Any, Final, Protocol

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.routing import APIRoute

from isd_agent_bridge.core import Core
from isd_agent_bridge.errors import (
    AdapterError,
    ApprovalRefusedError,
    BrokenTextError,
    ConversationGoneError,
    DeliveryUnknownError,
    MessageIdReusedError,
    MessageNotHeldError,
    ModelNotListedError,
    RequestIdReusedError,
    SessionClosedError,
    SettingsChangedError,
    UnknownApprovalError,
    UnknownSessionError,
)
from isd_agent_bridge.index import ListedSession
from isd_agent_bridge.interface import (
    BridgeEvent,
    SessionApproval,
    SessionInfo,
    UserTurn,
)
from isd_agent_bridge.payloads import RequestRecord
from isd_agent_bridge.wire import (
    MAX_BODY,
    AgentError,
    AgentErrorCode,
    ConfigureSession,
    ForkSession,
    MessageRequest,
    NameSession,
    ProviderOffer,
    ReplyRequest,
    ResumeSession,
    Sent,
    SessionSettings,
    SessionView,
    StartSession,
    StreamEnd,
    StreamReset,
    Withdrawn,
    WithdrawStart,
)
from isd_studio import changes_api, safeguards
from isd_studio.workspace.feed import ChangeFeed
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol import Actor, ResourceRef

__all__ = ["Agents", "agent_router"]

_LAST: Final = 2**63 - 1

# Each error of the bridge's, and what a route answers it with.
_ANSWERS: Final[dict[type[AdapterError], tuple[int, AgentErrorCode]]] = {
    AdapterError: (409, "refused"),
    # a resume turns this into a session to read, so no route should meet it
    ConversationGoneError: (409, "refused"),
    UnknownSessionError: (404, "unknown_session"),
    SessionClosedError: (409, "session_closed"),
    DeliveryUnknownError: (504, "delivery_unknown"),
    MessageIdReusedError: (409, "message_id_reused"),
    RequestIdReusedError: (409, "request_id_reused"),
    UnknownApprovalError: (404, "unknown_approval"),
    ApprovalRefusedError: (409, "approval_refused"),
    MessageNotHeldError: (409, "not_held"),
    BrokenTextError: (422, "broken_text"),
    SettingsChangedError: (409, "settings_changed"),
    ModelNotListedError: (409, "model_not_listed"),
}

_HALF_A_CHARACTER: Final = (
    "This cannot be sent: part of its text is broken, such as half of an emoji. "
    "Change the text and try again."
)


class Agents(Protocol):
    """What the routes need of the service: the open sessions, and what only the service
    knows, for whatever starts, changes or ends a runtime.

    Each method may raise the bridge's errors, which the routes answer. ``start``,
    ``resume`` and ``fork`` take back what they made where the session then fails to
    start. While the service runs, they answer a ``request_id`` that came before with
    the same body as they answered it then, also while that is still under way, and
    refuse it with another body (``RequestIdReusedError``). A start that failed is
    forgotten, as is every one after a restart: nothing of it is running. So is the
    oldest once very many have been answered.

    ``resume`` and ``open`` of a session that is held open answer that one, and refuse
    a session of another project (``UnknownSessionError``). A second one of either
    for a session waits for the first; a ``resume`` and an ``open`` at once are
    refused.

    ``close``, and a runtime that ends by itself, end the session's token, and tell
    whoever follows the session or holds what it asked.
    """

    @property
    def core(self) -> Core: ...

    async def listed(self, project: ResourceRef) -> list[ListedSession]: ...
    async def rename(
        self, project: ResourceRef, session_id: str, name: str
    ) -> ListedSession: ...
    async def start(self, project: ResourceRef, ask: StartSession) -> SessionInfo: ...
    async def withdraw_start(
        self, project: ResourceRef, request_id: str
    ) -> Withdrawn: ...
    async def resume(
        self, project: ResourceRef, session_id: str, ask: ResumeSession
    ) -> SessionInfo:
        """The answer's ID is the one to go on with: it may be another (ADR 0014)."""
        ...

    async def open(self, project: ResourceRef, session_id: str) -> SessionInfo:
        """A stored session, to read: no runtime is started."""
        ...

    async def fork(self, session_id: str, ask: ForkSession) -> SessionInfo: ...
    async def settings(self, session_id: str) -> SessionSettings:
        """What it runs with, or goes on with when it is opened again."""
        ...

    async def configure(self, session_id: str, ask: ConfigureSession) -> None: ...
    async def close(self, session_id: str) -> None: ...


def agent_router(agents: Agents, projects: Projects) -> APIRouter:
    """The routes, for an application whose ``state.changes`` is a
    :class:`~isd_studio.workspace.feed.ChangeFeed`: its ``close`` ends the streams."""
    router = APIRouter(prefix="/agent", route_class=_Route, max_body_size=MAX_BODY)

    def at(project: str) -> ResourceRef:
        found = changes_api.open_to_read(projects, project)
        return ResourceRef(uri=f"isd://{found.uuid}/")

    def asker(request: Request) -> Actor:
        actor: Actor = request.state.actor  # the gate has refused a request without
        return actor

    At = Annotated[ResourceRef, Depends(at)]
    By = Annotated[Actor, Depends(asker)]

    # ---- before there is a session --------------------------------------------

    @router.get("/providers")
    async def providers(fresh: bool = False) -> list[ProviderOffer]:
        """What there is to start a session with. It starts no session and no sign-in;
        the account and the models are asked of the runtime, and kept for a while."""
        return await agents.core.offers(fresh=fresh)

    # ---- the sessions of a project --------------------------------------------

    @router.get("/projects/{project}/sessions")
    async def listed(where: At) -> list[ListedSession]:
        return await agents.listed(where)

    @router.post("/projects/{project}/sessions")
    async def start(where: At, ask: StartSession) -> SessionInfo:
        return await agents.start(where, ask)

    @router.post("/projects/{project}/sessions/withdraw")
    async def withdraw_start(where: At, ask: WithdrawStart) -> Withdrawn:
        return await agents.withdraw_start(where, ask.request_id)

    @router.post("/projects/{project}/sessions/{session_id}/name")
    async def rename(where: At, session_id: str, ask: NameSession) -> ListedSession:
        return await agents.rename(where, session_id, ask.name)

    @router.post("/projects/{project}/sessions/{session_id}/resume")
    async def resume(where: At, session_id: str, ask: ResumeSession) -> SessionInfo:
        return await agents.resume(where, session_id, ask)

    @router.post("/projects/{project}/sessions/{session_id}/open")
    async def open_to_see(where: At, session_id: str) -> SessionInfo:
        return await agents.open(where, session_id)

    # ---- one open session -----------------------------------------------------

    @router.get("/sessions/{session_id}")
    async def session(session_id: str) -> SessionView:
        capabilities = await agents.core.capabilities(session_id)
        settings = await agents.settings(session_id)
        return SessionView(  # the rest is of one moment: no wait in between
            info=agents.core.info(session_id),
            capabilities=capabilities,
            settings=settings,
            last_seq=agents.core.told_seq(session_id),
        )

    @router.get("/sessions/{session_id}/events", response_class=StreamingResponse)
    async def events(
        request: Request,
        session_id: str,
        after: Annotated[int, Query(ge=0, le=_LAST)] = 0,
        last_event_id: Annotated[int | None, Header(ge=0, le=_LAST)] = None,
    ) -> StreamingResponse:
        if last_event_id is not None:  # where the client is now; the URL, where it was
            after = last_event_id
        # said by the status, before there is a stream: one that has begun can only end
        last = agents.core.last_seq(session_id)
        feed: ChangeFeed = request.app.state.changes
        return StreamingResponse(
            _reset(after, last)
            if after > last
            else _events(agents.core, session_id, after, feed),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store"},
        )

    @router.get("/sessions/{session_id}/session-approvals")
    async def session_approvals(session_id: str) -> list[SessionApproval]:
        return agents.core.session_approvals(session_id)

    @router.post("/sessions/{session_id}/messages")
    async def send(session_id: str, ask: MessageRequest) -> Sent:
        turn_id = await agents.core.send(
            session_id,
            ask.turn(),
            after_turn=ask.after_turn,
            runs_with=ask.runs_with,
        )
        return Sent(turn_id=turn_id)

    @router.delete("/sessions/{session_id}/held/{message_id}")
    async def withdraw(session_id: str, message_id: str, by: By) -> UserTurn:
        return await agents.core.withdraw(session_id, message_id, actor=by)

    @router.post("/sessions/{session_id}/interrupt", status_code=204)
    async def interrupt(session_id: str) -> None:
        await agents.core.interrupt(session_id)

    @router.post("/sessions/{session_id}/approvals/{approval_id}")
    async def reply(
        session_id: str, approval_id: str, ask: ReplyRequest, by: By
    ) -> RequestRecord:
        return await agents.core.reply(session_id, ask.reply(approval_id), actor=by)

    @router.delete("/sessions/{session_id}/session-approvals/{session_approval_id}")
    async def revoke(
        session_id: str, session_approval_id: str, by: By
    ) -> SessionApproval:
        return await agents.core.revoke(session_id, session_approval_id, actor=by)

    @router.post("/sessions/{session_id}/configure", status_code=204)
    async def configure(session_id: str, ask: ConfigureSession) -> None:
        await agents.configure(session_id, ask)

    @router.post("/sessions/{session_id}/fork")
    async def fork(session_id: str, ask: ForkSession) -> SessionInfo:
        return await agents.fork(session_id, ask)

    @router.post("/sessions/{session_id}/close", status_code=204)
    async def close(session_id: str) -> None:
        await agents.close(session_id)

    return router


class _Route(APIRoute):
    """Answers the bridge's errors, and the policy's refusal, as ``AgentError``."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handle = super().get_route_handler()

        async def answered(request: Request) -> Response:
            try:
                return await handle(request)
            except AdapterError as error:
                status, code = next(
                    _ANSWERS[kind] for kind in type(error).__mro__ if kind in _ANSWERS
                )
                record = getattr(error, "record", None)
                return _refusal(status, code, str(error), record)
            except RequestValidationError as error:
                # a field with a limit refuses such text before the core is asked
                if not any(e["type"] == "string_unicode" for e in error.errors()):
                    raise
                return _refusal(422, "broken_text", _HALF_A_CHARACTER)
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
                return _refusal(403, "denied", str(exc.detail))

        return answered


def _refusal(
    status: int,
    code: AgentErrorCode,
    words: str,
    record: RequestRecord | None = None,
) -> JSONResponse:
    said = safeguards.SECRETS.text(words)  # a runtime's own words may be in them
    body = AgentError(detail=said, code=code, record=record)
    return JSONResponse(body.model_dump(mode="json"), status_code=status)


def _reset(after: int, last: int) -> Iterator[str]:
    retry = f"retry: {round(changes_api.RECONNECT * 1000)}\n"
    data = StreamReset(after=after, last=last).model_dump_json()
    yield retry + changes_api.server_sent("reset", data)  # no ``id``: there is no place


async def _events(
    core: Core, session_id: str, after: int, feed: ChangeFeed
) -> AsyncGenerator[str, None]:
    """The stream's text. It ends with ``end`` once the session is over. When the service
    stops, or the client reads too slowly, it just ends, and the client comes back with
    the last number that it has."""
    loop = asyncio.get_running_loop()
    events = core.events(session_id, after)
    coming: asyncio.Future[BridgeEvent] | None = None
    due = loop.time() + changes_api.HEARTBEAT
    with feed.waiter() as waiter:  # which is woken when the service stops
        try:
            while not feed.closed:
                if coming is None:
                    coming = asyncio.ensure_future(anext(events))
                    coming.add_done_callback(lambda _: waiter.wake())
                waiter.clear()
                if not coming.done() and not feed.closed:
                    await waiter.sleep(due - loop.time())
                if coming.done():
                    came, coming = coming, None
                    try:
                        event = came.result()
                    except StopAsyncIteration:
                        if core.ended(session_id):
                            state = core.info(session_id).state
                            data = StreamEnd(state=state).model_dump_json()
                            yield changes_api.server_sent("end", data)
                        return
                    data = event.model_dump_json()
                    yield f"id: {event.seq}\n" + changes_api.server_sent("agent", data)
                if loop.time() >= due:
                    yield ": heartbeat\n\n"
                    due = loop.time() + changes_api.HEARTBEAT
        finally:
            if coming is not None:
                coming.cancel()  # which lets the listener go
                await asyncio.wait({coming})  # and no cancellation of ours is eaten
            await events.aclose()
