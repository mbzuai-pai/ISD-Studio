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
import functools
import itertools
import logging
import shutil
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
from isd_agent_bridge.codex.rpc import AppServer, RpcClosed, RpcError
from isd_agent_bridge.codex.scrub import Scrubber
from isd_agent_bridge.errors import (
    AdapterError,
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
from isd_agent_bridge.process import (
    EXIT_GRACE,
    INTERRUPT_GRACE,
    OUTPUT_WAIT,
    CommandGroup,
    ProcessRegistry,
    StopReport,
    command_groups,
    own_group,
)

log = logging.getLogger(__name__)

PROVIDER = "codex"

# After a refusal that ends the turn by itself (`cancel` of a command or a file change
# did, in A02, within milliseconds), how long to wait before also sending turn/interrupt.
CANCEL_SETTLE = 0.25
# How the adapter finds the group of a running command: by looking at the app-server's
# descendants, every SCAN_EVERY seconds for the first SCAN_FOR seconds of the command and
# every SCAN_SLOW seconds after that. A command's ``processId`` is not used: in 0.160.1 it
# is not the ID of any process (A04 measured it), so it could name an unrelated one. ADR
# 0005 (proposed) records this and what a change to it needs.
SCAN_FOR = 3.0
SCAN_EVERY = 0.05
SCAN_SLOW = 0.5
# Events that came before anyone listened are kept for the first listener, up to this many.
BACKLOG = 2000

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
    version: str  # this package's, for ``initialize``
    clock: Callable[[], datetime]
    temp_root: Path
    interrupt_grace: float = INTERRUPT_GRACE
    exit_grace: float = EXIT_GRACE
    tool_timeout: int = settings.STUDIO_TOOL_TIMEOUT


@dataclass
class _Item:
    id: str
    type: str
    turn_id: str | None
    completed: bool = False
    approvals: set[str] = field(default_factory=set)  # pending request IDs
    refused: bool = False  # the bridge answered decline or cancel: it will not run
    groups: set[int] = field(default_factory=set)


@dataclass
class _Pending:
    request: ApprovalRequest
    rpc_id: Any
    method: str
    params: Json
    link: "_Link"


class _Link:
    """One app-server process of a session, and what the session knows of its end."""

    def __init__(self, generation: int) -> None:
        self.generation = generation
        self.server: AppServer | None = None
        self.planned = False
        self.ended = False
        self.report: StopReport | None = None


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
        self.info: SessionInfo | None = None
        self.closing = False
        self.closed = False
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
        self._turn_over = asyncio.Event()
        self._turn_over.set()
        self.state: str = "starting"
        self.items: dict[str, _Item] = {}
        self.pending: dict[str, _Pending] = {}
        self._attributed: set[int] = (
            set()
        )  # command groups already recorded for an item
        self._answered: set[str] = (
            set()
        )  # str(rpc id) the bridge has answered or voided
        self._background: set[asyncio.Task[None]] = set()
        # the stream
        self._seq = 0
        self._subscribers: list[asyncio.Queue[BridgeEvent | None]] = []
        self._backlog: list[BridgeEvent] | None = []

    # ---- the stream -------------------------------------------------------------

    def events(self) -> AsyncIterator[BridgeEvent]:
        queue: asyncio.Queue[BridgeEvent | None] = asyncio.Queue()
        if self._backlog is not None:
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
        if self._backlog is not None and len(self._backlog) < BACKLOG:
            self._backlog.append(event)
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
            )
        except Exception as error:
            raise AdapterError(f"cannot start Codex: {error}") from error
        link.server = server
        self._link = link
        # a command group that outlived an earlier process of this session is still owed
        # its end: the registry keeps it, with the token and time it was recorded with
        self.ctx.registry.runtime_started(self.session_id, server.process)
        try:
            await server.initialize(self.ctx.version)
            config_read = await server.request(
                "config/read", {"cwd": str(self.root), "includeLayers": True}
            )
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
            params = settings.thread_params(
                self.spec,
                self.root,
                config,
                thread_id=None if mode == "start" else thread_id,
                fork=mode == "fork",
            )
            method = {
                "start": "thread/start",
                "resume": "thread/resume",
                "fork": "thread/fork",
            }[mode]
            started = await server.request(method, params)
            thread = started.get("thread") or {}
            if not isinstance(thread.get("id"), str):
                raise AdapterError("Codex answered without a thread")
            self.native_id = thread["id"]
        except (RpcError, RpcClosed) as error:
            await self._abandon(link)
            raise AdapterError(_reason(error, mode)) from error
        except BaseException:
            await self._abandon(link)
            raise
        self.restart_needed = False
        self._thread_policy = self.policy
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
            self._runtime_notice(config_read, started)
        else:
            self._settle_state(self._marker("resumed", thread=self.native_id))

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

    def _runtime_notice(self, config_read: Json, started: Json) -> None:
        """ADR 0002, section 6: what of the user's runtime configuration applies.

        Only the adapter can read it, so the adapter makes this notice. It lists the
        layers and the MCP servers the runtime reports, and says what "Studio
        configuration only" leaves in force.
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
                "are off; their rules, hooks and profiles, and a project's own "
                ".codex/config.toml in a folder already trusted, still apply."
                if studio_only
                else "This session runs the user's Codex configuration: their rules, "
                "hooks, plugins and MCP servers apply, and approvals they decide never "
                "reach Studio."
            ),
            "studio_config_only": "partial" if studio_only else None,
            "layers": layers,
            "mcp_servers": servers,
            "withheld": self.withheld,
            "model": started.get("model"),
        }
        self._emit(
            "notice",
            raw=[{"method": "config/read", "result": _config_summary(config_read)}],
            data=data,
        )

    async def _abandon(self, link: _Link) -> None:
        """End a process whose start did not finish."""
        link.planned = True
        server = link.server
        if server is not None:
            with contextlib.suppress(Exception):
                await server.process.stop(grace=min(1.0, self.ctx.exit_grace))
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
            if self.closed or self.closing:
                raise AdapterError("the session is closed")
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
                    raise AdapterError(_reason(error, "steer")) from error
                return str(done.get("turnId") or self.turn_id)
            await self._ensure_process()
            link = self._link
            assert link is not None
            server = self._server(link)
            self._apply_queued()
            try:
                started = await server.request(
                    "turn/start",
                    settings.turn_params(
                        self.native_id,
                        turn,
                        model=self.model,
                        effort=self.effort,
                        policy=self.policy,
                        temp_dir=self._session_temp(),
                    ),
                )
            except (RpcError, RpcClosed) as error:
                raise AdapterError(_reason(error, "turn")) from error
            turn_id = str((started.get("turn") or {}).get("id") or "")
            if not turn_id:
                raise AdapterError("Codex started a turn without an ID")
            self._note_turn(turn_id)
            return turn_id

    async def _ensure_process(self) -> None:
        if not self._restart_needed():
            return
        link = self._link
        if link is not None and not link.ended:
            await self._stop_process(link)  # a change of preset or network
        await self._launch("resume", self.native_id)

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
            raw=[{"problem": code, "text": text}],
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
        """The answer of ``turn/start`` names the turn; ``turn/started`` announces it."""
        if turn_id and self.turn_id is None and turn_id not in self._announced:
            self.turn_id = turn_id
            self._turn_over.clear()

    def _turn_begins(self, turn_id: str, raw: list[Json]) -> None:
        """``turn/started``: the turn is open."""
        if not turn_id or turn_id in self._announced:
            return
        self._announced.add(turn_id)
        self.turn_id = turn_id
        self._turn_over.clear()
        self._emit(
            "turn.started",
            raw=raw,
            turn_id=turn_id,
            data={"status": "inProgress", "model": self.model, "effort": self.effort},
        )
        self._settle_state(raw)

    def _turn_completes(self, params: Json, message: Json) -> None:
        turn = params.get("turn") or {}
        turn_id = str(turn.get("id") or self.turn_id or "")
        status = str(turn.get("status") or "completed")
        self._turn_begins(turn_id, [message])  # a turn nobody announced still pairs
        for approval_id, entry in list(self.pending.items()):
            if entry.request.turn_id in (turn_id, None):
                # a request that the bridge never answered before its turn ended
                self._drop_pending(approval_id)
                self._resolved_event(entry.request, "runtime", None, [message])
        self._end_turn(turn_id, status, turn.get("error"), [message])

    def _end_turn(self, turn_id: str, status: str, error: Any, raw: list[Json]) -> None:
        self._emit(
            "turn.ended",
            raw=raw,
            turn_id=turn_id,
            data={"status": status, "error": error},
        )
        for item_id in [i for i, it in self.items.items() if it.turn_id == turn_id]:
            self._forget_item(item_id)
        if self.turn_id == turn_id:
            self.turn_id = None
        self._announced.discard(turn_id)
        self._turn_over.set()
        self._settle_state(raw)

    # -- items

    def _on_item(self, link: _Link, method: str, params: Json, message: Json) -> None:
        item = params.get("item") or {}
        item_id = str(item.get("id") or "")
        type_ = str(item.get("type") or "")
        turn_id = _turn_of(params) or self.turn_id
        tracked = self.items.get(item_id)
        if method == "item/started" and item_id and tracked is None:
            tracked = self.items[item_id] = _Item(item_id, type_, turn_id)
        if method == "item/completed" and tracked is not None:
            tracked.completed = True
            if tracked.groups:
                self._end_groups(tracked)
        if (
            type_ == "commandExecution"
            and method == "item/started"
            and tracked is not None
        ):
            self._spawn(self._scan_for(link, tracked))
        self._emit(
            mapping.item_kind(method, item),
            raw=[message],
            turn_id=turn_id,
            item_id=item_id or None,
            data=mapping.item_data(method, item),
        )
        if method == "item/completed" and tracked is not None:
            self._forget_item(item_id)

    def _forget_item(self, item_id: str) -> None:
        item = self.items.pop(item_id, None)
        if item is not None and item.groups:
            self._end_groups(item)

    def _end_groups(self, item: _Item) -> None:
        for pgid in list(item.groups):
            with contextlib.suppress(Exception):
                self.ctx.registry.command_ended(self.session_id, pgid)
        item.groups.clear()

    def _running_commands(self) -> list[_Item]:
        """Commands that run now: started, not completed, not waiting for approval.

        A command's ``item/started`` comes before its approval request, so an item in
        progress is not yet a command in progress (ADR 0002, section 3). One that the
        bridge refused will not run.
        """
        return [
            item
            for item in self.items.values()
            if item.type == "commandExecution"
            and not item.completed
            and not item.approvals
            and not item.refused
        ]

    # -- process groups of commands

    async def _scan_for(self, link: _Link, item: _Item) -> None:
        """Record the group of the command ``item`` stands for, found among the app-server's children.

        It looks while the command runs: not while it waits for approval or after the
        bridge refused it, when there is nothing to find. A group found once is never
        recorded again, so that a daemon that outlived its command is not taken for the
        next command's.
        """
        server = link.server
        if sys.platform == "win32" or server is None:
            return
        loop = asyncio.get_running_loop()
        began = loop.time()
        while not item.completed and not link.ended and not self.closed:
            if not item.approvals and not item.refused:
                found = await asyncio.to_thread(command_groups, server.process.pid)
                for pgid in sorted(found - self._attributed):
                    await self._record_group(link, item, pgid)
            await asyncio.sleep(
                SCAN_EVERY if loop.time() - began < SCAN_FOR else SCAN_SLOW
            )

    async def _record_group(self, link: _Link, item: _Item, pgid: int | None) -> None:
        if pgid is None or pgid <= 1 or pgid == own_group() or link.ended:
            return
        if pgid in self._attributed:
            return
        self._attributed.add(pgid)
        if link.server is not None and pgid == link.server.process.pid:
            return  # the app-server's own group is stopped with it
        if item.completed and not item.groups:
            return
        with contextlib.suppress(Exception):
            # on macOS the leader's start token is read with ps: not on the event loop
            await asyncio.to_thread(
                self.ctx.registry.command_started, self.session_id, pgid
            )
            item.groups.add(pgid)

    def _spawn(self, coro: "Any") -> None:
        task = asyncio.ensure_future(coro)
        self._background.add(task)
        task.add_done_callback(self._background.discard)
        task.add_done_callback(_log_failure)

    # ---- approvals --------------------------------------------------------------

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
        request = ApprovalRequest(
            approval_id=f"codex-approval-{uuid.uuid4().hex[:12]}",
            session_id=self.session_id,
            turn_id=turn_id,
            item_id=item_id,
            kind=kind,
            title=_title(kind, params),
            detail=self.scrub(_detail(kind, params, self.items.get(item_id or ""))),
            options=_options(kind, params),
            raw=self.scrub({"method": method, "params": params}),
        )
        self.pending[request.approval_id] = _Pending(
            request, rpc_id, method, params, link
        )
        item = self.items.get(item_id or "")
        if item is not None:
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
                self._resolved_event(entry.request, "runtime", None, [message])
                self._settle_state([message])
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
        self, request: ApprovalRequest, source: str, option: str | None, raw: list[Json]
    ) -> None:
        self._emit(
            "approval.resolved",
            raw=raw,
            turn_id=request.turn_id,
            item_id=request.item_id,
            data={
                "approval_id": request.approval_id,
                "source": source,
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
        self._drop_pending(reply.approval_id)
        self._answered.add(str(entry.rpc_id))
        refused = reply.option in ("deny", "deny-and-stop")
        item = self.items.get(request.item_id or "")
        if item is not None and refused and request.kind in ("command", "file-change"):
            item.refused = True
        server = entry.link.server
        if server is not None and not entry.link.ended:
            with contextlib.suppress(RpcClosed):
                await server.respond(entry.rpc_id, result)
        self._resolved_event(
            request, "person", reply.option, self._marker("reply", option=reply.option)
        )
        self._settle_state(self._marker("reply"))
        if reply.option == "deny-and-stop":
            self._start_stop(settle=request.kind in ("command", "file-change"))

    # ---- stopping ---------------------------------------------------------------

    def _start_stop(self, *, settle: bool) -> None:
        self._stopper = asyncio.ensure_future(self.stop_turn(settle=settle))
        self._stopper.add_done_callback(_log_failure)

    async def interrupt(self) -> None:
        if self.closed or (self.turn_id is None and not self.pending):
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
        try:
            await server.request(
                "turn/interrupt", {"threadId": self.native_id, "turnId": turn_id}
            )
        except RpcError:
            pass  # "already ended" is harmless
        except RpcClosed:
            return
        try:
            await asyncio.wait_for(self._turn_over.wait(), self.ctx.interrupt_grace)
        except TimeoutError:
            # the turn did not end after turn/interrupt: close the app-server as in step 2
            await self._stop_process(link)

    async def _void_pending(self) -> bool:
        """Refuse each pending request in the form it accepts. True if one was a cancel."""
        cancelled = False
        for approval_id, entry in list(self.pending.items()):
            self._drop_pending(approval_id)
            self._answered.add(str(entry.rpc_id))
            result = _void_result(entry.request.kind)
            if entry.request.kind in ("command", "file-change"):
                cancelled = True
                item = self.items.get(entry.request.item_id or "")
                if item is not None:
                    item.refused = True
            server = entry.link.server
            if server is not None and not entry.link.ended:
                with contextlib.suppress(RpcClosed):
                    await server.respond(entry.rpc_id, result)
            self._resolved_event(
                entry.request, "void", None, self._marker("void", method=entry.method)
            )
        if self.pending == {}:
            self._settle_state(self._marker("void"))
        return cancelled

    def _recorded_groups(self) -> tuple[CommandGroup, ...]:
        try:
            return self.ctx.registry.commands(self.session_id)
        except Exception:  # noqa: BLE001 - no record is no groups
            return ()

    def _recorded_group_ids(self) -> tuple[int, ...]:
        return tuple(group.pgid for group in self._recorded_groups())

    async def _stop_process(self, link: _Link) -> StopReport | None:
        """Close the app-server: close its input, ``SIGTERM`` its group, ``SIGKILL`` later."""
        server = link.server
        if server is None or link.ended:
            return None
        link.planned = True
        report = await server.process.stop(
            grace=self.ctx.exit_grace, command_groups=self._recorded_groups()
        )
        link.report = report
        await self._after_stop(link, report)
        return report

    async def _after_stop(self, link: _Link, report: StopReport) -> None:
        server = link.server
        assert server is not None
        # once the output has been read to the end the turn's own end, if any, is seen
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(server.closed(), OUTPUT_WAIT + 1.0)
        if not link.ended:
            self._on_end(link)
        with contextlib.suppress(Exception):
            self.ctx.registry.runtime_ended(
                self.session_id, commands_left=report.commands_left
            )

    def _on_end(self, link: _Link) -> None:
        """The app-server's output ended (the reader reached the end of the stream)."""
        if link.ended:
            return
        link.ended = True
        if link is not self._link or self.closed:
            return
        if link.server is not None and not link.planned:
            # nobody asked it to end: its commands may be running still, so keep them recorded
            with contextlib.suppress(Exception):
                self.ctx.registry.runtime_ended(
                    self.session_id, commands_left=self._recorded_group_ids()
                )
        rc = link.server.process.returncode if link.server else None
        marker = self._marker("output-ended", returncode=rc, planned=link.planned)
        for approval_id, entry in list(self.pending.items()):
            self._drop_pending(approval_id)
            self._resolved_event(entry.request, "runtime", None, marker)
        self.items = {i: it for i, it in self.items.items() if it.completed}
        if link.planned:
            # a stop closed the process and the output ended before Codex reported the
            # turn's end: the adapter reports it, as ADR 0002, section 3, says
            if self.turn_id is not None:
                self._end_turn(self.turn_id, "interrupted", None, marker)
            self._turn_over.set()
            if not self.closing:
                self._settle_state(marker)
            return
        # the process ended without being asked to
        text = (link.server.process.stderr_tail() if link.server else "")[-300:]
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

    # ---- closing ----------------------------------------------------------------

    async def close(self) -> None:
        """Refuse every pending request, then close the process (ADR 0002, sections 3 and 8)."""
        if self.closed:
            return
        self.closing = True
        await self._settled()
        link = self._link
        await self._void_pending()
        if link is not None and not link.ended:
            await self._stop_process(link)
        for task in list(self._background):
            task.cancel()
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


# ---- helpers ------------------------------------------------------------------------


def _turn_of(params: Json) -> str | None:
    value = params.get("turnId") or (params.get("turn") or {}).get("id")
    return str(value) if value else None


def _item_of(params: Json) -> str | None:
    value = params.get("itemId") or (params.get("item") or {}).get("id")
    return str(value) if value else None


def _reason(error: Exception, doing: str) -> str:
    if isinstance(error, RpcError):
        text = error.message
        if doing in ("resume", "fork") and (
            "not found" in text.lower() or "no rollout" in text.lower()
        ):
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


def _title(kind: ApprovalKind, params: Json) -> str:
    if kind == "command":
        command = str(params.get("command") or "a command")
        return "Run: " + (command if len(command) <= 120 else command[:117] + "...")
    if kind == "file-change":
        return "Apply file changes"
    if kind == "permissions":
        return "Grant extra permissions"
    if kind == "mcp-elicitation":
        return str(params.get("message") or "An MCP server asks for input")
    return "Codex asks a question"


def _detail(kind: ApprovalKind, params: Json, item: "_Item | None") -> Json:
    if kind == "command":
        return {
            "command": params.get("command"),
            "cwd": params.get("cwd"),
            "reason": params.get("reason"),
            "actions": params.get("commandActions"),
            "network": params.get("networkApprovalContext"),
        }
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
            "schema": params.get("requestedSchema"),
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
        scope = "session" if option == "allow-session" else (reply.scope or "turn")
        return {"permissions": granted, "scope": scope}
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
