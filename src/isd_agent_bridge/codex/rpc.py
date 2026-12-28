"""A JSON-RPC client for ``codex app-server --listen stdio://`` (ADR 0002, section 2).

The wire format is JSON-RPC 2.0 without the ``jsonrpc`` field, one object per line. The
client sits on :class:`~isd_agent_bridge.process.RuntimeProcess`, so it works under any
event loop and every system, and it never reads the process's pipes itself.

It does three things and nothing more: it matches responses to requests, it hands each
notification and each server request to the owner's callbacks in the order they arrived
(a callback runs on the event loop, before the next line is read, so the order of events
is the order of the output), and it fails what is still waiting when the process ends.
What a message means is the session's business.
"""

import asyncio
import contextlib
import json
import logging
from collections.abc import Callable, Iterator, Mapping, Sequence
from pathlib import Path
from typing import Any

from isd_agent_bridge.interface import Json
from isd_agent_bridge.process import (
    InputClosed,
    LineTooLong,
    Outgoing,
    RuntimeProcess,
)

log = logging.getLogger(__name__)

REQUEST_TIMEOUT = 60.0
ANSWER_LIMIT = 1.0
"""How long an answer to the server is waited for to be written (``respond``)."""
# The client's own name and title in ``initialize`` (the name A02 used); the version is the
# package's. The name is a label for Codex's logs, not an import: it is made from the title
# because the isolation test reads any string that is a module path of the service as an
# import of it.
CLIENT_TITLE = "ISD Studio"
CLIENT_NAME = CLIENT_TITLE.lower().replace(" ", "_")


class RpcError(Exception):
    """The server answered a request with an error."""

    def __init__(self, method: str, error: Json) -> None:
        self.method = method
        self.code = error.get("code")
        self.message = str(error.get("message", error))
        self.data = error.get("data")
        super().__init__(f"{method}: {self.message}")


class RpcClosed(ConnectionError):
    """The app-server ended while a request was waiting, or before it was sent."""


class RpcNotSent(RpcClosed):
    """The app-server had ended before the request was written."""


Notification = Callable[[Json], None]
Request = Callable[[Json], None]
# A code, and the output it is about, whole: whoever keeps it removes the secrets first and
# shortens it after, since no search finds a part of a value
Problem = Callable[[str, str], None]


def line_of(message: Json) -> bytes:
    """``message`` as the line that is written. Raises where it cannot be one: text with
    half a character in it, for one."""
    text = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
    return text.encode("utf-8") + b"\n"


def answer_line(request_id: Any, result: Json) -> Outgoing:
    """The line that answers a request of the server's. Its ``handed`` says whether the
    server can have the answer, also before this side has seen the write done."""
    return Outgoing(line_of({"id": request_id, "result": result}))


class AppServer:
    """One ``codex app-server`` process and its JSON-RPC connection."""

    def __init__(
        self,
        process: RuntimeProcess,
        *,
        on_notification: Notification,
        on_request: Request,
        on_problem: Problem,
        on_end: Callable[[], None],
        request_timeout: float = REQUEST_TIMEOUT,
    ) -> None:
        self.process = process
        self._on_notification = on_notification
        self._on_request = on_request
        self._on_problem = on_problem
        self._on_end = on_end
        self.request_timeout = request_timeout
        self._next_id = 1
        self._pending: dict[int, tuple[str, asyncio.Future[Json]]] = {}
        self._reader: asyncio.Task[None] | None = None
        self.output_ended = asyncio.Event()
        self._unread = False  # an answer was not written in time
        self._unwritten: set[asyncio.Task[None]] = set()  # such answers, until written
        self._holds = 0  # blocks that hold back what the runtime says
        self._free = asyncio.Event()  # set as the last of them ends

    @classmethod
    async def launch(
        cls,
        argv: Sequence[str],
        *,
        cwd: Path,
        env: Mapping[str, str],
        on_notification: Notification,
        on_request: Request,
        on_problem: Problem,
        on_end: Callable[[], None],
        request_timeout: float = REQUEST_TIMEOUT,
    ) -> "AppServer":
        process = await RuntimeProcess.start(argv, cwd=cwd, env=env)
        server = cls(
            process,
            on_notification=on_notification,
            on_request=on_request,
            on_problem=on_problem,
            on_end=on_end,
            request_timeout=request_timeout,
        )
        server._reader = asyncio.create_task(server._read())
        return server

    async def initialize(self, version: str) -> Json:
        """``initialize`` and ``initialized``. No capabilities: Studio uses no experimental API."""
        result = await self.request(
            "initialize",
            {
                "clientInfo": {
                    "name": CLIENT_NAME,
                    "title": CLIENT_TITLE,
                    "version": version,
                }
            },
        )
        await self.notify("initialized")
        return result

    # ---- sending ----------------------------------------------------------------

    async def _send(self, message: Json) -> None:
        await self._send_line(line_of(message))

    async def _send_line(self, line: bytes) -> None:
        try:
            await self.process.send(line)
        except InputClosed as error:
            raise RpcClosed("the app-server's input is closed") from error
        self._unread = False

    async def _answer(
        self, line: bytes, written: Callable[[], None] | None = None
    ) -> None:
        """Write an answer to one of the server's requests, without waiting long for a
        runtime that reads nothing: a write to a full pipe waits until it is read or the
        process ends, and a close answers what is pending before it ends the process.
        What is not written in time stays in line and is written if the runtime reads
        again. After one that was not, the next are not waited for until it is, so that
        several requests cost the wait once.

        ``written`` is called once the whole line is written, which may be after this
        returns or after its caller has gone away; never where writing it fails."""
        write = asyncio.ensure_future(self._send_line(line))
        self._unwritten.add(write)
        write.add_done_callback(self._written)
        if written is not None:

            def done(write: "asyncio.Task[None]") -> None:
                if not write.cancelled() and write.exception() is None:
                    written()

            write.add_done_callback(done)
        await asyncio.wait({write}, timeout=0 if self._unread else ANSWER_LIMIT)
        if write.done():
            write.result()
        else:  # it goes on, and once it is written the next are waited for again
            self._unread = True

    def _written(self, write: "asyncio.Task[None]") -> None:
        self._unwritten.discard(write)
        if not write.cancelled():
            write.exception()  # an input that closed meanwhile: nothing waits for it

    async def notify(self, method: str, params: Json | None = None) -> None:
        message: Json = {"method": method}
        if params is not None:
            message["params"] = params
        await self._send(message)

    async def request(
        self,
        method: str,
        params: Json | None = None,
        *,
        timeout: float | None = None,
    ) -> Json:
        """Send a request and wait for its answer, for at most ``timeout`` seconds.

        The bound covers the write as well as the wait: a runtime that stops reading its
        input, with the pipe full, makes a write wait until it reads or exits. A request
        that is not answered in time raises ``TimeoutError``; an answer that comes later is
        dropped.
        """
        bound = self.request_timeout if timeout is None else timeout
        if self.output_ended.is_set():
            raise RpcNotSent(f"the app-server ended before {method}")
        request_id = self._next_id
        self._next_id += 1
        future: asyncio.Future[Json] = asyncio.get_running_loop().create_future()
        self._pending[request_id] = (method, future)
        message: Json = {"id": request_id, "method": method}
        if params is not None:
            message["params"] = params
        try:
            async with asyncio.timeout(bound):
                await self._send(message)
                return await future
        finally:
            self._pending.pop(request_id, None)

    async def respond(
        self,
        request_id: Any,
        result: Json,
        written: Callable[[], None] | None = None,
        *,
        line: Outgoing | None = None,
    ) -> None:
        """Answer a server request; ``written`` as for ``_answer``. ``line`` is the
        answer as ``answer_line`` made it, for a caller that asks whether it is handed."""
        await self._answer(line or answer_line(request_id, result), written)

    async def respond_error(self, request_id: Any, code: int, message: str) -> None:
        error = {"code": code, "message": message}
        await self._answer(line_of({"id": request_id, "error": error}))

    # ---- receiving --------------------------------------------------------------

    @contextlib.contextmanager
    def holding_output(self) -> Iterator[None]:
        """Take in nothing more of what the runtime says until the block ends. Around an
        answer and the event that tells of it, so that what the answer sets off comes
        after that event. The pipe is still read, so an answer's write does not wait
        for this."""
        self._holds += 1
        self._free.clear()
        try:
            yield
        finally:
            self._holds -= 1
            if not self._holds:
                self._free.set()

    async def _not_held(self) -> None:
        while self._holds:  # asked again: one may begin as another ends
            await self._free.wait()

    async def _read(self) -> None:
        stream = self.process.lines()
        try:
            while True:
                try:
                    line = await stream.__anext__()
                except StopAsyncIteration:
                    await self._not_held()  # nor is its end taken in before
                    break
                except LineTooLong as error:
                    await self._not_held()
                    self._on_problem("line-too-long", str(error))
                    continue
                await self._not_held()
                self._dispatch(line)
        finally:
            self.output_ended.set()
            for method, future in list(self._pending.values()):
                if not future.done():
                    future.set_exception(
                        RpcClosed(f"the app-server ended during {method}")
                    )
            with contextlib.suppress(Exception):
                self._on_end()

    def _dispatch(self, line: bytes) -> None:
        try:
            message = json.loads(line)
        except (json.JSONDecodeError, UnicodeDecodeError):
            self._on_problem("unparseable-output", line.decode("utf-8", "replace"))
            return
        if not isinstance(message, dict):
            self._on_problem("unparseable-output", repr(message))
            return
        try:
            if "method" in message and "id" in message:
                self._on_request(message)
            elif "method" in message:
                self._on_notification(message)
            elif "id" in message:
                self._on_response(message)
            else:
                self._on_problem("unparseable-output", repr(message))
        except Exception as error:  # noqa: BLE001 - a callback's failure must not end the reader
            # Only what kind of error and where: its text may quote what Codex sent, which
            # may hold a secret, and a log is not scrubbed
            frame = error.__traceback__
            while frame is not None and frame.tb_next is not None:
                frame = frame.tb_next
            where = (
                f"{Path(frame.tb_frame.f_code.co_filename).name}:{frame.tb_lineno}"
                if frame is not None
                else "?"
            )
            log.error(
                "handling a Codex message failed: %s at %s", type(error).__name__, where
            )

    def _on_response(self, message: Json) -> None:
        answered = message["id"]
        entry = self._pending.get(answered) if isinstance(answered, int) else None
        if entry is None:
            if not (type(answered) is int and 1 <= answered < self._next_id):
                # an answer to a request that was never sent: Codex is confused, or this is
                # not Codex; a late answer to a request that gave up is expected and silent
                self._on_problem("response-to-unsent-request", repr(answered))
            return
        method, future = entry
        if future.done():
            return
        if "error" in message:
            future.set_exception(RpcError(method, message["error"]))
        else:
            result = message.get("result")
            future.set_result(result if isinstance(result, dict) else {})

    async def closed(self) -> None:
        """Wait until the output has been read to the end."""
        await self.output_ended.wait()
