"""The Codex adapter: ``AgentAdapter`` for ``codex app-server`` (ADR 0002).

One app-server process per agent session (section 3), run on the process layer
(``isd_agent_bridge.process``) so that its pipes work under any event loop and its commands
are stopped on every system. A short-lived process with no thread answers what is not a
session's: ``account/read``, ``model/list``, ``thread/list`` and sign-in.

What the adapter does not do: it does not mint session tokens (the core puts the token's
file in the ``isd`` entry of ``SessionSpec.mcp_servers``), keep session approvals, hold a
message that the runtime cannot take during a turn, or make ``input.sent`` and
``session.configured``. Those are the core's (ADR 0002, sections 8 and 9).
"""

import asyncio
import contextlib
import functools
import importlib.metadata
import sys
import tempfile
import time
import uuid
from collections.abc import AsyncIterator, Callable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from pydantic import SecretStr

from isd_agent_bridge.codex import discovery, settings
from isd_agent_bridge.codex.rpc import REQUEST_TIMEOUT, AppServer, RpcClosed, RpcError
from isd_agent_bridge.codex.scrub import Scrubber
from isd_agent_bridge.codex.session import PROVIDER, CodexSession, Context
from isd_agent_bridge.codex.unused import UnusedThreads
from isd_agent_bridge.errors import (
    AdapterError,
    UnknownApprovalError,
    UnknownSessionError,
)
from isd_agent_bridge.host import BridgeHost
from isd_agent_bridge.interface import (
    ApprovalReply,
    AuthStatus,
    BridgeEvent,
    Capabilities,
    ExecutionPolicy,
    Json,
    ModelOption,
    PreparedTurn,
    RuntimeStatus,
    SessionInfo,
    SessionSecrets,
    SessionSpec,
)
from isd_agent_bridge.process import (
    EXIT_GRACE,
    CleanupReport,
    ProcessRegistry,
)

SIGN_IN_METHODS = ("chatgpt", "chatgptDeviceCode", "apiKey")
HELPER_TIMEOUT = 30.0
# How long the answer of ``discover`` is kept: long enough that opening several sessions
# runs the search once, short enough that an install the person just made is seen.
DISCOVER_CACHE = 5.0
# Codex 0.160.1 ended a turn 11 to 30 ms after turn/interrupt in 16 of 16 runs (A04), with the
# reply held, a command running, an approval pending and an MCP tool call waiting. 1 s is
# thirty times the slowest; a turn that takes longer is stuck. This is Codex's own number: the
# process layer's default (``INTERRUPT_GRACE``) is a guess that belongs to no runtime.
INTERRUPT_GRACE = 1.0


def package_version() -> str:
    try:
        return importlib.metadata.version("isd-studio")
    except importlib.metadata.PackageNotFoundError:
        return "0"


class CodexAdapter:
    """An ``AgentAdapter`` that drives the person's own ``codex``."""

    provider = PROVIDER

    def __init__(
        self,
        host: BridgeHost,
        *,
        executable: Path | None = None,
        launch_prefix: tuple[str, ...] = (),
        clock: Callable[[], datetime] | None = None,
        temp_root: Path | None = None,
        interrupt_grace: float = INTERRUPT_GRACE,
        exit_grace: float = EXIT_GRACE,
        tool_timeout: int = settings.STUDIO_TOOL_TIMEOUT,
        request_timeout: float = REQUEST_TIMEOUT,
        allow_untested_version: bool = False,
    ) -> None:
        """``executable`` is the path set in Studio. ``launch_prefix`` goes between it and
        ``app-server``: it lets a script stand in for ``codex`` on a system that cannot run
        a script as a program (Windows), and nothing in the product sets it."""
        self.host = host
        self._configured = executable
        self._prefix = launch_prefix
        self._clock = clock or (lambda: datetime.now(UTC))
        self._temp_root = temp_root or Path(tempfile.gettempdir())
        self._interrupt_grace = interrupt_grace
        self._exit_grace = exit_grace
        self._tool_timeout = tool_timeout
        self._request_timeout = request_timeout
        self._allow_untested = allow_untested_version
        self.registry = ProcessRegistry(host.data_dir)
        # which threads have had no turn: Codex answers the same for those and for a deleted one
        self.threads = UnusedThreads(host.data_dir)
        self._sessions: dict[str, CodexSession] = {}
        self._recovered: CleanupReport | None = None
        self._recovery = asyncio.Lock()
        self._found: discovery.Found | None = None
        self._discovered: (
            tuple[tuple[Path | None, str, Path | None], float, RuntimeStatus] | None
        ) = None
        self._version: discovery.Version | None = None
        self._version_text: str | None = None
        # a sign-in that has been started and not completed
        self._login: Json | None = None
        self._login_error: str | None = None
        self._login_server: AppServer | None = None
        # Reads that are using the sign-in's process, and a process whose sign-in is over but
        # that a read still uses: it is ended when the last read lets go of it, not under it.
        self._login_users = 0
        self._retired: list[AppServer] = []

    # ---- the runtime ------------------------------------------------------------

    async def discover(self, project_root: Path | None = None) -> RuntimeStatus:
        """Find ``codex`` and judge its version. The answer is kept for a few seconds.

        Finding it runs a login shell and ``codex --version``, and every session opened,
        every sign-in and every model list asks. ``project_root`` is where a ``codex`` found
        by searching is refused (a repository could plant one).
        """
        env = self.host.child_environment()
        key = (self._configured, env.get("PATH", env.get("Path", "")), project_root)
        now = time.monotonic()
        cached = self._discovered
        if cached is not None and cached[0] == key and now - cached[1] < DISCOVER_CACHE:
            return cached[2]
        status = await self._discover(env, project_root)
        self._discovered = (key, now, status)
        return status

    async def _discover(
        self, env: Mapping[str, str], project_root: Path | None
    ) -> RuntimeStatus:
        problems: list[str] = []
        found = await asyncio.to_thread(
            functools.partial(
                discovery.find_codex,
                self._configured,
                env,
                refuse_under=project_root,
            )
        )
        self._found = found
        if found is None:
            where = (
                "the path set in Studio does not start Codex"
                if self._configured
                else "Codex was not found"
            )
            if sys.platform == "win32":
                where += " (Studio starts codex.exe, never npm's codex.cmd)"
            return RuntimeStatus(
                provider=PROVIDER,
                installed=False,
                executable=None,
                version=None,
                supported=False,
                problems=[where],
            )
        text = await asyncio.to_thread(
            discovery.read_version, found.path, env, self._prefix
        )
        version = discovery.parse_version(text or "")
        self._version, self._version_text = version, text
        if version is None:
            problems.append("`codex --version` printed no version")
        elif not discovery.is_supported(version):
            problems.append(
                f"Codex {discovery.version_text(version)} is outside the tested range "
                f"{discovery.TESTED_RANGE}"
            )
        return RuntimeStatus(
            provider=PROVIDER,
            installed=True,
            executable=found.path,
            version=discovery.version_text(version) if version else None,
            supported=discovery.is_supported(version),
            problems=problems,
        )

    async def _install(self, project_root: Path | None = None) -> Path:
        status = await self.discover(project_root)
        if not status.installed or status.executable is None:
            raise AdapterError("; ".join(status.problems) or "Codex is not installed")
        if not status.supported and not self._allow_untested:
            raise AdapterError("; ".join(status.problems))
        return status.executable

    async def capabilities(self) -> Capabilities:
        macos = sys.platform == "darwin"
        return Capabilities(
            model_listing="runtime",
            sign_in_methods=list(SIGN_IN_METHODS),
            mid_turn_input="steer",
            fork=True,
            approval_kinds=[
                "command",
                "file-change",
                "permissions",
                "mcp-elicitation",
                "user-input",
            ],
            reasoning="summary",
            plan_events=True,
            turn_diff=True,
            cost_reported=False,
            # Reported only for the system where it was seen: macOS, in A02 and A04.
            # Codex documents a sandbox on Linux and Windows; nothing here ran on either.
            sandbox="commands-and-edits" if macos else "none",
            studio_config_only="partial",
            network_allowlist=False,  # Codex has no per-domain list in its stable policy
            project_preset=macos and PROJECT_PRESET_TESTED,
            full_preset=macos and FULL_PRESET_TESTED,
            features={},
        )

    # ---- the short-lived process: account, models, sign-in, thread list ---------

    async def _helper(self) -> AppServer:
        """A process with no thread, for what does not belong to a session."""
        codex = await self._install()
        argv = [str(codex), *self._prefix, "app-server", "--listen", "stdio://"]
        holder: dict[str, AppServer] = {}

        def notification(message: Json) -> None:
            if message.get("method") == "account/login/completed":
                self._login_completed(message.get("params") or {})

        def request(message: Json) -> None:
            server = holder.get("server")
            if server is not None:
                asyncio.ensure_future(
                    server.respond_error(message["id"], -32601, "not answered")
                )

        server = await AppServer.launch(
            argv,
            cwd=self.host.data_dir,
            env=self.host.child_environment(),
            on_notification=notification,
            on_request=request,
            on_problem=lambda code, text: None,
            on_end=lambda: None,
        )
        holder["server"] = server
        try:
            await server.initialize(package_version())
        except BaseException:
            await self._end_helper(server)
            raise
        return server

    async def _end_helper(self, server: AppServer) -> None:
        with contextlib.suppress(Exception):
            await server.process.stop(grace=self._exit_grace)

    @contextlib.asynccontextmanager
    async def _short(self) -> AsyncIterator[AppServer]:
        server = self._login_server
        if server is not None and not server.output_ended.is_set():
            # the sign-in's process answers too: it stays until the sign-in completes and
            # no read is using it
            self._login_users += 1
            try:
                yield server
            finally:
                self._login_users -= 1
                await self._end_retired()
            return
        server = await self._helper()
        try:
            yield server
        finally:
            await self._end_helper(server)

    async def _end_retired(self) -> None:
        """End the processes of sign-ins that are over, unless a read is still using them."""
        if self._login_users:
            return  # the last read to let go does it
        retired, self._retired = self._retired, []
        for server in retired:
            await self._end_helper(server)

    async def _ask(
        self,
        server: AppServer,
        method: str,
        params: Json,
        *,
        secrets: tuple[str, ...] = (),
    ) -> Json:
        """A request of a short-lived process. What Codex says in an error is scrubbed, with
        ``secrets`` (the key of an API-key sign-in) among what is removed."""
        try:
            return await server.request(method, params, timeout=HELPER_TIMEOUT)
        except RpcError as error:
            said = Scrubber(secrets).text(error.message)
            raise AdapterError(f"Codex refused {method}: {said}") from error
        except (RpcClosed, TimeoutError) as error:
            raise AdapterError(f"Codex did not answer {method}") from error

    async def auth_status(self) -> AuthStatus:
        async with self._short() as server:
            result = await self._ask(server, "account/read", {"refreshToken": False})
        account = result.get("account")
        scrub = Scrubber()
        raw = scrub(result)
        pending = self._login["login_id"] if self._login else None
        common: Json = {
            "sign_in_pending": pending,
            "error": self._login_error,
            "how_to_sign_in": None,
            "raw": raw,
        }
        if not isinstance(account, dict):
            return AuthStatus(
                state="signed-out", method=None, subscription=None, plan=None, **common
            )
        method = account.get("type")
        return AuthStatus(
            state="signed-in",
            method=str(method) if method else None,
            subscription=method == "chatgpt",
            plan=str(account["planType"]) if account.get("planType") else None,
            **common,
        )

    async def sign_in(self, method: str, api_key: SecretStr | None = None) -> Json:
        if method not in SIGN_IN_METHODS:
            raise AdapterError(f"Codex has no sign-in method {method!r}")
        if method == "apiKey" and api_key is None:
            raise AdapterError("an API key sign-in needs the key")
        if self._login is not None:
            raise AdapterError("a sign-in is already waiting; cancel it first")
        server = await self._helper()
        params: Json = {"type": method}
        if method == "apiKey":
            assert api_key is not None
            params["apiKey"] = api_key.get_secret_value()
        try:
            result = await self._ask(
                server,
                "account/login/start",
                params,
                secrets=(api_key.get_secret_value(),) if api_key else (),
            )
        except BaseException:
            await self._end_helper(server)
            raise
        self._login_error = None
        login_id = result.get("loginId")
        if method == "apiKey" or not login_id:
            # an API key is kept by Codex at once; `completed` comes right after
            self._login = {"login_id": str(login_id) if login_id else "api-key"}
        else:
            self._login = {"login_id": str(login_id)}
        self._login_server = server
        answer: Json = {"login_id": self._login["login_id"], "method": method}
        for key, name in (
            ("authUrl", "auth_url"),
            ("verificationUrl", "verification_url"),
            ("userCode", "user_code"),
        ):
            if key in result:
                answer[name] = result[key]
        return answer

    def _login_completed(self, params: Json) -> None:
        if not self._login:
            return
        self._login_error = (
            None
            if params.get("success")
            else Scrubber().text(str(params.get("error") or "cancelled"))
        )
        self._login = None
        server, self._login_server = self._login_server, None
        if server is not None:
            self._retired.append(server)
            asyncio.ensure_future(self._end_retired())

    async def sign_out(self) -> None:
        """Cancel a pending sign-in, else sign out (ADR 0002, section 4)."""
        if self._login is not None and self._login_server is not None:
            # the cancel makes the runtime say that the sign-in completed, before it answers:
            # the process is this call's until it has the answer
            login_id, server = self._login["login_id"], self._login_server
            self._login_users += 1
            try:
                await self._ask(server, "account/login/cancel", {"loginId": login_id})
            finally:
                self._login_users -= 1
                await self._end_retired()
            return
        async with self._short() as server:
            await self._ask(server, "account/logout", {})

    async def list_models(self) -> list[ModelOption]:
        models: list[ModelOption] = []
        async with self._short() as server:
            cursor: str | None = None
            while True:
                params: Json = {"cursor": cursor} if cursor else {}
                page = await self._ask(server, "model/list", params)
                for model in page.get("data") or []:
                    if not isinstance(model, dict) or model.get("hidden"):
                        continue
                    efforts = [
                        str(option["reasoningEffort"])
                        for option in model.get("supportedReasoningEfforts") or []
                        if isinstance(option, dict) and option.get("reasoningEffort")
                    ]
                    models.append(
                        ModelOption(
                            id=str(model.get("id") or model.get("model")),
                            label=str(model.get("displayName") or model.get("id")),
                            default=bool(model.get("isDefault")),
                            reasoning_efforts=efforts,
                            raw=Scrubber()(model),
                        )
                    )
                cursor = page.get("nextCursor")
                if not cursor:
                    break
        return models

    async def native_sessions(self, working_directory: Path) -> list[Json]:
        async with self._short() as server:
            result = await self._ask(
                server, "thread/list", {"cwd": str(working_directory)}
            )
        return [
            {
                "native_id": thread.get("id"),
                "title": thread.get("name") or thread.get("preview"),
                "created_at": thread.get("createdAt"),
                "updated_at": thread.get("updatedAt"),
                "working_directory": thread.get("cwd"),
                "model": thread.get("model"),
            }
            for thread in result.get("data") or []
            if isinstance(thread, dict)
        ]

    # ---- sessions ---------------------------------------------------------------

    async def recover(self) -> CleanupReport:
        """End what the previous service left (ADR 0002, section 3). Runs once, before the first session."""
        async with self._recovery:
            if self._recovered is None:
                self._recovered = await self.registry.end_left_by_previous_service(
                    grace=self._exit_grace
                )
                await asyncio.to_thread(self.threads.sweep)  # marks past their keep
            return self._recovered

    async def start(self, spec: SessionSpec, secrets: SessionSecrets) -> SessionInfo:
        return await self._open("start", None, spec, secrets)

    async def resume(
        self, native_id: str, spec: SessionSpec, secrets: SessionSecrets
    ) -> SessionInfo:
        return await self._open("resume", native_id, spec, secrets)

    async def fork(
        self, native_id: str, spec: SessionSpec, secrets: SessionSecrets
    ) -> SessionInfo:
        return await self._open("fork", native_id, spec, secrets)

    async def _open(
        self,
        mode: Any,
        native_id: str | None,
        spec: SessionSpec,
        secrets: SessionSecrets,
    ) -> SessionInfo:
        await self._check_spec(spec)
        codex = await self._install(spec.working_directory)
        await self.recover()
        session_id = f"codex-{uuid.uuid4().hex[:12]}"
        scrub = Scrubber(_secret_values(secrets))
        ctx = Context(
            codex=codex,
            prefix=self._prefix,
            host=self.host,
            registry=self.registry,
            threads=self.threads,
            version=package_version(),
            clock=self._clock,
            temp_root=self._temp_root,
            interrupt_grace=self._interrupt_grace,
            exit_grace=self._exit_grace,
            tool_timeout=self._tool_timeout,
            request_timeout=self._request_timeout,
        )
        session = CodexSession(ctx, session_id, spec, scrub, native_id=native_id or "")
        self._sessions[session_id] = session
        try:
            return await session.open(mode, native_id)
        except BaseException:
            self._sessions.pop(session_id, None)
            raise

    async def _check_spec(self, spec: SessionSpec) -> None:
        if not spec.working_directory.is_absolute():
            raise AdapterError("the working directory is the project root, absolute")
        await self._check_policy(spec.policy)

    async def _check_policy(self, policy: ExecutionPolicy) -> None:
        """Section 7: ``project`` and ``full`` only where this system reports them."""
        caps = await self.capabilities()
        if policy.network == "allowlist" and not caps.network_allowlist:
            raise AdapterError("Codex has no per-domain network allow-list")
        if policy.preset == "project" and not caps.project_preset:
            raise AdapterError("the project preset is not available on this system")
        if policy.preset == "full" and not caps.full_preset:
            raise AdapterError("the full preset is not available on this system")

    def _session(self, session_id: str) -> CodexSession:
        try:
            return self._sessions[session_id]
        except KeyError:
            raise UnknownSessionError(f"no open session {session_id!r}") from None

    async def close(self, session_id: str) -> None:
        session = self._session(session_id)
        await session.close()
        self._sessions.pop(session_id, None)

    # ---- turns ------------------------------------------------------------------

    async def send(self, session_id: str, turn: PreparedTurn) -> str:
        return await self._session(session_id).send(turn)

    async def interrupt(self, session_id: str) -> None:
        await self._session(session_id).interrupt()

    async def reply(self, reply: ApprovalReply) -> None:
        for session in self._sessions.values():
            if reply.approval_id in session.pending:
                await session.reply(reply)
                return
        raise UnknownApprovalError(f"no request {reply.approval_id!r} is pending")

    async def configure(
        self,
        session_id: str,
        *,
        model: str | None = None,
        reasoning_effort: str | None = None,
        policy: ExecutionPolicy | None = None,
    ) -> None:
        session = self._session(session_id)
        if policy is not None:
            await self._check_policy(policy)
        session.configure(model=model, reasoning_effort=reasoning_effort, policy=policy)

    async def call(self, session_id: str | None, feature: str, params: Json) -> Json:
        if session_id is not None:
            self._session(session_id)
        # Capabilities.features names what call() takes. Review and compaction are A08's.
        raise AdapterError(f"Codex has no feature {feature!r} here")

    def events(self, session_id: str) -> AsyncIterator[BridgeEvent]:
        return self._session(session_id).events()


# What was seen on this system (ADR 0002, section 7): a flag is True only where the issue
# that owns it ran the test. A04 ran both on macOS against Codex 0.160.1 (the page
# docs/development/agent-runtimes.md has the table). They are module constants so that a
# test can set them.
PROJECT_PRESET_TESTED = True
FULL_PRESET_TESTED = True


def _secret_values(secrets: SessionSecrets) -> list[str]:
    values = [secrets.session_token.get_secret_value()]
    values += [v.get_secret_value() for v in secrets.credentials.values()]
    values += [v.get_secret_value() for v in secrets.server_secrets.values()]
    return values
