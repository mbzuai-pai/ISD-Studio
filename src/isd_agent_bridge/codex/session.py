"""One Codex session: its app-server process, its thread, its turn and its event stream.

A session owns what ADR 0002 gives to the adapter for one runtime process: the events it
makes from the app-server's messages (section 9), the approval requests it hands out and
the answers it sends back (section 8), and the stop of section 3.

The process is not the session. A stop that closes the app-server (a command was
running) leaves the session open with no process; the next message starts one and
resumes the thread (the *planned exit* of section 3: the session is then ``idle``, never
``failed`` or ``closed``, and the stream and its ``seq`` go on). A change of preset or
network is applied the same way, by resuming the thread in a new process.

Events are emitted from the loop, in the order the output arrived: the client calls the
handlers of this class before it reads the next line.
"""

import asyncio
import contextlib
import dataclasses
import functools
import itertools
import logging
import shutil
import subprocess
import sys
import tempfile
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from isd_agent_bridge.codex import events as mapping
from isd_agent_bridge.codex import settings
from isd_agent_bridge.codex.rpc import (
    REQUEST_TIMEOUT,
    AppServer,
    RpcClosed,
    RpcError,
    RpcNotSent,
    answer_line,
    line_of,
)
from isd_agent_bridge.codex.scrub import Scrubber, account_identifiers
from isd_agent_bridge.codex.unused import UnusedThreads
from isd_agent_bridge.errors import (
    AdapterError,
    BrokenTextError,
    ConversationGoneError,
    DeliveryUnknownError,
    UnknownApprovalError,
)
from isd_agent_bridge.host import BridgeHost
from isd_agent_bridge.interface import (
    ApprovalKind,
    ApprovalOption,
    ApprovalReply,
    ApprovalRequest,
    BridgeEvent,
    EventKind,
    ExecutionPolicy,
    Json,
    PreparedTurn,
    SessionInfo,
    SessionSpec,
)
from isd_agent_bridge.payloads import DELTA_KINDS, EndReason, ResolvedBy
from isd_agent_bridge.process import (
    COMMAND,
    EXIT_GRACE,
    HELPER,
    OUTPUT_WAIT,
    CommandGroup,
    GroupsEnded,
    Outgoing,
    ProcessError,
    ProcessRegistry,
    StopReport,
    command_groups,
    is_alive,
    own_group,
)
from isd_agent_bridge.process.commands import may_run
from isd_agent_bridge.redact import written_signs

log = logging.getLogger(__name__)

PROVIDER = "codex"
_UNWRITABLE = (
    "This answer cannot be sent: part of its text is broken, such as half of an emoji. "
    "Change it and answer again."
)
_NOT_GIVEN = "Codex is not taking input, so this answer was not given to it."

# After a refusal that ends the turn by itself (`cancel` of a command or a file change
# did, in A02, within milliseconds), how long to wait before also sending turn/interrupt.
CANCEL_SETTLE = 0.25
# How the adapter finds the groups below the app-server: one scan of its descendants per
# process, every SCAN_EVERY seconds for the first SCAN_FOR seconds after the process starts
# and after each command starts (or is approved), every SCAN_SLOW seconds after that while
# a command runs, and every SCAN_IDLE seconds while only recorded groups are alive. A
# command's ``processId`` is not used: in 0.160.1 it is not the ID of any process (A04
# measured it), so it could name an unrelated one. The scan sleeps when no command is open
# and no recorded group is alive. ADR 0005 records this and what a change to it
# needs.
SCAN_FOR = 3.0
SCAN_EVERY = 0.05
SCAN_SLOW = 0.5
SCAN_IDLE = 2.0
# One look at the process table before the app-server's input is closed, so that a group
# started since the last look is in the record when the stop begins; it is bounded, because a
# stop must not wait on a slow ``ps``. Where a command that runs still has no group after it,
# the stop looks again, for as long as its grace allows.
SCAN_BEFORE_STOP = 2.0
# A command's process group is there before Codex says the command started (0.092 s against
# 0.177 s on 0.160.1 on macOS): a group first seen no longer than this before a command's item
# started is that command's, not a helper's.
CLAIM_WINDOW = 1.0
# How long the session start waits for the runtime to say which MCP servers it loaded. The
# answer lists every tool of every server (1.8 million characters for five servers in A04's
# recording, in about a second): it is read for the names and statuses only.
MCP_STATUS_TIMEOUT = 5.0
SKILLS_TIMEOUT = 5.0
# Events that came before anyone listened are kept for the first listener, up to this many;
# past that the deltas (text, reasoning and command output as they stream) are left out
# and a notice says how many.
BACKLOG = 2000
# How much of the output that could not be read is kept with the event that says so
QUOTED = 200
# How long Codex has to take a denial's reason into the turn
REASON_LIMIT = 10.0
_DENIED: dict[ApprovalKind, str] = {
    "command": "your request to run a command",
    "file-change": "your request to change files",
    "permissions": "your request for more permissions",
    "user-input": "your question",
}
_REASON_LOST = "Your reason did not reach the agent: it has only your no."
_REASON_NOT_SENT = "Your reason did not reach the agent."
_REASON_UNSURE = "Studio does not know whether your reason reached the agent."
_REASON_GIVEN = "Studio gives the agent your reason, in your name."

REQUEST_KINDS: dict[str, ApprovalKind] = {
    "item/commandExecution/requestApproval": "command",
    "item/fileChange/requestApproval": "file-change",
    "item/permissions/requestApproval": "permissions",
    "mcpServer/elicitation/request": "mcp-elicitation",
    "item/tool/requestUserInput": "user-input",
}

ALLOW = ApprovalOption(id="allow-once", label="Allow once")
ALLOW_SESSION = ApprovalOption(id="allow-session", label="Allow for this session")
DENY = ApprovalOption(id="deny", label="Deny")
DENY_AND_STOP = ApprovalOption(id="deny-and-stop", label="Deny and stop the turn")
ANSWER = ApprovalOption(id="allow-once", label="Answer")
SKIP = ApprovalOption(id="deny", label="Skip")


@dataclass
class Context:
    """What the adapter hands each session; the same for every session of one adapter."""

    codex: Path
    prefix: tuple[str, ...]
    host: BridgeHost
    registry: ProcessRegistry
    threads: UnusedThreads  # which threads have had no turn
    version: str  # this package's, for ``initialize``
    clock: Callable[[], datetime]
    temp_root: Path
    interrupt_grace: float  # the adapter's own (``adapter.INTERRUPT_GRACE``)
    exit_grace: float = EXIT_GRACE
    tool_timeout: int = settings.STUDIO_TOOL_TIMEOUT
    request_timeout: float = REQUEST_TIMEOUT


@dataclass
class _Item:
    id: str
    type: str
    turn_id: str | None
    completed: bool = False
    approvals: set[str] = field(default_factory=set)  # pending requests to run it
    refused: bool = False  # the bridge answered decline or cancel: it will not run
    # of an MCP tool's call: the server, the tool and its arguments
    call: tuple[Any, Any, Any] | None = None

    @property
    def open_command(self) -> bool:
        """A command that runs now: started, not completed, and not waiting for approval.

        A command's ``item/started`` comes before its approval request, so an item in
        progress is not yet a command in progress (ADR 0002, section 3). One that the
        bridge refused will not run.
        """
        return (
            self.type == "commandExecution"
            and not self.completed
            and not self.approvals
            and not self.refused
        )


@dataclass
class _OpenCommand:
    """A command whose ``command.started`` went out and whose end has not."""

    item: _Item
    generation: int  # of the process that runs it
    since: float  # loop time from which it can have had a process
    after: float  # loop time its turn was asked: no process of it is older
    # set when its process has ended: Studio had a group for it, or its job held it, so
    # it can say later that the command is over
    accounted: bool = False


@dataclass
class _Pending:
    request: ApprovalRequest
    rpc_id: Any
    method: str
    params: Json
    link: "_Link"
    reason: str | None = None  # of a denial that was given, for a steer of its own
    # while the person's answer is being written: the line, and what tells of it as had
    answer: Outgoing | None = None
    had: Callable[[], None] | None = None


class _Link:
    """One app-server process of a session, and what the session knows of its end."""

    def __init__(self, generation: int) -> None:
        self.generation = generation
        self.server: AppServer | None = None
        self.planned = False
        self.forced = False  # Studio had to end it (``TurnEndedData.forced_shutdown``)
        self.ended = False
        self.settled = False  # what the end of the output means has been told
        # the groups that looks have found below it, each with when one first did
        self.seen: dict[int, float] = {}
        # when its commands' groups that were below it, as its stop began, were first seen
        self.below: list[float] | None = None
        # when the look that ``below`` is from was asked, and when the last look that
        # dropped the records of gone groups was: a command that Codex said ended after
        # it may have its group among them
        self.below_asked = float("-inf")
        self.forgot_asked = float("-inf")
        # (since, ended at) of its commands that Codex said ended
        self.finished: list[tuple[float, float]] = []
        self.in_job = False  # Windows: a job object holds what it starts
        self.report: StopReport | None = None
        self.stopping: asyncio.Future[StopReport | None] | None = None
        self.wake = asyncio.Event()  # the scan of this process looks now
        self.fast_until = 0.0  # loop time until which the scan looks every SCAN_EVERY


class CodexSession:
    def __init__(
        self,
        ctx: Context,
        session_id: str,
        spec: SessionSpec,
        scrub: Scrubber,
        *,
        native_id: str = "",
    ) -> None:
        self.ctx = ctx
        self.session_id = session_id
        self.spec = spec
        self.root = spec.working_directory
        self.scrub = scrub
        self.native_id = native_id
        self.model = spec.model
        self.effort = spec.reasoning_effort
        self.policy = spec.policy
        self._thread_policy = spec.policy  # what the current thread was opened with
        self.queued: dict[str, Any] = {}  # model and effort
        self.queued_policy: ExecutionPolicy | None = None
        self.restart_needed = False  # the process ended; the next message starts one
        # Codex 0.160.1 writes a thread's record at its first turn, and cannot resume a
        # thread that has none: "no rollout found". So the session remembers whether a
        # turn was asked for and whether Codex answered it.
        self._turn_asked = False  # a turn/start was sent on this thread
        self._turn_confirmed = False  # its record has a turn: answered, reported, given
        self._marked = False  # the thread has a mark in the data folder: no turn yet
        self._mark_change: asyncio.Future[object] | None = None  # the last one begun
        self.info: SessionInfo | None = None
        self.closing = False
        self.closed = False
        self._told_no_skills = False  # once for the session, not at each restart
        # the process
        self._link: _Link | None = None
        self._generation = itertools.count(1)
        self._temp_dir: Path | None = None
        self._servers: Json = {}
        self.withheld: list[Json] = []
        self._stopper: asyncio.Task[None] | None = None
        self._send_lock = asyncio.Lock()
        # the turn
        self.turn_id: str | None = None
        self._announced: set[str] = set()  # turns whose turn.started was emitted
        self._ended_turns: set[str] = set()  # turns whose turn.ended was emitted
        self._turn_over = asyncio.Event()
        self._turn_over.set()
        self.state: str = "starting"
        self.items: dict[str, _Item] = {}
        self.pending: dict[str, _Pending] = {}
        # an answer that is being written: no longer pending, and not yet told
        self._giving: dict[str, _Pending] = {}
        # by item ID, across turns and processes; and the IDs whose end Studio told
        self._open_commands: dict[str, _OpenCommand] = {}
        self._told_ended: set[str] = set()  # commands whose end the adapter told
        self._turn_began = 0.0  # loop time of the last turn/start
        self._came_in_turn: set[int] = set()  # see ``_as_said``
        # the groups recorded for this session and what each is (a command or a helper),
        # as the registry holds them: a group stays here until a scan shows no member alive
        self._groups: dict[int, CommandGroup] = {}
        self._seen_at: dict[
            int, float
        ] = {}  # when each recorded group was first recorded
        self._answered: set[str] = (
            set()
        )  # str(rpc id) the bridge has answered or voided
        self._background: set[asyncio.Task[None]] = set()
        self._saying: dict[str, ApprovalRequest] = {}  # reasons on their way
        # the stream
        self._seq = 0
        self._subscribers: list[asyncio.Queue[BridgeEvent | None]] = []
        self._backlog: list[BridgeEvent] | None = []
        self._backlog_dropped = 0

    # ---- the stream -------------------------------------------------------------

    def events(self) -> AsyncIterator[BridgeEvent]:
        queue: asyncio.Queue[BridgeEvent | None] = asyncio.Queue()
        if self._backlog is not None:
            if self._backlog_dropped:
                self._emit(
                    "notice",
                    raw=self._marker("backlog", left_out=self._backlog_dropped),
                    data={
                        "code": "events-left-out",
                        "message": (
                            f"{self._backlog_dropped} text and output events that came "
                            f"before anyone listened were left out; the other events are "
                            f"all here"
                        ),
                        "left_out_events": self._backlog_dropped,
                    },
                )
            for event in self._backlog:
                queue.put_nowait(event)
            self._backlog = None
        if self.closed:
            queue.put_nowait(None)
        self._subscribers.append(queue)  # at the call, not at the first iteration
        return self._stream(queue)

    async def _stream(
        self, queue: "asyncio.Queue[BridgeEvent | None]"
    ) -> AsyncIterator[BridgeEvent]:
        try:
            while (event := await queue.get()) is not None:
                yield event
        finally:
            if queue in self._subscribers:
                self._subscribers.remove(queue)

    def _emit(
        self,
        kind: EventKind,
        *,
        raw: list[Json],
        turn_id: str | None = None,
        item_id: str | None = None,
        data: Json | None = None,
    ) -> BridgeEvent:
        if kind == "file.changed" and data and data.get("changes"):
            # looked for before the scrubber puts the same sign in
            own = written_signs({"changes": data["changes"]})
            data = {**data, "agent_signs": own}
        self._seq += 1
        event = BridgeEvent(
            seq=self._seq,
            session_id=self.session_id,
            turn_id=turn_id,
            item_id=item_id,
            at=self.ctx.clock(),
            kind=kind,
            data=self.scrub(data or {}),
            provider=PROVIDER,
            raw=[self.scrub(message) for message in raw],
        )
        if self._backlog is not None:
            if len(self._backlog) < BACKLOG or kind not in DELTA_KINDS:
                self._backlog.append(event)  # only the deltas wait outside the bound
            else:
                self._backlog_dropped += 1
        for queue in self._subscribers:
            queue.put_nowait(event)
        return event

    def _marker(self, what: str, **fields: Any) -> list[Json]:
        """``raw`` for an event the adapter makes without a provider message."""
        return [{"adapter": PROVIDER, "event": what, **fields}]

    def _set_state(
        self,
        state: Literal[
            "starting", "idle", "running", "awaiting-approval", "closed", "failed"
        ],
        raw: list[Json],
        turn_id: str | None = None,
    ) -> None:
        if state == self.state:
            return
        self.state = state
        if self.info is not None:
            self.info = self.info.model_copy(
                update={"state": state, "updated_at": self.ctx.clock()}
            )
        self._emit("session.state", raw=raw, turn_id=turn_id, data={"state": state})

    def _settle_state(self, raw: list[Json]) -> None:
        if self.closed:
            return
        if self.pending:
            self._set_state("awaiting-approval", raw, self.turn_id)
        elif self.turn_id is not None:
            self._set_state("running", raw, self.turn_id)
        else:
            self._set_state("idle", raw)

    # ---- opening ----------------------------------------------------------------

    async def open(
        self, mode: Literal["start", "resume", "fork"], thread_id: str | None
    ) -> SessionInfo:
        """Start the process and the thread. ``thread_id`` names the thread to resume or fork."""
        await self._launch(mode, thread_id, first=True)
        assert self.info is not None
        return self.info

    async def _launch(
        self,
        mode: Literal["start", "resume", "fork"],
        thread_id: str | None,
        *,
        first: bool = False,
    ) -> None:
        self._not_closing()
        self._apply_queued()
        link = _Link(next(self._generation))
        env = settings.process_environment(
            self.ctx.host.child_environment(), self._session_temp()
        )
        argv = [
            str(self.ctx.codex),
            *self.ctx.prefix,
            "app-server",
            "--listen",
            "stdio://",
        ]
        try:
            server = await AppServer.launch(
                argv,
                cwd=self.root,
                env=env,
                on_notification=functools.partial(self._on_notification, link),
                on_request=functools.partial(self._on_request, link),
                on_problem=functools.partial(self._on_problem, link),
                on_end=functools.partial(self._on_end, link),
                request_timeout=self.ctx.request_timeout,
            )
        except Exception as error:
            raise AdapterError(f"cannot start Codex: {error}") from error
        link.server = server
        link.in_job = server.process.in_job  # asked now: a stop closes the job
        self._link = link
        # a command group that outlived an earlier process of this session is still owed
        # its end: the registry keeps it, with the token and time it was recorded with
        self.ctx.registry.runtime_started(self.session_id, server.process)
        try:
            # a close that came while the process started ends it: nothing is started once
            # the session is closing, so each step looks again
            self._not_closing()
            await server.initialize(self.ctx.version)
            self._not_closing()
            no_skills = await self._name_skill_folders(server)
            self._not_closing()
            config_read = await server.request(
                "config/read", {"cwd": str(self.root), "includeLayers": True}
            )
            self._not_closing()
            user_servers = list(
                ((config_read.get("config") or {}).get("mcp_servers") or {}).keys()
            )
            self._servers, self.withheld = settings.mcp_entries(
                self.spec.mcp_servers, tool_timeout=self.ctx.tool_timeout
            )
            for entry in self.withheld:
                if entry["required"]:
                    raise AdapterError(
                        f"the MCP server {entry['server']!r} is required, "
                        "but its secrets are not passed to Codex yet"
                    )
            config = settings.thread_config(
                self.spec, self.root, servers=self._servers, user_servers=user_servers
            )

            def params_for(how: str) -> Json:
                return settings.thread_params(
                    self.spec,
                    self.root,
                    config,
                    thread_id=None if how == "start" else thread_id,
                    fork=how == "fork",
                )

            # A thread that has had no turn has no record to resume (N1). Within this
            # session's own life that is known: a restart starts a new thread. After a
            # service restart the resume is tried; Codex answers "no rollout found" for a
            # thread that never had a turn and for a deleted one, and only the mark that
            # the adapter wrote when it started the thread tells them apart (ADR 0002,
            # section 11): marked, a new thread takes its place; otherwise the resume is
            # refused and the session opens read-only.
            again: str | None = None  # the thread that a new one replaced
            nothing_lost = False  # no turn was ever asked of that thread
            if mode == "resume" and not first and not self._turn_asked:
                again, mode, nothing_lost = self.native_id, "start", True
            method = {
                "start": "thread/start",
                "resume": "thread/resume",
                "fork": "thread/fork",
            }[mode]
            self._not_closing()
            try:
                started = await server.request(method, params_for(mode))
            except RpcError as error:
                # Codex writes a record at the first turn: a thread that has had none
                # has nothing to fork, and its mark says so
                if (
                    mode == "fork"
                    and _no_record(error)
                    and await asyncio.to_thread(
                        self.ctx.threads.is_marked, thread_id or ""
                    )
                ):
                    raise AdapterError(
                        "there is nothing to fork yet: the session has had no turn"
                    ) from error
                if mode != "resume" or not _no_record(error):
                    raise
                if first:
                    unused = await asyncio.to_thread(
                        self.ctx.threads.is_marked, thread_id or ""
                    )
                else:
                    unused = not self._turn_confirmed
                if not unused:
                    raise  # the runtime no longer holds that session
                self._not_closing()
                again, mode = thread_id, "start"
                nothing_lost = not self._turn_asked
                started = await server.request("thread/start", params_for("start"))
            self._not_closing()
            thread = started.get("thread") or {}
            if not isinstance(thread.get("id"), str):
                raise AdapterError("Codex answered without a thread")
            self.native_id = thread["id"]
            await self._keep_mark(mode, again, ephemeral=bool(thread.get("ephemeral")))
        except (RpcError, RpcClosed, TimeoutError) as error:
            await self._abandon(link)
            gone = (
                mode == "resume" and isinstance(error, RpcError) and _no_record(error)
            )
            failed = ConversationGoneError if gone else AdapterError
            raise failed(self.scrub.text(_reason(error, mode))) from error
        except BaseException:
            await self._abandon(link)
            raise
        self.restart_needed = False
        self._thread_policy = self.policy
        # what the thread now has: a resumed one and a fork have their record (0.160.1
        # writes a fork's at the fork, the history in it); a new one has none until its
        # first turn
        self._turn_asked = mode != "start"
        self._turn_confirmed = mode in ("resume", "fork")
        self._watch_link(link)
        if first:
            now = self.ctx.clock()
            self.info = SessionInfo(
                session_id=self.session_id,
                run_id="",  # the core's: an adapter is not told the run it belongs to
                provider=PROVIDER,
                native_id=self.native_id,
                project=self.spec.project,
                title=thread.get("name")
                if isinstance(thread.get("name"), str)
                else None,
                created_at=now,
                updated_at=now,
                state="idle",
                resumable=not bool(thread.get("ephemeral")),
            )
            self.state = "idle"
            self._runtime_notice(config_read, started, await self._mcp_status(server))
            if again is not None:
                self._thread_started_again(again, nothing_lost)
        else:
            if again is not None:
                self._thread_started_again(again, nothing_lost)
            self._settle_state(self._marker("resumed", thread=self.native_id))
        if no_skills is not None and not self._told_no_skills:
            self._told_no_skills = True
            self._emit(
                "notice",
                raw=self._marker("skills-not-loaded", why=no_skills),
                data={
                    "code": "skills-not-loaded",
                    "message": (
                        "Codex did not take Studio's skills, so this session goes on "
                        "without them."
                    ),
                },
            )

    async def _name_skill_folders(self, server: AppServer) -> str | None:
        """Name the spec's folders of skills to this process of Codex, which keeps them
        for as long as it runs (ADR 0022). None where it took them, or there are none;
        else why not. A Codex that does not know the method, as an earlier one, answers
        with an error: the session starts without the skills."""
        folders = self.spec.skill_folders
        if not folders:
            return None
        try:
            await server.request(
                "skills/extraRoots/set",
                {"extraRoots": [str(folder) for folder in folders]},
                timeout=SKILLS_TIMEOUT,
            )
        except RpcError as error:
            return f"error {error.code}"
        except TimeoutError:
            return "no answer"
        return None

    async def _keep_mark(
        self, mode: str, replaced: str | None, *, ephemeral: bool
    ) -> None:
        """Mark a thread that was just started, as one with no turn; clear what no longer holds.

        A resumed thread has its record, so a mark it still has (it could not be removed
        before the first turn) goes; a replaced thread's mark goes with it. A mark that
        cannot be written leaves the safe side: the session opens read-only after a service
        restart. A mark that cannot be removed is not asked while the thread has its record.
        """
        threads = self.ctx.threads
        if mode == "start":
            # an ephemeral thread is never resumed, so it needs no mark
            self._marked = False
            if not ephemeral:
                await self._write_mark()
        else:
            self._marked = False
            if mode == "resume":
                await asyncio.to_thread(threads.clear, self.native_id)
        if replaced is not None:
            await asyncio.to_thread(threads.clear, replaced)

    async def _write_mark(self) -> None:
        """Say in the data folder that the thread has had no turn (N1)."""
        self._marked = True  # before the write, which a cancel does not stop
        self._marked = bool(await self._change_mark(self.ctx.threads.mark))

    async def _remove_mark(self) -> bool:
        """Take the mark away before a turn is asked of the thread. True if it had one."""
        if not self._marked:
            return False
        await self._change_mark(self.ctx.threads.clear)
        self._marked = False  # after: a removal that was cancelled is done again
        return True

    async def _change_mark(self, change: Callable[[str], object]) -> object:
        """Write or remove the mark: one change at a time, each of them to its end.

        A cancel stops the wait and not the thread that makes the change, so a change waits
        for the one before it: a removal never overtakes a write that was left running.
        """
        if self._mark_change is not None:
            await asyncio.wait([self._mark_change])
        self._mark_change = asyncio.ensure_future(
            asyncio.to_thread(change, self.native_id)
        )
        return await asyncio.shield(self._mark_change)

    def _thread_started_again(self, previous: str | None, nothing_lost: bool) -> None:
        """A new thread took the place of one that Codex has no record of (N1).

        The core keeps the session's ID; ``native_id`` is the new thread's, which the
        runtime's own resume needs from now on.
        """
        message = (
            "Codex writes a thread's record at its first turn, and this session had "
            "not had one, so the thread could not be resumed. A new thread was started "
            "in its place; nothing was lost."
            if nothing_lost
            else "Codex holds no record of this session's thread, and no turn of it was "
            "confirmed. A new thread was started in its place, without any earlier "
            "conversation."
        )
        self._emit(
            "notice",
            raw=self._marker("thread-started-again", thread=self.native_id),
            data={
                "code": "thread-started-again",
                "message": message,
                "native_id": self.native_id,
                "previous_native_id": previous,
                "nothing_lost": nothing_lost,
            },
        )

    def _not_closing(self) -> None:
        if self.closed or self.closing:
            raise AdapterError("the session is closed")

    def _apply_queued(self) -> None:
        """Take up what ``configure`` queued: it applies from the next turn."""
        if "model" in self.queued:
            self.model = self.queued.pop("model")
        if "effort" in self.queued:
            self.effort = self.queued.pop("effort")
        if self.queued_policy is not None:
            self.policy = self.queued_policy
            self.spec = self.spec.model_copy(update={"policy": self.policy})
            self.queued_policy = None

    def _restart_needed(self) -> bool:
        """A change of preset or network is applied by resuming the thread in a new process.

        ``turn/start`` carries the sandbox policy, but ``web_search`` and the thread's own
        sandbox mode live in the thread (ADR 0002, section 7).
        """
        link = self._link
        if link is None or link.ended or self.restart_needed:
            return True
        queued, now = self.queued_policy, self._thread_policy
        return queued is not None and (
            queued.network != now.network
            or queued.preset != now.preset
            or queued.extra_writable != now.extra_writable
        )

    async def _mcp_status(self, server: AppServer) -> list[Json] | None:
        """The MCP servers the runtime reports loaded for the thread, or None if it did not say.

        ADR 0002, section 6, has the notice list what the runtime reports it loaded, not only
        what the configuration names. The call is bounded: a runtime that is slow to
        answer must not hold the first message back.
        """
        self._not_closing()  # a close that came while the process started ends this too
        try:
            result = await server.request(
                "mcpServerStatus/list",
                {"threadId": self.native_id},
                timeout=MCP_STATUS_TIMEOUT,
            )
        except (RpcError, RpcClosed, TimeoutError):
            return None
        data = result.get("data")
        if not isinstance(data, list):
            return None
        return [
            {"name": str(entry.get("name")), "status": entry.get("runtimeStatus")}
            for entry in data
            if isinstance(entry, dict)
        ]

    def _runtime_notice(
        self, config_read: Json, started: Json, loaded: list[Json] | None = None
    ) -> None:
        """ADR 0002, section 6: what of the user's runtime configuration applies.

        Only the adapter can read it, so the adapter makes this notice (ADR 0005, point 7). It lists the
        layers, the MCP servers the configuration names and the ones the runtime reports
        loaded (``loaded``, None if it did not say), and says what "Studio configuration
        only" leaves in force.
        """
        layers = [
            {"name": layer.get("name"), "disabled": layer.get("disabledReason")}
            for layer in config_read.get("layers") or []
            if isinstance(layer, dict)
        ]
        servers = sorted(
            ((config_read.get("config") or {}).get("mcp_servers") or {}).keys()
        )
        studio_only = not self.spec.use_runtime_config
        data: Json = {
            "code": "runtime-config",
            "message": (
                "Studio configuration only: the user's MCP servers, apps and plugins "
                "are off for this session. Everything else in Codex's own configuration "
                "may still apply: `notify` (a program Codex runs when a turn ends) and "
                "`shell_environment_policy` (what commands see in their environment) "
                "among it, and their rules, hooks and profiles, and a project's own "
                ".codex/config.toml in a folder Codex trusts, may still apply."
                + (
                    ""
                    if loaded is not None
                    else " The runtime did not say which MCP servers it loaded."
                )
                if studio_only
                else "This session runs the user's Codex configuration: their rules, "
                "hooks, plugins and MCP servers apply, and approvals they decide never "
                "reach Studio."
            ),
            "studio_config_only": "partial" if studio_only else None,
            "layers": layers,
            "mcp_servers": servers,
            # what the runtime says it loaded: None when it did not answer in time
            "mcp_loaded": loaded,
            "withheld": self.withheld,
            "model": started.get("model"),
        }
        self._emit(
            "notice",
            raw=[
                *self._marker("runtime-config"),
                {"method": "config/read", "result": _config_summary(config_read)},
            ],
            data=data,
        )

    async def _abandon(self, link: _Link) -> None:
        """End a process whose start did not finish."""
        link.planned = True
        link.wake.set()
        server = link.server
        if server is not None:
            with contextlib.suppress(Exception):
                await self._stop_process(link, grace=min(1.0, self.ctx.exit_grace))
        with contextlib.suppress(Exception):
            self.ctx.registry.runtime_ended(
                self.session_id, commands_left=self._recorded_group_ids()
            )
        if self._link is link:
            self._link = None

    def _session_temp(self) -> Path | None:
        """The session's own temporary folder, for ``project`` (ADR 0002, section 7)."""
        if self.policy.preset != "project":
            return None
        if self._temp_dir is None:
            self.ctx.temp_root.mkdir(parents=True, exist_ok=True)
            # a folder of its own, owner-only, outside the project and the data directory;
            # resolved, because the sandbox matches real paths (macOS /var is a link)
            self._temp_dir = Path(
                tempfile.mkdtemp(prefix="isd-agent-", dir=self.ctx.temp_root)
            ).resolve()
        return self._temp_dir

    # ---- sending ----------------------------------------------------------------

    async def send(self, turn: PreparedTurn) -> str:
        await self._settled()
        async with self._send_lock:
            self._not_closing()
            link = self._link
            if self.turn_id is not None and link is not None and not link.ended:
                server = self._server(link)
                try:
                    done = await server.request(
                        "turn/steer",
                        {
                            "threadId": self.native_id,
                            "expectedTurnId": self.turn_id,
                            "input": settings.turn_input(turn),
                        },
                    )
                except (RpcError, RpcClosed) as error:
                    raise self._not_sent(error, "steer") from error
                except TimeoutError as error:
                    # a runtime that does not answer is not steered again for another
                    # minute by the next message: the process is closed, as for turn/start
                    link.forced = True
                    with contextlib.suppress(Exception):
                        await self._stop_process(link)
                    raise self._not_sent(error, "steer") from error
                return str(done.get("turnId") or self.turn_id)
            await self._ensure_process()
            self._not_closing()  # a close that came during the restart ends it here
            link = self._link
            assert link is not None
            server = self._server(link)
            self._apply_queued()
            # a message that cannot be sent is refused here, before the mark goes
            params = settings.turn_params(
                self.native_id,
                turn,
                model=self.model,
                effort=self.effort,
                policy=self.policy,
                temp_dir=self._session_temp(),
            )
            # The mark of a thread with no turn goes before the turn is asked, not when
            # Codex reports it (N1): a mark left on a thread that had a turn would put an
            # empty thread in its place once it was deleted.
            unmarked = await self._remove_mark()
            self._not_closing()  # or during the removal
            asked = self._turn_asked
            self._turn_asked = True  # asked, whether or not Codex answers
            self._turn_began = asyncio.get_running_loop().time()
            try:
                started = await server.request("turn/start", params)
            except RpcError as error:
                if not self._turn_confirmed:  # refused, and no turn of it: none began
                    self._turn_asked = asked
                    if unmarked:
                        await self._write_mark()
                raise self._not_sent(error, "turn") from error
            except RpcClosed as error:
                raise self._not_sent(error, "turn") from error
            except TimeoutError as error:
                # Codex may or may not have started the turn: the process is closed, and
                # the next message resumes the thread in a new one
                link.forced = True
                with contextlib.suppress(Exception):
                    await self._stop_process(link)
                raise self._not_sent(error, "turn") from error
            turn_id = str((started.get("turn") or {}).get("id") or "")
            if not turn_id:
                raise DeliveryUnknownError("Codex started a turn without an ID")
            self._turn_confirmed = True
            self._note_turn(turn_id)
            return turn_id

    def _not_sent(self, error: Exception, doing: str) -> AdapterError:
        """What ``send`` raises for ``error``. A refusal, and a process that had ended
        before the message was written, say that Codex does not have it; after no
        answer in time, or an end in between, that is not known."""
        known = isinstance(error, (RpcError, RpcNotSent))
        kind = AdapterError if known else DeliveryUnknownError
        return kind(self.scrub.text(_reason(error, doing)))

    async def _ensure_process(self) -> None:
        if not self._restart_needed():
            return
        link = self._link
        if link is not None:
            await self._end_process(link)  # a change of preset or network
        await self._launch("resume", self.native_id)

    async def account_identifiers(self) -> list[str]:
        """Who Codex says is signed in, for the session's log to leave out. The values
        go nowhere else, and neither does what Codex says where it fails (ADR 0016)."""
        link = self._link
        if link is None:
            raise AdapterError("the Codex process has ended")
        try:
            answer = await self._server(link).request(
                "account/read", {"refreshToken": False}
            )
        except (RpcError, RpcClosed, TimeoutError):
            raise AdapterError("Codex did not say who is signed in") from None
        return account_identifiers(answer)

    def _server(self, link: _Link) -> AppServer:
        if link.server is None or link.ended:
            raise AdapterError("the Codex process has ended")
        return link.server

    async def _settled(self) -> None:
        """Wait for a stop that is still running, so that a new turn does not meet it."""
        stopper = self._stopper
        if stopper is not None and not stopper.done():
            await asyncio.shield(stopper)

    # ---- configuration ----------------------------------------------------------

    def configure(
        self,
        *,
        model: str | None,
        reasoning_effort: str | None,
        policy: ExecutionPolicy | None,
    ) -> None:
        """Queue a change; it applies from the next turn."""
        if model is not None:
            self.queued["model"] = model
        if reasoning_effort is not None:
            self.queued["effort"] = reasoning_effort
        if policy is not None:
            self.queued_policy = policy

    # ---- messages from the app-server -------------------------------------------

    def _live(self, link: _Link) -> bool:
        return link is self._link and not self.closed

    def _on_problem(self, link: _Link, code: str, text: str) -> None:
        if not self._live(link):
            return
        self._emit(
            "error",
            raw=[{"problem": code, "text": self.scrub.text(text)[:QUOTED]}],
            turn_id=self.turn_id,
            data={
                "code": code,
                "message": f"Codex sent output that could not be read ({code})",
            },
        )

    def _on_notification(self, link: _Link, message: Json) -> None:
        if not self._live(link):
            return
        method = str(message.get("method"))
        params = message.get("params") or {}
        if not isinstance(params, dict):
            params = {}
        if method == "turn/started":
            turn = params.get("turn") or {}
            self._turn_begins(str(turn.get("id") or ""), [message])
        elif method == "turn/completed":
            self._turn_completes(params, message)
        elif method in ("item/started", "item/completed"):
            self._on_item(link, method, params, message)
        elif method == "serverRequest/resolved":
            self._on_resolved(params, message)
        elif method == "thread/name/updated" and self.info is not None:
            name = params.get("threadName")
            if isinstance(name, str):
                self.info = self.info.model_copy(update={"title": name})
            self._provider(method, message, params)
        else:
            self._plain(method, message, params)

    def _provider(self, method: str, message: Json, params: Json) -> None:
        self._emit(
            "provider",
            raw=[message],
            turn_id=_turn_of(params) or self.turn_id,
            item_id=_item_of(params),
            data={"method": method},
        )

    def _plain(self, method: str, message: Json, params: Json) -> None:
        kind = mapping.NOTIFICATION_KINDS.get(method)
        if kind is None or method in mapping.PROVIDER_ONLY:
            self._provider(method, message, params)
            return
        self._emit(
            kind,
            raw=[message],
            turn_id=_turn_of(params) or self.turn_id,
            item_id=_item_of(params),
            data=mapping.notification_data(method, params),
        )

    # -- turns

    def _note_turn(self, turn_id: str) -> None:
        """The answer of ``turn/start`` names the turn; ``turn/started`` announces it.

        The reader can have handled the turn's end before the answer is taken up.
        """
        over = turn_id in self._announced or turn_id in self._ended_turns
        if turn_id and self.turn_id is None and not over:
            self.turn_id = turn_id
            self._turn_over.clear()

    def _turn_begins(self, turn_id: str, raw: list[Json]) -> None:
        """``turn/started``: the turn is open."""
        if not turn_id or turn_id in self._announced or turn_id in self._ended_turns:
            return
        self._announced.add(turn_id)
        self._turn_confirmed = self._turn_asked = True
        self.turn_id = turn_id
        self._turn_over.clear()
        self._emit(
            "turn.started",
            raw=raw,
            turn_id=turn_id,
            data={
                "model": self.model,
                "reasoning_effort": self.effort,
                "preset": self.policy.preset,
                "network": self.policy.network,
            },
        )
        self._settle_state(raw)

    def _turn_completes(self, params: Json, message: Json) -> None:
        turn = params.get("turn") or {}
        turn_id = str(turn.get("id") or self.turn_id or "")
        status = str(turn.get("status") or "completed")
        if turn_id in self._ended_turns:
            # its end has been told, after a stop that did not wait for this report
            # perhaps: a turn neither starts nor ends twice
            self._provider("turn/completed", message, params)
            return
        self._turn_begins(turn_id, [message])  # a turn nobody announced still pairs
        for approval_id, entry in list(self.pending.items()):
            if entry.request.turn_id in (turn_id, None):
                # a request that the bridge never answered before its turn ended: what it
                # asked for will not run
                self._drop_pending(approval_id)
                if entry.request.kind in ("command", "file-change"):
                    item = self.items.get(entry.request.item_id or "")
                    if item is not None and _asks_to_start(entry.request):
                        item.refused = True
                self._resolved_event(entry.request, "runtime", "turn-ended", [message])
        self._end_turn(turn_id, status, turn.get("error"), [message])

    def _end_turn(self, turn_id: str, status: str, error: Any, raw: list[Json]) -> None:
        self._end_unconfirmed(raw, turn_id, stopped=status == "interrupted")
        self._emit(
            "turn.ended",
            raw=raw,
            turn_id=turn_id,
            data={
                "status": status,
                **mapping.turn_error(error),
                "forced_shutdown": self._link is not None and self._link.forced,
            },
        )
        # A command that is still running stays tracked: Codex 0.160.1 ends the turn of a
        # command that yielded with the command alive, and reports ``item/completed`` when
        # the command exits, which may be long after (ADR 0005, point 3).
        for item_id in [
            i
            for i, it in self.items.items()
            if it.turn_id == turn_id and not it.open_command
        ]:
            self.items.pop(item_id, None)
        if self.turn_id == turn_id:
            self.turn_id = None
        self._announced.discard(turn_id)
        self._ended_turns.add(turn_id)
        self._turn_over.set()
        self._settle_state(raw)

    # -- items

    def _on_item(self, link: _Link, method: str, params: Json, message: Json) -> None:
        item = params.get("item") or {}
        item_id = str(item.get("id") or "")
        type_ = str(item.get("type") or "")
        tracked = self.items.get(item_id)
        # an item that completes after its turn ended is filed under its own turn
        turn_id = _turn_of(params) or (tracked.turn_id if tracked else None)
        turn_id = turn_id or self.turn_id
        if type_ == "commandExecution" and method == "item/completed":
            if item_id in self._told_ended:
                # its end has been told: one command never ends twice
                self._provider(method, message, params)
                return
            done = self._open_commands.pop(item_id, None)
            if (
                done is not None
                and done.generation == link.generation
                and not done.item.refused  # one that never ran has no group to keep
                and item_id not in self._waiting()
            ):
                link.finished.append((done.since, asyncio.get_running_loop().time()))
        if method == "item/started" and item_id and tracked is None:
            tracked = self.items[item_id] = _Item(item_id, type_, turn_id)
            if type_ == "mcpToolCall":
                tracked.call = (
                    item.get("server"),
                    item.get("tool"),
                    item.get("arguments"),
                )
            if type_ == "commandExecution":
                self._open_commands[item_id] = _OpenCommand(
                    tracked,
                    link.generation,
                    since=asyncio.get_running_loop().time(),
                    after=self._turn_began,
                )
        if method == "item/completed" and tracked is not None:
            tracked.completed = True
        if (
            type_ == "commandExecution"
            and method == "item/started"
            and tracked is not None
            and tracked.open_command
        ):
            self._command_opens(link)
        self._emit(
            mapping.item_kind(method, item),
            raw=[message],
            turn_id=turn_id,
            item_id=item_id or None,
            data=mapping.item_data(method, item),
        )
        if method == "item/completed" and tracked is not None:
            # the item is done; the group of its command is not, until a scan finds
            # nobody alive in it: a command may leave a process that runs on
            self.items.pop(item_id, None)

    def _running_commands(self) -> list[_Item]:
        """Commands of the turn now open that run now (ADR 0002, section 3).

        A command of an earlier turn that runs on is not the turn's: stopping the turn
        interrupts it, as Codex does, and leaves that command to the close of the session.
        """
        return [
            item
            for item in self.items.values()
            if item.open_command and item.turn_id in (self.turn_id, None)
        ]

    # -- process groups below the app-server
    #
    # One scan per process looks at the app-server's descendants (ADR 0005). Every group it
    # finds is recorded, as a command if a command item is open when it is found and as a
    # helper (an MCP server, say) if not, and stays recorded until a scan finds nobody
    # alive in it, whatever the item that started it did: the record belongs to the group.

    def _watch_link(self, link: _Link) -> None:
        """Start the scan of a process whose thread is open."""
        if sys.platform == "win32" or link.server is None:
            return  # the job object of the process holds everything it started
        self._look_now(link)
        self._spawn(self._watch(link))

    def _look_now(self, link: _Link) -> None:
        """A command opens, or the process starts: look often for a while."""
        link.fast_until = asyncio.get_running_loop().time() + SCAN_FOR
        link.wake.set()

    def _command_opens(self, link: _Link) -> None:
        """A command's item started, or its approval was allowed: look now, and claim its group."""
        self._look_now(link)
        self._spawn(self._claim_recent())

    def _starts_now(self, request: ApprovalRequest) -> None:
        """A command that waited to start has been allowed: it has a process from now."""
        command = self._open_commands.get(request.item_id or "")
        if command is not None and _asks_to_start(request):
            command.since = asyncio.get_running_loop().time()

    async def _claim_recent(
        self, opened: float | None = None, among: set[int] | None = None
    ) -> None:
        """The groups recorded as helpers just before a command opened are the command's.

        ``among``, where given, are those a look has just found: no other is taken.
        """
        if opened is None:
            opened = asyncio.get_running_loop().time()
        for pgid, group in list(self._groups.items()):
            if (
                group.kind == HELPER
                and (among is None or pgid in among)
                and self._seen_at.get(pgid, float("-inf")) >= opened - CLAIM_WINDOW
            ):
                await self._promote(pgid)

    async def _promote(self, pgid: int) -> None:
        """Record a group again as a command (a new record of the same number replaces the old)."""
        try:
            group = await asyncio.to_thread(
                self.ctx.registry.command_started,
                self.session_id,
                pgid,
                kind=COMMAND,
            )
        except Exception:
            log.debug(
                "a process group could not be recorded as a command", exc_info=True
            )
            return
        if pgid in self._groups:
            self._groups[pgid] = group

    async def _watch(self, link: _Link) -> None:
        server = link.server
        assert server is not None
        loop = asyncio.get_running_loop()
        checked = loop.time()
        while not link.ended and not self.closed:
            now = loop.time()
            opened = any(item.open_command for item in self.items.values())
            if not opened and not self._groups and now >= link.fast_until:
                link.wake.clear()
                await link.wake.wait()  # a command opens, or the process ends
                continue
            asked = loop.time()
            found = await self._scan(link, server.process.pid)
            if found is not None and loop.time() - checked >= SCAN_SLOW:
                checked = loop.time()
                if await self._forget_gone(found):
                    link.forgot_asked = asked
            period = (
                SCAN_EVERY
                if now < link.fast_until
                else (SCAN_SLOW if opened else SCAN_IDLE)
            )
            link.wake.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(link.wake.wait(), period)

    async def _scan(self, link: _Link, root: int) -> set[int] | None:
        """Look once, and record each group not yet recorded. None if the table could not be read."""
        try:
            found = await asyncio.to_thread(command_groups, root)
        except (OSError, subprocess.SubprocessError, ValueError) as error:
            # a slow or failed ``ps`` is one look lost, not the end of the scan
            log.debug("the scan of the process table failed: %s", type(error).__name__)
            return None
        kind = COMMAND if any(i.open_command for i in self.items.values()) else HELPER
        now = asyncio.get_running_loop().time()
        for pgid in found:  # before the writes: what is found is this process's
            link.seen.setdefault(pgid, now)
        for pgid in sorted(found):
            if link.ended:
                break
            if pgid in self._groups or pgid <= 1 or pgid in (root, own_group()):
                continue
            await self._record_group(pgid, kind)
        return found

    async def _record_group(self, pgid: int, kind: str) -> None:
        try:
            # on macOS the leader's start token is read with ps: not on the event loop
            group = await asyncio.to_thread(
                self.ctx.registry.command_started, self.session_id, pgid, kind=kind
            )
        except Exception:
            log.debug("a process group could not be recorded", exc_info=True)
            return
        self._groups[pgid] = group
        self._seen_at[pgid] = asyncio.get_running_loop().time()
        if kind == HELPER and any(i.open_command for i in self.items.values()):
            # a command's item started while the group was being written
            await self._promote(pgid)

    async def _forget_gone(self, found: set[int]) -> bool:
        """Drop the record of a group that a scan shows nobody alive in.

        False if one may be gone and is still recorded: that could not be told, or the
        record could not be written.
        """
        all_dropped = True
        for pgid, group in list(self._groups.items()):
            if pgid in found:
                continue  # below the app-server: alive
            alive = await asyncio.to_thread(is_alive, group)
            if alive is None:
                all_dropped = False
            if alive is False:
                try:
                    self.ctx.registry.command_ended(self.session_id, pgid)
                except ProcessError:
                    pass  # no record of the session: there is nothing to forget
                except OSError:
                    all_dropped = False
                    continue  # the record could not be written: try again at the next look
                self._groups.pop(pgid, None)
                self._seen_at.pop(pgid, None)
        return all_dropped

    def _resync_groups(self) -> None:
        """Read the groups back from the registry after something else wrote them."""
        self._groups = {g.pgid: g for g in self._recorded_groups()}
        self._seen_at = {p: t for p, t in self._seen_at.items() if p in self._groups}

    def _spawn(self, coro: "Any") -> None:
        task = asyncio.ensure_future(coro)
        self._background.add(task)
        task.add_done_callback(self._background.discard)
        task.add_done_callback(_log_failure)

    # ---- approvals --------------------------------------------------------------

    def _tool_asked(self, turn_id: str | None, params: Json) -> str | None:
        """The tool that a tool's approval is about. Codex 0.160.1 names it only in its
        sentence to the person; the call that it has reported and not completed says it,
        where one tool alone fits the server and the arguments."""
        meta = params.get("_meta")
        if not isinstance(meta, dict):
            return None
        if meta.get("codex_approval_kind") != "mcp_tool_call":
            return None  # a server's own request, which names no tool
        asked = params.get("serverName"), meta.get("tool_params")
        tools = {
            item.call[1]
            for item in self.items.values()
            if item.call is not None
            and not item.completed
            and item.turn_id == turn_id
            and (item.call[0], item.call[2]) == asked
        }
        tool = tools.pop() if len(tools) == 1 else None
        return tool if isinstance(tool, str) else None

    def _on_request(self, link: _Link, message: Json) -> None:
        if not self._live(link):
            return
        method = str(message.get("method"))
        kind = REQUEST_KINDS.get(method)
        if kind is None:
            # dynamic tools, token refresh, attestation, the legacy v1 approvals: Studio
            # answers none of them, and a request left open would hang the turn
            self._provider(method, message, message.get("params") or {})
            self._spawn(self._refuse_unsupported(link, message))
            return
        params = message.get("params") or {}
        rpc_id = message["id"]
        turn_id = _turn_of(params) or self.turn_id
        item_id = _item_of(params)
        item = self.items.get(item_id or "")
        detail = _detail(kind, params, item)
        if kind == "mcp-elicitation" and (tool := self._tool_asked(turn_id, params)):
            detail["tool"] = tool
        request = ApprovalRequest(
            approval_id=f"codex-approval-{uuid.uuid4().hex[:12]}",
            session_id=self.session_id,
            turn_id=turn_id,
            item_id=item_id,
            kind=kind,
            # cleaned before it is shortened: no search finds a part of a value
            title=_title(kind, self.scrub(params), item),
            # the agent's own signs are looked for first: what the scrubber puts in
            # is not the agent's
            detail=self.scrub({**detail, "agent_signs": written_signs(detail)}),
            options=_options(kind, params),
            raw=self.scrub({"method": method, "params": params}),
        )
        self.pending[request.approval_id] = _Pending(
            request, rpc_id, method, params, link
        )
        if item is not None and _asks_to_start(request):
            item.approvals.add(request.approval_id)
        self._emit(
            "approval.requested",
            raw=[message],
            turn_id=turn_id,
            item_id=item_id,
            data=request.model_dump(mode="json"),
        )
        self._settle_state([message])

    async def _refuse_unsupported(self, link: _Link, message: Json) -> None:
        server = link.server
        if server is None or link.ended:
            return
        with contextlib.suppress(RpcClosed):
            await server.respond_error(
                message["id"], -32601, "Studio does not answer this request"
            )

    def _on_resolved(self, params: Json, message: Json) -> None:
        """``serverRequest/resolved``: Codex cleared a request, or confirms an answer."""
        rpc_id = str(params.get("requestId"))
        if rpc_id in self._answered:
            self._provider("serverRequest/resolved", message, params)
            return
        for approval_id, entry in list(self.pending.items()):
            if str(entry.rpc_id) == rpc_id:
                # still pending in the middle of a turn: the runtime cleared it
                self._drop_pending(approval_id)
                self._resolved_event(entry.request, "runtime", "withdrawn", [message])
                self._settle_state([message])
                item = self.items.get(entry.request.item_id or "")
                if item is not None and item.open_command:
                    self._starts_now(entry.request)
                    # a rule of its own may have allowed it: the command runs now, and a
                    # scan that went to sleep because no group was recorded would never
                    # see it (an answer of ours wakes it in ``reply``)
                    self._command_opens(entry.link)
                return
        self._provider("serverRequest/resolved", message, params)

    def _drop_pending(self, approval_id: str) -> _Pending | None:
        entry = self.pending.pop(approval_id, None)
        if entry is not None:
            item = self.items.get(entry.request.item_id or "")
            if item is not None:
                item.approvals.discard(approval_id)
        return entry

    def _resolved_event(
        self,
        request: ApprovalRequest,
        source: ResolvedBy,
        reason: EndReason,
        raw: list[Json],
        option: str | None = None,
    ) -> None:
        self._emit(
            "approval.resolved",
            raw=raw,
            turn_id=request.turn_id,
            item_id=request.item_id,
            data={
                "approval_id": request.approval_id,
                "source": source,
                "reason": reason,
                "option": option,
            },
        )

    async def reply(self, reply: ApprovalReply) -> None:
        entry = self.pending.get(reply.approval_id)
        if entry is None:
            raise UnknownApprovalError(f"no request {reply.approval_id!r} is pending")
        request = entry.request
        if reply.option not in {option.id for option in request.options}:
            raise AdapterError(f"the request does not offer {reply.option!r}")
        result = _result(request.kind, entry.params, reply)
        _writable(entry.rpc_id, result)  # before anything is changed for this answer
        reason = None
        if reply.option == "deny" and reply.message:
            # and the reason, which a steer of its own gives after the answer
            _writable(entry.rpc_id, {"reason": reply.message})
            reason = reply.message.strip() or None
        server = entry.link.server
        if server is None or entry.link.ended:
            raise AdapterError(_NOT_GIVEN)  # the process's end ends the request
        entry.reason = reason
        item = self.items.get(request.item_id or "")
        command = self._open_commands.get(request.item_id or "")
        was_refused = item is not None and item.refused
        since = None if command is None else command.since
        self._drop_pending(reply.approval_id)
        self._answered.add(str(entry.rpc_id))
        refused = (
            reply.option in ("deny", "deny-and-stop")
            and request.kind in ("command", "file-change")
            and _asks_to_start(request)
        )
        if item is not None and refused:
            item.refused = True
        elif not refused:
            self._starts_now(request)

        def tell() -> None:
            if item is not None and item.open_command:
                self._command_opens(entry.link)  # the command that was waiting runs now
            self._resolved_event(
                request,
                "person",
                "answered",
                self._marker("reply", option=reply.option),
                reply.option,
            )
            self._settle_state(self._marker("reply"))

        waits_for = {"codex", "reply"}

        def then_the_reason(done: str) -> None:
            """A reason goes once Codex has the answer, and once ``reply`` has let go
            of it: a close that comes right after the answer still keeps it back."""
            waits_for.discard(done)
            if waits_for or reason is None:
                return
            if self.closing:
                # a close may cancel the task before its first step, and the record
                # would not say that the reason was not given
                self._reason_lost(request, unsure=False)
            else:
                # not waited for: the answer is given, and whoever gave it is not held
                self._spawn(self._say_reason(request, reason))

        def had() -> None:
            """Codex has the answer: only now is it told as answered (ADR 0017). Once:
            the write's end calls this, or whatever ends the request after the answer
            was handed over and before that end is seen (``_end_unconfirmed``)."""
            if self._giving.pop(reply.approval_id, None) is entry:
                tell()
                then_the_reason("codex")

        def on_its_way() -> None:
            # at once, also while the answer is still being written: nothing waits
            # for the person, and the Stop ends a runtime that reads nothing
            if reply.approval_id in self._giving:
                self._settle_state(self._marker("reply"))
            if reply.option == "deny-and-stop":
                self._start_stop(settle=request.kind in ("command", "file-change"))
            then_the_reason("reply")

        entry.answer, entry.had = answer_line(entry.rpc_id, result), had
        self._giving[reply.approval_id] = entry
        with _holding(server):
            try:
                await server.respond(entry.rpc_id, result, had, line=entry.answer)
            except RpcClosed as error:
                # unless its turn or its process has ended meanwhile, which told it
                if self._giving.pop(reply.approval_id, None) is not None:
                    self.pending[reply.approval_id] = entry
                    self._answered.discard(str(entry.rpc_id))
                    if item is not None:
                        item.approvals.add(reply.approval_id)
                        item.refused = was_refused
                    if command is not None and since is not None:
                        command.since = since
                    self._settle_state(self._marker("reply"))
                raise AdapterError(_NOT_GIVEN) from error
            except asyncio.CancelledError:
                on_its_way()  # the write goes on, and tells of itself
                raise
        on_its_way()

    def _end_unconfirmed(
        self, raw: list[Json], turn_id: str | None = None, *, stopped: bool = False
    ) -> None:
        """End the requests whose answers are not yet seen as written, those of
        ``turn_id`` or all. An answer that was handed to Codex is told as had: what
        ends the request may be what Codex did with it, heard of before the write's end
        is. For one that was not, Codex does not have it (ADR 0017, point 2)."""
        reason: EndReason = "stopped" if stopped else "turn-ended"
        for approval_id, entry in list(self._giving.items()):
            if turn_id is None or entry.request.turn_id in (turn_id, None):
                if entry.answer is not None and entry.answer.handed:
                    assert entry.had is not None
                    entry.had()
                    continue
                del self._giving[approval_id]
                why: EndReason = "session-closed" if self.closing else reason
                self._resolved_event(entry.request, "person", why, raw)
                if entry.reason is not None:  # it goes only after the answer
                    self._reason_lost(entry.request, unsure=False, answered=False)

    async def _hand_answer(
        self, entry: _Pending, result: Json, tell: Callable[[], None]
    ) -> None:
        """Write a refusal of Studio's, then ``tell`` of it. It ends the request
        whether or not it arrives, as ``void``: no answer of the person's is claimed
        (ADR 0017). What the refusal sets off is read after it is told. A caller that
        goes away does not stop the write (``AppServer.respond``), so it is told all
        the same."""
        server = entry.link.server
        with _holding(server):
            try:
                if server is not None and not entry.link.ended:
                    with contextlib.suppress(RpcClosed):
                        await server.respond(entry.rpc_id, result)
            except asyncio.CancelledError:
                tell()
                raise
            tell()

    async def _say_reason(self, request: ApprovalRequest, reason: str) -> None:
        """Codex's answer to a request has no place for the reason of a denial, so it
        goes into the turn that asked, as the person's own words. Where that is not
        possible or fails, the record says so: ``reason-not-delivered``."""
        link = self._link
        over = (
            self.closing
            or link is None
            or link.ended
            or request.turn_id is None
            or request.turn_id != self.turn_id
            or self._turn_over.is_set()
        )
        if over:
            self._reason_lost(request, unsure=False)
            return
        assert link is not None
        # no word of the request itself: what it holds is the agent's, and this is
        # said in the person's name
        what = _DENIED.get(request.kind, "your request")
        said = f"I said no to {what}. My reason:\n{reason}"
        self._saying[request.approval_id] = request
        # before it is written: whatever becomes of it, the record has the words
        self._emit(
            "notice",
            raw=self._marker("reason-sent"),
            turn_id=request.turn_id,
            data={
                "code": "reason-sent",
                "approval_id": request.approval_id,
                "message": _REASON_GIVEN,
                "text": said,
            },
        )
        try:
            await self._server(link).request(
                "turn/steer",
                {
                    "threadId": self.native_id,
                    "expectedTurnId": request.turn_id,
                    "input": [{"type": "text", "text": said, "text_elements": []}],
                },
                timeout=REASON_LIMIT,
            )
        except (RpcError, RpcNotSent, AdapterError):  # Codex does not have it
            self._reason_lost(request, unsure=False)
        except Exception:  # noqa: BLE001 - whatever else: it may have it
            self._reason_lost(request, unsure=True)
        finally:
            self._saying.pop(request.approval_id, None)

    def _reason_lost(
        self, request: ApprovalRequest, *, unsure: bool, answered: bool = True
    ) -> None:
        """``answered``: Codex has the no that the reason was for."""
        lost = _REASON_LOST if answered else _REASON_NOT_SENT
        data: Json = {
            "code": "reason-not-delivered",
            "approval_id": request.approval_id,
            "message": _REASON_UNSURE if unsure else lost,
        }
        if unsure:
            data["may_have_arrived"] = True
        self._emit(
            "notice",
            raw=self._marker("reason-not-delivered"),
            turn_id=request.turn_id,
            data=data,
        )

    # ---- stopping ---------------------------------------------------------------

    def _start_stop(self, *, settle: bool) -> None:
        self._stopper = asyncio.ensure_future(self.stop_turn(settle=settle))
        self._stopper.add_done_callback(_log_failure)

    async def interrupt(self) -> None:
        if self.closed:
            return
        if self._send_lock.locked():
            # A message is on its way: the turn it starts is the one to stop, so a Stop
            # that comes before the turn has an ID waits for it (bounded by the request's
            # own timeout) and is not lost.
            async with self._send_lock:
                pass
        if self.turn_id is None and not self.pending:
            return
        await self._settled()
        await self.stop_turn(settle=False)

    async def stop_turn(self, *, settle: bool) -> None:
        """ADR 0002, section 3: the stop of a turn, in three steps."""
        link = self._link
        if link is None or link.ended or self.turn_id is None and not self.pending:
            return
        turn_id = self.turn_id
        # A command runs if it has started, has not completed and had no approval
        # request pending: decided before the requests are refused.
        running = self._running_commands()
        # 1. refuse every pending request
        waited_for_cancel = await self._void_pending()
        server = link.server
        assert server is not None
        # 2. a command is running: close the app-server, which ends its commands
        if running:
            await self._stop_process(link)
            return
        # 3. otherwise interrupt the turn, and close the app-server if it does not end
        if turn_id is None or self._turn_over.is_set():
            return
        if settle or waited_for_cancel:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._turn_over.wait(), CANCEL_SETTLE)
            if self._turn_over.is_set():
                return
        # The request is sent and not waited for: what ends the step is the turn's end or
        # the grace, whichever comes first, never the reply, which a stuck app-server may
        # never send (the request's own timeout is 60 s).
        asked = asyncio.ensure_future(
            server.request(
                "turn/interrupt", {"threadId": self.native_id, "turnId": turn_id}
            )
        )
        closed_the_process = False
        try:
            await asyncio.wait_for(self._turn_over.wait(), self.ctx.interrupt_grace)
        except TimeoutError:
            # the turn did not end after turn/interrupt: close the app-server as in step 2
            closed_the_process = True
            link.forced = True
            await self._stop_process(link)
        finally:
            if not asked.done():
                asked.cancel()
            with contextlib.suppress(
                asyncio.CancelledError, RpcError, RpcClosed, TimeoutError
            ):
                # "already ended" and a closed process are harmless
                await asked
        if not closed_the_process:
            self._say_earlier_commands_left(turn_id)

    def _say_earlier_commands_left(self, stopped_turn: str) -> None:
        """A stop interrupted a turn and left commands of earlier turns running: say how many.

        Codex does not touch such a command on ``turn/interrupt``, and the stop does not
        close the app-server for it (ADR 0002, section 3): the person is told, and the close
        of the session ends it.
        """
        left = [
            item
            for item in self.items.values()
            if item.open_command and item.turn_id not in (stopped_turn, None)
        ]
        if not left:
            return
        count = len(left)
        plural = count > 1
        self._emit(
            "notice",
            raw=self._marker("groups-left", by="a stop of the turn"),
            data={
                "code": "commands-left",
                "message": (
                    f"After a stop of the turn: {count} command{'s' if plural else ''} of "
                    f"an earlier turn {'are' if plural else 'is'} still running; the "
                    "close of the session ends "
                    f"{'them' if plural else 'it'}."
                ),
                "commands": [],
                "helpers": [],
                "not_ended": [],
                "count": count,
                "earlier_turn": True,
            },
        )

    async def _void_pending(self) -> bool:
        """Refuse each pending request in the form it accepts. True if one was a cancel."""
        waiting = list(self.pending.items())
        # a cancel of the turn's, whoever of two callers gets to write it
        cancelled = any(
            e.request.kind in ("command", "file-change") for _, e in waiting
        )
        try:
            for approval_id, entry in waiting:
                if self._drop_pending(approval_id) is None:
                    continue  # a close or a Stop that came meanwhile refused it
                self._answered.add(str(entry.rpc_id))
                result = _void_result(entry.request.kind)
                if entry.request.kind in ("command", "file-change"):
                    item = self.items.get(entry.request.item_id or "")
                    if item is not None and _asks_to_start(entry.request):
                        item.refused = True
                await self._hand_answer(
                    entry, result, functools.partial(self._tell_void, entry)
                )
        finally:  # also where the Stop or the close is given up on the way
            # nothing that the runtime said meanwhile is taken in before this is told
            if self.pending == {} and self.state != "failed":
                # a session that failed reports ``failed`` until it closes, not ``idle``
                # because a close found nothing pending
                self._settle_state(self._marker("void"))
        return cancelled

    def _tell_void(self, entry: _Pending) -> None:
        self._resolved_event(
            entry.request,
            "void",
            "session-closed" if self.closing else "stopped",
            self._marker("void", method=entry.method),
        )

    def _recorded_groups(self) -> tuple[CommandGroup, ...]:
        try:
            return self.ctx.registry.commands(self.session_id)
        except Exception:  # noqa: BLE001 - no record is no groups
            return ()

    def _recorded_group_ids(self) -> tuple[int, ...]:
        return tuple(group.pgid for group in self._recorded_groups())

    async def _stop_process(
        self, link: _Link, *, grace: float | None = None
    ) -> StopReport | None:
        """Close the app-server: close its input, ``SIGTERM`` its group, ``SIGKILL`` later.

        A process is stopped once: a second caller (a close that comes while a message
        restarts the process) waits for the stop that is running and gets its report.
        """
        server = link.server
        if server is None or (link.ended and link.stopping is None):
            return None
        if link.stopping is None:
            link.planned = True
            link.stopping = asyncio.ensure_future(
                self._do_stop(link, server, grace or self.ctx.exit_grace)
            )
            link.stopping.add_done_callback(_log_failure)
        return await asyncio.shield(link.stopping)

    async def _end_process(self, link: _Link) -> None:
        """Stop the process of ``link``, or wait for the stop that is under way.

        The output of a process can end while its stop is still working out what it ended,
        so a process whose output has ended is not yet done with.
        """
        running = link.stopping
        if running is not None and not running.done():
            try:
                await asyncio.shield(running)
            except Exception:
                if not link.ended:
                    raise  # it may be alive: nothing takes its place
        elif not link.ended:
            await self._stop_process(link)

    async def _do_stop(
        self, link: _Link, server: AppServer, grace: float
    ) -> StopReport | None:
        await self._look_before_stop(link, server.process.pid, grace)
        recorded = self._recorded_groups()
        try:
            report = await server.process.stop(grace=grace, command_groups=recorded)
            link.report = report
            await self._after_stop(link, report, recorded)
        except BaseException:
            link.stopping = None  # the fault may pass: the next caller stops again
            link.below = None  # and looks again
            link.below_asked = float("-inf")
            if not link.ended:
                link.planned = False  # this stop did not end it: a later end is news
                link.forced = False  # and not Studio's doing
            raise
        finally:
            if link.ended:  # a stop that failed says of no command that it ended
                self._settle_end(link)
        return report

    async def _look_before_stop(self, link: _Link, root: int, grace: float) -> None:
        """Look for the groups of the commands that run, while the app-server is there.

        A command that runs has a group below it. Where a look does not find one for each
        (the process table is read slowly, or the process is not there yet), look again for
        as long as the stop's grace allows. A helper's group that came with a command is
        that command's.
        """
        loop = asyncio.get_running_loop()
        began = loop.time()
        link.below = None
        while not link.ended:
            ran = [] if link.in_job else self._ran(link)
            until = began + (max(grace, SCAN_BEFORE_STOP) if ran else SCAN_BEFORE_STOP)
            asked = loop.time()
            with contextlib.suppress(Exception):
                async with asyncio.timeout(until - loop.time()):
                    found = await self._scan(link, root)
                    if found is not None:
                        if ran:
                            await self._claim_recent(min(c.since for c in ran), found)
                        link.below = self._command_groups(link, found)
                        link.below_asked = asked
            ran = [] if link.in_job else self._ran(link)  # one may have ended, or begun
            if not ran:
                break
            if link.below is not None and not _lacks_a_group(
                self._needing(link, link.below_asked), link.below
            ):
                break
            if loop.time() + SCAN_EVERY >= until:
                break
            await asyncio.sleep(SCAN_EVERY)
        if link.below is None:  # no look could be made: what earlier ones recorded
            link.below = self._command_groups(link)
            link.below_asked = link.forgot_asked

    def _waiting(self) -> set[str | None]:
        """The items that wait to be allowed to start."""
        return {
            entry.request.item_id
            for entry in self.pending.values()
            if _asks_to_start(entry.request)
        }

    def _ran(self, link: _Link) -> list[_OpenCommand]:
        """The open commands of ``link`` that have run: not refused, not waiting to start."""
        waiting = self._waiting()
        return [
            command
            for item_id, command in self._open_commands.items()
            if command.generation == link.generation
            and not command.item.refused
            and item_id not in waiting
        ]

    def _needing(self, link: _Link, asked: float) -> list[float]:
        """When each command that needs a group of its own could first have a process.

        Those of ``link`` that run, and those Codex said ended after the look that the
        groups are from was asked: a group that look found, or kept, may be theirs.
        """
        return [c.since for c in self._ran(link)] + [
            since for since, at in link.finished if at >= asked
        ]

    def _command_groups(
        self, link: _Link, among: set[int] | None = None
    ) -> list[float]:
        """When a look first saw each group of ``link`` that is recorded as a command's.

        ``among``, where given, are those the last look found: no other counts.
        """
        return [
            link.seen[group.pgid]
            for group in self._recorded_groups()
            if group.kind == COMMAND
            and group.pgid in link.seen
            and (among is None or group.pgid in among)
        ]

    def _account(self, link: _Link) -> None:
        """Note, as a process ends, which of its commands Studio can later say are over.

        ``command.ended`` is never sent because no record was found (ADR 0005, point 6).
        Which group is whose is not known, so where there are fewer groups than commands,
        none of them is vouched for.
        """
        ran = self._ran(link)
        # what came after the turn of one of them was asked may be its group, whatever it
        # is recorded as: from here on it is spoken of as a command's
        after = min((command.after for command in ran), default=float("inf"))
        self._came_in_turn |= {p for p, first in link.seen.items() if first >= after}
        below, asked = link.below, link.below_asked
        if below is None:  # it was not stopped: what the looks had recorded
            below, asked = self._command_groups(link), link.forgot_asked
        if link.in_job or not _lacks_a_group(self._needing(link, asked), below):
            for command in ran:
                command.accounted = True

    def _as_said(self, group: CommandGroup) -> CommandGroup:
        """A group as a stop, a crash and a close speak of it.

        One recorded as a helper's that came after the turn of a running command was
        asked may be that command's (it can be there long before Codex announces the
        command): it is named as a command's, and alive it holds "ended" back.
        """
        if group.pgid in self._came_in_turn:
            return dataclasses.replace(group, kind=COMMAND)
        return group

    def _vouched(self, item_id: str) -> bool:
        """Whether an open command of an ended process may be told ended."""
        command = self._open_commands[item_id]
        return command.accounted or command.item.refused

    async def _after_stop(
        self, link: _Link, report: StopReport, recorded: tuple[CommandGroup, ...]
    ) -> None:
        server = link.server
        assert server is not None
        # once the output has been read to the end the turn's own end, if any, is seen
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(server.closed(), OUTPUT_WAIT + 1.0)
        if not link.ended:
            self._on_end(link)
        # a group that may be running stays recorded, whatever it was refused for
        left = [
            *report.commands_left,
            *(p for p, why in report.commands_skipped if may_run(why)),
        ]
        with contextlib.suppress(Exception):
            self.ctx.registry.runtime_ended(self.session_id, commands_left=left)
        self._settle_end(link, report, recorded)
        self._resync_groups()
        self._say_what_was_left(
            [self._as_said(g) for g in recorded if g.pgid in report.commands_left],
            [
                (self._as_said(g), why)
                for g in recorded
                for p, why in report.commands_skipped
                if g.pgid == p
            ],
            "a stop of the Codex process",
            unconfirmed=[
                item_id
                for item_id, command in self._open_commands.items()
                if command.generation == link.generation
            ],
        )

    def _say_what_was_left(
        self,
        left: list[CommandGroup],
        skipped: list[tuple[CommandGroup, str]],
        what: str,
        *,
        unconfirmed: list[str] | None = None,
    ) -> None:
        """A notice naming the commands and the helpers that ``what`` did not end.

        ``left`` were alive after the attempt; ``skipped`` were refused, each with why.
        ``unconfirmed`` are the items of the commands that are not told ended because of
        this: which group is whose is not known. A command among them that no group was
        found for is said to be running, maybe, where no group can be named. A helper (an
        MCP server, say) left running is not called a command left running.
        """
        doubted = [(g, why) for g, why in skipped if may_run(why)]
        elsewhere = [g for g, why in skipped if not may_run(why)]
        left = [*left, *(g for g, _ in doubted)]
        lost = sum(
            1
            for i in unconfirmed or []
            if i in self._open_commands and not self._vouched(i)
        )
        if not left and not elsewhere and not lost:
            return
        commands = [g.pgid for g in left if g.kind == COMMAND]
        helpers = [g.pgid for g in left if g.kind == HELPER]
        parts: list[str] = []
        if commands:
            parts.append(
                f"{len(commands)} command{'s' if len(commands) > 1 else ''} "
                f"(process group{'s' if len(commands) > 1 else ''} "
                f"{', '.join(map(str, commands))}) may still be running"
            )
        if commands and lost > len(commands):  # more than the groups named
            parts.append(
                "Studio did not find a process for every command, so "
                f"{lost} {'is' if lost == 1 else 'are'} not reported ended"
            )
        elif lost and not commands:
            parts.append(
                f"{lost} command{'s' if lost > 1 else ''} may still be running: Studio "
                f"did not find {'its process' if lost == 1 else 'their processes'}"
            )
        if helpers:
            parts.append(
                f"{len(helpers)} helper process{'es' if len(helpers) > 1 else ''} of "
                f"Codex (an MCP server, say; group{'s' if len(helpers) > 1 else ''} "
                f"{', '.join(map(str, helpers))}) may still be running"
            )
        parts.extend(f"group {g.pgid} was not ended: {why}" for g, why in doubted)
        if elsewhere:
            parts.append(
                f"{len(elsewhere)} recorded group"
                f"{'s were' if len(elsewhere) > 1 else ' was'} "
                "not ended because the number is another process's now"
            )
        self._emit(
            "notice",
            raw=self._marker("groups-left", by=what),
            data={
                "code": "commands-left",
                "message": f"After {what}: " + "; ".join(parts) + ".",
                "commands": commands,
                "helpers": helpers,
                "not_ended": [g.pgid for g in elsewhere],
                "unconfirmed": unconfirmed or [],
            },
        )

    def _on_end(self, link: _Link) -> None:
        """The app-server's output ended (the reader reached the end of the stream)."""
        if link.ended:
            return
        link.ended = True
        link.wake.set()  # the scan of this process stops
        if link is not self._link or self.closed:
            return
        if link.server is not None and not link.planned:
            # nobody asked it to end: its commands may be running still, so keep them recorded
            with contextlib.suppress(Exception):
                self.ctx.registry.runtime_ended(
                    self.session_id, commands_left=self._recorded_group_ids()
                )
            self._spawn(self._say_which_survived(link))
            if link.server.process.in_job:
                # Windows: the job object holds what the app-server started, and nothing
                # closes it but a stop; a stop of a process that has exited only closes it
                self._spawn(self._close_job(link.server))
        if link.stopping is not None and not link.stopping.done():
            return  # the stop settles it, once it knows which commands it ended
        self._settle_end(link)

    def _settle_end(
        self,
        link: _Link,
        report: StopReport | None = None,
        recorded: tuple[CommandGroup, ...] = (),
    ) -> None:
        """Tell what the end of a process's output ended: requests, commands, the turn.

        ``report`` and ``recorded`` are the stop's, when a stop closed the process.
        """
        if link.settled:
            return
        link.settled = True
        self._account(link)
        if link is not self._link or self.closed:
            return
        rc = link.server.process.returncode if link.server else None
        marker = self._marker("output-ended", returncode=rc, planned=link.planned)
        for approval_id, entry in list(self.pending.items()):
            item = self.items.get(entry.request.item_id or "")
            if item is not None and _asks_to_start(entry.request):
                item.refused = True  # it waited for the person: it never ran
            self._drop_pending(approval_id)
            self._resolved_event(entry.request, "runtime", "turn-ended", marker)
        self._end_unconfirmed(marker, stopped=link.planned)
        self.items = {i: it for i, it in self.items.items() if it.completed}
        if link.planned:
            # a stop closed the process and the output ended before Codex reported the
            # turn's end: the adapter reports it, which only it can (ADR 0005, point 7)
            # its own are those a look found below it: a record that an earlier
            # process's scan wrote late is not
            its_own = [self._as_said(g) for g in recorded if g.pgid in link.seen]
            mine = [
                item_id
                for item_id, command in self._open_commands.items()
                if command.generation == link.generation
            ]
            if report is None or not _ended_every_command(report, its_own):
                mine = self._never_ran(mine)  # the others may be running
            self._tell_commands_ended(
                [i for i in mine if self._vouched(i)], by_studio=True
            )
            if report is not None and report.outcome == "killed":
                link.forced = True
            if self.turn_id is not None:
                self._end_turn(self.turn_id, "interrupted", None, marker)
            self._turn_over.set()
            if not self.closing:
                self._settle_state(marker)
            return
        # the process ended without being asked to
        printed = link.server.process.stderr_tail() if link.server else ""
        text = self.scrub.text(printed)[-300:]  # in this order: see the title above
        if self.turn_id is not None:
            self._end_turn(
                self.turn_id,
                "failed",
                {"message": "the Codex process ended during the turn"},
                marker,
            )
        self._emit(
            "error",
            raw=[{**marker[0], "stderr": text}],
            data={
                "code": "process-ended",
                "message": "The Codex process ended without being asked to",
                "returncode": rc,
            },
        )
        self.restart_needed = True
        self._set_state("failed", marker)

    async def _close_job(self, server: AppServer) -> None:
        """Close the job of an app-server that ended by itself, which ends what it started."""
        try:
            await server.process.stop(grace=self.ctx.exit_grace)
        except Exception:
            log.debug(
                "the job of an app-server that ended could not be closed", exc_info=True
            )

    async def _say_which_survived(self, link: _Link) -> None:
        """After an end nobody asked for: the recorded groups that are alive, named in a notice."""
        recorded = self._recorded_groups()
        alive = [
            self._as_said(g)
            for g in recorded
            if await asyncio.to_thread(is_alive, g) is not False
        ]
        self._say_what_was_left(
            alive,
            [],
            "the Codex process ended by itself",
            unconfirmed=[
                item_id
                for item_id, command in self._open_commands.items()
                if command.generation == link.generation and not self._vouched(item_id)
            ],
        )

    # ---- closing ----------------------------------------------------------------

    async def close(self) -> None:
        """Refuse every pending request, then close the process (ADR 0002, sections 3 and 8).

        What a message that is starting a process meets is ended too: nothing starts once
        the session is closing (``_not_closing``), and what started is stopped here or by
        the message that started it. Recorded groups that outlived an earlier process
        of the session are ended last, each only if it passes ``commands.why_not``.
        """
        if self.closed:
            return
        self.closing = True
        await self._settled()
        link = self._link
        await self._void_pending()
        if link is not None:
            await self._end_process(link)
        # a message that was starting a process looks at ``closing`` before each step and
        # stops what it started; wait for it, so that nothing is left starting
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(self.ctx.exit_grace + OUTPUT_WAIT + 2.0):
                async with self._send_lock:
                    pass
        late = self._link
        if late is not None and late is not link:
            await self._end_process(late)
        # the cancel below ends a steer's wait: it may have arrived
        for waiting in self._saying.values():
            self._reason_lost(waiting, unsure=True)
        self._saying.clear()
        for task in list(self._background):
            task.cancel()
        await self._end_what_was_left()
        self.closed = True
        marker = self._marker("closed")
        if self.state != "closed":
            self.state = "closed"
            if self.info is not None:
                self.info = self.info.model_copy(update={"state": "closed"})
            self._emit("session.state", raw=marker, data={"state": "closed"})
        for queue in list(self._subscribers):
            queue.put_nowait(None)
        if self._temp_dir is not None:
            shutil.rmtree(self._temp_dir, ignore_errors=True)

    async def _end_what_was_left(self) -> None:
        """End the recorded groups that no process of the session holds any more."""
        try:
            ended: GroupsEnded = await self.ctx.registry.end_commands(
                self.session_id, grace=self.ctx.exit_grace
            )
        except Exception:
            log.debug("the groups left by a process could not be ended", exc_info=True)
            self._tell_commands_ended(
                self._never_ran(list(self._open_commands)), by_studio=False
            )
            return
        left = [self._as_said(g) for g in ended.left]
        skipped = [(self._as_said(g), why) for g, why in ended.skipped]
        survived = left + [g for g, why in skipped if may_run(why)]
        with contextlib.suppress(Exception):
            self.ctx.registry.runtime_ended(
                self.session_id, commands_left=[g.pgid for g in survived]
            )
        self._resync_groups()
        over = [i for i in self._open_commands if self._vouched(i)]
        if any(g.kind == COMMAND for g in survived):
            over = self._never_ran(over)
        # what is still open ran in a process that had ended, or that left it. Where this
        # close ended no command's group, the command is over and Studio did not end it
        self._tell_commands_ended(
            over, by_studio=any(g.kind == COMMAND for g in ended.ended)
        )
        self._say_what_was_left(
            left,
            skipped,
            "the close of the session",
            unconfirmed=list(self._open_commands),
        )

    def _never_ran(self, item_ids: list[str]) -> list[str]:
        """Those that were refused, or waited for the person: they have no process group."""
        return [i for i in item_ids if self._open_commands[i].item.refused]

    def _tell_commands_ended(self, item_ids: list[str], *, by_studio: bool) -> None:
        """``command.ended`` for commands whose end Codex did not report.

        ``by_studio`` says that Studio ended them, by ending their process or their group;
        without it the command is over and Studio claims no part in that. One that never
        ran is ``declined``.
        """
        for item_id in item_ids:
            command = self._open_commands.pop(item_id)
            self._told_ended.add(item_id)
            data: Json = {"status": "declined" if command.item.refused else "stopped"}
            if by_studio:
                data["ended_by"] = "studio"
            self._emit(
                "command.ended",
                raw=self._marker(
                    "command-ended-by-studio" if by_studio else "command-over"
                ),
                turn_id=command.item.turn_id,
                item_id=item_id,
                data=data,
            )


# ---- helpers ------------------------------------------------------------------------


def _ended_every_command(report: StopReport, its_own: list[CommandGroup]) -> bool:
    """True if no command's group outlived the stop, as far as the stop could see.

    A command whose group is alive or could not be checked is not reported ended
    (ADR 0005, point 6). Which item a group belongs to is not known, so one such group
    keeps every command of the process from being reported.
    """
    survived = set(report.commands_left) | {
        pgid for pgid, why in report.commands_skipped if may_run(why)
    }
    return not any(g.kind == COMMAND and g.pgid in survived for g in its_own)


def _lacks_a_group(sinces: list[float], seen: list[float]) -> bool:
    """True unless each command (from when it could have a process) has a group of its
    own among those ``seen`` then.

    A command's group is first seen no earlier than ``CLAIM_WINDOW`` before the command
    opens.
    """
    free = sorted(seen)
    for since in sorted(sinces):
        while free and free[0] < since - CLAIM_WINDOW:
            free.pop(0)
        if not free:
            return True
        free.pop(0)
    return False


def _turn_of(params: Json) -> str | None:
    value = params.get("turnId") or (params.get("turn") or {}).get("id")
    return str(value) if value else None


def _item_of(params: Json) -> str | None:
    value = params.get("itemId") or (params.get("item") or {}).get("id")
    return str(value) if value else None


def _writable(rpc_id: Any, result: Json) -> None:
    """Refuse an answer that cannot be written, while nothing is changed for it: the
    request waits on, to be answered again or refused by a Stop."""
    try:
        line_of({"id": rpc_id, "result": result})
    except (TypeError, ValueError, RecursionError):
        # ``from None``: that error holds the whole line, what was typed included
        raise BrokenTextError(_UNWRITABLE) from None


def _holding(server: AppServer | None) -> contextlib.AbstractContextManager[None]:
    return contextlib.nullcontext() if server is None else server.holding_output()


def _no_record(error: RpcError) -> bool:
    """Codex has no record of the thread: it never had a turn, or it was deleted."""
    text = error.message.lower()
    return "not found" in text or "no rollout" in text


def _reason(error: Exception, doing: str) -> str:
    if isinstance(error, TimeoutError):
        return f"Codex did not answer during {doing}"
    if isinstance(error, RpcError):
        text = error.message
        if doing in ("resume", "fork") and _no_record(error):
            return "the runtime no longer holds that session"
        return f"Codex refused {error.method}: {text}"
    return f"the Codex process ended during {doing}"


def _log_failure(task: "asyncio.Future[Any]") -> None:
    if not task.cancelled() and task.exception() is not None:
        log.error(
            "a background task of a Codex session failed", exc_info=task.exception()
        )


def _config_summary(config_read: Json) -> Json:
    """The part of ``config/read`` worth keeping in ``raw``: its layers and server names."""
    config = config_read.get("config") or {}
    return {
        "layers": [
            {"name": layer.get("name"), "disabledReason": layer.get("disabledReason")}
            for layer in config_read.get("layers") or []
            if isinstance(layer, dict)
        ],
        "mcp_servers": sorted((config.get("mcp_servers") or {}).keys()),
    }


def _network(params: Json) -> Json | None:
    """The host that a request with ``networkApprovalContext`` is about."""
    context = params.get("networkApprovalContext")
    if not isinstance(context, dict):
        return None
    host = str(context.get("host") or "")  # empty, not "None", where it names none
    return {"host": host, "protocol": context.get("protocol")}


def _title(kind: ApprovalKind, params: Json, item: "_Item | None") -> str:
    if kind == "command":
        if params.get("kind") == "writeStdin":
            return "Send input to a running command"
        network = _network(params)
        if network is not None:
            # such a request names no command text
            asks = "Run again with access to " if item else "Allow access to "
            return f"{asks}{network['host']}"
        command = str(params.get("command") or "a command")
        return "Run: " + (command if len(command) <= 120 else command[:117] + "...")
    if kind == "file-change":
        return "Apply file changes"
    if kind == "permissions":
        return "Grant extra permissions"
    if kind == "mcp-elicitation":
        return str(params.get("message") or "An MCP server asks for input")
    return "Codex asks a question"


def _about(params: Json, item: "_Item | None") -> str:
    """What a command request is about (``payloads.CommandDetail.about``)."""
    if params.get("kind") == "writeStdin":
        return "input"
    if params.get("approvalId"):
        return "sub-command"
    if _network(params) is not None:
        # Codex 0.160.1 names a command's own item in such a request only to run the
        # command again; the network proxy's prompt has an ID of its own
        return "connection" if item is None else "rerun"
    return "start"


def _asks_to_start(request: ApprovalRequest) -> bool:
    """Whether its item starts only if the request is allowed.

    A command request about anything else is about a command that has started: neither
    leaving it open nor refusing it means that the command never ran (ADR 0007, point 6).
    """
    return str(request.detail.get("about", "start")) == "start"


def _detail(kind: ApprovalKind, params: Json, item: "_Item | None") -> Json:
    if kind == "command":
        network = _network(params)
        detail = {
            "about": _about(params, item),
            "command": params.get("command"),
            "cwd": params.get("cwd"),
            "reason": params.get("reason"),
            "actions": params.get("commandActions"),
            "network": network,
        }
        # what else the command is to have, and where it is to run, where it is said
        for name, field_name in (
            ("permissions", "additionalPermissions"),
            ("environment", "environmentId"),
        ):
            if params.get(field_name) is not None:
                detail[name] = params[field_name]
        return detail
    if kind == "file-change":
        return {"reason": params.get("reason"), "grant_root": params.get("grantRoot")}
    if kind == "permissions":
        return {
            "permissions": params.get("permissions"),
            "reason": params.get("reason"),
            "cwd": params.get("cwd"),
        }
    if kind == "mcp-elicitation":
        return {
            "server": params.get("serverName"),
            "mode": params.get("mode"),
            "message": params.get("message"),
            "requested_schema": params.get("requestedSchema"),
            "url": params.get("url"),
            "meta": params.get("_meta"),
        }
    return {
        "questions": params.get("questions"),
        "blocking": params.get("isBlocking", True),
    }


def _options(kind: ApprovalKind, params: Json) -> list[ApprovalOption]:
    """What each request accepts (ADR 0002, section 8).

    A command or file-change request has three answers, fixed: ``availableDecisions`` is
    kept in ``raw`` and not used, because 0.160.1 leaves out answers that Codex accepts.
    Studio offers no amendment and no ``always``, and keeps session approvals itself.
    """
    if kind == "permissions":
        return [ALLOW, ALLOW_SESSION, DENY, DENY_AND_STOP]
    if kind == "user-input":
        # no deny: the person answers or stops the turn; a request that does not block
        # the turn may be skipped
        if params.get("isBlocking", True):
            return [ANSWER, DENY_AND_STOP]
        return [ANSWER, SKIP, DENY_AND_STOP]
    return [ALLOW, DENY, DENY_AND_STOP]


def _subset(granted: Any, asked: Any) -> bool:
    if granted in (None, False, [], {}):
        return True
    if isinstance(granted, dict):
        return isinstance(asked, dict) and all(
            key in asked and _subset(value, asked[key])
            for key, value in granted.items()
        )
    if isinstance(granted, list):
        return isinstance(asked, list) and all(item in asked for item in granted)
    return bool(granted == asked)


def _result(kind: ApprovalKind, params: Json, reply: ApprovalReply) -> Json:
    """The JSON-RPC result that answers a request with the option the person chose."""
    option = reply.option
    if kind in ("command", "file-change"):
        return {
            "decision": {
                "allow-once": "accept",
                "deny": "decline",
                "deny-and-stop": "cancel",
            }[option]
        }
    if kind == "permissions":
        if option in ("deny", "deny-and-stop"):
            return {"permissions": {}, "scope": "turn"}
        asked = params.get("permissions") or {}
        granted = asked if reply.granted is None else reply.granted
        if not _subset(granted, asked):
            raise AdapterError("the grant is wider than what Codex asked for")
        # Codex is always answered with one grant for the turn: it keeps no choice of the
        # person's (ADR 0002, section 8), and Studio offers none for permissions
        # (ADR 0017).
        return {"permissions": granted, "scope": "turn"}
    if kind == "mcp-elicitation":
        if option == "allow-once":
            # an MCP tool approval is answered without a persist choice: Studio keeps
            # session approvals itself, and `always` would write to the user's Codex home
            return {"action": "accept", "content": reply.answers}
        return {
            "action": "decline" if option == "deny" else "cancel",
            "content": None,
        }
    # user-input
    if option == "allow-once":
        return {"answers": _answers(reply.answers)}
    return {"answers": {}}


def _answers(answers: Json | None) -> Json:
    """Codex's ``answers``: each question ID maps to ``{"answers": [text, ...]}``."""
    out: Json = {}
    for question, value in (answers or {}).items():
        if isinstance(value, dict) and "answers" in value:
            out[question] = value
        elif isinstance(value, list):
            out[question] = {"answers": [str(v) for v in value]}
        else:
            out[question] = {"answers": [str(value)]}
    return out


def _void_result(kind: ApprovalKind) -> Json:
    """The refusal of a request that became void (Agent runtimes, "When a request becomes void")."""
    if kind in ("command", "file-change"):
        return {"decision": "cancel"}
    if kind == "permissions":
        return {"permissions": {}, "scope": "turn"}
    if kind == "mcp-elicitation":
        return {"action": "cancel", "content": None}
    return {"answers": {}}
