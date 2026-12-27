"""A fake adapter: the whole interface, scripted turns, and no runtime process.

The core's tests drive it, and so do the service's tests of the ``/agent`` routes, so it
ships with the package. It is not a stand-in for what a runtime says: it holds the
interface's promises and nothing about Codex or Claude Code.

    fake = FakeAdapter()
    info = await fake.start(spec, secrets)
    stream = fake.events(info.session_id)       # subscribe first: the stream is live
    fake.script(Say("hello"), Ask("command", "Run ls"), Say("done"))
    turn_id = await fake.send(info.session_id, prepared_turn)
    async for event in stream: ...              # turn.started ... turn.ended

Each turn plays the script queued for it, or echoes the person's text when none is
queued. The ``data`` of the events it emits is the fake's own: the ADR leaves the
normalised fields of most kinds open, so nothing should be built on them except by the
adapter that defines them.

It keeps what every adapter owes beside them: the notice of the runtime configuration
at a session's start (ADR 0005, point 7), and, where Studio itself ends a runtime
process, the end of each command that the process ran and of the turn, both marked as
Studio's. It has no process: a command of ``StartCommand`` stands for one that only the
end of the runtime's process ends.
"""

import asyncio
import itertools
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import SecretStr

from isd_agent_bridge.errors import (
    AdapterError,
    ConversationGoneError,
    UnknownApprovalError,
    UnknownSessionError,
)
from isd_agent_bridge.interface import (
    ApprovalKind,
    ApprovalOption,
    ApprovalReply,
    ApprovalRequest,
    AuthStatus,
    BridgeEvent,
    Capabilities,
    EventKind,
    ExecutionPolicy,
    Json,
    ModelOption,
    PreparedTurn,
    RuntimeStatus,
    SessionInfo,
    SessionSecrets,
    SessionSpec,
)
from isd_agent_bridge.payloads import EndReason, ResolvedBy


@dataclass(frozen=True)
class Say:
    """The agent writes a message. ``finish=False``: it is never completed."""

    text: str
    finish: bool = True


@dataclass(frozen=True)
class Think:
    """The agent's reasoning, word by word."""

    text: str
    finish: bool = True


@dataclass(frozen=True)
class UseTool:
    """The agent calls a tool that reports as it goes."""

    tool: str
    updates: tuple[str, ...] = ()
    result: str | None = None
    finish: bool = True


@dataclass(frozen=True)
class RunCommand:
    """The agent runs a command that needs no approval."""

    command: str
    output: str = ""  # arrives line by line
    exit_code: int = 0


@dataclass(frozen=True)
class StartCommand:
    """The agent starts a command that goes on: only the runtime's process ending ends it.

    The turn does not wait for it. Follow it with ``Hang`` for a turn that does.
    """

    command: str
    output: str = ""


@dataclass(frozen=True)
class Ask:
    """The agent asks the person, and the turn waits for ``reply`` or a stop."""

    kind: ApprovalKind
    title: str
    detail: Json = field(default_factory=dict)


@dataclass(frozen=True)
class Hang:
    """The turn goes on until it is interrupted."""


@dataclass(frozen=True)
class Fail:
    """The turn fails."""

    message: str


Step = Say | Think | UseTool | RunCommand | StartCommand | Ask | Hang | Fail


class _Stopped(Exception):
    """The person answered ``deny-and-stop``."""


class _Failed(Exception):
    pass


def _words(text: str) -> list[str]:
    """``text`` in pieces that add up to it."""
    words = text.split(" ")
    return [word + " " for word in words[:-1]] + words[-1:]


def default_capabilities() -> Capabilities:
    """What the fake can do: everything the interface asks of it."""
    return Capabilities(
        model_listing="static",
        sign_in_methods=["fake-key"],
        mid_turn_input="steer",
        fork=True,
        approval_kinds=[
            "command",
            "file-change",
            "permissions",
            "tool",
            "mcp-elicitation",
            "user-input",
        ],
        reasoning="none",
        plan_events=False,
        turn_diff=False,
        cost_reported=False,
        sandbox="commands-and-edits",
        studio_config_only="full",
        network_allowlist=True,
        project_preset=True,
        full_preset=True,
        features={"fake.echo": {"description": "returns its parameters"}},
    )


@dataclass
class _Session:
    info: SessionInfo
    spec: SessionSpec
    model: str | None
    reasoning_effort: str | None
    policy: ExecutionPolicy
    queued: dict[str, Any] = field(default_factory=dict)
    seq: int = 0
    turns: int = 0
    turn_id: str | None = None
    task: "asyncio.Task[None] | None" = None
    subscribers: "list[asyncio.Queue[BridgeEvent | None]]" = field(default_factory=list)
    pending: "dict[str, tuple[ApprovalRequest, asyncio.Future[ApprovalReply]]]" = field(
        default_factory=dict
    )
    closing: bool = False
    running: dict[str, str] = field(default_factory=dict)  # command item -> its turn
    process_ends: bool = False  # Studio is ending the runtime's process
    # the start's own notice, which waits for the first who listens
    at_start: list[BridgeEvent] = field(default_factory=list)


class FakeAdapter:
    """An ``AgentAdapter`` that plays scripts."""

    def __init__(
        self,
        provider: str = "fake",
        *,
        capabilities: Capabilities | None = None,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self.provider = provider
        self._capabilities = capabilities or default_capabilities()
        if self._capabilities.mid_turn_input == "queue":
            raise ValueError("the fake steers or takes no input during a turn")
        self._clock = clock or (lambda: datetime.now(UTC))
        self._ids = itertools.count(1)
        self._sessions: dict[str, _Session] = {}
        self._native: dict[str, Path] = {}
        self._scripts: list[Sequence[Step]] = []
        self._signed_in = True
        self._login: str | None = None
        self._sign_in_error: str | None = None
        self.account: list[str] = []  # the e-mail and IDs of who is signed in
        # what tests look at
        self.sent: list[PreparedTurn] = []
        self.replies: list[ApprovalReply] = []
        self.refused: list[str] = []  # requests refused because a stop or a close came
        # What reached the adapter, whether or not it refused it, so that a test of the
        # core can assert that a policy it must refuse never got this far.
        self.started: list[SessionSpec] = []  # every spec of start, resume and fork
        self.configured: list[ExecutionPolicy] = []  # every policy of configure

    # ---- test controls ----------------------------------------------------------

    def script(self, *steps: Step) -> None:
        """Queue what the next turn does."""
        self._scripts.append(steps)

    def session_spec(self, session_id: str) -> SessionSpec:
        return self._session(session_id).spec

    def complete_sign_in(self, *, error: str | None = None) -> None:
        """The person finished the sign-in that ``sign_in`` started."""
        self._login = None
        self._signed_in = error is None
        self._sign_in_error = error

    # ---- the runtime ------------------------------------------------------------

    async def discover(self) -> RuntimeStatus:
        return RuntimeStatus(
            provider=self.provider,
            installed=True,
            executable=None,
            version="fake-1",
            supported=True,
            problems=[],
        )

    async def auth_status(self) -> AuthStatus:
        return AuthStatus(
            state="signed-in" if self._signed_in else "signed-out",
            method="fake-key" if self._signed_in else None,
            subscription=False if self._signed_in else None,
            plan=None,
            sign_in_pending=self._login,
            error=self._sign_in_error,
            how_to_sign_in=None,
            raw={},
        )

    async def sign_in(self, method: str, api_key: SecretStr | None = None) -> Json:
        if method not in self._capabilities.sign_in_methods:
            raise AdapterError(f"this runtime has no sign-in method {method!r}")
        self._login = f"login-{next(self._ids)}"
        self._sign_in_error = None
        return {"login_id": self._login}

    async def sign_out(self) -> None:
        if self._login is not None:
            self._login = None
        else:
            self._signed_in = False

    async def capabilities(self) -> Capabilities:
        return self._capabilities.model_copy(deep=True)

    async def list_models(self) -> list[ModelOption]:
        return [
            ModelOption(
                id="fake-small",
                label="Fake small",
                default=True,
                reasoning_efforts=["low", "high"],
                raw={},
            ),
            ModelOption(
                id="fake-large",
                label="Fake large",
                default=False,
                reasoning_efforts=[],
                raw={},
            ),
        ]

    # ---- sessions ---------------------------------------------------------------

    async def start(self, spec: SessionSpec, secrets: SessionSecrets) -> SessionInfo:
        native_id = f"native-{next(self._ids)}"
        self._native[native_id] = spec.working_directory
        return self._open(native_id, spec)

    async def resume(
        self, native_id: str, spec: SessionSpec, secrets: SessionSecrets
    ) -> SessionInfo:
        if native_id not in self._native:
            raise ConversationGoneError("the runtime no longer holds that session")
        return self._open(native_id, spec)

    async def fork(
        self, native_id: str, spec: SessionSpec, secrets: SessionSecrets
    ) -> SessionInfo:
        if not self._capabilities.fork:
            raise AdapterError("this runtime cannot fork a session")
        if native_id not in self._native:
            raise AdapterError("the runtime no longer holds that session")
        forked = f"native-{next(self._ids)}"
        self._native[forked] = spec.working_directory
        return self._open(forked, spec)

    async def account_identifiers(self, session_id: str) -> list[str]:
        self._session(session_id)
        return list(self.account)

    async def native_sessions(self, working_directory: Path) -> list[Json]:
        return [
            {"native_id": native_id, "working_directory": str(directory)}
            for native_id, directory in self._native.items()
            if directory == working_directory
        ]

    async def close(self, session_id: str) -> None:
        s = self._session(session_id)
        s.process_ends = True
        s.closing = True
        await self._stop(s)
        self._end_commands(s)
        del self._sessions[session_id]
        s.info = s.info.model_copy(update={"state": "closed"})
        self._emit(s, "session.state", data={"state": "closed"})
        for queue in list(s.subscribers):
            queue.put_nowait(None)

    # ---- turns ------------------------------------------------------------------

    async def send(self, session_id: str, turn: PreparedTurn) -> str:
        s = self._session(session_id)
        self.sent.append(turn)
        if s.task is not None and not s.task.done():
            if self._capabilities.mid_turn_input == "none":
                raise AdapterError("a turn is running, and this runtime takes no input")
            assert s.turn_id is not None
            return s.turn_id
        s.turns += 1
        turn_id = f"turn-{s.turns}"
        s.turn_id = turn_id
        s.process_ends = False
        # a change of preset or network takes a new process, as it does for Codex
        policy = s.queued.get("policy")
        if policy is not None and policy != s.policy:
            self._end_commands(s)
        # a change made between turns applies from this one
        for name, value in s.queued.items():
            setattr(s, name, value)
        s.queued.clear()
        steps = self._scripts.pop(0) if self._scripts else [Say(f"echo: {turn.text}")]
        s.task = asyncio.create_task(self._play_turn(s, turn_id, steps))
        return turn_id

    async def interrupt(self, session_id: str) -> None:
        s = self._session(session_id)
        # a command of the running turn is stopped by ending the process, which ends
        # the commands of earlier turns with it; a turn without one is only interrupted
        s.process_ends = (
            s.task is not None and not s.task.done() and s.turn_id in s.running.values()
        )
        await self._stop(s)

    async def reply(self, reply: ApprovalReply) -> None:
        for s in self._sessions.values():
            if reply.approval_id in s.pending:
                request, future = s.pending[reply.approval_id]
                break
        else:
            raise UnknownApprovalError(f"no request {reply.approval_id!r} is pending")
        if request.kind == "workspace":
            raise AdapterError(
                "a workspace request is answered by the workspace service"
            )
        if reply.option not in {option.id for option in request.options}:
            raise AdapterError(f"the request does not offer {reply.option!r}")
        del s.pending[reply.approval_id]
        self.replies.append(reply)
        self._resolved(s, request, "person", "answered", reply.option)
        future.set_result(reply)

    async def configure(
        self,
        session_id: str,
        *,
        model: str | None = None,
        reasoning_effort: str | None = None,
        policy: ExecutionPolicy | None = None,
    ) -> None:
        s = self._session(session_id)
        if policy is not None:
            self.configured.append(policy)
            self._check_policy(policy)
            s.queued["policy"] = policy
        if model is not None:
            self._check_model(model)
            s.queued["model"] = model
        if reasoning_effort is not None:
            s.queued["reasoning_effort"] = reasoning_effort

    async def call(self, session_id: str | None, feature: str, params: Json) -> Json:
        if session_id is not None:
            self._session(session_id)
        if feature not in self._capabilities.features:
            raise AdapterError(f"this runtime has no feature {feature!r}")
        return {"feature": feature, "params": params}

    def events(self, session_id: str) -> AsyncIterator[BridgeEvent]:
        s = self._session(session_id)
        queue: asyncio.Queue[BridgeEvent | None] = asyncio.Queue()
        while s.at_start:
            queue.put_nowait(s.at_start.pop(0))
        s.subscribers.append(queue)  # at the call, not at the first iteration
        return self._stream(s, queue)

    # ---- inside -----------------------------------------------------------------

    def _session(self, session_id: str) -> _Session:
        try:
            return self._sessions[session_id]
        except KeyError:
            raise UnknownSessionError(f"no open session {session_id!r}") from None

    def _check_policy(self, policy: ExecutionPolicy) -> None:
        caps = self._capabilities
        if policy.network == "allowlist" and not caps.network_allowlist:
            raise AdapterError("this runtime has no network allowlist")
        if policy.preset == "project" and not caps.project_preset:
            raise AdapterError("the project preset is not available on this system")
        if policy.preset == "full" and not caps.full_preset:
            raise AdapterError("the full preset is not available on this system")

    def _check_model(self, model: str) -> None:
        if model not in ("fake-small", "fake-large"):
            raise AdapterError(f"this runtime has no model {model!r}")

    def _open(self, native_id: str, spec: SessionSpec) -> SessionInfo:
        self.started.append(spec)
        if not spec.working_directory.is_absolute():
            raise AdapterError("the working directory is the project root, absolute")
        self._check_policy(spec.policy)
        if spec.model is not None:
            self._check_model(spec.model)
        now = self._clock()
        info = SessionInfo(
            session_id=f"{self.provider}-session-{next(self._ids)}",
            run_id="",  # the core's: an adapter is not told the run it belongs to
            provider=self.provider,
            native_id=native_id,
            project=spec.project,
            title=None,
            created_at=now,
            updated_at=now,
            state="idle",
            resumable=True,
        )
        s = self._sessions[info.session_id] = _Session(
            info=info,
            spec=spec,
            model=spec.model,
            reasoning_effort=spec.reasoning_effort,
            policy=spec.policy,
        )
        s.at_start.append(
            self._emit(
                s,
                "notice",
                data={
                    "code": "runtime-config",
                    "message": "The fake adapter loads no configuration of anyone's.",
                },
                raw=self._marker("runtime-config"),
            )
        )
        return info

    def _marker(self, what: str) -> Json:
        """``raw`` of an event the adapter makes by itself (ADR 0005, point 7)."""
        return {"adapter": self.provider, "event": what}

    def _end_commands(self, s: _Session) -> None:
        """The runtime's process ends by Studio's doing, and its commands with it."""
        for item_id, turn_id in s.running.items():
            self._emit(
                s,
                "command.ended",
                turn_id=turn_id,
                item_id=item_id,
                data={"status": "stopped", "ended_by": "studio"},
                raw=self._marker("command-ended-by-studio"),
            )
        s.running.clear()

    def _never_ran(self, s: _Session, request: ApprovalRequest) -> None:
        """A command still waiting when its turn was stopped, or its session closed."""
        data: Json = {"status": "declined"}
        if s.process_ends:
            data["ended_by"] = "studio"
        self._emit(
            s,
            "command.ended",
            turn_id=request.turn_id,
            item_id=request.item_id,
            data=data,
            raw=self._marker("command-ended-by-studio") if s.process_ends else None,
        )

    def _emit(
        self,
        s: _Session,
        kind: EventKind,
        *,
        turn_id: str | None = None,
        item_id: str | None = None,
        data: Json | None = None,
        raw: Json | None = None,
    ) -> BridgeEvent:
        s.seq += 1
        event = BridgeEvent(
            seq=s.seq,
            session_id=s.info.session_id,
            turn_id=turn_id,
            item_id=item_id,
            at=self._clock(),
            kind=kind,
            data=data or {},
            provider=self.provider,
            raw=[raw or {"fake": kind}],
        )
        for queue in s.subscribers:
            queue.put_nowait(event)
        return event

    async def _stream(
        self, s: _Session, queue: "asyncio.Queue[BridgeEvent | None]"
    ) -> AsyncIterator[BridgeEvent]:
        try:
            while (event := await queue.get()) is not None:
                yield event
        finally:
            if queue in s.subscribers:
                s.subscribers.remove(queue)

    async def _stop(self, s: _Session) -> None:
        """End the running turn, refusing what it waits on, and wait until it has."""
        task = s.task
        if task is not None and not task.done():
            # A task cancelled before it first ran would end nothing: no turn.ended.
            await asyncio.sleep(0)
            task.cancel()
            await asyncio.wait({task})

    async def _play_turn(
        self, s: _Session, turn_id: str, steps: Sequence[Step]
    ) -> None:
        self._emit(
            s,
            "turn.started",
            turn_id=turn_id,
            data={
                "model": s.model,
                "reasoning_effort": s.reasoning_effort,
                "preset": s.policy.preset,
                "network": s.policy.network,
            },
        )
        self._state(s, "running")
        status, error = "completed", None
        try:
            for step in steps:
                await self._play(s, turn_id, step)
        except asyncio.CancelledError:
            status = "interrupted"
        except _Stopped:
            status = "interrupted"
            s.process_ends = turn_id in s.running.values()
        except _Failed as failure:
            status, error = "failed", str(failure)
            self._emit(s, "error", turn_id=turn_id, data={"message": error})
        for approval_id, (request, future) in s.pending.items():
            future.cancel()
            self.refused.append(approval_id)
            reason: EndReason = "session-closed" if s.closing else "stopped"
            self._resolved(s, request, "void", reason)
            if request.kind == "command":
                self._never_ran(s, request)
        s.pending.clear()
        ended_by_studio = s.process_ends and status == "interrupted"
        if ended_by_studio:
            self._end_commands(s)
        self._emit(
            s,
            "turn.ended",
            turn_id=turn_id,
            data={"status": status, "error": error},
            raw=self._marker("turn-ended-by-studio") if ended_by_studio else None,
        )
        self._state(s, "idle")

    def _resolved(
        self,
        s: _Session,
        request: ApprovalRequest,
        source: ResolvedBy,
        reason: EndReason,
        option: str | None = None,
    ) -> None:
        self._emit(
            s,
            "approval.resolved",
            turn_id=request.turn_id,
            item_id=request.item_id,
            data={
                "approval_id": request.approval_id,
                "source": source,
                "reason": reason,
                "option": option,
            },
        )

    def _pieces(
        self,
        s: _Session,
        kind: EventKind,
        turn_id: str,
        item_id: str,
        pieces: Sequence[str],
        **data: Any,
    ) -> None:
        for piece in pieces:
            self._emit(
                s,
                kind,
                turn_id=turn_id,
                item_id=item_id,
                data={"text": piece, **data},
            )

    def _state(
        self, s: _Session, state: Literal["running", "awaiting-approval", "idle"]
    ) -> None:
        s.info = s.info.model_copy(update={"state": state, "updated_at": self._clock()})
        self._emit(s, "session.state", data={"state": state})

    async def _play(self, s: _Session, turn_id: str, step: Step) -> None:
        item_id = f"item-{next(self._ids)}"
        match step:
            case Say(text, finish):
                for word in _words(text):
                    self._pieces(s, "message.delta", turn_id, item_id, [word])
                    await asyncio.sleep(0)
                if finish:
                    self._emit(
                        s,
                        "message.completed",
                        turn_id=turn_id,
                        item_id=item_id,
                        data={"text": text},
                    )
            case Think(text, finish):
                for word in _words(text):
                    self._pieces(
                        s,
                        "reasoning.delta",
                        turn_id,
                        item_id,
                        [word],
                        part="summary",
                        index=0,
                    )
                    await asyncio.sleep(0)
                if finish:
                    self._emit(
                        s,
                        "reasoning.completed",
                        turn_id=turn_id,
                        item_id=item_id,
                        data={"summary": [text], "content": []},
                    )
            case UseTool(tool, updates, result, finish):
                self._emit(
                    s,
                    "tool.started",
                    turn_id=turn_id,
                    item_id=item_id,
                    data={"tool": tool},
                )
                for update in updates:
                    self._pieces(s, "tool.updated", turn_id, item_id, [update])
                    await asyncio.sleep(0)
                if finish:
                    self._emit(
                        s,
                        "tool.ended",
                        turn_id=turn_id,
                        item_id=item_id,
                        data={"tool": tool, "status": "completed", "result": result},
                    )
            case RunCommand(command, output, exit_code):
                cwd = str(s.spec.working_directory)
                self._emit(
                    s,
                    "command.started",
                    turn_id=turn_id,
                    item_id=item_id,
                    data={"command": command, "cwd": cwd},
                )
                await asyncio.sleep(0)
                for line in output.splitlines(keepends=True):
                    self._pieces(s, "command.output", turn_id, item_id, [line])
                    await asyncio.sleep(0)
                self._emit(
                    s,
                    "command.ended",
                    turn_id=turn_id,
                    item_id=item_id,
                    data={
                        "status": "completed" if exit_code == 0 else "failed",
                        "exit_code": exit_code,
                    },
                )
            case StartCommand(command, output):
                s.running[item_id] = turn_id
                self._emit(
                    s,
                    "command.started",
                    turn_id=turn_id,
                    item_id=item_id,
                    data={"command": command, "cwd": str(s.spec.working_directory)},
                )
                await asyncio.sleep(0)
                for line in output.splitlines(keepends=True):
                    self._pieces(s, "command.output", turn_id, item_id, [line])
                    await asyncio.sleep(0)
            case Ask(kind, title, detail):
                await self._ask(s, turn_id, item_id, kind, title, detail)
            case Hang():
                await asyncio.Event().wait()
            case Fail(message):
                raise _Failed(message)

    async def _ask(
        self,
        s: _Session,
        turn_id: str,
        item_id: str,
        kind: ApprovalKind,
        title: str,
        detail: Json,
    ) -> None:
        request = ApprovalRequest(
            approval_id=f"approval-{next(self._ids)}",
            session_id=s.info.session_id,
            turn_id=turn_id,
            item_id=item_id,
            kind=kind,
            title=title,
            detail=detail,
            options=[
                ApprovalOption(id="allow-once", label="Allow once"),
                ApprovalOption(id="allow-session", label="Allow for this session"),
                ApprovalOption(id="deny", label="Deny"),
                ApprovalOption(id="deny-and-stop", label="Deny and stop the turn"),
            ],
            raw={"fake": "approval"},
        )
        future: asyncio.Future[ApprovalReply] = (
            asyncio.get_running_loop().create_future()
        )
        s.pending[request.approval_id] = (request, future)
        if kind == "command":
            # a runtime reports the command before it asks about it
            cwd = str(s.spec.working_directory)
            self._emit(
                s,
                "command.started",
                turn_id=turn_id,
                item_id=item_id,
                data={"command": detail.get("command", title), "cwd": cwd},
            )
        if kind == "file-change" and detail.get("changes"):
            # and a change to a file
            self._emit(
                s,
                "file.changed",
                turn_id=turn_id,
                item_id=item_id,
                data={"changes": detail["changes"], "status": "inProgress"},
            )
        self._emit(
            s,
            "approval.requested",
            turn_id=turn_id,
            item_id=item_id,
            data=request.model_dump(mode="json"),
        )
        self._state(s, "awaiting-approval")
        answer = await future
        self._state(s, "running")
        if kind == "command":
            refused = answer.option in ("deny", "deny-and-stop")
            self._emit(
                s,
                "command.ended",
                turn_id=turn_id,
                item_id=item_id,
                data={"status": "declined"}
                if refused
                else {"status": "completed", "exit_code": 0},
            )
        if answer.option == "deny-and-stop":
            raise _Stopped
