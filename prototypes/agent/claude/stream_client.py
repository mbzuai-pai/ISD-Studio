"""A client for one long-lived `claude -p --input-format stream-json` process.

The process runs in its own process group. Output lines are read by one task and
timestamped on arrival; control responses are matched to their requests; every line in
either direction can be recorded to a JSONL log. The per-turn `--resume` fallback is
`run_one_turn`. Nothing here decides what a message means: `event_map.py` does.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import signal
import subprocess
import sys
import time
import uuid
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

Json = dict[str, Any]

# Claude's `init` line carries every tool and slash command; the default limit is 64 KiB.
LINE_LIMIT = 32 * 1024 * 1024


class ControlError(RuntimeError):
    """A control request was answered with `subtype: "error"`."""

    def __init__(self, message: str, response: Json) -> None:
        super().__init__(message)
        self.response = response


@dataclass
class StreamMessage:
    raw: Json
    t_ns: int  # time.monotonic_ns() when the line was read
    line: str = ""

    @property
    def type(self) -> str:
        return str(self.raw.get("type"))

    @property
    def subtype(self) -> str | None:
        value = self.raw.get("subtype")
        return None if value is None else str(value)


@dataclass
class SessionSpec:
    """Every flag of `claude` that changes behaviour, passed explicitly (ADR 0002, section 7)."""

    cwd: Path
    executable: list[str]  # ["/path/to/claude"], or [python, fake_claude.py] for replay
    model: str | None = None
    effort: str | None = None
    permission_mode: str = "default"
    settings_file: Path | None = None
    setting_sources: str | None = (
        "project,local"  # without "user": Studio configuration only
    )
    mcp_config: Path | None = None
    strict_mcp_config: bool = True
    allowed_tools: list[str] = field(default_factory=list)
    disallowed_tools: list[str] = field(default_factory=list)
    permission_prompt_tool: str | None = None
    permission_prompts: str | None = None  # "host" (the CLI's default) or "none"
    include_hook_events: bool = False
    system_prompt_snapshot: str | None = None  # "on" (the CLI's default) or "off"
    append_system_prompt: str | None = None
    add_dirs: list[Path] = field(default_factory=list)
    session_id: str | None = None  # a new session with this ID
    resume: str | None = None
    fork_session: bool = False
    partial_messages: bool = True
    replay_user_messages: bool = True
    bare: bool = False
    extra: list[str] = field(default_factory=list)


def build_argv(spec: SessionSpec) -> list[str]:
    """The argument vector for a stream-JSON session. Never a positional prompt."""
    argv = [
        *spec.executable,
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
    ]
    if spec.partial_messages:
        argv.append("--include-partial-messages")
    if spec.replay_user_messages:
        argv.append("--replay-user-messages")
    if spec.resume:
        argv += ["--resume", spec.resume]
        if spec.fork_session:
            argv.append("--fork-session")
    elif spec.session_id:
        argv += ["--session-id", spec.session_id]
    if spec.model:
        argv += ["--model", spec.model]
    if spec.effort:
        argv += ["--effort", spec.effort]
    argv += ["--permission-mode", spec.permission_mode]
    if spec.settings_file:
        argv += ["--settings", str(spec.settings_file)]
    if spec.setting_sources is not None:
        argv += ["--setting-sources", spec.setting_sources]
    if spec.mcp_config:
        argv += ["--mcp-config", str(spec.mcp_config)]
    if spec.strict_mcp_config:
        argv.append("--strict-mcp-config")
    for tool in spec.allowed_tools:
        argv += ["--allowedTools", tool]
    for tool in spec.disallowed_tools:
        argv += ["--disallowedTools", tool]
    if spec.permission_prompt_tool:
        argv += ["--permission-prompt-tool", spec.permission_prompt_tool]
    if spec.permission_prompts:
        argv += ["--permission-prompts", spec.permission_prompts]
    if spec.include_hook_events:
        argv.append("--include-hook-events")
    if spec.system_prompt_snapshot:
        argv += ["--system-prompt-snapshot", spec.system_prompt_snapshot]
    if spec.append_system_prompt:
        argv += ["--append-system-prompt", spec.append_system_prompt]
    for folder in spec.add_dirs:
        argv += ["--add-dir", str(folder)]
    if spec.bare:
        argv.append("--bare")
    argv += spec.extra
    return argv


def user_message(text: str, message_id: str | None = None) -> Json:
    """One stdin line, in the shape of the Agent SDK's `SDKUserMessage`."""
    line: Json = {
        "type": "user",
        "message": {"role": "user", "content": [{"type": "text", "text": text}]},
    }
    if message_id:
        line["uuid"] = message_id
    return line


class ClaudeProcess:
    """One child process, its stdio and its process group."""

    def __init__(
        self,
        argv: list[str],
        *,
        env: Mapping[str, str],
        cwd: Path,
        log_path: Path | None = None,
    ) -> None:
        self.argv = argv
        self.env = dict(env)
        self.cwd = cwd
        self.log_path = log_path
        self.proc: asyncio.subprocess.Process | None = None
        self.messages: asyncio.Queue[StreamMessage | None] = asyncio.Queue()
        self.seen: list[StreamMessage] = []
        self.sent: list[str] = []
        self.stderr_lines: list[str] = []
        self.unparsed: list[str] = []
        self.started_ns = 0
        self._pending: dict[str, asyncio.Future[Json]] = {}
        self._tasks: list[asyncio.Task[None]] = []
        self._log: Any = None

    # -- lifecycle ---------------------------------------------------------------

    async def start(self) -> None:
        if self.log_path:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            self._log = self.log_path.open("w", encoding="utf-8")
        self.started_ns = time.monotonic_ns()
        # A new session makes the child the leader of its own process group, so a
        # signal to the group also reaches the commands and MCP servers it started.
        self.proc = await asyncio.create_subprocess_exec(
            *self.argv,
            cwd=self.cwd,
            env=self.env,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
            limit=LINE_LIMIT,
        )
        self._tasks = [
            asyncio.create_task(self._read_stdout()),
            asyncio.create_task(self._read_stderr()),
        ]

    @property
    def pid(self) -> int:
        assert self.proc is not None
        return self.proc.pid

    @property
    def returncode(self) -> int | None:
        return None if self.proc is None else self.proc.returncode

    @property
    def stderr_text(self) -> str:
        return "\n".join(self.stderr_lines)

    def _record(self, direction: str, line: str) -> None:
        if self._log is not None:
            at = (time.monotonic_ns() - self.started_ns) / 1e9
            self._log.write(
                json.dumps({"t": round(at, 4), "dir": direction, "line": line}) + "\n"
            )
            self._log.flush()

    async def _read_stdout(self) -> None:
        assert self.proc is not None and self.proc.stdout is not None
        try:
            while True:
                raw = await self.proc.stdout.readline()
                if not raw:
                    break
                text = raw.decode("utf-8", errors="replace").rstrip("\n")
                self._record("out", text)
                try:
                    parsed = json.loads(text)
                except json.JSONDecodeError:
                    self.unparsed.append(text)
                    continue
                if not isinstance(parsed, dict):
                    self.unparsed.append(text)
                    continue
                message = StreamMessage(parsed, time.monotonic_ns(), text)
                if message.type == "control_response":
                    self._resolve(message)
                self.seen.append(message)
                await self.messages.put(message)
        finally:
            await self.messages.put(None)
            for future in self._pending.values():
                if not future.done():
                    future.set_exception(
                        ConnectionError("claude ended before it answered")
                    )

    async def _read_stderr(self) -> None:
        assert self.proc is not None and self.proc.stderr is not None
        while True:
            raw = await self.proc.stderr.readline()
            if not raw:
                break
            text = raw.decode("utf-8", errors="replace").rstrip("\n")
            self._record("err", text)
            self.stderr_lines.append(text)

    def _resolve(self, message: StreamMessage) -> None:
        body = message.raw.get("response")
        if not isinstance(body, dict):
            return
        future = self._pending.pop(str(body.get("request_id")), None)
        if future is not None and not future.done():
            future.set_result(body)

    # -- input -------------------------------------------------------------------

    async def send_line(self, payload: Json) -> None:
        assert self.proc is not None and self.proc.stdin is not None
        text = json.dumps(payload, separators=(",", ":"))
        self.sent.append(text)
        self._record("in", text)
        self.proc.stdin.write(text.encode("utf-8") + b"\n")
        await self.proc.stdin.drain()

    async def send_user(self, text: str, message_id: str | None = None) -> str:
        """Write one user message; the returned UUID joins it to the events that follow."""
        message_id = message_id or str(uuid.uuid4())
        await self.send_line(user_message(text, message_id))
        return message_id

    async def control(self, request: Json, timeout: float = 30.0) -> Json:
        """Send a control request and return the `response` payload of its answer."""
        request_id = f"isd-{uuid.uuid4().hex[:12]}"
        loop = asyncio.get_running_loop()
        future: asyncio.Future[Json] = loop.create_future()
        self._pending[request_id] = future
        await self.send_line(
            {"type": "control_request", "request_id": request_id, "request": request}
        )
        body = await asyncio.wait_for(future, timeout)
        if body.get("subtype") == "error":
            raise ControlError(str(body.get("error")), body)
        payload = body.get("response")
        return payload if isinstance(payload, dict) else {}

    async def answer_control_request(self, request_id: str, response: Json) -> None:
        """Answer a request the CLI made of us (for example `can_use_tool`)."""
        await self.send_line(
            {
                "type": "control_response",
                "response": {
                    "subtype": "success",
                    "request_id": request_id,
                    "response": response,
                },
            }
        )

    async def interrupt(
        self, *, cancel_queued: bool = False, timeout: float = 30.0
    ) -> Json:
        """The documented interrupt control request; returns its receipt."""
        request: Json = {"subtype": "interrupt"}
        if cancel_queued:
            request["cancel_queued"] = True
        return await self.control(request, timeout)

    async def close_stdin(self) -> None:
        assert self.proc is not None and self.proc.stdin is not None
        if not self.proc.stdin.is_closing():
            self.proc.stdin.close()
            with contextlib.suppress(ConnectionError, BrokenPipeError):
                await self.proc.stdin.wait_closed()

    # -- output ------------------------------------------------------------------

    async def next_message(self, timeout: float | None = None) -> StreamMessage | None:
        """The next line, or None when the process closed stdout."""
        if timeout is None:
            return await self.messages.get()
        return await asyncio.wait_for(self.messages.get(), timeout)

    async def read_until(
        self,
        stop: Callable[[StreamMessage], bool],
        timeout: float,
        on_message: Callable[[StreamMessage], Awaitable[None]] | None = None,
    ) -> list[StreamMessage]:
        """Collect messages through the first one `stop` accepts. Raises on timeout or EOF."""
        collected: list[StreamMessage] = []
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("no matching message in time")
            message = await self.next_message(remaining)
            if message is None:
                raise EOFError("claude closed its output")
            collected.append(message)
            if on_message is not None:
                await on_message(message)
            if stop(message):
                return collected

    # -- signals and exit --------------------------------------------------------

    def send_signal(self, sig: int, *, group: bool = False) -> None:
        """Signal the process, or its whole group (the commands and servers it started)."""
        assert self.proc is not None
        if self.proc.returncode is not None and not group:
            return
        if group and sys.platform != "win32":
            # macOS answers EPERM, not ESRCH, when the only members left are zombies.
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(self.proc.pid, sig)
        else:
            with contextlib.suppress(ProcessLookupError):
                self.proc.send_signal(sig)

    async def wait(self, timeout: float | None = None) -> int:
        assert self.proc is not None
        if timeout is None:
            return await self.proc.wait()
        return await asyncio.wait_for(self.proc.wait(), timeout)

    async def stop(self, grace: float = 5.0) -> int:
        """End stdin, wait, then SIGTERM and SIGKILL the whole group. Returns the exit code.

        Whatever the leader did, nothing of its process group stays behind: a command it
        started can hold the pipes open and outlive it.
        """
        assert self.proc is not None
        try:
            with contextlib.suppress(Exception):
                await self.close_stdin()
            code: int | None = None
            try:
                code = await self.wait(grace)
            except TimeoutError:
                pass
            for number in (signal.SIGTERM, signal.SIGKILL):
                if code is not None and not group_alive(self.proc.pid):
                    break
                self.send_signal(number, group=True)
                deadline = time.monotonic() + grace
                while group_alive(self.proc.pid) and time.monotonic() < deadline:
                    await asyncio.sleep(0.05)
                if code is None and self.proc.returncode is not None:
                    code = self.proc.returncode
            if code is not None:
                return code
            return (
                -signal.SIGKILL
                if self.proc.returncode is None
                else self.proc.returncode
            )
        finally:
            self.send_signal(signal.SIGKILL, group=True)
            await self.aclose()

    async def aclose(self) -> None:
        for task in self._tasks:
            if not task.done():
                with contextlib.suppress(asyncio.TimeoutError, asyncio.CancelledError):
                    await asyncio.wait_for(task, 2.0)
        if self._log is not None:
            self._log.close()
            self._log = None


def group_alive(pgid: int) -> bool:
    """True while a process that is not a zombie is left in the group.

    `killpg(pgid, 0)` is not enough on macOS: it answers EPERM while only zombies
    are left, which looks like a live group.
    """
    out = subprocess.run(
        ["ps", "-A", "-o", "pgid=,stat="], check=False, capture_output=True, text=True
    ).stdout
    for line in out.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[0] == str(pgid) and not parts[1].startswith("Z"):
            return True
    return False


async def run_one_turn(
    spec: SessionSpec,
    env: Mapping[str, str],
    text: str,
    *,
    message_id: str | None = None,
    timeout: float = 120.0,
    log_path: Path | None = None,
) -> tuple[list[StreamMessage], int]:
    """The per-turn fallback: one process, one message, `--resume` for the next turn.

    The caller sets `spec.session_id` for the first turn and `spec.resume` afterwards.
    Returns every message and the exit code.
    """
    client = ClaudeProcess(build_argv(spec), env=env, cwd=spec.cwd, log_path=log_path)
    await client.start()
    try:
        await client.send_user(text, message_id)
        await client.close_stdin()
        collected: list[StreamMessage] = []
        while True:
            message = await client.next_message(timeout)
            if message is None:
                break
            collected.append(message)
        code = await client.wait(10.0)
    finally:
        await client.stop(2.0)
    return collected, code
