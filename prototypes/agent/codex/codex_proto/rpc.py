"""A JSON-RPC client for ``codex app-server`` over stdio (prototype A02).

The wire format is JSON-RPC 2.0 without the ``jsonrpc`` field, one object per line.
The client starts the server in its own process group, records every message in
both directions, hands server requests (approvals) to a callback and refuses
methods that could change the owner's sign-in or configuration.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import signal
import subprocess
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from codex_proto import env
from codex_proto.names import PROCESS_NAMES, Labels

Json = dict[str, Any]

# Methods the prototype may call. Anything else raises GuardError before it is sent.
ALLOWED_METHODS = frozenset(
    {
        "initialize",
        "model/list",
        "account/read",
        "account/rateLimits/read",
        "config/read",
        "configRequirements/read",
        "thread/start",
        "thread/resume",
        "thread/fork",
        "thread/list",
        "thread/loaded/list",
        "thread/read",
        "thread/turns/list",
        "thread/unsubscribe",
        "thread/compact/start",
        "turn/start",
        "turn/steer",
        "turn/interrupt",
        "mcpServerStatus/list",
        "mcpServer/tool/call",
        "command/exec",
        "command/exec/terminate",
    }
)

# Sign-in methods. They run only against a Codex home that is empty and not signed in.
AUTH_METHODS = frozenset(
    {"account/login/start", "account/login/cancel", "account/logout"}
)

TEST_HOME_VARIABLE = env.TEST_HOME_VARIABLE


class GuardError(RuntimeError):
    """A call the client refuses to make."""


class RpcError(RuntimeError):
    def __init__(self, method: str, error: Json) -> None:
        super().__init__(f"{method}: {error.get('message', error)}")
        self.method = method
        self.error = error


ServerRequestHandler = Callable[[str, Json], Awaitable[Json | RpcError]]


def _is_test_home(codex_home: Path | None) -> bool:
    """True only for the configured test home that carries this harness's marker."""
    return env.is_test_home(codex_home)


@dataclass
class Recorder:
    """Writes every message to a JSONL file, with direction and milliseconds since start."""

    path: Path | None
    t0: float = field(default_factory=time.monotonic)
    messages: list[Json] = field(default_factory=list)

    def add(self, direction: str, message: Json) -> None:
        entry = {
            "dir": direction,
            "t_ms": round((time.monotonic() - self.t0) * 1000, 2),
            "msg": message,
        }
        self.messages.append(entry)
        if self.path is not None:
            with self.path.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


class AppServer:
    """One ``codex app-server`` process and its JSON-RPC connection."""

    def __init__(
        self,
        *,
        codex: str,
        cwd: Path,
        stderr_path: Path,
        codex_home: Path | None = None,
        config_overrides: Sequence[str] = (),
        record_path: Path | None = None,
        env: dict[str, str] | None = None,
        on_server_request: ServerRequestHandler | None = None,
        extra_args: Sequence[str] = (),
    ) -> None:
        self.codex = codex
        self.cwd = cwd
        self.stderr_path = stderr_path
        self.codex_home = codex_home
        self.config_overrides = list(config_overrides)
        if record_path is not None:
            record_path.parent.mkdir(parents=True, exist_ok=True)
            record_path.write_text("")  # a recording is one run
        self.recorder = Recorder(record_path)
        self.env = dict(os.environ if env is None else env)
        if codex_home is not None:
            self.env["CODEX_HOME"] = str(codex_home)
        elif env is None and "CODEX_HOME" in self.env:
            self.codex_home = Path(self.env["CODEX_HOME"])
        self.on_server_request = on_server_request
        self.extra_args = list(extra_args)
        self.proc: asyncio.subprocess.Process | None = None
        self._next_id = 1
        self._pending: dict[int, tuple[str, asyncio.Future[Json]]] = {}
        self._reader: asyncio.Task[None] | None = None
        self.seen: list[Json] = []  # every notification, in arrival order
        self.listeners: list[
            Callable[[Json], None]
        ] = []  # called as each notification arrives
        self._arrived = asyncio.Condition()
        self.server_requests: list[Json] = []
        self.spawned_at = 0.0
        self.ready_at = 0.0
        self.stdout_closed = asyncio.Event()
        self.init_result: Json = {}

    # -- lifecycle -----------------------------------------------------------------

    @property
    def pid(self) -> int:
        assert self.proc is not None
        return self.proc.pid

    async def start(self) -> None:
        args = [self.codex, "app-server"]
        for override in self.config_overrides:
            args += ["-c", override]
        args += list(self.extra_args)
        args += ["--listen", "stdio://"]
        self.stderr_path.parent.mkdir(parents=True, exist_ok=True)
        stderr = self.stderr_path.open("ab")
        self.spawned_at = time.monotonic()
        self.proc = await asyncio.create_subprocess_exec(
            *args,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=stderr,
            cwd=str(self.cwd),
            env=self.env,
            start_new_session=True,  # its own process group: killpg stops its commands too
            limit=64 * 1024 * 1024,
        )
        stderr.close()
        self._reader = asyncio.create_task(self._read_loop())

    async def initialize(
        self,
        *,
        name: str = "isd_studio",
        version: str = "0.0.0-a02",
        capabilities: Json | None = None,
    ) -> Json:
        """``initialize``. ``capabilities`` stay unset unless a test needs one (never ``experimentalApi``)."""
        params: Json = {
            "clientInfo": {"name": name, "title": "ISD Studio", "version": version}
        }
        if capabilities:
            assert not capabilities.get("experimentalApi"), (
                "the prototype never opts into the experimental API"
            )
            params["capabilities"] = capabilities
        result = await self.request("initialize", params)
        self.ready_at = time.monotonic()
        self.notify("initialized")
        self.init_result = result
        return result

    async def close(self, grace: float = 3.0) -> int | None:
        """Stop the process group: SIGTERM, then SIGKILL after ``grace`` seconds."""
        proc = self.proc
        if proc is None:
            return None
        if proc.returncode is None:
            with contextlib.suppress(OSError):
                if proc.stdin is not None:
                    proc.stdin.close()
            self.kill_group(signal.SIGTERM)
            try:
                await asyncio.wait_for(proc.wait(), grace)
            except TimeoutError:
                self.kill_group(signal.SIGKILL)
                await proc.wait()
        if self._reader is not None:
            self._reader.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._reader
        return proc.returncode

    def kill_group(self, sig: signal.Signals) -> None:
        proc = self.proc
        if proc is None:
            return
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            pass

    # -- messages ------------------------------------------------------------------

    def _check(self, method: str) -> None:
        if method in AUTH_METHODS:
            if not _is_test_home(self.codex_home):
                raise GuardError(
                    f"{method} is refused: CODEX_HOME is not the test home named by "
                    f"{TEST_HOME_VARIABLE} with this harness's marker"
                )
        elif method not in ALLOWED_METHODS:
            raise GuardError(f"{method} is not on the prototype's allow-list")

    def _send(self, message: Json) -> None:
        assert self.proc is not None and self.proc.stdin is not None
        self.recorder.add("out", message)
        self.proc.stdin.write((json.dumps(message, ensure_ascii=False) + "\n").encode())

    def notify(self, method: str, params: Json | None = None) -> None:
        message: Json = {"method": method}
        if params is not None:
            message["params"] = params
        self._send(message)

    async def request(
        self, method: str, params: Json | None = None, *, timeout: float = 60.0
    ) -> Json:
        self._check(method)
        request_id = self._next_id
        self._next_id += 1
        future: asyncio.Future[Json] = asyncio.get_running_loop().create_future()
        self._pending[request_id] = (method, future)
        message: Json = {"id": request_id, "method": method}
        if params is not None:
            message["params"] = params
        self._send(message)
        return await asyncio.wait_for(future, timeout)

    async def _read_loop(self) -> None:
        assert self.proc is not None and self.proc.stdout is not None
        try:
            while True:
                line = await self.proc.stdout.readline()
                if not line:
                    break
                try:
                    message = json.loads(line)
                except json.JSONDecodeError:
                    message = {"unparsed": line.decode(errors="replace")}
                    self.recorder.add("in", message)
                    continue
                self.recorder.add("in", message)
                await self._dispatch(message)
        finally:
            self.stdout_closed.set()
            for method, future in self._pending.values():
                if not future.done():
                    future.set_exception(
                        ConnectionError(f"app-server closed during {method}")
                    )

    async def _dispatch(self, message: Json) -> None:
        if "method" in message and "id" in message:
            self.server_requests.append(message)
            asyncio.create_task(self._answer(message))
        elif "method" in message:
            self.seen.append(message)
            for listener in self.listeners:
                listener(message)
            async with self._arrived:
                self._arrived.notify_all()
        elif "id" in message:
            entry = self._pending.pop(message["id"], None)
            if entry is None:
                return
            method, future = entry
            if future.done():
                return
            if "error" in message:
                future.set_exception(RpcError(method, message["error"]))
            else:
                future.set_result(message.get("result") or {})

    async def _answer(self, message: Json) -> None:
        method = message["method"]
        params = message.get("params") or {}
        outcome: Json | RpcError
        if self.on_server_request is None:
            outcome = RpcError(method, {"code": -32601, "message": "no handler"})
        else:
            try:
                outcome = await self.on_server_request(method, params)
            except Exception as exc:  # noqa: BLE001 - a failing handler must not leave the request open
                outcome = RpcError(method, {"code": -32603, "message": str(exc)})
        if self.proc is None or self.proc.returncode is not None:
            return
        if isinstance(outcome, RpcError):
            reply: Json = {"id": message["id"], "error": outcome.error}
        else:
            reply = {"id": message["id"], "result": outcome}
        with contextlib.suppress(OSError, ValueError):
            self._send(reply)

    # -- waiting -------------------------------------------------------------------

    async def wait_notification(
        self, predicate: Callable[[Json], bool], timeout: float = 120.0, start: int = 0
    ) -> Json:
        """Wait for the first notification at or after index ``start`` that satisfies ``predicate``.

        Several tasks may wait at once; each looks through ``seen`` for itself.
        """
        index = start
        async with asyncio.timeout(timeout):
            while True:
                while index < len(self.seen):
                    message = self.seen[index]
                    index += 1
                    if predicate(message):
                        return message
                async with self._arrived:
                    if index >= len(self.seen):
                        await self._arrived.wait()

    def count_method(self, method: str) -> int:
        return sum(1 for m in self.seen if m.get("method") == method)


def process_table() -> list[tuple[int, int, int, str]]:
    """(pid, ppid, rss in KiB, command name) for every process, from ``ps``."""
    out = subprocess.run(
        ["ps", "-axo", "pid=,ppid=,rss=,comm="],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    rows: list[tuple[int, int, int, str]] = []
    for line in out.splitlines():
        parts = line.split(None, 3)
        if len(parts) == 4:
            rows.append((int(parts[0]), int(parts[1]), int(parts[2]), parts[3]))
    return rows


def tree_rss_kib(root_pid: int) -> tuple[int, int]:
    """Resident memory of a process and its descendants in KiB, and how many processes."""
    rows = process_table()
    children: dict[int, list[int]] = {}
    rss: dict[int, int] = {}
    for pid, ppid, kib, _ in rows:
        children.setdefault(ppid, []).append(pid)
        rss[pid] = kib
    total, count, stack = 0, 0, [root_pid]
    while stack:
        pid = stack.pop()
        if pid in rss:
            total += rss[pid]
            count += 1
        stack.extend(children.get(pid, []))
    return total, count


def tree_processes(root_pid: int) -> list[tuple[int, int, str]]:
    """(pid, rss in KiB, name) for a process and its descendants.

    The name is ``codex`` or ``isd`` for those two and ``child-N`` for every other process, so
    that nothing built from this list can carry the name of a program on the machine.
    """
    rows = process_table()
    children: dict[int, list[int]] = {}
    info: dict[int, tuple[int, str]] = {}
    for pid, ppid, kib, comm in rows:
        children.setdefault(ppid, []).append(pid)
        info[pid] = (kib, comm.rsplit("/", 1)[-1])
    label = Labels("child-", PROCESS_NAMES)
    out: list[tuple[int, int, str]] = []
    stack = [root_pid]
    while stack:
        pid = stack.pop()
        if pid in info:
            out.append((pid, info[pid][0], label(info[pid][1])))
        stack.extend(children.get(pid, []))
    return out


def group_members(pgid: int) -> list[int]:
    """Process IDs still in a process group."""
    out = subprocess.run(
        ["ps", "-axo", "pid=,pgid="], capture_output=True, text=True, check=True
    ).stdout
    return [
        int(a)
        for a, b in (ln.split() for ln in out.splitlines() if ln.strip())
        if int(b) == pgid
    ]
