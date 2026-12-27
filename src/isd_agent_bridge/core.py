"""The bridge's core: sessions over adapters (ADR 0002, section 1).

An adapter drives a runtime. The core is what the service talks to. It gives each
session Studio's own ID and each event its number, adds the events that only it can
(``input.sent``, ``session.configured``), records an item that never completed
(ADR 0007), and hands a session's stream to whoever listens, from any point of it.
No event it publishes holds a value of the session's secrets (ADR 0002, section 4); a
value that arrived split over two pieces of a live stream is only removed from what
records them.

    core = Core({"codex": adapter})
    info = await core.start("codex", spec, secrets, run_id=run_id)
    stream = core.events(info.session_id)           # or after=n, to come back
    await core.send(info.session_id, UserTurn(message_id="m1", text="..."))

What it keeps of a session is in ``EventLog``: here in memory; the file of ADR 0002,
section 11, is the next piece, and so is the broker of approvals and held messages.
Everything runs on one event loop.
"""

import asyncio
import bisect
import contextlib
import logging
import uuid
from collections import deque
from collections.abc import (
    AsyncIterator,
    Awaitable,
    Callable,
    Iterator,
    Mapping,
    Sequence,
)
from datetime import UTC, datetime
from typing import Any, Literal, Protocol

from isd_agent_bridge.errors import UnknownSessionError
from isd_agent_bridge.interface import (
    AgentAdapter,
    ApprovalReply,
    BridgeEvent,
    EventKind,
    ExecutionPolicy,
    Json,
    PreparedTurn,
    SessionInfo,
    SessionSecrets,
    SessionSpec,
    UserTurn,
)
from isd_agent_bridge.payloads import DELTA_KINDS
from isd_agent_bridge.redact import Redactor

_log = logging.getLogger(__name__)

ITEM_CAP = 262_144
"""Characters the core holds of one item that has not completed (ADR 0007, point 3)."""
MAX_PIECES = 20_000
"""And how many of its latest pieces, as events, for a window that comes back."""
MAX_BEHIND = 10_000
"""Events a listener may leave unread before its stream ends; it then comes back."""

Render = Callable[[UserTurn], Awaitable[PreparedTurn]]


async def plain_turn(turn: UserTurn) -> PreparedTurn:
    """The rendering of a message with nothing attached; the service gives its own."""
    if turn.attachments:
        raise ValueError("no renderer for attachments was given to the core")
    return PreparedTurn(
        message_id=turn.message_id,
        text=turn.text,
        mentions=[],
        context="",
        files=[],
        images=[],
    )


class EventLog(Protocol):
    """A session's events, without the deltas, in the order of their numbers."""

    def append(self, event: BridgeEvent) -> None: ...

    def after(self, seq: int) -> Sequence[BridgeEvent]: ...


class MemoryLog:
    def __init__(self) -> None:
        self._events: list[BridgeEvent] = []

    def append(self, event: BridgeEvent) -> None:
        self._events.append(event)

    def after(self, seq: int) -> Sequence[BridgeEvent]:
        start = bisect.bisect_right(self._events, seq, key=lambda event: event.seq)
        return self._events[start:]


class _Text:
    """Text that arrives in pieces: its start and its end, at most ``cap`` characters."""

    def __init__(self, cap: int, redact: Redactor) -> None:
        self._redact = redact
        self._head_cap = cap // 4
        self._tail_cap = cap - self._head_cap
        self._head = ""
        self._tail: deque[str] = deque()
        self._tail_size = 0
        self._dropped = 0
        self.total = 0  # every character that arrived

    def add(self, piece: str) -> None:
        self.total += len(piece)
        if not self._tail:
            room = self._head_cap - len(self._head)
            self._head += piece[:room]
            piece = piece[room:]
        if not piece:
            return
        self._tail.append(piece)
        self._tail_size += len(piece)
        while self._tail_size - len(self._tail[0]) >= self._tail_cap:
            gone = self._tail.popleft()
            self._tail_size -= len(gone)
            self._dropped += len(gone)

    def read(self) -> tuple[str, int]:
        """What is kept, and how many characters are not."""
        head, tail, left_out = self._ends()
        return head + tail, left_out

    def held(self) -> Json:
        """The fields of ``Held`` for what ``read`` gives."""
        head, _, left_out = self._ends()
        if not left_out:
            return {}
        return {"left_out": left_out, "left_out_at": len(self._redact.text(head))}

    def _ends(self) -> tuple[str, str, int]:
        """What is kept of the start and of the end, and how many characters are not."""
        tail = "".join(self._tail)
        over = max(0, len(tail) - self._tail_cap)
        head, tail, left_out = self._head, tail[over:], self._dropped + over
        if not left_out:
            return head, tail, 0
        # The cut may fall inside a secret that came in pieces: that part goes too.
        kept_head = self._redact.before_a_gap(head)
        kept_tail = self._redact.after_a_gap(tail)
        left_out += len(head) - len(kept_head) + len(tail) - len(kept_tail)
        return kept_head, kept_tail, left_out


ItemKind = Literal["message", "reasoning", "tool", "command", "change"]

_DELTA_ITEMS: dict[EventKind, ItemKind] = {
    "message.delta": "message",
    "reasoning.delta": "reasoning",
    "command.output": "command",
    "tool.updated": "tool",
}


class _Item:
    """An item that has not completed: what arrived of it."""

    def __init__(
        self,
        item_id: str,
        kind: ItemKind,
        turn_id: str | None,
        cap: int,
        redact: Redactor,
    ) -> None:
        self.item_id = item_id
        self.kind: ItemKind = kind
        self.turn_id = turn_id
        self.started: Json = {}  # the data of the event that opened it
        self.text = _Text(cap, redact)
        # reasoning has two texts, which share the cap
        self.summary = _Text(cap // 2, redact)
        self.content = _Text(cap // 2, redact)
        self._section: dict[str, Any] = {}
        # characters that had arrived when it was last recorded; None: never recorded
        self.recorded: int | None = None
        # the pieces themselves, for a window that comes back
        self.pieces: deque[BridgeEvent] = deque()
        self._pieces_size = 0
        self._cap = cap
        self.dropped_seq = 0  # the number of the last piece that is no longer held

    def add(self, event: BridgeEvent) -> None:
        piece = str(event.data.get("text", ""))
        if event.kind == "reasoning.delta":
            part = "content" if event.data.get("part") == "content" else "summary"
            text = self.content if part == "content" else self.summary
            index = event.data.get("index")
            if text.total and self._section.get(part) != index:
                text.add("\n\n")
            self._section[part] = index
            text.add(piece)
        elif not event.data.get("terminal"):  # what was typed is not output
            self.text.add(piece)
        self.pieces.append(event)
        self._pieces_size += len(piece)
        while self._pieces_size > self._cap or len(self.pieces) > MAX_PIECES:
            gone = self.pieces.popleft()
            self._pieces_size -= len(str(gone.data.get("text", "")))
            self.dropped_seq = gone.seq

    @property
    def arrived(self) -> int:
        return self.text.total + self.summary.total + self.content.total

    def reasoning(self) -> Json:
        summary, left_summary = self.summary.read()
        content, left_content = self.content.read()
        data: Json = {
            "summary": [summary] if summary else [],
            "content": [content] if content else [],
        }
        if left_summary or left_content:
            data["left_out"] = left_summary + left_content
            if left_summary:
                data["summary_left_out_at"] = self.summary.held()["left_out_at"]
            if left_content:
                data["content_left_out_at"] = self.content.held()["left_out_at"]
        return data


class _Listener:
    def __init__(self, backlog: Sequence[BridgeEvent]) -> None:
        self.queue: asyncio.Queue[BridgeEvent | None] = asyncio.Queue()
        for event in backlog:
            self.queue.put_nowait(event)
        self.limit = len(backlog) + MAX_BEHIND


class _Session:
    def __init__(
        self,
        adapter: AgentAdapter,
        native_session: str,
        info: SessionInfo,
        *,
        log: EventLog,
        after_seq: int,
        cap: int,
        clock: Callable[[], datetime],
        secrets: Sequence[str],
    ) -> None:
        self.adapter = adapter
        self.native_session = native_session  # the adapter's ID of the live session
        self.info = info
        self.secrets = list(dict.fromkeys(secrets))  # every value it was ever given
        self.redact = Redactor(self.secrets)
        self.log = log
        self.seq = after_seq
        self.cap = cap
        self.clock = clock
        self.items: dict[str, _Item] = {}
        self.listeners: list[_Listener] = []
        self.turns: set[str] = set()  # open, or sent to and not yet ended
        self.ended: set[str] = set()
        self.stopped: set[str] = set()  # the turns the person pressed Stop on
        self.presses: set[object] = set()  # one token for each Stop of the person
        self.change: tuple[Json, set[str]] | None = None  # and the turns it misses
        self.sending = asyncio.Lock()
        self.closing = False
        self.closed = False  # the adapter has closed it
        self.over = False  # no more events will come
        self.reader: asyncio.Task[None] | None = None

    # ---- what goes out ----------------------------------------------------------

    def publish(
        self,
        kind: EventKind,
        data: Json,
        *,
        turn_id: str | None = None,
        item_id: str | None = None,
        raw: list[Json] | None = None,
        at: datetime | None = None,
    ) -> BridgeEvent:
        """Number an event, keep it and give it to whoever listens."""
        self.seq += 1
        event = BridgeEvent(
            seq=self.seq,
            session_id=self.info.session_id,
            turn_id=turn_id,
            item_id=item_id,
            at=at or self.clock(),
            kind=kind,
            data=self.redact(data),
            provider=self.adapter.provider,
            raw=self.redact(raw or []),
        )
        if kind not in DELTA_KINDS:
            self.log.append(event)
        for listener in list(self.listeners):
            listener.queue.put_nowait(event)
            if listener.queue.qsize() > listener.limit:
                self.listeners.remove(listener)
                listener.queue.put_nowait(None)
        return event

    def replay(self, after: int) -> list[BridgeEvent]:
        """What a listener that has seen ``after`` needs before the live stream."""
        events = list(self.log.after(after))
        for item in self.items.values():
            if item.dropped_seq > after:
                # the number of a piece that is gone, so no other event has it
                events.append(
                    BridgeEvent(
                        seq=item.dropped_seq,
                        session_id=self.info.session_id,
                        turn_id=item.turn_id,
                        item_id=item.item_id,
                        at=self.clock(),
                        kind="notice",
                        data={
                            "code": "events-left-out",
                            "message": "Earlier text of an unfinished item is not "
                            "held any more; it is shown again when the item ends.",
                        },
                        provider=self.adapter.provider,
                        raw=[],
                    )
                )
            events.extend(piece for piece in item.pieces if piece.seq > after)
        return sorted(events, key=lambda event: event.seq)

    # ---- what comes in ----------------------------------------------------------

    def take(self, event: BridgeEvent) -> None:
        """An event of the adapter's: keep count of it, then send it on."""
        data = dict(event.data)
        kind, item_id = event.kind, event.item_id
        after: list[tuple[EventKind, Json]] = []
        if kind == "turn.started" and event.turn_id:
            self.turns.add(event.turn_id)
            self._forget_recorded()
            if self.change is not None and event.turn_id not in self.change[1]:
                after.append(
                    ("session.configured", {"status": "applied", **self.change[0]})
                )
                self.change = None
        elif kind == "turn.ended" and event.turn_id:
            self.turns.discard(event.turn_id)
            self.ended.add(event.turn_id)
            if event.turn_id in self.stopped:
                data["stopped_by"] = "person"
            for item in list(self.items.values()):
                if item.turn_id == event.turn_id:
                    self._record(item)
        elif kind == "session.state":
            self.info = self.info.model_copy(
                update={"state": data.get("state"), "updated_at": event.at}
            )
            if data.get("state") == "closed":
                self.record_open()
        elif kind == "notice" and data.get("code") == "thread-started-again":
            self.info = self.info.model_copy(update={"native_id": data["native_id"]})
        elif kind == "approval.requested":
            data["session_id"] = self.info.session_id
        elif item_id is not None:
            self._follow(event, data)
        published = self.publish(
            kind,
            data,
            turn_id=event.turn_id,
            item_id=item_id,
            raw=event.raw,
            at=event.at,
        )
        if item_id is not None and kind in DELTA_KINDS:
            self._item(item_id, _DELTA_ITEMS[kind], event.turn_id).add(published)
        for extra_kind, extra in after:
            self.publish(extra_kind, extra, turn_id=event.turn_id)

    def _item(self, item_id: str, kind: ItemKind, turn_id: str | None) -> _Item:
        item = self.items.get(item_id)
        if item is None:
            item = self.items[item_id] = _Item(
                item_id, kind, turn_id, self.cap, self.redact
            )
        return item

    def _follow(self, event: BridgeEvent, data: Json) -> None:
        """An item opens or ends; a command that ends gets its output, if it has none."""
        kind, item_id = event.kind, event.item_id
        assert item_id is not None
        if kind in ("command.started", "tool.started"):
            opened: ItemKind = "command" if kind == "command.started" else "tool"
            self._item(item_id, opened, event.turn_id).started = data
        elif kind == "file.changed":
            if data.get("status") == "in-progress":
                self._item(item_id, "change", event.turn_id)
            else:
                self.items.pop(item_id, None)
        elif kind in ("message.completed", "reasoning.completed", "tool.ended"):
            self.items.pop(item_id, None)
        elif kind == "command.ended":
            item = self.items.pop(item_id, None)
            if item is None or data.get("output") is not None or not item.arrived:
                return
            data["output"], _ = item.text.read()
            data.update(item.text.held())
            if data.get("ended_by") or item.text.held():
                data["partial"] = True

    # ---- what did not complete (ADR 0007, point 2) ------------------------------

    def _record(self, item: _Item) -> None:
        """Keep what arrived of an item that has not completed."""
        if item.kind == "change" or item.recorded == item.arrived:
            return  # its own events hold it, or nothing came since the last record
        where: dict[str, Any] = {"turn_id": item.turn_id, "item_id": item.item_id}
        if item.kind == "message":
            text, _ = item.text.read()
            self.publish(
                "message.completed",
                {"text": text, "partial": True, **item.text.held()},
                **where,
            )
        elif item.kind == "reasoning":
            self.publish(
                "reasoning.completed", {**item.reasoning(), "partial": True}, **where
            )
        elif item.kind == "tool":
            data: Json = {
                name: item.started[name]
                for name in ("tool", "item_type", "server")
                if item.started.get(name) is not None
            }
            if item.arrived:
                data["output"], _ = item.text.read()
                data.update(item.text.held())
            self.publish("tool.ended", {**data, "partial": True}, **where)
        elif item.arrived:  # a command: it has not ended, so no end is claimed
            text, _ = item.text.read()
            self.publish(
                "notice",
                {
                    "code": "command-output",
                    "message": "The command has not ended; this is its output so far.",
                    "output": text,
                    "partial": True,
                    **item.text.held(),
                },
                **where,
            )
        item.recorded = item.arrived

    def _forget_recorded(self) -> None:
        """A new turn: what was recorded of earlier turns' items is not held on to.

        A command stays: it goes on past its turn.
        """
        for item_id, item in list(self.items.items()):
            if item.kind != "command" and item.turn_id in self.ended:
                self._record(item)  # if a piece came after its turn ended
                del self.items[item_id]

    def record_open(self) -> None:
        """The session ends: what is still open is recorded, and let go."""
        for item in list(self.items.values()):
            self._record(item)
        self.items.clear()

    # ---- the reader ---------------------------------------------------------------

    async def read(self, stream: AsyncIterator[BridgeEvent]) -> None:
        cancelled = False
        try:
            async for event in stream:
                self.take(event)
        except asyncio.CancelledError:
            cancelled = True  # the service is shutting down: nothing is wrong
            raise
        finally:
            if not self.closing and not cancelled:
                # an adapter's stream ends only with its session: something is wrong
                self.publish(
                    "error",
                    {
                        "code": "adapter-stream-ended",
                        "message": "The runtime's adapter stopped reporting.",
                    },
                )
                self.publish("session.state", {"state": "failed"})
                self.info = self.info.model_copy(update={"state": "failed"})
            self.record_open()
            self.over = True
            for listener in self.listeners:
                listener.queue.put_nowait(None)
            self.listeners.clear()


@contextlib.contextmanager
def _stopped_by_person(s: _Session) -> Iterator[None]:
    """Mark the turns that run as stopped by the person, unless stopping them fails."""
    marked = s.turns - s.stopped
    s.stopped |= marked
    try:
        yield
    except BaseException:
        s.stopped -= marked
        raise


class Core:
    """The sessions of the runtimes that are registered, by Studio's session ID."""

    def __init__(
        self,
        adapters: Mapping[str, AgentAdapter],
        *,
        render: Render = plain_turn,
        logs: Callable[[SessionInfo], EventLog] = lambda info: MemoryLog(),
        clock: Callable[[], datetime] | None = None,
        item_cap: int = ITEM_CAP,
        own_secrets: Sequence[str] = (),
    ) -> None:
        """``own_secrets`` are the service's own: no session's events hold them."""
        self._own_secrets = tuple(own_secrets)
        self._adapters = dict(adapters)
        self._render = render
        self._logs = logs
        self._clock = clock or (lambda: datetime.now(UTC))
        self._cap = item_cap
        self._sessions: dict[str, _Session] = {}
        self._opening: set[str] = set()  # IDs whose sessions are being opened

    # ---- sessions ---------------------------------------------------------------

    async def start(
        self,
        provider: str,
        spec: SessionSpec,
        secrets: SessionSecrets,
        *,
        session_id: str | None = None,
        run_id: str = "",
    ) -> SessionInfo:
        adapter = self._adapter(provider)
        with self._taken(session_id):
            info = await adapter.start(spec, secrets)
            return self._open(
                adapter, info, session_id, run_id, secrets.revealed(), after_seq=0
            )

    async def resume(
        self,
        provider: str,
        native_id: str,
        spec: SessionSpec,
        secrets: SessionSecrets,
        *,
        session_id: str,
        run_id: str = "",
        after_seq: int,
        fork: bool = False,
    ) -> SessionInfo:
        """Open a stored session again, under its own ID (section 11).

        With ``fork`` the runtime leaves the conversation as it is and the session goes
        on in a new one that begins with its history: what a resume in a copied project
        is, whose conversation is another project's (ADR 0014).

        ``after_seq`` is a number that none of the session's events was above: its
        events number on from there (ADR 0007, point 1). A service that has not been
        restarted since the last of them passes its number, which leaves no gap.
        """
        adapter = self._adapter(provider)
        with self._taken(session_id):
            opened = adapter.fork if fork else adapter.resume
            info = await opened(native_id, spec, secrets)
            return self._open(
                adapter,
                info,
                session_id,
                run_id,
                secrets.revealed(),
                after_seq=after_seq,
            )

    async def fork(
        self,
        session_id: str,
        spec: SessionSpec,
        secrets: SessionSecrets,
        *,
        run_id: str = "",
    ) -> SessionInfo:
        source = self._session(session_id)
        info = await source.adapter.fork(source.info.native_id, spec, secrets)
        # the fork's history is the source's, which may quote what the source was given
        values = [*source.secrets, *secrets.revealed()]
        return self._open(source.adapter, info, None, run_id, values, after_seq=0)

    async def close(self, session_id: str) -> None:
        s = self._session(session_id)
        if s.closed:
            return
        s.closing = True
        try:
            await s.adapter.close(s.native_session)
        except BaseException:
            s.closing = False
            raise
        assert s.reader is not None
        await s.reader
        s.closed = True

    def info(self, session_id: str) -> SessionInfo:
        return self._session(session_id).info

    def sessions(self) -> list[SessionInfo]:
        return [s.info for s in self._sessions.values()]

    # ---- turns ------------------------------------------------------------------

    async def send(self, session_id: str, turn: UserTurn) -> str:
        """Give the person's message to the runtime; its turn's ID.

        A Stop that is pressed while the message is on its way stops its turn too.
        """
        s = self._live(session_id)
        before = set(s.presses)
        async with s.sending:
            prepared = await self._render(turn)
            running = set(s.turns)
            turn_id = await s.adapter.send(s.native_session, prepared)
            if turn_id not in s.ended:
                s.turns.add(turn_id)
            # a Stop that came before this turn was known has not marked it
            missed = bool(s.presses - before) and turn_id not in s.stopped
            how = "new-turn"
            if turn_id in running:
                how = (await s.adapter.capabilities()).mid_turn_input
            s.publish(
                "input.sent",
                {
                    "message_id": turn.message_id,
                    "how": how,
                    "text": turn.text,
                    "attachments": [
                        a.model_dump(mode="json") for a in turn.attachments
                    ],
                },
                turn_id=turn_id,
            )
            if missed:
                try:
                    with _stopped_by_person(s):
                        await s.adapter.interrupt(s.native_session)
                except Exception as error:  # noqa: BLE001 - whatever the stop raises
                    # The message is sent and recorded, so an error of this call would
                    # read as the message's: the person is told of the turn instead
                    _log.warning(
                        "a Stop did not reach a new turn: %s", type(error).__name__
                    )
                    s.publish(
                        "notice",
                        {
                            "code": "stop-failed",
                            "message": "Stop did not reach the turn that your message "
                            "started, and it runs on. Press Stop again.",
                        },
                        turn_id=turn_id,
                    )
        return turn_id

    async def interrupt(self, session_id: str) -> None:
        """The person pressed Stop: the turns that run read as stopped by them."""
        s = self._live(session_id)
        s.presses.add(object())  # a message on its way sees this, and stops its turn
        with _stopped_by_person(s):
            await s.adapter.interrupt(s.native_session)

    async def reply(self, session_id: str, reply: ApprovalReply) -> None:
        s = self._live(session_id)
        if reply.option != "deny-and-stop":
            await s.adapter.reply(reply)
            return
        # a Stop too (ADR 0002, section 8), also for a message that is on its way
        press = object()
        s.presses.add(press)
        try:
            with _stopped_by_person(s):
                await s.adapter.reply(reply)
        except BaseException:
            s.presses.discard(press)  # its own only: another Stop may have come since
            raise

    async def configure(
        self,
        session_id: str,
        *,
        model: str | None = None,
        reasoning_effort: str | None = None,
        policy: ExecutionPolicy | None = None,
    ) -> None:
        s = self._live(session_id)
        async with s.sending:  # a message on its way has its settings already
            await s.adapter.configure(
                s.native_session,
                model=model,
                reasoning_effort=reasoning_effort,
                policy=policy,
            )
            change: Json = dict(s.change[0]) if s.change else {}
            if model is not None:
                change["model"] = model
            if reasoning_effort is not None:
                change["reasoning_effort"] = reasoning_effort
            if policy is not None:
                change["preset"] = policy.preset
                change["network"] = policy.network
            if not change:
                return
            s.change = change, set(s.turns)
            if s.turns:
                s.publish("session.configured", {"status": "pending", **change})

    # ---- the stream -------------------------------------------------------------

    def events(self, session_id: str, after: int = 0) -> AsyncIterator[BridgeEvent]:
        """A session's events from the one after ``after``, then each as it comes.

        The events that are stored, with the pieces of the items still open, and then
        the live stream, with nothing between them and nothing twice. It ends when the
        session closes, and when its listener falls too far behind.
        """
        s = self._session(session_id)
        listener = _Listener(s.replay(after))  # at the call, with no await before
        if s.over:
            listener.queue.put_nowait(None)
        else:
            s.listeners.append(listener)
        return self._stream(s, listener)

    async def _stream(
        self, s: _Session, listener: _Listener
    ) -> AsyncIterator[BridgeEvent]:
        try:
            while (event := await listener.queue.get()) is not None:
                yield event
        finally:
            if listener in s.listeners:
                s.listeners.remove(listener)

    # ---- inside -----------------------------------------------------------------

    def _adapter(self, provider: str) -> AgentAdapter:
        try:
            return self._adapters[provider]
        except KeyError:
            raise UnknownSessionError(f"no runtime {provider!r} here") from None

    def _session(self, session_id: str) -> _Session:
        try:
            return self._sessions[session_id]
        except KeyError:
            raise UnknownSessionError(f"no session {session_id!r}") from None

    def _live(self, session_id: str) -> _Session:
        s = self._session(session_id)
        if s.over or s.closing:
            raise UnknownSessionError(f"the session {session_id!r} is closed")
        return s

    @contextlib.contextmanager
    def _taken(self, session_id: str | None) -> Iterator[None]:
        """Keep an ID to one session while it is opened, which takes a while."""
        if session_id is None:
            yield
            return
        s = self._sessions.get(session_id)
        if (s is not None and not s.over) or session_id in self._opening:
            raise ValueError(f"the session {session_id!r} is open already")
        self._opening.add(session_id)
        try:
            yield
        finally:
            self._opening.discard(session_id)

    def _open(
        self,
        adapter: AgentAdapter,
        info: SessionInfo,
        session_id: str | None,
        run_id: str,
        secrets: Sequence[str],
        *,
        after_seq: int,
    ) -> SessionInfo:
        native_session = info.session_id
        session_id = session_id or f"agent-{uuid.uuid4().hex}"
        info = info.model_copy(update={"session_id": session_id, "run_id": run_id})
        before = self._sessions.get(session_id)  # closed, and still held here
        # opened again, it has its history, and what that may quote
        held = [*(before.secrets if before else self._own_secrets), *secrets]
        if info.title is not None:  # the runtime's name for it, which may quote one
            info = info.model_copy(update={"title": Redactor(held).text(info.title)})
        s = self._sessions[session_id] = _Session(
            adapter,
            native_session,
            info,
            log=before.log if before else self._logs(info),
            after_seq=max(after_seq, before.seq if before else 0),
            cap=self._cap,
            clock=self._clock,
            secrets=held,
        )
        # subscribed before the loop runs again: an adapter's stream is live
        s.reader = asyncio.create_task(s.read(adapter.events(native_session)))
        return s.info
