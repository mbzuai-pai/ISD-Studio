"""What starts, resumes, forks and ends the agent sessions of the projects
(``agent_api.Agents``). Nothing mounts this yet.

A session's runtime is started in this order (ADR 0014): the session's record in the
project's settings, its run, its token, the runtime, and the name of its conversation.
Where a step fails, what the steps before it made is undone.

A session is over once it was closed or its runtime's stream has ended. Both come to
:meth:`AgentLauncher._over`, which revokes the token and tells the service.
"""

import asyncio
import contextlib
import logging
import sqlite3
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from types import TracebackType
from typing import Any, Final, Self, TypeVar, cast

from isd_agent_bridge.approvals import tighter
from isd_agent_bridge.core import Core
from isd_agent_bridge.errors import (
    AdapterError,
    ConversationGoneError,
    RequestIdReusedError,
    SessionClosedError,
    UnknownSessionError,
)
from isd_agent_bridge.eventlog import LogScrubber, OtherSessionsLog
from isd_agent_bridge.host import RunRecords, SessionTokens
from isd_agent_bridge.index import ListedSession, SessionIndex
from isd_agent_bridge.interface import (
    ExecutionPolicy,
    McpServer,
    SessionInfo,
    SessionSecrets,
    SessionSpec,
)
from isd_agent_bridge.names import shown
from isd_agent_bridge.wire import (
    ConfigureSession,
    ForkSession,
    ResumeSession,
    RunSettings,
    SessionSettings,
    StartSession,
    Withdrawn,
)
from isd_studio import agent_skills
from isd_studio.policy.model import PRESETS
from isd_studio.policy.state import (
    Draft,
    Resumed,
    SettingsRefused,
    SettingsStore,
    new_session_id,
)
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.words import Said
from isd_workspace_protocol import ResourceRef
from isd_workspace_protocol.refs import read_ref

__all__ = ["REMEMBERED", "RENEW_EVERY", "AgentLauncher"]

RENEW_EVERY: Final = 5 * 60.0
"""Seconds between renewals of an open session's token (ADR 0006, section 7)."""
REMEMBERED: Final = 1000
"""How many answered ``request_id``s are kept: far more than a client is still asking
again for."""

_log = logging.getLogger(__name__)

_T = TypeVar("_T")

_Begin = Callable[[SessionSpec, SessionSecrets], Awaitable[SessionInfo]]

_STILL_LOOSER: Final = (
    "The session may go on under the limits it had until it is closed; "
    "the tighter ones hold when it is opened again."
)


def _no_servers(project: str, session_id: str, token_file: Path) -> list[McpServer]:
    return []


def _no_skills() -> list[Path]:
    return []


_WITHDRAWN = "This start was withdrawn."
_NO_SKILLS: Final = (
    "Studio could not make its skills ready, so this session goes on without them."
)
_NO_SERVERS: Final = (
    "Studio could not give this session its tools, so it goes on without them."
)


def _nobody(project: str, session_id: str) -> None:
    pass


@dataclass
class _Live:
    """A session whose runtime was started here."""

    project: str  # its UUID
    network: str
    """What the person chose for this run of the session. It is in no settings, so a
    resume starts with ``off``."""
    changing: asyncio.Lock = field(default_factory=asyncio.Lock)
    watcher: asyncio.Task[None] | None = None
    ending: asyncio.Task[None] | None = None


class AgentLauncher:
    """The service's ``Agents``. Every method runs on the service's event loop."""

    def __init__(
        self,
        core: Core,
        projects: Projects,
        settings: SettingsStore,
        tokens: SessionTokens,
        records: RunRecords,
        *,
        servers: Callable[[str, str, Path], list[McpServer] | None] = _no_servers,
        skills: Callable[[], list[Path]] = _no_skills,
        ended: Callable[[str, str], None] = _nobody,
        renew_every: float = RENEW_EVERY,
    ) -> None:
        """``core`` keeps its list of sessions in the same ``records``
        (``SessionIndex``), so that a run ends when its session closes.

        ``servers(project, session_id, token_file)`` says which MCP servers a session
        has, or None where there are none to give: the session starts without them and
        says so. ``ended(project, session_id)`` is told of a session that is over, however
        it ended, for whoever follows it or holds what it asked; it may block, and is
        called in a thread. Both take the project's UUID.

        ``skills()`` gives the folders of skills for a session that starts, resumes or
        forks (ADR 0022). It may block, and is called in a thread. Where it fails, the
        session starts without them and says so."""
        self._core = core
        self._projects = projects
        self._settings = settings
        self._tokens = tokens
        self._records = records
        self._index = SessionIndex(records)
        self._servers = servers
        self._skills = skills
        self._ended = ended
        self._renew_every = renew_every
        self._renewing: asyncio.Task[None] | None = None
        self._live: dict[str, _Live] = {}
        # by request_id: what was asked, and the start that answers it
        self._asked: dict[str, tuple[object, asyncio.Task[SessionInfo]]] = {}
        self._started: dict[str, str] = {}  # by request_id: the session a start makes
        self._withdrawn: dict[str, None] = {}  # request_ids that ask for nothing more
        self._taking: set[asyncio.Task[Withdrawn]] = set()  # starts being taken back
        # by project and session ID: what is being done with it just now
        self._busy: dict[tuple[str, str], tuple[str, asyncio.Task[object]]] = {}
        self._stopping = False

    @property
    def core(self) -> Core:
        return self._core

    # ---- the routes' methods ----------------------------------------------------

    async def listed(self, project: ResourceRef) -> list[ListedSession]:
        with _worded("Studio could not read the project's sessions"):
            return await self._index.sessions(project)

    async def start(self, project: ResourceRef, ask: StartSession) -> SessionInfo:
        asked = ("start", _uuid(project), ask.model_dump(exclude={"request_id"}))
        return await self._once(
            ask.request_id, asked, partial(self._start, project, ask)
        )

    async def rename(
        self, project: ResourceRef, session_id: str, name: str
    ) -> ListedSession:
        """Give a session the person's name; an empty one takes it back. The name is of
        the list's line, so a session that is closed, or not held at all, takes one."""
        folder = self._folder(_uuid(project))
        paths = LogScrubber(project=folder, home=Path.home())
        name = shown(name, lambda t: paths.text(self._core.cleaned(session_id, t)))
        with _worded("Studio could not write the project's sessions"):
            row = await self._index.rename(project, session_id, name)
        if row is None:
            raise UnknownSessionError(f"no session {session_id!r} in this project")
        return row

    async def withdraw_start(self, project: ResourceRef, request_id: str) -> Withdrawn:
        """Take back the start that was asked under ``request_id``. One under way is
        cancelled and what it made taken back; one that was answered is closed and taken
        out of the list, unless something was said in it; and one that has not arrived
        yet is refused when it does."""
        taking = asyncio.ensure_future(self._take_back(_uuid(project), request_id))
        self._taking.add(taking)

        def done(one: "asyncio.Task[Withdrawn]") -> None:
            self._taking.discard(one)
            if not one.cancelled():
                one.exception()  # seen, also where nobody waits for it any more

        taking.add_done_callback(done)
        return await asyncio.shield(taking)  # it goes on where who asked goes away

    async def resume(
        self, project: ResourceRef, session_id: str, ask: ResumeSession
    ) -> SessionInfo:
        uuid = _uuid(project)
        resume = partial(self._resume, project, session_id)
        return await self._once(
            ask.request_id,
            ("resume", uuid, session_id),
            partial(self._one, uuid, session_id, "resume", resume),
        )

    async def open(self, project: ResourceRef, session_id: str) -> SessionInfo:
        see = partial(self._see, project, session_id)
        return await self._one(_uuid(project), session_id, "open", see)

    async def fork(self, session_id: str, ask: ForkSession) -> SessionInfo:
        return await self._once(
            ask.request_id, ("fork", session_id), partial(self._fork, session_id)
        )

    async def settings(self, session_id: str) -> SessionSettings:
        """What a session runs with; of one that does not run, what it goes on with when
        it is opened again. Its last step waits for nothing, so the answer is of one
        moment with what is read after it."""
        again = await self._again(self._core.info(session_id))
        return self._core.settings(session_id, again)

    async def configure(self, session_id: str, ask: ConfigureSession) -> None:
        uuid = _uuid(self._core.info(session_id).project)
        live = self._live.get(session_id)
        if live is None or self._core.ended(session_id):
            raise SessionClosedError(f"the session {session_id!r} is not running")
        async with live.changing:
            # before anything is changed: a refusal leaves what holds as it was
            await self._core.check_model(
                self._core.info(session_id).provider, ask.model
            )
            network = ask.network or live.network
            before = policy = None
            if ask.preset is not None:
                before = await self._preset(uuid, session_id)
                policy = _policy(ask.preset, network)
                await self._choose(uuid, session_id, ask.preset)
            elif ask.network is not None:
                policy = _policy(await self._preset(uuid, session_id), network)
            try:
                await self._core.configure(
                    session_id,
                    model=ask.model,
                    reasoning_effort=ask.reasoning_effort,
                    policy=policy,
                )
            except BaseException as error:
                if before is not None and not tighter(cast(str, ask.preset), before):
                    await _tried(partial(self._choose, uuid, session_id, before))
                elif before not in (None, ask.preset) and isinstance(
                    error, AdapterError
                ):
                    # the tighter one stays recorded, and the person is told what runs
                    error.args = (f"{error} {_STILL_LOOSER}",)
                raise
            live.network = network

    async def close(self, session_id: str) -> None:
        uuid = _uuid(self._core.info(session_id).project)
        await self._one(uuid, session_id, "close", partial(self._close, session_id))

    async def shutdown(self) -> None:
        """The service stops: what is being opened is given up, and every session
        that is open is closed, its token with it. A close under way is let finish.
        All of them at once: the service's end has a limit, and runtimes that hang
        are each waited for."""
        self._stopping = True
        # first: a request that waits for an offer is answered before the server waits
        await self._core.stop_offers()
        under_way: set[asyncio.Task[Any]] = {
            task for _, task in self._asked.values() if not task.done()
        }
        closing = {task for doing, task in self._busy.values() if doing == "close"}
        under_way |= {task for _, task in self._busy.values()} - closing
        for task in under_way:
            task.cancel()
        live = dict(self._live)
        await asyncio.gather(
            *(asyncio.wait({task}) for task in under_way | closing | self._taking),
            *(_tried(partial(self._shut, s, one)) for s, one in live.items()),
        )
        later = {s: one for s, one in self._live.items() if s not in live}
        await asyncio.gather(
            *(_tried(partial(self._shut, s, one)) for s, one in later.items())
        )
        watchers = [one.watcher for one in (live | later).values() if one.watcher]
        if self._renewing is not None:
            self._renewing.cancel()
            watchers.append(self._renewing)
        if watchers:  # a session that did not close keeps its watcher
            _, waiting = await asyncio.wait(watchers, timeout=1)
            for task in waiting:
                task.cancel()

    # ---- once, and one at a time ------------------------------------------------

    async def _once(
        self,
        request_id: str,
        asked: object,
        make: Callable[[], Awaitable[SessionInfo]],
    ) -> SessionInfo:
        """One start for one ``request_id``: a client that lost the answer asks again
        with it and gets that answer, also while it is still under way. A start that
        failed left nothing running and is forgotten, so the ID may be asked again."""
        if request_id in self._withdrawn:
            raise AdapterError(_WITHDRAWN)
        held = self._asked.get(request_id)
        if held is not None:
            if held[0] != asked:
                raise RequestIdReusedError(
                    "This request_id has asked for something else already."
                )
            return await self._answer(request_id, held[1])
        self._refuse_if_stopping()
        task = asyncio.ensure_future(make())
        self._asked[request_id] = asked, task
        for old in list(self._asked)[: max(0, len(self._asked) - REMEMBERED)]:
            if self._asked[old][1].done():
                del self._asked[old]
                self._started.pop(old, None)

        def settled(done: asyncio.Task[SessionInfo]) -> None:
            if done.cancelled() or done.exception() is not None:
                self._asked.pop(request_id, None)  # the trimming may have had it
                self._started.pop(request_id, None)

        task.add_done_callback(settled)
        return await self._answer(request_id, task)

    async def _answer(
        self, request_id: str, task: "asyncio.Task[SessionInfo]"
    ) -> SessionInfo:
        try:
            # the start goes on where the client that asked for it goes away
            return await asyncio.shield(task)
        except BaseException:
            # the start was withdrawn, not the one who waits for it
            if task.done() and request_id in self._withdrawn:
                raise AdapterError(_WITHDRAWN) from None
            raise

    async def _take_back(self, project: str, request_id: str) -> Withdrawn:
        held = self._asked.get(request_id)
        if held is not None and cast(tuple[object, ...], held[0])[:2] != (
            "start",
            project,
        ):
            raise RequestIdReusedError(
                "This request_id did not ask for a start in this project."
            )
        # before the start is cancelled, which forgets it
        session_id = self._started.get(request_id)
        under_way = held is not None and not held[1].done()
        # it may be listed already and have been sent a message: then it goes on
        if (
            under_way
            and session_id is not None
            and not await self._core.seal_unsaid(session_id)
        ):
            return Withdrawn(session_id=session_id, kept=True)
        self._withdrawn[request_id] = None
        for old in list(self._withdrawn)[: max(0, len(self._withdrawn) - REMEMBERED)]:
            del self._withdrawn[old]
        if held is None:
            return Withdrawn()  # it has not arrived, or left nothing behind
        task = held[1]
        if not task.done():
            task.cancel()
            await asyncio.wait({task})  # until what it made is taken back
        if session_id is None:
            return Withdrawn()
        discard = partial(self._discard, project, session_id)
        try:
            gone = await self._one(project, session_id, "close", discard)
        except BaseException:
            self._withdrawn.pop(request_id, None)  # it is as it was: ask again
            raise
        if not gone:
            self._withdrawn.pop(request_id, None)  # the start still has its answer
        return Withdrawn(session_id=session_id, kept=not gone)

    async def _discard(self, project: str, session_id: str) -> bool:
        """Close a session in which nothing was said and take it away: its line, its
        record and its token. Its run stays, ended. False where it is kept."""
        if not await self._core.close_unsaid(session_id):
            return False
        live = self._live.get(session_id)
        if live is not None:
            await self._over(session_id, live)
        with _worded("Studio could not take this session out of the list"):
            if not await self._core.forget(session_id):
                return False
        await self._forget(project, session_id)
        return True

    async def _one(
        self,
        project: str,
        session_id: str,
        doing: str,
        make: Callable[[], Awaitable[_T]],
    ) -> _T:
        """Resume, open or close one session, one at a time. A second window that asks
        for what is under way gets that answer; a resume and an open to read want
        different sessions, so the later one is refused. Nothing overtakes a close."""
        key = project, session_id
        while (busy := self._busy.get(key)) is not None:
            under_way, task = busy
            if "close" in (under_way, doing):
                await asyncio.wait({task})
                continue
            if under_way != doing:
                being = "resumed" if under_way == "resume" else "opened to read"
                raise AdapterError(
                    f"This session is being {being} just now. Ask again in a moment."
                )
            return cast(_T, await asyncio.shield(task))
        self._refuse_if_stopping(doing)
        started = asyncio.ensure_future(make())
        self._busy[key] = doing, cast("asyncio.Task[object]", started)

        def settled(done: asyncio.Future[_T]) -> None:
            del self._busy[key]
            if not done.cancelled():
                done.exception()  # who asked has it, if anyone still waits

        started.add_done_callback(settled)
        return await asyncio.shield(started)

    def _refuse_if_stopping(self, doing: str = "start") -> None:
        if self._stopping and doing != "close":
            raise AdapterError("Studio is stopping.")

    # ---- what is done -----------------------------------------------------------

    async def _start(self, project: ResourceRef, ask: StartSession) -> SessionInfo:
        uuid = _uuid(project)
        await self._core.check_model(ask.provider, ask.model)  # before anything is made
        session_id = new_session_id()
        self._started[ask.request_id] = session_id
        async with _Undo() as undo:
            await self._record(uuid, session_id, undo)
            if ask.preset is not None:
                await self._choose(uuid, session_id, ask.preset)
            else:
                await self._without_project(uuid, session_id, ask.provider)
            run_id = await self._run(project, session_id, undo)
            network = ask.network or "off"
            return await self._begin(
                project,
                session_id,
                _policy(await self._preset(uuid, session_id), network),
                undo,
                lambda spec, secrets: self._core.start(
                    ask.provider,
                    spec,
                    secrets,
                    session_id=session_id,
                    run_id=run_id,
                ),
                model=ask.model,
                reasoning_effort=ask.reasoning_effort,
            )

    async def _resume(self, project: ResourceRef, session_id: str) -> SessionInfo:
        held = await self._held(project, session_id)
        if held is not None:
            return held
        rows = await self.listed(project)
        row = _row(rows, session_id)
        # which session the conversation is, the data folder says (ADR 0014)
        uuid = _uuid(project)
        with _worded():
            resumed = await _seen_through(
                asyncio.to_thread(self._settings.resume_session, uuid, row.native_id),
                partial(self._unresumed, uuid),
            )
        began = False

        async def resume() -> SessionInfo:
            nonlocal began
            began = True  # and its own undo takes back the record it was given
            return await self._resume_as(project, rows, row, resumed)

        if resumed.session_id == session_id:
            return await resume()
        busy = self._busy.get((uuid, resumed.session_id))
        if busy is not None and busy[0] != "close":
            # its own row may name this one's conversation: each would wait for the other
            raise AdapterError(
                "This session is being opened just now. Ask again in a moment."
            )
        try:
            return await self._one(uuid, resumed.session_id, "resume", resume)
        except BaseException:
            if not began:  # given up before it went on, as by a shutdown just now
                back = partial(self._unresumed, uuid, resumed)
                await _waited(asyncio.ensure_future(_tried(back)))
            raise

    async def _resume_as(
        self,
        project: ResourceRef,
        rows: list[ListedSession],
        row: ListedSession,
        resumed: Resumed,
    ) -> SessionInfo:
        uuid = _uuid(project)
        session_id = resumed.session_id
        held = await self._held(project, session_id)
        if held is not None:  # the conversation is open under another ID
            return held
        try:
            async with _Undo() as undo:
                if resumed.new:
                    undo.add(partial(self._forget, uuid, session_id))
                    await self._without_project(uuid, session_id, row.provider)
                own = next((r for r in rows if r.session_id == session_id), None)
                run_id = (
                    own.run_id
                    if own is not None
                    else await self._run(project, session_id, undo)
                )
                # as the view of it named them, before it is opened again
                model, effort, listed_only = self._core.goes_on_with(row)
                return await self._begin(
                    project,
                    session_id,
                    _policy(await self._preset(uuid, session_id), "off"),
                    undo,
                    lambda spec, secrets: self._core.resume(
                        row.provider,
                        row.native_id,
                        spec,
                        secrets,
                        session_id=session_id,
                        run_id=run_id,
                        after_seq=0,
                        fork=resumed.fork,
                        # a line that is new takes the chosen one's name with it
                        begins_with=None if own is not None else _carried(row),
                        listed_only=listed_only,
                    ),
                    model=model,
                    reasoning_effort=effort,
                )
        except ConversationGoneError:  # no error: it opens from its record
            return await self._read_only(project, row, gone=True)
        except OtherSessionsLog as error:
            raise AdapterError(str(error)) from error

    async def _see(self, project: ResourceRef, session_id: str) -> SessionInfo:
        held = await self._held(project, session_id)
        if held is not None:
            return held
        row = _row(await self.listed(project), session_id)
        return await self._read_only(project, row, gone=False)

    async def _read_only(
        self, project: ResourceRef, row: ListedSession, *, gone: bool
    ) -> SessionInfo:
        spec = SessionSpec(
            project=project,
            working_directory=self._folder(_uuid(project)),
            policy=_policy("read-only", "off"),
            mcp_servers=[],
        )
        try:
            return await self._core.open_record(row, spec, gone=gone)
        except ValueError as error:  # another's log, or the ID is being opened
            raise AdapterError(str(error)) from error

    async def _fork(self, source: str) -> SessionInfo:
        held = self._core.info(source)
        project = held.project
        uuid = _uuid(project)
        session_id = new_session_id()
        # what the fork is listed by; without the list, what the core has seen said
        begins_with: str | None = None
        with contextlib.suppress(AdapterError):
            rows = await self.listed(project)
            of = next((r for r in rows if r.session_id == source), None)
            begins_with = None if of is None else _carried(of)
        async with _Undo() as undo:
            await self._record(uuid, session_id, undo)
            await self._as_its_source(uuid, session_id, source)
            await self._without_project(uuid, session_id, held.provider)
            run_id = await self._run(project, session_id, undo)
            return await self._begin(
                project,
                session_id,
                _policy(await self._preset(uuid, session_id), "off"),
                undo,
                lambda spec, secrets: self._core.fork(
                    source,
                    spec,
                    secrets,
                    new_id=session_id,
                    run_id=run_id,
                    begins_with=begins_with,
                ),
            )

    async def _shut(self, session_id: str, live: _Live) -> None:
        """Close a session for ``shutdown``, after what is being done with it."""
        close = partial(self._close, session_id)
        await self._one(live.project, session_id, "close", close)

    async def _close(self, session_id: str) -> None:
        try:
            await self._core.close(session_id)
        except UnknownSessionError:
            if not self._core.ended(session_id):
                raise
            # its runtime ended by itself and knows it no more: it is as good as closed
        live = self._live.get(session_id)
        if live is not None:
            await self._over(session_id, live)

    # ---- the steps of a start ---------------------------------------------------

    async def _record(self, project: str, session_id: str, undo: "_Undo") -> None:
        forget = partial(self._forget, project, session_id)
        with _worded():
            await _seen_through(
                asyncio.to_thread(self._settings.start_session, project, session_id),
                lambda _: forget(),
            )
        undo.add(forget)

    async def _forget(self, project: str, session_id: str) -> None:
        """The record of a session that never ran."""

        def forget(draft: Draft) -> None:
            draft.remove_session(session_id)

        await asyncio.to_thread(self._settings.change, project, forget)

    async def _unresumed(self, project: str, resumed: Resumed) -> None:
        """A resume that is given up leaves no record that it made."""
        if resumed.new:
            await self._forget(project, resumed.session_id)

    async def _choose(self, project: str, session_id: str, preset: str) -> None:
        """A session's preset, by the rules of the permissions' own route."""

        def choose(draft: Draft) -> None:
            session = draft.settings.sessions.get(session_id)
            if session is None:
                raise SettingsRefused("session_unknown")
            if session.revoked:
                raise SettingsRefused("session_revoked")
            if preset == "full" and not draft.settings.full_allowed:
                raise SettingsRefused("full_not_allowed", name=draft.entry.name)
            draft.set_preset(session_id, preset)

        with _worded():
            await asyncio.to_thread(self._settings.change, project, choose)

    async def _as_its_source(self, project: str, session_id: str, source: str) -> None:
        """A fork has its source's preset where that is tighter than what new sessions
        start with, and else theirs: it is never looser than either. So never ``full``,
        which the person chooses for each session (ADR 0002, section 7), and a source
        with no record gives it nothing."""
        with _worded("Studio could not read this session's settings"):
            read = await asyncio.to_thread(self._settings.read, project)
        held = read.held
        if source in held.sessions and tighter(
            preset := held.preset_of(source), held.preset_of(session_id)
        ):
            await self._choose(project, session_id, preset)

    async def _without_project(
        self, project: str, session_id: str, provider: str
    ) -> None:
        """For a new record whose preset nobody chose: where the runtime does not report
        ``project`` on this system, it gets ``ask``. That is stricter, and the project's
        stored default stays as it is."""
        if await self._preset(project, session_id) != "project":
            return
        if not (await self._core.provider_capabilities(provider)).project_preset:
            await self._choose(project, session_id, "ask")

    async def _again(self, info: SessionInfo) -> RunSettings:
        """The limits that a resume would give a session: the preset that the data folder
        has for its conversation, and no network (ADR 0002, section 7). Without a record
        it is what :meth:`_without_project` gives a new one. Nothing is written, and a
        preset that cannot be read, or that no resume would give, is not known."""
        uuid = _uuid(info.project)
        try:
            read = await asyncio.to_thread(self._settings.read, uuid)
            own = read.held.session_of(info.native_id)
            if own is not None:
                preset = read.held.preset_of(own)
            elif read.held.begun_again is not None:
                return RunSettings(network="off")  # the resume is refused
            else:
                preset = read.held.new_session_preset
                if preset == "project":
                    can = await self._core.provider_capabilities(info.provider)
                    preset = "project" if can.project_preset else "ask"
        except Exception as error:  # noqa: BLE001 - it is shown, and a resume says why
            _log.warning("a session's preset is not known: %s", type(error).__name__)
            return RunSettings(network="off")
        return RunSettings.model_validate({"preset": preset, "network": "off"})

    async def _preset(self, project: str, session_id: str) -> str:
        """The preset in force, as the data folder has it (ADR 0002, section 7), for the
        runtime. One that is none of Studio's, of a newer Studio or written by hand, is
        read as the tightest, as such a default is. The policy gate reads the stored one
        and refuses the session every tool of Studio's (ADR 0006, R12)."""
        with _worded("Studio could not read this session's settings"):
            read = await asyncio.to_thread(self._settings.read, project)
            preset = read.held.preset_of(session_id)
        return preset if preset in PRESETS else "read-only"

    async def _run(self, project: ResourceRef, session_id: str, undo: "_Undo") -> str:
        finish = partial(self._records.finish, project)
        with _worded():
            run_id = await _seen_through(
                self._records.start(project, session_id), finish
            )
        undo.add(partial(finish, run_id))
        return run_id

    async def _begin(
        self,
        project: ResourceRef,
        session_id: str,
        policy: ExecutionPolicy,
        undo: "_Undo",
        begin: _Begin,
        *,
        model: str | None = None,
        reasoning_effort: str | None = None,
    ) -> SessionInfo:
        """The token, the runtime and the conversation's name."""
        uuid = _uuid(project)
        revoke = partial(self._tokens.revoke, session_id)
        with _worded("Studio could not make this session's token"):
            minted = await _seen_through(
                self._tokens.mint(session_id, project), lambda _: revoke()
            )
        undo.add(revoke)
        skills = await self._skill_folders()
        servers = self._servers(uuid, session_id, minted.file)
        spec = SessionSpec(
            project=project,
            working_directory=self._folder(uuid),
            model=model,
            reasoning_effort=reasoning_effort,
            policy=policy,
            mcp_servers=servers or [],
            skill_folders=skills or [],
        )
        info = await begin(spec, SessionSecrets(session_token=minted.token))
        undo.add(partial(self._core.close, session_id))
        with _worded():
            await asyncio.to_thread(
                self._settings.note_native, uuid, session_id, info.native_id
            )
        self._keep(uuid, session_id, policy.network)
        if skills is None:
            self._core.notice(session_id, "skills-not-loaded", _NO_SKILLS)
        if servers is None:
            self._core.notice(session_id, "tools-not-loaded", _NO_SERVERS)
        return info

    async def _skill_folders(self) -> list[Path] | None:
        """The folders of skills, or None where they cannot be had."""
        try:
            return await asyncio.to_thread(self._skills)
        except Exception as error:  # noqa: BLE001 - a session does not need them
            why = agent_skills.why(error)
            _log.warning("Studio's skills could not be made ready: %s", why)
            return None

    def _folder(self, project: str) -> Path:
        with _worded("Studio could not read the list of projects"):
            entry = self._projects.registry.by_uuid(project)
        if entry is None or entry.forgotten:
            raise UnknownSessionError("the project is no longer in Studio's list")
        return entry.folder

    async def _held(self, project: ResourceRef, session_id: str) -> SessionInfo | None:
        """The session of this ID where it is held open, or None; what is left to do
        for one that has ended is done first. One that is open for another project,
        which a copied project's list can name, is not this project's."""
        try:
            info = self._core.info(session_id)
        except UnknownSessionError:
            return None
        if self._core.ended(session_id):
            live = self._live.get(session_id)
            if live is not None:
                await self._over(session_id, live)
            return None
        if info.project != project:
            raise UnknownSessionError(f"no session {session_id!r} in this project")
        return info

    # ---- while a session is open, and its end -------------------------------------

    def _keep(self, project: str, session_id: str, network: str) -> None:
        live = self._live[session_id] = _Live(project, network)
        live.watcher = asyncio.create_task(self._watch(session_id, live))
        if self._renewing is None:
            self._renewing = asyncio.create_task(self._renew())

    async def _watch(self, session_id: str, live: _Live) -> None:
        """Follow a session's events to their end: its runtime may end by itself, and
        may put another conversation in the session's place."""
        after = 0
        # once it is over here, a session of this ID is another one
        while live.ending is None and not self._core.ended(session_id):
            async for event in self._core.events(session_id, after):
                after = event.seq
                if event.kind == "notice" and (
                    event.data.get("code") == "thread-started-again"
                ):
                    await _tried(partial(self._renamed, live.project, session_id))
        await self._over(session_id, live)

    async def _renamed(self, project: str, session_id: str) -> None:
        native = self._core.info(session_id).native_id
        await asyncio.to_thread(self._settings.note_native, project, session_id, native)

    async def _over(self, session_id: str, live: _Live) -> None:
        """A session is over. Everything that follows from it is done here, once."""
        if live.ending is None:
            live.ending = asyncio.create_task(self._end(session_id, live))
        await asyncio.shield(live.ending)

    async def _end(self, session_id: str, live: _Live) -> None:
        await _tried(partial(self._tokens.revoke, session_id))
        await _tried(partial(asyncio.to_thread, self._ended, live.project, session_id))
        if self._live.get(session_id) is live:
            del self._live[session_id]

    async def _renew(self) -> None:
        while True:
            await asyncio.sleep(self._renew_every)
            for session_id, live in list(self._live.items()):
                if live.ending is None:
                    await _tried(partial(self._tokens.renew, session_id))


class _Undo:
    """What a start has made so far, taken back where it does not finish. Each step is
    tried, whatever becomes of the others, and what stopped the start is what is
    raised."""

    def __init__(self) -> None:
        self._steps: list[Callable[[], Awaitable[object]]] = []

    def add(self, step: Callable[[], Awaitable[object]]) -> None:
        self._steps.append(step)

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        kind: type[BaseException] | None,
        error: BaseException | None,
        trace: TracebackType | None,
    ) -> None:
        # a cancel stops none of it; one that came meanwhile is passed on after
        if kind is not None and await _waited(asyncio.ensure_future(self._undo())):
            raise asyncio.CancelledError

    async def _undo(self) -> None:
        for step in reversed(self._steps):
            await _tried(step)


async def _seen_through(
    step: Awaitable[_T], given_up: Callable[[_T], Awaitable[object]]
) -> _T:
    """A step that makes something, in a thread, which goes on however the start that
    waits for it is given up: what it made would be noted nowhere. So it is waited for,
    and where the start is given up meanwhile ``given_up`` takes it back."""
    task = asyncio.ensure_future(step)
    try:
        await asyncio.wait({task})  # which does not cancel it
    except asyncio.CancelledError:
        await _waited(task)
        if not task.cancelled() and task.exception() is None:
            back = partial(given_up, task.result())
            await _waited(asyncio.ensure_future(_tried(back)))
        raise
    return task.result()


async def _waited(task: "asyncio.Future[Any]") -> bool:
    """Until ``task`` is done, however often what waits for it is cancelled meanwhile:
    what it takes back must not be left half done. True where a cancel came, which is
    for the caller to pass on."""
    cancelled = False
    while not task.done():
        try:
            await asyncio.wait({task})  # which does not cancel it
        except asyncio.CancelledError:
            cancelled = True
    return cancelled


async def _tried(step: Callable[[], Awaitable[object]]) -> None:
    """Do a step of clearing up. Its failure is logged, by its type only, and stops
    nothing else."""
    try:
        await step()
    except Exception as error:  # noqa: BLE001 - the other steps are still to be done
        _log.warning("a session was not cleared up: %s", type(error).__name__)


@contextlib.contextmanager
def _worded(
    trouble: str = "Studio could not write this session's record",
) -> Iterator[None]:
    """A refusal of the settings, the run records or the token service, as one of the
    bridge's that the routes answer with words."""
    try:
        yield
    except Said as error:
        raise AdapterError(str(error)) from error
    except (OSError, ValueError, LookupError, RuntimeError, sqlite3.Error) as error:
        raise AdapterError(f"{trouble}.") from error


def _uuid(project: ResourceRef) -> str:
    return cast(str, read_ref(project.uri).project)


def _policy(preset: str, network: str) -> ExecutionPolicy:
    return ExecutionPolicy.model_validate({"preset": preset, "network": network})


def _carried(row: ListedSession) -> str | None:
    """What to list a session by that begins with this one's conversation: nothing
    where nothing was ever said in it."""
    return None if row.unused else row.title or ""


def _row(rows: list[ListedSession], session_id: str) -> ListedSession:
    for row in rows:
        if row.session_id == session_id:
            return row
    raise UnknownSessionError(f"no session {session_id!r} in this project")
