"""A stand-in for ``codex``: enough of ``codex app-server`` to drive the adapter, scripted.

It is a script, not a recording: the tests of the Codex adapter run it where CI runs them,
on Linux, macOS and Windows, and it never starts a model or touches a Codex home. Its
messages have the shapes A02 recorded for 0.160.1 (``tests/fixtures/agent/codex``).

Everything it needs comes from the environment of the process:

``FAKE_CODEX_STATE``
    A folder the tests own. ``script.jsonl`` holds what the next turns do, one JSON object
    per line (``{"steps": [...]}``); ``threads.json`` is the thread store, so that a new
    process can resume what an earlier one started; ``log.jsonl`` is every request the
    process received and what it did, for the tests to read.
``FAKE_CODEX_IGNORE_TERM``, ``FAKE_CODEX_IGNORE_EOF``, ``FAKE_CODEX_IGNORE_INTERRUPT``
    Make the process ignore ``SIGTERM``, a closed input, or ``turn/interrupt``.
``FAKE_CODEX_NO_REPLY``, ``FAKE_CODEX_NEVER``
    Comma-separated request methods the process never answers: with ``NO_REPLY`` it does
    what the request asks and does not say so (``turn/interrupt`` ends the turn, and the
    caller is not told); with ``NEVER`` it does not even do that (the request is only
    logged). Codex 0.160.1 answers every request, but a stuck app-server would not.
``FAKE_CODEX_NEVER_ONCE``
    Like ``NEVER`` for the first time the methods are asked of any process of the state
    folder, then answered as usual: a request that timed out once, and the next one that is
    answered.
``FAKE_CODEX_LEAVE_COMMANDS``
    On a clean exit (a closed input, ``SIGTERM``) leave the commands it started running:
    the app-server of the review's runs of 0.160.1 did not end a command that had yielded.
``FAKE_CODEX_HELPER``
    Start one helper process in a group of its own when the first thread opens, as Codex
    starts an MCP server (``{"event": "helper"}`` in the log).
``FAKE_CODEX_DEAF_AFTER``
    Comma-separated request methods after which the process reads no more input, so that the
    pipe fills and a write to it waits.
``FAKE_CODEX_SLOW``
    ``method=seconds,...``: answer these requests late.
``FAKE_CODEX_NO_MCP_STATUS``
    Refuse ``mcpServerStatus/list``.
``FAKE_CODEX_NO_SKILLS``
    Not know ``skills/extraRoots/set``, as a Codex from before it: the error is the one
    that 0.160.1 gives for a method it does not know.
``FAKE_CODEX_EPHEMERAL``
    Report each new thread as ephemeral: it is not stored and not resumed.
``FAKE_CODEX_MARKS``
    The folder of the adapter's marks: at each ``turn/start`` the names of the files in it are
    logged (``{"event": "marks"}``), as the process finds them when the request arrives.
``FAKE_CODEX_REFUSE_ONCE``
    Like ``NEVER_ONCE``, but the request is answered with an error and nothing is done.
``FAKE_CODEX_DIE_ON``
    Comma-separated request methods at which the process ends, without doing or answering.
``FAKE_CODEX_LOGIN_ERROR``
    What a cancelled sign-in says in ``account/login/completed``.
``FAKE_CODEX_ECHO_KEY``
    Refuse an API-key sign-in and quote the key in the error.
``FAKE_CODEX_VERSION``
    What ``--version`` prints; the default is the tested release.
``FAKE_CODEX_ACCOUNT``
    ``chatgpt`` (the default), ``none`` for a signed-out home.
``FAKE_CODEX_USER_SERVERS``
    Comma-separated names of MCP servers that the user's own configuration "has".

A ``command`` request (``{"ask": "command"}``) with ``clears_itself`` (seconds) is cleared by
the runtime itself after that long, with ``serverRequest/resolved`` and no answer, and the
command then runs for ``then_run`` seconds.

The steps of a turn: ``notify`` (a notification of the given method and params), ``say``,
``env`` (says the values of the named variables of the process, one a line),
``ask`` (a kind of approval request, then the turn goes on or ends as the answer says),
``abandon_request`` (a command's approval request, and the turn
ends with it unanswered and no ``serverRequest/resolved``), ``stray_response`` (an answer to
a request nobody made), ``line`` (a line on the output, written as it is), ``stderr``
(text on the standard error), ``command`` (a real child in a session of its own, which runs
until the process is closed or its time is up), ``commands`` (several at once), ``hang``,
``fail``, ``pause`` (seconds).

``command_line`` of an ``ask`` for a command is what that command is.

A ``command`` step has the shapes Codex 0.160.1 showed that A02 and A04 had not met (the
review of pull request 174 measured them with a real Codex):

``item_delay``
    Seconds between the command's process starting and its ``item/started``: on 0.160.1 the
    process is there about 85 ms before the item is reported.
``later_group_after``
    Seconds after which the command starts a program of its own in a group of its own.
``outlives_turn``
    The turn ends with the command still running; ``item/completed`` comes later, when the
    command exits, after ``turn/completed`` (a command that yielded).
``ends_on_interrupt``
    ``turn/interrupt`` ends the turn with the command still running and no
    ``item/completed`` for it (the command is not touched by the interrupt).
``holds_output``
    The command keeps the app-server's standard output, so the output does not end while the
    command lives.
``reports_on_stop``
    Asked to exit, the process reports the command's end (``failed``) before it does.
``asks_network``
    A request with ``networkApprovalContext`` comes for the command's item, as Codex 0.160.1
    asks to run a blocked command again: it names no command and no folder (read from its
    source, not run). The child stands for what the command has started.
``asks_proxy``
    The same request under an ID of its own, which is no item's, as the network proxy's
    prompt comes while a command runs (read from its source, not run).
``asks_stdin``
    A request with an ``approvalId`` and ``kind: writeStdin`` comes for the command's item,
    as Codex 0.160.1 asks about input typed into a running command (read from its source,
    not run).
``asks_sub_command``
    The same with ``kind: command``, as it asks about a sub-command of a running command.
``process_id``
    What the item says its ``processId`` is: a string, or false for none. Codex's
    ``processId`` is not an operating-system process ID, and with two commands at once the
    second one's was the lower number; ``commands`` takes one ``process_id`` for each.
"""

import asyncio
import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

Json = dict[str, Any]

STATE = (
    Path(os.environ["FAKE_CODEX_STATE"]) if "FAKE_CODEX_STATE" in os.environ else None
)
VERSION = os.environ.get("FAKE_CODEX_VERSION", "0.160.1")
COUNTER = 0


def log(entry: Json) -> None:
    if STATE is None:
        return
    with (STATE / "log.jsonl").open("a", encoding="utf-8") as handle:
        handle.write(
            json.dumps({"pid": os.getpid(), "time": time.time(), **entry}) + "\n"
        )


def listed(variable: str) -> set[str]:
    """The comma-separated names an environment variable holds."""
    return {name for name in os.environ.get(variable, "").split(",") if name}


def new_id() -> str:
    global COUNTER
    COUNTER += 1
    return f"00000000-0000-4000-8000-{os.getpid() % 1000000:06d}{COUNTER:06d}"


def threads() -> Json:
    if STATE is None or not (STATE / "threads.json").exists():
        return {}
    return json.loads((STATE / "threads.json").read_text())  # type: ignore[no-any-return]


def save_threads(data: Json) -> None:
    if STATE is not None:
        (STATE / "threads.json").write_text(json.dumps(data))


def next_script() -> list[Json] | None:
    """Take the first scripted turn off ``script.jsonl``."""
    if STATE is None:
        return None
    path = STATE / "script.jsonl"
    if not path.exists():
        return None
    lines = [line for line in path.read_text().splitlines() if line.strip()]
    if not lines:
        return None
    path.write_text("".join(line + "\n" for line in lines[1:]))
    return json.loads(lines[0]).get("steps")  # type: ignore[no-any-return]


class Server:
    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop
        self.out_lock = threading.RLock()  # a signal may come while a line is written
        self.at_stop: list[tuple[str, Json]] = []  # ends to report when asked to exit
        self.pending: dict[Any, asyncio.Future[Json]] = {}
        self.turn_task: asyncio.Task[None] | None = None
        self.turn_id: str | None = None
        self.thread_id: str | None = None
        self.interrupted = asyncio.Event()
        self.children: list[subprocess.Popen[bytes]] = []
        self.next_request_id = 0
        self.stopping = False
        self.helper_started = False

    # ---- output -----------------------------------------------------------------

    def write(self, message: Json) -> None:
        line = json.dumps(message, separators=(",", ":")) + "\n"
        with self.out_lock:
            sys.stdout.buffer.write(line.encode())
            sys.stdout.buffer.flush()

    def notify(self, method: str, params: Json) -> None:
        self.write({"method": method, "params": params})

    # ---- lifecycle --------------------------------------------------------------

    def end_children(self) -> None:
        if os.environ.get("FAKE_CODEX_LEAVE_COMMANDS"):
            return  # a clean exit that leaves what it started running
        for child in self.children:
            if child.poll() is None:
                try:
                    if sys.platform == "win32":
                        subprocess.run(
                            ["taskkill", "/PID", str(child.pid), "/T", "/F"],
                            capture_output=True,
                            check=False,
                        )
                    else:
                        os.killpg(child.pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError, OSError):
                    pass

    def stop(self, code: int = 0) -> None:
        if self.stopping:
            return
        self.stopping = True
        log({"event": "stopping", "code": code})
        self.end_children()
        for turn_id, item in self.at_stop:
            self.item(turn_id, {**item, "status": "failed", "exitCode": -9}, False)
        os._exit(code)

    # ---- requests ---------------------------------------------------------------

    async def handle(self, message: Json) -> None:
        if "method" not in message and "id" in message:
            log(
                {
                    "event": "response",
                    "id": message["id"],
                    "error": message.get("error"),
                }
            )
            future = self.pending.pop(message["id"], None)
            if future is not None and not future.done():
                future.set_result(message)
                self.notify(
                    "serverRequest/resolved",
                    {"threadId": self.thread_id, "requestId": message["id"]},
                )
            return
        method = message.get("method")
        params = message.get("params") or {}
        request_id = message.get("id")
        log({"event": "received", "method": method, "params": params})
        if request_id is None:
            return
        marks = os.environ.get("FAKE_CODEX_MARKS")
        if marks and method == "turn/start":
            names = sorted(p.name for p in Path(marks).glob("[!.]*"))
            log({"event": "marks", "names": names})
        if str(method) in listed("FAKE_CODEX_DIE_ON"):
            os._exit(1)
        if str(method) in listed("FAKE_CODEX_REFUSE_ONCE") and STATE is not None:
            marker = STATE / f"refuse-once-{str(method).replace('/', '-')}"
            if not marker.exists():
                marker.write_text("asked")
                self.write(
                    {"id": request_id, "error": {"code": -32600, "message": "refused"}}
                )
                return
        if str(method) in listed("FAKE_CODEX_NEVER"):
            return  # logged, not acted on, not answered
        if str(method) in listed("FAKE_CODEX_NEVER_ONCE") and STATE is not None:
            marker = STATE / f"never-once-{str(method).replace('/', '-')}"
            if not marker.exists():
                marker.write_text("asked")
                return
        slow = dict(
            pair.split("=", 1)
            for pair in os.environ.get("FAKE_CODEX_SLOW", "").split(",")
            if "=" in pair
        )
        if str(method) in slow:
            await asyncio.sleep(float(slow[str(method)]))
        try:
            result = await self.dispatch(str(method), params)
        except RpcFailure as failure:
            self.write(
                {
                    "id": request_id,
                    "error": {"code": failure.code, "message": str(failure)},
                }
            )
            return
        if str(method) in listed("FAKE_CODEX_NO_REPLY"):
            return  # done, not answered
        self.write({"id": request_id, "result": result})

    async def dispatch(self, method: str, params: Json) -> Json:
        if method == "initialize":
            return {
                "userAgent": f"isd_studio/{VERSION} (<platform>)",
                "codexHome": "<home>/.codex",
                "platformFamily": "unix",
                "platformOs": "macos",
            }
        if method == "config/read":
            names = [
                n for n in os.environ.get("FAKE_CODEX_USER_SERVERS", "").split(",") if n
            ]
            return {
                "config": {"mcp_servers": {name: {"command": "x"} for name in names}},
                "layers": [
                    {"name": {"type": "user", "file": "<home>/.codex/config.toml"}}
                ],
                "origins": {},
            }
        if method == "model/list":
            return {
                "data": [
                    {
                        "id": "fake-small",
                        "model": "fake-small",
                        "displayName": "Fake small",
                        "isDefault": True,
                        "hidden": False,
                        "supportedReasoningEfforts": [
                            {"reasoningEffort": "low", "description": "l"},
                            {"reasoningEffort": "high", "description": "h"},
                        ],
                    },
                    {
                        "id": "fake-hidden",
                        "model": "fake-hidden",
                        "displayName": "Hidden",
                        "isDefault": False,
                        "hidden": True,
                        "supportedReasoningEfforts": [],
                    },
                ],
                "nextCursor": None,
            }
        if method == "account/read":
            if os.environ.get("FAKE_CODEX_ACCOUNT", "chatgpt") == "none":
                return {"account": None, "requiresOpenaiAuth": True}
            return {
                "account": {
                    "type": "chatgpt",
                    "email": "user@example.invalid",
                    "planType": "plus",
                },
                "requiresOpenaiAuth": True,
                "workspaceRouting": {"chatgptAccountId": "acct-0000000000000"},
            }
        if method == "account/login/start":
            kind = params.get("type")
            if kind == "chatgpt":
                login = new_id()
                return {
                    "type": "chatgpt",
                    "loginId": login,
                    "authUrl": "https://example.invalid/login",
                }
            if kind == "chatgptDeviceCode":
                login = new_id()
                return {
                    "type": kind,
                    "loginId": login,
                    "verificationUrl": "https://example.invalid/device",
                    "userCode": "ABCD-EFGH",
                }
            if os.environ.get("FAKE_CODEX_ECHO_KEY"):
                # a runtime that refuses a key and quotes it back in the error
                raise RpcFailure(f"cannot use the key {params.get('apiKey')}")
            # an API key: Codex does not check it, and says it is done
            self.loop.call_later(
                0.05,
                self.notify,
                "account/login/completed",
                {"loginId": None, "success": True, "error": None},
            )
            return {"type": "apiKey"}
        if method == "account/login/cancel":
            login_id = params.get("loginId")
            self.loop.call_later(
                0.05,
                self.notify,
                "account/login/completed",
                {
                    "loginId": login_id,
                    "success": False,
                    "error": os.environ.get("FAKE_CODEX_LOGIN_ERROR", "cancelled"),
                },
            )
            return {"status": "canceled"}
        if method == "account/logout":
            return {}
        if method == "mcpServerStatus/list":
            if os.environ.get("FAKE_CODEX_NO_MCP_STATUS"):
                raise RpcFailure("method not found: mcpServerStatus/list", -32601)
            names = ["isd"] + [
                n for n in os.environ.get("FAKE_CODEX_USER_SERVERS", "").split(",") if n
            ]
            return {
                "data": [
                    {"name": name, "runtimeStatus": "connected", "tools": {}}
                    for name in names
                ],
                "nextCursor": None,
            }
        if method == "skills/extraRoots/set":
            if os.environ.get("FAKE_CODEX_NO_SKILLS"):
                raise RpcFailure(f"Invalid request: unknown variant `{method}`", -32600)
            return {}
        if method == "thread/list":
            cwd = params.get("cwd")
            return {
                "data": [
                    {**t, "id": tid}
                    for tid, t in threads().items()
                    # Codex lists a thread that has a record, which it writes at the
                    # thread's first turn (0.160.1)
                    if t.get("rollout") and cwd in (None, t.get("cwd"))
                ],
                "nextCursor": None,
            }
        if method in ("thread/start", "thread/resume", "thread/fork"):
            return self.thread(method, params)
        if method == "turn/start":
            return self.start_turn(params)
        if method == "turn/steer":
            if params.get("expectedTurnId") != self.turn_id:
                raise RpcFailure("expected turn does not match the running turn")
            return {"turnId": self.turn_id}
        if method == "turn/interrupt":
            if self.turn_id is None or params.get("turnId") != self.turn_id:
                raise RpcFailure("turn already ended or not found")
            if os.environ.get("FAKE_CODEX_IGNORE_INTERRUPT"):
                return {}
            self.interrupted.set()
            return {}
        raise RpcFailure(f"method not found: {method}", -32601)

    def thread(self, method: str, params: Json) -> Json:
        store = threads()
        if method == "thread/start":
            thread_id = new_id()
            # Codex 0.160.1 writes a thread's record, its "rollout", at the thread's first
            # turn: a thread that has had none cannot be resumed or forked
            store[thread_id] = {
                "cwd": params.get("cwd"),
                "model": params.get("model"),
                "rollout": False,
            }
        elif method == "thread/resume":
            thread_id = params["threadId"]
            if not store.get(thread_id, {}).get("rollout"):
                raise RpcFailure(f"no rollout found for thread id {thread_id}")
        else:
            source = params["threadId"]
            if not store.get(source, {}).get("rollout"):
                raise RpcFailure(f"no rollout found for thread id {source}")
            thread_id = new_id()
            store[thread_id] = {
                **store[source],
                "forkedFromId": source,
                "rollout": True,  # a fork copies its source's record
            }
        save_threads(store)
        self.thread_id = thread_id
        if os.environ.get("FAKE_CODEX_HELPER") and not self.helper_started:
            self.helper_started = True
            self.spawn(3600, "helper")
        thread = {
            "id": thread_id,
            "cwd": params.get("cwd"),
            "ephemeral": bool(os.environ.get("FAKE_CODEX_EPHEMERAL")),
            "name": None,
            "status": {"type": "idle"},
        }
        self.notify("thread/started", {"thread": thread})
        return {
            "thread": thread,
            "model": params.get("model") or "fake-small",
            "cwd": params.get("cwd"),
            "approvalPolicy": params.get("approvalPolicy"),
            "approvalsReviewer": params.get("approvalsReviewer"),
            "sandbox": {"type": "readOnly"},
        }

    # ---- turns ------------------------------------------------------------------

    def start_turn(self, params: Json) -> Json:
        if self.turn_id is not None:
            raise RpcFailure("a turn is already running")
        text = ""
        for part in params.get("input") or []:
            if part.get("type") == "text":
                text = part.get("text", "")
                break
        steps = next_script() or [{"say": f"echo: {text}"}]
        store = threads()
        if self.thread_id in store and not store[self.thread_id].get("rollout"):
            store[self.thread_id]["rollout"] = True  # written at the first turn
            save_threads(store)
        self.turn_id = new_id()
        self.interrupted = asyncio.Event()
        turn: Json = {
            "id": self.turn_id,
            "items": [],
            "status": "inProgress",
            "error": None,
        }
        self.turn_task = self.loop.create_task(self.play(self.turn_id, steps))
        return {"turn": turn}

    def item(self, turn_id: str, item: Json, started: bool) -> None:
        self.notify(
            "item/started" if started else "item/completed",
            {"threadId": self.thread_id, "turnId": turn_id, "item": item},
        )

    async def play(self, turn_id: str, steps: list[Json]) -> None:
        # a pause so that the response to turn/start goes out before the first notification
        await asyncio.sleep(0.01)
        status = "completed"
        error: Json | None = None
        self.notify(
            "turn/started",
            {
                "threadId": self.thread_id,
                "turn": {"id": turn_id, "items": [], "status": "inProgress"},
            },
        )
        for step in steps:
            outcome = await self.step(turn_id, step)
            if outcome == "interrupted":
                status = "interrupted"
                break
            if outcome is not None and outcome.startswith("failed:"):
                status, error = "failed", {"message": outcome[7:]}
                break
        log({"event": "turn-ended", "status": status})
        self.notify(
            "turn/completed",
            {
                "threadId": self.thread_id,
                "turn": {"id": turn_id, "items": [], "status": status, "error": error},
            },
        )
        self.turn_id = None

    async def step(self, turn_id: str, step: Json) -> str | None:
        if "pause" in step:
            await asyncio.sleep(float(step["pause"]))
        elif "say" in step:
            await self.say(turn_id, str(step["say"]))
        elif "env" in step:
            # what an agent says that prints its environment
            lines = [f"{n}={os.environ.get(n, '<unset>')}" for n in step["env"]]
            await self.say(turn_id, "\n".join(lines))
        elif "ask" in step:
            return await self.ask(turn_id, str(step["ask"]), step)
        elif "command" in step:
            return await self.command(turn_id, step)
        elif "abandon_request" in step:
            # a request nobody answers before the turn ends, and Codex never clears
            item_id = f"exec-{new_id()[-8:]}"
            item = {
                "type": "commandExecution",
                "id": item_id,
                "command": "touch one.txt",
                "cwd": "<project>",
                "commandActions": [{"type": "unknown", "command": "touch one.txt"}],
                "status": "inProgress",
                "processId": None,
                "source": "agent",
                "aggregatedOutput": None,
                "exitCode": None,
                "durationMs": None,
            }
            self.item(turn_id, item, True)
            self.next_request_id += 1
            self.write(
                {
                    "method": "item/commandExecution/requestApproval",
                    "id": self.next_request_id,
                    "params": {
                        "threadId": self.thread_id,
                        "turnId": turn_id,
                        "itemId": item_id,
                        "command": "touch one.txt",
                        "cwd": "<project>",
                    },
                }
            )
        elif "notify" in step:
            # a notification of the runtime's own: ``{"notify": {"method": ..., "params": {...}}}``
            spec = step["notify"]
            self.notify(
                str(spec["method"]),
                {"threadId": self.thread_id, **dict(spec.get("params") or {})},
            )
        elif "stray_response" in step:
            self.write({"id": int(step["stray_response"]), "result": {}})
        elif "line" in step:
            # output that need not be a message at all
            with self.out_lock:
                sys.stdout.buffer.write(str(step["line"]).encode() + b"\n")
                sys.stdout.buffer.flush()
        elif "stderr" in step:
            sys.stderr.write(str(step["stderr"]))
            sys.stderr.flush()
        elif "commands" in step:
            # several at once: their items start in the order given, and each runs on
            outcomes = await asyncio.gather(
                *(self.command(turn_id, dict(one)) for one in step["commands"])
            )
            return next((o for o in outcomes if o is not None), None)
        elif step.get("hang"):
            await self.interrupted.wait()
            return "interrupted"
        elif "die" in step:
            # the runtime ends by itself, with this exit code, and nothing says why
            log({"event": "died", "code": int(step["die"])})
            os._exit(int(step["die"]))
        elif "fail" in step:
            self.notify(
                "error",
                {
                    "threadId": self.thread_id,
                    "turnId": turn_id,
                    "willRetry": False,
                    "error": {"message": str(step["fail"]), "codexErrorInfo": "other"},
                },
            )
            return f"failed:{step['fail']}"
        return None

    async def say(self, turn_id: str, text: str) -> None:
        item_id = f"msg_{new_id()[-8:]}"
        base = {"type": "agentMessage", "id": item_id, "phase": "final_answer"}
        self.item(turn_id, {**base, "text": ""}, True)
        words = text.split(" ")
        for index, word in enumerate(words):
            self.notify(
                "item/agentMessage/delta",
                {
                    "threadId": self.thread_id,
                    "turnId": turn_id,
                    "itemId": item_id,
                    "delta": word if index == len(words) - 1 else word + " ",
                },
            )
            await asyncio.sleep(0)
        self.item(turn_id, {**base, "text": text}, False)

    async def request(
        self, method: str, params: Json, clears_after: float | None = None
    ) -> Json:
        """Ask the client and wait for the answer; with ``clears_after`` Codex clears it itself."""
        self.next_request_id += 1
        request_id = self.next_request_id
        future: asyncio.Future[Json] = self.loop.create_future()
        self.pending[request_id] = future
        self.write({"method": method, "id": request_id, "params": params})
        # the turn ends if it is interrupted while the request waits
        waiter: asyncio.Future[Any] = asyncio.ensure_future(self.interrupted.wait())
        done, _ = await asyncio.wait(
            {future, waiter},
            timeout=clears_after,
            return_when=asyncio.FIRST_COMPLETED,
        )
        if future in done:
            waiter.cancel()
            return future.result()
        if not done:
            # nobody answered in time: the runtime clears the request itself (a rule it
            # holds decided it) and goes on, as a command that was allowed would
            waiter.cancel()
            self.pending.pop(request_id, None)
            self.notify(
                "serverRequest/resolved",
                {"threadId": self.thread_id, "requestId": request_id},
            )
            return {"cleared": True}
        # interrupted: Codex clears the request itself, after the end of the turn
        self.pending.pop(request_id, None)
        self.notify(
            "serverRequest/resolved",
            {"threadId": self.thread_id, "requestId": request_id},
        )
        return {"interrupted": True}

    async def ask(self, turn_id: str, kind: str, step: Json) -> str | None:
        item_id = f"exec-{new_id()[-8:]}"
        item: Json
        if kind == "command":
            line = str(step.get("command_line", "touch one.txt"))
            cwd = str(step.get("cwd", "<project>"))
            more = {}
            if "extra_permissions" in step:
                more["additionalPermissions"] = step["extra_permissions"]
            item = {
                "type": "commandExecution",
                "id": item_id,
                "command": line,
                "cwd": cwd,
                "commandActions": [{"type": "unknown", "command": line}],
                "status": "inProgress",
                "processId": None,
                "source": "agent",
                "aggregatedOutput": None,
                "exitCode": None,
                "durationMs": None,
            }
            self.item(turn_id, item, True)
            answer = await self.request(
                "item/commandExecution/requestApproval",
                {
                    "kind": "command",
                    "threadId": self.thread_id,
                    "turnId": turn_id,
                    "itemId": item_id,
                    "reason": "May I create one.txt outside the sandbox?",
                    "command": line,
                    "cwd": cwd,
                    **more,
                    "commandActions": [{"type": "unknown", "command": line}],
                    "availableDecisions": ["accept", "cancel"],
                },
                clears_after=step.get("clears_itself"),
            )
            if answer.get("cleared"):
                return await self.run_child(
                    turn_id, item, float(step.get("then_run", 30))
                )
            # Codex's completion of a declined command may come a while after the answer
            declines_after = float(step.get("declines_after", 0))
            return await self.after_decision(
                turn_id,
                item,
                answer,
                "decision",
                float(step.get("then_run", 0)),
                declines_after,
            )
        if kind == "file-change":
            item = {
                "type": "fileChange",
                "id": item_id,
                "status": "inProgress",
                "changes": step.get(
                    "changes",
                    [{"path": "a.txt", "kind": {"type": "add"}, "diff": "hi\n"}],
                ),
            }
            self.item(turn_id, item, True)
            answer = await self.request(
                "item/fileChange/requestApproval",
                {
                    "threadId": self.thread_id,
                    "turnId": turn_id,
                    "itemId": item_id,
                    "reason": None,
                    "grantRoot": None,
                },
            )
            return await self.after_decision(turn_id, item, answer, "decision")
        if kind == "permissions":
            answer = await self.request(
                "item/permissions/requestApproval",
                {
                    "threadId": self.thread_id,
                    "turnId": turn_id,
                    "itemId": item_id,
                    "permissions": {
                        "network": {"enabled": True},
                        "fileSystem": {"write": ["<project>/out"]},
                    },
                    "reason": "needs the network",
                    "cwd": "<project>",
                },
            )
            log({"event": "answered", "kind": kind, "answer": answer.get("result")})
            if answer.get("interrupted"):
                return "interrupted"
            return None
        if kind == "tool-call":
            # a request Studio does not answer: Codex waits for a reply to it all the same
            answer = await self.request(
                "item/tool/call",
                {
                    "threadId": self.thread_id,
                    "turnId": turn_id,
                    "callId": item_id,
                    "tool": "x",
                    "arguments": {},
                },
            )
            if answer.get("interrupted"):
                return "interrupted"
            return None
        if kind == "mcp-elicitation":
            # where the step names a tool, the request is that tool's approval: Codex
            # reports the call first, and names the tool in the request's sentence only
            call, meta = None, {}
            if tool := step.get("tool"):
                call = {
                    "type": "mcpToolCall",
                    "id": item_id,
                    "server": "isd",
                    "tool": tool,
                    "arguments": step.get("arguments", {}),
                    "status": "inProgress",
                }
                if beside := step.get("beside"):
                    # another call of the server's, with the same arguments, under way
                    other = {**call, "id": f"{item_id}-beside", "tool": beside}
                    self.item(step.get("beside_turn", turn_id), other, True)
                self.item(turn_id, call, True)
                meta = {"tool_params": call["arguments"]}
            answer = await self.request(
                "mcpServer/elicitation/request",
                {
                    "threadId": self.thread_id,
                    "turnId": turn_id,
                    "serverName": "isd",
                    "mode": "form",
                    "_meta": {
                        "codex_approval_kind": "mcp_tool_call",
                        "persist": ["session", "always"],
                        **meta,
                    },
                    "message": 'Allow the isd MCP server to run tool "workspace_command"?',
                    "requestedSchema": {"type": "object", "properties": {}},
                },
            )
            log({"event": "answered", "kind": kind, "answer": answer.get("result")})
            if answer.get("interrupted"):
                return "interrupted"
            if call is not None:
                self.item(turn_id, {**call, "status": "completed"}, False)
            return None  # a cancel dismisses the request and the turn goes on
        if kind == "user-input":
            answer = await self.request(
                "item/tool/requestUserInput",
                {
                    "threadId": self.thread_id,
                    "turnId": turn_id,
                    "itemId": item_id,
                    "isBlocking": bool(step.get("blocking", True)),
                    "questions": step.get("questions")
                    or [{"id": "q1", "header": "Colour", "question": "Which colour?"}],
                },
            )
            log({"event": "answered", "kind": kind, "answer": answer.get("result")})
            if answer.get("interrupted"):
                return "interrupted"
            return None
        raise RpcFailure(f"the fake has no request of kind {kind}")

    async def after_decision(
        self,
        turn_id: str,
        item: Json,
        answer: Json,
        key: str,
        run_for: float = 0,
        declines_after: float = 0,
    ) -> str | None:
        if answer.get("interrupted"):
            self.item(turn_id, {**item, "status": "declined"}, False)
            return "interrupted"
        decision = (answer.get("result") or {}).get(key)
        log({"event": "answered", "decision": decision})
        if decision in ("accept", "acceptForSession"):
            if run_for:
                return await self.run_child(turn_id, item, run_for)
            self.item(
                turn_id,
                {**item, "status": "completed", "exitCode": 0, "processId": "4242"},
                False,
            )
            return None
        await asyncio.sleep(declines_after)
        self.item(turn_id, {**item, "status": "declined"}, False)
        if decision == "cancel":
            return "interrupted"  # a cancel ends the turn by itself (A02)
        return None

    def spawn(
        self,
        seconds: float,
        event: str = "command",
        later_group_after: float = 0.0,
        holds_output: bool = False,
    ) -> "subprocess.Popen[bytes]":
        """A command that runs: a real child, in a session of its own, as Codex starts one.

        With ``later_group_after`` the command starts a program of its own in a group of its
        own after that many seconds, as a command that starts a daemon does, and logs it as
        ``{"event": "later"}``.
        """
        code = f"import time; time.sleep({seconds})"
        if later_group_after:
            state = os.environ["FAKE_CODEX_STATE"]
            code = (
                "import json, subprocess, sys, threading, time\n"
                f"time.sleep({later_group_after})\n"
                "kid = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(3600)'],"
                " start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,"
                " stderr=subprocess.DEVNULL)\n"
                # reap it when it ends: a group of nothing but a zombie still counts
                "threading.Thread(target=kid.wait, daemon=True).start()\n"
                f"with open({str(Path(state) / 'log.jsonl')!r}, 'a') as handle:\n"
                "    handle.write(json.dumps({'event': 'later', 'pid': kid.pid,"
                " 'time': time.time()}) + chr(10))\n"
                f"time.sleep({seconds})\n"
            )
        # its own pipes: one that holds the app-server's output open keeps it from ending,
        # which only the step that asks for it wants (None: the app-server's own)
        null = subprocess.DEVNULL
        out = None if holds_output else null
        if sys.platform == "win32":
            child = subprocess.Popen(
                [sys.executable, "-c", code],
                creationflags=0x00000200,  # CREATE_NEW_PROCESS_GROUP
                stdin=null,
                stdout=out,
                stderr=null,
            )
        else:
            child = subprocess.Popen(
                [sys.executable, "-c", code],
                start_new_session=True,
                stdin=null,
                stdout=out,
                stderr=null,
            )
        self.children.append(child)
        log({"event": event, "pid": child.pid})
        return child

    async def wait_for(
        self, child: "subprocess.Popen[bytes]", survives_interrupt: bool
    ) -> None:
        while child.poll() is None:
            if self.interrupted.is_set() and not survives_interrupt:
                break
            await asyncio.sleep(0.05)

    async def complete_later(
        self, turn_id: str, item: Json, child: "subprocess.Popen[bytes]"
    ) -> None:
        """``item/completed`` of a command that outlived its turn: when the command exits."""
        while child.poll() is None:
            await asyncio.sleep(0.05)
        self.item(
            turn_id,
            {**item, "status": "completed", "exitCode": child.returncode or 0},
            False,
        )

    async def ask_network(self, turn_id: str, item_id: str) -> None:
        answer = await self.request(
            "item/commandExecution/requestApproval",
            {
                "threadId": self.thread_id,
                "turnId": turn_id,
                "itemId": item_id,
                "networkApprovalContext": {
                    "host": "example.invalid",
                    "protocol": "https",
                },
            },
        )
        log({"event": "answered", "kind": "network", "answer": answer.get("result")})

    async def ask_within(
        self, turn_id: str, item_id: str, kind: str, command: str
    ) -> None:
        """Ask about something that a running command is to do."""
        answer = await self.request(
            "item/commandExecution/requestApproval",
            {
                "threadId": self.thread_id,
                "turnId": turn_id,
                "itemId": item_id,
                "approvalId": new_id(),
                "kind": kind,
                "command": command,
                "cwd": "<project>",
            },
        )
        log({"event": "answered", "kind": kind, "answer": answer.get("result")})

    async def command(self, turn_id: str, step: Json) -> str | None:
        item_id = f"exec-{new_id()[-8:]}"
        child = self.spawn(
            float(step.get("seconds", 60)),
            later_group_after=float(step.get("later_group_after", 0)),
            holds_output=bool(step.get("holds_output")),
        )
        process_id = step.get("process_id", True)
        if step.get("item_delay"):
            # the process is there before Codex says so, as on 0.160.1
            await asyncio.sleep(float(step["item_delay"]))
        item = {
            "type": "commandExecution",
            "id": item_id,
            "command": "sleep",
            "cwd": "<project>",
            "commandActions": [{"type": "unknown", "command": "sleep"}],
            "status": "inProgress",
            "processId": "424242"
            if process_id is True
            else (str(process_id) if process_id else None),
            "source": "agent",
            "aggregatedOutput": None,
            "exitCode": None,
            "durationMs": None,
        }
        self.item(turn_id, item, True)
        if step.get("asks_network") or step.get("asks_proxy"):
            about = item_id
            if step.get("asks_proxy"):
                about = f"network#local#https#example.invalid#443#{new_id()}"
            self.loop.create_task(self.ask_network(turn_id, about))
            await asyncio.sleep(0)  # the request goes out before the step goes on
        within = None
        if step.get("asks_stdin"):
            within = ("writeStdin", "write_stdin --session-id 1 y")
        elif step.get("asks_sub_command"):
            within = ("command", "rm -r build")
        if within:
            self.loop.create_task(self.ask_within(turn_id, item_id, *within))
            await asyncio.sleep(0)
        if step.get("reports_on_stop"):
            self.at_stop.append((turn_id, item))
        if "die_after" in step:
            # the app-server dies with its command running, and the command lives on
            await asyncio.sleep(float(step["die_after"]))
            log({"event": "died", "code": 9})
            os._exit(9)
        if step.get("outlives_turn"):
            # the turn goes on to its end and the command runs past it
            self.loop.create_task(self.complete_later(turn_id, item, child))
            return None
        if step.get("ends_on_interrupt"):
            while child.poll() is None:
                if self.interrupted.is_set():
                    return (
                        "interrupted"  # the turn ends; the command and its item do not
                    )
                await asyncio.sleep(0.05)
        else:
            await self.wait_for(child, bool(step.get("survives_interrupt", True)))
        self.item(
            turn_id,
            {**item, "status": "completed", "exitCode": child.returncode or 0},
            False,
        )
        return None

    async def run_child(self, turn_id: str, item: Json, seconds: float) -> str | None:
        """An approved command: it runs, and Codex reports its ``processId`` only at the end."""
        child = self.spawn(seconds)
        await self.wait_for(child, True)
        self.item(
            turn_id,
            {**item, "status": "completed", "exitCode": 0, "processId": "424242"},
            False,
        )
        return None


class RpcFailure(Exception):
    def __init__(self, message: str, code: int = -32600) -> None:
        super().__init__(message)
        self.code = code


def read_stdin(loop: asyncio.AbstractEventLoop, queue: "asyncio.Queue[Any]") -> None:
    for line in sys.stdin.buffer:
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        loop.call_soon_threadsafe(queue.put_nowait, message)
        if str(message.get("method")) in listed("FAKE_CODEX_DEAF_AFTER"):
            threading.Event().wait()  # reads nothing more: the pipe fills up
    loop.call_soon_threadsafe(queue.put_nowait, None)


async def serve() -> None:
    loop = asyncio.get_running_loop()
    server = Server(loop)
    if os.environ.get("FAKE_CODEX_IGNORE_TERM"):
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    else:

        def on_term(signum: int, frame: Any) -> None:
            log({"event": "sigterm"})
            server.stop(0)

        signal.signal(signal.SIGTERM, on_term)
    queue: asyncio.Queue[Any] = asyncio.Queue()
    threading.Thread(target=read_stdin, args=(loop, queue), daemon=True).start()
    log({"event": "started", "pid": os.getpid()})
    server.notify(
        "remoteControl/status/changed",
        {"status": "disabled", "serverName": "<host>", "environmentId": None},
    )
    tasks: set[asyncio.Task[None]] = set()
    while True:
        message = await queue.get()
        if message is None:
            log({"event": "stdin-closed"})
            if os.environ.get("FAKE_CODEX_IGNORE_EOF"):
                await asyncio.sleep(3600)
            server.stop(0)
        # a request must not block the next line: an answer may be what it waits for
        task = asyncio.ensure_future(server.handle(message))
        tasks.add(task)
        task.add_done_callback(tasks.discard)
        await asyncio.sleep(0)


def main() -> None:
    args = sys.argv[1:]
    if args[:1] == ["--version"]:
        sys.stdout.write(f"codex-cli {VERSION}\n")
        return
    if args[:1] == ["app-server"]:
        asyncio.run(serve())
        return
    sys.stderr.write("the fake codex runs only `app-server` and `--version`\n")
    sys.exit(2)


if __name__ == "__main__":
    main()
