"""The bridge's core: sessions over adapters (ADR 0002, section 1).

An adapter drives a runtime. The core is what the service talks to. It gives each
session Studio's own ID and each event its number, adds the events that only it can
(``input.sent``, ``session.configured``), records an item that never completed
(ADR 0007), and hands a session's stream to whoever listens, from any point of it.
No event it publishes holds a value of the session's secrets (ADR 0002, section 4); a
value that arrived split over two pieces of a live stream is only removed from what
records them. After a turn it says what changed in the project folder while it ran, in
a ``turn-files`` notice, where the service looks at folders (``Folders``; ADR 0021).

    core = Core({"codex": adapter})
    info = await core.start("codex", spec, secrets, run_id=run_id)
    stream = core.events(info.session_id)           # or after=n, to come back
    await core.send(info.session_id, UserTurn(message_id="m1", text="..."))

What it keeps of a session is in ``EventLog``: in memory, or in the run's file
(``eventlog``, ADR 0002, section 11). Where the log asks for it, an event is given to
listeners only once it is on the disk, and every later one after it.

Requests of both kinds are in the stream and are answered with ``reply`` (ADR 0002,
section 8; ``broker``). A message that a turn keeps waiting is held, one for each
session, and is sent only after a turn that completes (ADR 0007, points 4 and 5).
Everything runs on one event loop.
"""

import asyncio
import bisect
import contextlib
import hashlib
import json
import logging
import uuid
from collections import deque
from collections.abc import (
    AsyncGenerator,
    AsyncIterator,
    Awaitable,
    Callable,
    Collection,
    Coroutine,
    Iterable,
    Iterator,
    Mapping,
    Sequence,
)
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any, Final, Literal, Protocol

from pydantic import ValidationError

from isd_agent_bridge.approvals import (
    ALLOW_SESSION,
    Approvals,
    asks,
    hidden,
    leads_to,
    scope_of,
    tighter,
)
from isd_agent_bridge.broker import (
    RECORD_LIMIT,
    REFUSING,
    Pending,
    Requests,
    person_only,
)
from isd_agent_bridge.encoding import is_whole, whole
from isd_agent_bridge.errors import (
    AdapterError,
    ApprovalRefusedError,
    BrokenTextError,
    DeliveryUnknownError,
    MessageIdReusedError,
    MessageNotHeldError,
    ModelNotListedError,
    SessionClosedError,
    SettingsChangedError,
    UnknownSessionError,
)
from isd_agent_bridge.host import WorkspaceApprovals
from isd_agent_bridge.index import OVER, ListedSession
from isd_agent_bridge.interface import (
    AgentAdapter,
    ApprovalReply,
    ApprovalRequest,
    Attachment,
    BridgeEvent,
    Capabilities,
    EventKind,
    ExecutionPolicy,
    Json,
    PreparedTurn,
    ReferenceAttachment,
    SessionApproval,
    SessionInfo,
    SessionScope,
    SessionSecrets,
    SessionSpec,
    UserTurn,
    WorkspaceViewAttachment,
)
from isd_agent_bridge.names import first_words, shown
from isd_agent_bridge.offers import Offers, ProviderOffer
from isd_agent_bridge.payloads import DELTA_KINDS, EndReason, RequestRecord
from isd_agent_bridge.redact import Redactor, written_signs
from isd_agent_bridge.wire import RunSettings, SessionSettings
from isd_workspace_protocol import Actor, ResourceRef

_log = logging.getLogger(__name__)

ITEM_CAP = 262_144
"""Characters the core holds of one item that has not completed (ADR 0007, point 3)."""
MAX_PIECES = 20_000
"""And how many of its latest pieces, as events, for a window that comes back."""
MAX_BEHIND = 10_000
"""Events a listener may leave unread before its stream ends; it then comes back."""

Pin = Callable[[SessionInfo, UserTurn], Awaitable[UserTurn]]
Render = Callable[[SessionInfo, UserTurn], Awaitable[PreparedTurn]]


class Rendered(PreparedTurn):
    """What ``render`` may give: a ``PreparedTurn``, which is as ADR 0002 has it, with
    what the person is to be told of the message once the runtime has it."""

    left_out: str | None = None
    """The words of a ``references-left-out`` notice, for the session's record."""


async def plain_turn(session: SessionInfo, turn: UserTurn) -> PreparedTurn:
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

    @property
    def given(self) -> int:
        """The highest number that may have been given to an event, or 0."""
        ...

    def numbered(self, seq: int) -> None:
        """``seq`` was given to an event, which may be one that is not kept."""
        ...

    def append(self, event: BridgeEvent) -> Awaitable[None] | None:
        """Keep ``event``. What is returned, if anything, is done once listeners may be
        given the event; it does not fail."""
        ...

    def after(self, seq: int) -> Sequence[BridgeEvent]: ...

    def clean(self, text: str) -> str:
        """``text`` as the project folder may hold it: what the log leaves out of an
        event is left out of it too."""
        ...

    @property
    def altered(self) -> bool:
        """Something other than Studio has changed what was kept."""
        ...

    @property
    def unchecked(self) -> bool:
        """Studio had nothing to check what was kept against, so it cannot tell."""
        ...

    def watch(self, report: Callable[[str, str], None]) -> None:
        """``report(code, message)`` tells the person what they have to know of the
        record."""
        ...

    def hide(self, values: Sequence[str]) -> None:
        """Leave ``values`` out of what is written from here on: an account's e-mail and
        IDs."""
        ...

    async def flush(self) -> None:
        """Until everything that was appended is kept."""
        ...

    async def check(self) -> None:
        """Once a session is closed: look over all that is kept, and report."""
        ...


class MemoryLog:
    altered = False  # nobody else writes it
    unchecked = False

    def __init__(self) -> None:
        self._events: list[BridgeEvent] = []

    @property
    def given(self) -> int:
        return self._events[-1].seq if self._events else 0

    def numbered(self, seq: int) -> None:
        pass  # it lives as long as the service

    def append(self, event: BridgeEvent) -> None:
        self._events.append(event)

    def after(self, seq: int) -> Sequence[BridgeEvent]:
        start = bisect.bisect_right(self._events, seq, key=lambda event: event.seq)
        return self._events[start:]

    def watch(self, report: Callable[[str, str], None]) -> None:
        pass  # memory keeps what it is given

    def hide(self, values: Sequence[str]) -> None:
        pass  # nothing is written

    def clean(self, text: str) -> str:
        return text

    async def flush(self) -> None:
        pass

    async def check(self) -> None:
        pass


class Listing(Protocol):
    """The lists of the projects' sessions (``index.SessionIndex``)."""

    async def put(
        self, project: ResourceRef, row: ListedSession, opening: str | None = None
    ) -> None: ...
    async def hold(self, project: ResourceRef, run_id: str, held: bool) -> None: ...
    async def said(self, project: ResourceRef, session_id: str) -> bool: ...
    async def remove(self, project: ResourceRef, session_id: str) -> None: ...
    async def settle(
        self, project: ResourceRef, held: Collection[str]
    ) -> Sequence[ListedSession]: ...


class FolderTurn(Protocol):
    """The service's look at a project's folder over one turn (ADR 0021). What it
    found is the data of a ``turn-files`` notice without its code."""

    def ended(self) -> Json | Awaitable[Json]:
        """The turn has ended: what changed while it ran, at once where there is
        nothing to wait for."""
        ...

    def so_far(self) -> Json:
        """The same as far as it is known by now, where there is no time to wait."""
        ...

    def drop(self) -> None:
        """No turn came of it."""
        ...


class Folders(Protocol):
    """What looks at projects' folders (ADR 0021)."""

    def turn(self, session: SessionInfo, folder: Path) -> FolderTurn:
        """A turn of ``session`` begins now. ``folder`` is the one it works in. It
        returns at once."""
        ...


_UNLISTED = (
    "Studio could not write this session into the project's list of sessions, so it "
    "may be missing or out of date there."
)


_NOT_HELD: Final = (
    "This message is not held: it was sent or withdrawn already, or never held."
)
_BROKEN: Final = (
    "This cannot be sent: part of its text is broken, such as half of an emoji. "
    "Change the text and try again."
)
_REUSED: Final = "This message's ID is another message's already: it was not sent."
_UNSURE: Final = (
    "It is not known whether the agent got this message: it is not sent again."
)
_OTHER_SETTINGS: Final = (
    "What this session runs with is not what you saw when you sent the message, so the "
    "message was not sent. Look at its settings and send it again."
)
_REVOKED: Final = "You revoked an approval for this session: the agent asks again."
_REFUSED: Final = (
    "You refused what an approval for this session covered, so it has ended: the "
    "agent asks again."
)
_SUSPENDED: Final = (
    "An approval for this session is no longer in force, because the session's limits "
    "are tighter now. It does not come back: the agent asks again."
)
_NOT_GIVEN: Final = (
    "An approval for this session could not answer this request, so it waits for "
    "your answer."
)
_NOT_DELIVERED: Final = (
    "Your answer did not reach the agent. Please answer this request again."
)
# how long the Stop of "deny and stop" waits for the no to be kept before it goes ahead
_STOP_WAIT: Final = 2.0
_STOP_FAILED: Final = (
    "Stop did not reach the agent's turn, which goes on. Press Stop again."
)
_NO_KEPT_STOP_FAILED: Final = (
    "Your no is kept. Stop did not reach the agent's turn, which goes on. Press Stop "
    "again."
)
_REASON_NOT_KEPT: Final = (
    "Your reason did not reach the agent: your no could not be saved."
)
_UNRECORDED = (
    "Your answer went to the agent before Studio could write it into the record of "
    "this session."
)


IDENTIFY_TIMEOUT = 5.0
"""Seconds a session's opening waits to hear who is signed in (ADR 0016)."""
_UNIDENTIFIED = (
    "Studio could not ask who is signed in, so an account's e-mail or ID may stand in "
    "the record of this session."
)


async def memory_log(session_id: str, run_id: str, spec: SessionSpec) -> EventLog:
    return MemoryLog()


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


class _Redactor(Redactor):
    """The core's: what it lets out holds no secret, and nothing that cannot be encoded.
    A runtime's text may hold half a character, and one event with it would stop every
    stream at it."""

    def text(self, value: str) -> str:
        return super().text(whole(value))


def _refuse_broken(*values: Any) -> None:
    """Refuse what a client sent with text that cannot be encoded, before any of it is
    recorded or given to a runtime."""
    if not is_whole(values):
        raise BrokenTextError(_BROKEN)


class _Session:
    def __init__(
        self,
        adapter: AgentAdapter,
        native_session: str,
        info: SessionInfo,
        *,
        log: EventLog,
        folder: Path,
        after_seq: int,
        cap: int,
        clock: Callable[[], datetime],
        secrets: Sequence[str],
        identifiers: Sequence[str],
    ) -> None:
        self.adapter = adapter
        self.native_session = native_session  # the adapter's ID of the live session
        self.info = info
        self.secrets = list(dict.fromkeys(secrets))  # every value it was ever given
        self.redact = _Redactor(self.secrets)
        # every account it was signed in to, which its log leaves out
        self.identifiers = list(dict.fromkeys(identifiers))
        self.log = log
        self.folder = folder  # the project's, which the log leaves out
        self.seq = after_seq
        self.released = after_seq  # the latest number that listeners may have
        self.outbox: deque[tuple[BridgeEvent, Awaitable[None] | None]] = deque()
        self.sender: asyncio.Task[None] | None = None
        self.cap = cap
        self.clock = clock
        self.items: dict[str, _Item] = {}
        self.listeners: list[_Listener] = []
        self.turns: set[str] = set()  # open, or sent to and not yet ended
        self.ended: set[str] = set()
        self.stopped: set[str] = set()  # the turns the person pressed Stop on
        self.marks: dict[str, int] = {}  # by turn, where the workspace service was then
        self.halted: int | None = None  # the mark of the last turn, if that was stopped
        self.presses: set[object] = set()  # one token for each Stop of the person
        self.change: tuple[Json, set[str]] | None = None  # and the turns it misses
        self.runs: Json = {}  # what its turns run with, of RunSettings' fields
        # chosen, and left out when it was resumed: the runtime's own runs, not these
        self.left_out: Json = {}
        self.model_unchecked = False  # ``runs`` has it only from the list's line
        self.sending = asyncio.Lock()
        self.closing = False
        self.closed = False  # the adapter has closed it
        # closed, or opened again: it writes no more of its own (``_publish``)
        self.finished = False
        self.replaced = False  # opened again since
        self.over = False  # no more events will come
        self.reader: asyncio.Task[None] | None = None
        # its line in the project's list, where there is a list
        self.listing: Listing | None = None
        self.listed: ListedSession | None = None
        self.opening: str | None = None  # the first words said, for the list
        self.from_record = False  # it is only read: no runtime has named it
        self.holding: bool | None = None  # what its run is yet to be told
        self.applying: Json = {}  # of the list's line, once a change is applied
        self.lister: asyncio.Task[None] | None = None
        self.unlisted = False  # the line in the list is not the latest
        self.list_failed = False
        self.requests = Requests()
        self.held: UserTurn | None = None  # the message that waits for a turn's end
        self.added: list[str] = []  # the IDs of the messages added to it
        # of each ID that is held or went out: a hash of what the client sent under it,
        # and, once it is out, its turn; None where it is not known that it arrived
        self.said: dict[str, str] = {}
        self.gone: dict[str, str | None] = {}
        self.free_at: set[object] = set()  # the Stops pressed when that turn ended
        # sends the held message, once what says that its turn completed is written
        self.freed: Callable[[Awaitable[None] | None], None] | None = None
        self.delivering: asyncio.Task[None] | None = None
        self.writing = False  # the held message is being given to the runtime
        # one for all the openings of this session: the held messages that are with the
        # runtime, and the ends of messages that came where no session was open to tell
        # them, as they came and when, by the message's ID
        self.underway: set[str] = set()
        # by message ID: the kind, data, turn and time of it, and its notice
        self.untold: dict[
            str, tuple[EventKind, Json, str | None, datetime, Json | None]
        ] = {}
        # the session that is open under this one's ID, if one is
        self.now: Callable[[], _Session | None] = lambda: None
        self.workspace: WorkspaceApprovals | None = None
        self.expiring: set[asyncio.Task[None]] = set()
        self.approvals = Approvals()  # for this session, while it is held open
        # what the person refused that an approval could cover, in order (ADR 0019)
        self.refusals: list[tuple[SessionScope, dict[str, str], ApprovalRequest]] = []
        self.preset = ""  # the preset that turns run under
        self.commands: dict[str, str] = {}  # by item ID, what it runs
        # by item ID, the files it changes and the agent's own signs in their names
        self.changes: dict[str, tuple[list[Json], list[Json] | None]] = {}
        self.cover: Callable[[Pending], Coroutine[Any, Any, None]] | None = None
        self.covering: set[asyncio.Task[None]] = set()
        # the looks at the folder (``Folders``): of a message that is being handed
        # over, of the turns that run, and of those that ended and are not told yet
        self.folders: Folders | None = None
        self.coming: FolderTurn | None = None
        self.looking: dict[str, FolderTurn] = {}
        self.telling: dict[asyncio.Future[Json], tuple[str, FolderTurn]] = {}
        self.looks_ended = False  # the session takes no more events: none is begun

    # ---- what changed in the folder -----------------------------------------------

    def look_ahead(self) -> bool:
        """A message that may begin a turn is about to be handed over: what changes
        from now on may be the turn's. Whether a look was begun."""
        if self.folders is None or self.turns or self.coming is not None:
            return False
        self.coming = self.folders.turn(self.info, self.folder)
        return True

    def look_on(self, turn_id: str) -> None:
        """``turn_id`` runs: it has the look that was begun for its message, or one
        that begins now. None begins once the looks have ended, as where a send returns
        after its session closed: nothing would end it."""
        if self.folders is None or self.looks_ended:
            return
        if turn_id in self.looking or turn_id in self.ended:
            return
        coming, self.coming = self.coming, None
        self.looking[turn_id] = coming or self.folders.turn(self.info, self.folder)

    def look_not(self) -> None:
        """No turn came of the message that was to be handed over."""
        if self.coming is not None:
            self.coming.drop()
            self.coming = None

    def tell_files(self, turn_id: str) -> None:
        """``turn_id`` has ended: say what changed in the folder while it ran, once
        that is known. Nothing waits for it."""
        if self.folders is None:
            return
        turn = self.looking.pop(turn_id, None)
        if turn is None:  # it ended before the message that began it was answered
            turn, self.coming = self.coming, None
        if turn is None:
            self.say_files(turn_id, {"looked": "none"})
            return
        found = turn.ended()
        if isinstance(found, dict):
            self.say_files(turn_id, found)
            return
        task = asyncio.ensure_future(found)
        self.telling[task] = (turn_id, turn)
        task.add_done_callback(self._files_found)

    def _files_found(self, task: "asyncio.Future[Json]") -> None:
        told = self.telling.pop(task, None)
        if told is None or task.cancelled():
            return  # said already, or the service shuts down
        turn_id, turn = told
        if (error := task.exception()) is not None:
            _log.warning("a folder was not looked at: %s", type(error).__name__)
        self.say_files(turn_id, turn.so_far() if error else task.result())

    def say_files(self, turn_id: str, found: Json) -> None:
        self.publish("notice", {"code": "turn-files", **found}, turn_id=turn_id)

    def end_looks(self, *, say: bool) -> None:
        """The session takes no more events: say what is known by now of the turns
        that are still looked at."""
        self.looks_ended = True
        self.look_not()
        telling, self.telling = self.telling, {}
        for task, (turn_id, turn) in telling.items():
            found = task.done() and not task.cancelled() and task.exception() is None
            task.cancel()
            if say:
                self.say_files(turn_id, task.result() if found else turn.so_far())
        looking, self.looking = self.looking, {}
        for turn_id, turn in looking.items():
            if say:
                self.say_files(turn_id, turn.so_far())
            else:
                turn.drop()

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
        return self._publish(
            kind, data, turn_id=turn_id, item_id=item_id, raw=raw, at=at
        )[0]

    def _publish(
        self,
        kind: EventKind,
        data: Json,
        *,
        turn_id: str | None = None,
        item_id: str | None = None,
        raw: list[Json] | None = None,
        at: datetime | None = None,
    ) -> tuple[BridgeEvent, Awaitable[None] | None]:
        """``publish``, and what is done once the event is on the disk, where it has to
        be there before anyone hears of it. A session that is finished writes nothing:
        another numbers the log's events, or its closing has been recorded."""
        event = BridgeEvent(
            seq=self.seq + 1,
            session_id=self.info.session_id,
            turn_id=None if turn_id is None else whole(turn_id),
            item_id=None if item_id is None else whole(item_id),
            at=at or self.clock(),
            kind=kind,
            data=self.redact(data),
            provider=self.adapter.provider,
            raw=self.redact(raw or []),
        )
        self.requests.seen(event)  # also what only memory keeps: it has ended
        if self.finished:
            return event, None
        self.seq = event.seq
        self.log.numbered(event.seq)
        self._note_if(event)
        wait = None if kind in DELTA_KINDS else self.log.append(event)
        if wait is None and not self.outbox:
            self._give(event)
        else:  # behind one that is not on the disk yet: the order is that of the numbers
            self.outbox.append((event, wait))
            if self.sender is None or self.sender.done():
                self.sender = asyncio.get_running_loop().create_task(self._send())
        return event, wait

    # ---- its requests -------------------------------------------------------------

    def answering(
        self, pending: Pending, reply: ApprovalReply
    ) -> Awaitable[None] | None:
        """Put an answer into the record, before whoever asked gets it, and give what
        is done once it is on the disk (``approval.answered``, ADR 0017)."""
        request = pending.request
        data: Json = {
            "approval_id": request.approval_id,
            "option": pending.answer,
            "source": pending.source,
        }
        if pending.covered_by is not None:
            data["session_approval_id"] = pending.covered_by
        if pending.answer in REFUSING and reply.message is not None:
            data["message"] = reply.message
        if reply.updated_input is not None:
            data["updated_input"] = reply.updated_input
        if reply.granted is not None:
            data["granted"] = reply.granted
        if reply.answers is not None:
            typed, marked = _typed(request, reply.answers)
            if typed:
                data["answers"] = typed
            if marked:
                data["secret_answers"] = list(marked)
                self.hide(_strings(marked))  # nor where the runtime repeats it
        return self._publish(
            "approval.answered",
            data,
            turn_id=request.turn_id,
            item_id=request.item_id,
        )[1]

    def hide(self, values: Sequence[str]) -> None:
        """Leave ``values`` out of whatever is told from here on."""
        self.secrets.extend(values)
        self.redact.add(*values)

    def not_given(self, pending: Pending, message: str) -> None:
        """Say that an answer did not reach whoever asked, and the request waits."""
        self.publish(
            "notice",
            {
                "code": "approval-not-given",
                "approval_id": pending.request.approval_id,
                "message": message,
            },
            turn_id=pending.request.turn_id,
        )

    def runs_turn(self, turn_id: str) -> None:
        """A turn runs. Its mark is taken when it is first heard of."""
        self.turns.add(turn_id)
        if self.workspace is not None and turn_id not in self.marks:
            self.marks[turn_id] = self.workspace.mark()

    def void_asked(self, turns: Iterable[str]) -> None:
        """Nothing that these stopped turns asked of the workspace service can be approved
        from now, also what has not become a request yet (ADR 0003, section 3)."""
        marks = [self.marks[turn] for turn in turns if turn in self.marks]
        if self.workspace is not None and marks:
            self.workspace.stopped(self.info.session_id, min(marks))

    def stop_failed(self, pending: Pending, message: str) -> None:
        """Say that the Stop of "deny and stop" did not reach the turn."""
        self.publish(
            "notice",
            {
                "code": "stop-failed",
                "approval_id": pending.request.approval_id,
                "message": message,
            },
            turn_id=pending.request.turn_id,
        )

    def void(self, pending: Pending, reason: EndReason) -> None:
        """End a request that nobody can answer any more, and tell the workspace
        service of one that is its own (ADR 0002, section 8)."""
        request = pending.request
        data: Json = {
            "approval_id": request.approval_id,
            "source": "void",
            "reason": reason,
            "option": None,
        }
        if pending.handed and pending.answer is not None:
            # given, and whether whoever asked has it is not known
            data["source"], data["option"] = pending.source, pending.answer
            if pending.covered_by is not None:
                data["session_approval_id"] = pending.covered_by
        self.publish(
            "approval.resolved",
            data,
            turn_id=request.turn_id,
            item_id=request.item_id,
        )
        if request.kind == "workspace" and self.workspace is not None:
            task = asyncio.get_running_loop().create_task(
                _expire(self.workspace, request.approval_id)
            )
            self.expiring.add(task)
            task.add_done_callback(self.expiring.discard)

    # ---- a message on its way -----------------------------------------------------

    async def note_sending(self, turn: UserTurn) -> None:
        """Note that a message is about to be handed over, and wait until that is on
        the disk (ADR 0020). A log that records no more, or takes too long, keeps no
        message from going."""
        written = self._publish("input.sending", self.message(turn, ()))[1]
        if written is not None:
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(RECORD_LIMIT):
                    await asyncio.shield(written)

    def never_arrived(self, turn: UserTurn) -> None:
        """A noted message did not reach the runtime: its ID is free. Where the session
        was opened again before that was known, the note stays without an end, and the
        ID taken (ADR 0020, point 2)."""
        if not self.replaced:
            self.tell("input.refused", {"message_id": turn.message_id})

    def tell(
        self,
        kind: Literal["input.sent", "input.withdrawn", "input.refused"],
        data: Json,
        *,
        turn_id: str | None = None,
        notice: Json | None = None,
    ) -> None:
        """Say what became of a message. It is the one thing that a finished session
        still has said: by the session that is open then, among whose events it is
        numbered, and where none is open by the next opening (``_tell_untold``).
        ``notice`` is the data of one that belongs to it, and is said right after it."""
        message_id = str(data["message_id"])
        self.underway.discard(message_id)
        if not self.finished:
            self.publish(kind, data, turn_id=turn_id)
            if notice is not None:
                self.publish("notice", notice, turn_id=turn_id)
            return
        now = self.now()
        if now is None:
            after = None if notice is None else self.redact(notice)
            kept = kind, self.redact(data), turn_id, self.clock(), after
            self.untold[message_id] = kept
            return
        ids = (message_id, *data.get("added", ()))
        if kind == "input.sent":
            now.gone.update(dict.fromkeys(ids, turn_id))
        elif not data.get("may_have_arrived"):  # known not to have arrived: free
            for one in ids:
                now.gone.pop(one, None)
        now.publish(kind, self.redact(data), turn_id=turn_id)
        if notice is not None:
            now.publish("notice", self.redact(notice), turn_id=turn_id)

    # ---- its held message ---------------------------------------------------------

    def hold(self, turn: UserTurn, added: Sequence[str] = ()) -> None:
        """Keep a message until the turn that runs has ended (ADR 0007, point 4)."""
        self.held, self.added = turn, list(added)
        self.publish("input.held", self.message(turn, self.added))

    def withdraw(self, reason: str) -> None:
        """The held message is not sent: it goes back, whole (ADR 0007, point 5)."""
        turn, self.held, added, self.added = self.held, None, self.added, []
        if turn is not None:
            self.back(turn, added, reason)

    def back(
        self,
        turn: UserTurn,
        added: Sequence[str],
        reason: str,
        *,
        may_have_arrived: bool = False,
    ) -> None:
        """A message goes back to who sent it, whole. Where it is not known that the
        runtime does not have it, that is said, and none of its IDs is sent again."""
        data = {**self.message(turn, added), "reason": reason}
        if may_have_arrived:
            data["may_have_arrived"] = True
            self.gone.update(dict.fromkeys((turn.message_id, *added)))
        self.tell("input.withdrawn", data)

    def message(self, turn: UserTurn, added: Sequence[str]) -> Json:
        """A message as an ``input`` event holds it, with the hash of each of its IDs."""
        ids = (turn.message_id, *added)
        digests = {one: self.said[one] for one in ids}
        return {**_words(turn), **_added(added), "digests": digests}

    def turn_over(
        self, turn_id: str, status: object, written: Awaitable[None] | None
    ) -> None:
        """A turn has ended: what becomes of the held message."""
        if self.held is None:
            return
        if turn_id in self.stopped or status == "interrupted":
            self.withdraw("turn-interrupted")
        elif status != "completed":
            self.withdraw("turn-failed")
        elif not self.turns and self.freed is not None:
            self.free_at = set(self.presses)
            self.freed(written)

    # ---- approvals for this session ----------------------------------------------

    def _offer(
        self, data: Json, item_id: str | None
    ) -> tuple[SessionScope, dict[str, str]] | None:
        """Say on a request what "allow for this session" would cover, and offer it only
        where that can be said. What a runtime offers of its own is taken off: the
        bridge keeps these approvals itself (ADR 0002, section 8). Returns what was
        offered, and where its paths lead."""
        if data.get("kind") == "file-change" and item_id in self.changes:
            changes, signs = self.changes[item_id]
            detail = {**(data.get("detail") or {}), "changes": changes}
            own = detail.pop("agent_signs", None)
            if own is not None and signs is not None:  # known of both, or of neither
                detail["agent_signs"] = [*own, *signs]
            data["detail"] = detail
        options = [
            option
            for option in data.get("options") or []
            if option.get("id") != ALLOW_SESSION.id
        ]
        data["options"] = options
        data.pop("session_scope", None)
        at = next(
            (n for n, o in enumerate(options) if o.get("id") == "allow-once"), None
        )
        if at is None or not asks(self.preset):
            return None
        scope = scope_of(
            str(data.get("kind")),
            data.get("detail") or {},
            command=self.commands.get(item_id or ""),
        )
        # by the adapter, or by the redaction that the card goes through
        if scope is not None and hidden(self.redact(scope.items)):
            scope = None
        real = None if scope is None else leads_to(self.folder, scope)
        if scope is None or real is None:
            return None
        options.insert(at + 1, ALLOW_SESSION.model_dump(mode="json"))
        data["session_scope"] = scope.model_dump(mode="json")
        return scope, real

    def _asked(
        self, approval_id: str, offered: tuple[SessionScope, dict[str, str]] | None
    ) -> None:
        """A request has been asked: keep what it offers for the person's answer, and
        answer it where an approval of the session covers it."""
        if offered is None or approval_id not in self.requests:
            return
        pending = self.requests.get(approval_id)
        pending.scope, pending.real = offered
        stopped = self.stopping(pending.request.turn_id)
        if stopped or self.closing or pending.state != "waiting" or self.cover is None:
            return
        given = self.approvals.covering(*offered)
        if given is None:
            return
        pending.answer, pending.covered_by = ALLOW_SESSION.id, given
        pending.source = "session-approval"
        task = asyncio.get_running_loop().create_task(self.cover(pending))
        self.covering.add(task)
        task.add_done_callback(self.covering.discard)

    def stopping(self, turn_id: str | None) -> bool:
        """Whether a Stop is ending the turn of a request: its own, or one that runs
        where the request names none. Nothing that such a turn asks is answered."""
        return turn_id in self.stopped if turn_id else bool(self.turns & self.stopped)

    def _as_answered(self, data: Json) -> None:
        """A runtime says that it has an answer: name the person's option, or the
        approval that covered the request, where it was given "allow once" instead."""
        approval_id = str(data.get("approval_id"))
        if data.get("source") != "person" or approval_id not in self.requests:
            return
        pending = self.requests.get(approval_id)
        if pending.handed and pending.answer is not None:
            data["option"], data["source"] = pending.answer, pending.source
            if pending.covered_by is not None:
                data["session_approval_id"] = pending.covered_by

    def _under(self, preset: str | None) -> list[tuple[EventKind, Json]]:
        """A turn runs under ``preset`` from here. Under tighter limits than before, no
        approval that the session has is in force any more, for good (ADR 0006): what
        is to be told of it."""
        if preset is None:
            return []
        ended = self.approvals.suspend(preset) if tighter(preset, self.preset) else []
        self.preset = preset
        if ended:
            self.note_approvals()
        asked = {
            a.session_approval_id: a.from_approval for a in self.approvals.listed()
        }
        return [
            (
                "notice",
                {
                    "code": "approval-suspended",
                    "session_approval_id": given,
                    "from_approval": asked[given],
                    "message": _SUSPENDED,
                },
            )
            for given in ended
        ]

    def give(self, pending: Pending) -> str | None:
        """Keep the person's "allow for this session". The new approval's ID, or None
        where one in force covers it already."""
        assert pending.scope is not None  # or it was not offered
        request_id = pending.request.approval_id
        made = self.approvals.give(
            pending.scope, pending.real, request_id, self.clock()
        )
        if made is not None:
            self.note_approvals()
        return made

    def refused(self, pending: Pending) -> None:
        """The person said no to a request: every approval in force that covers it has
        ended with that (ADR 0019)."""
        if pending.scope is None:  # nothing could cover it
            return
        self.refusals.append((pending.scope, pending.real, pending.request))
        ended = self.approvals.every_covering(pending.scope, pending.real)
        for given in ended:
            gone = self.approvals.revoke(given)
            self.publish(
                "notice",
                {
                    "code": "approval-revoked",
                    "session_approval_id": given,
                    "from_approval": gone.from_approval,
                    "approval_id": pending.request.approval_id,  # what was refused
                    "message": _REFUSED,
                },
                turn_id=pending.request.turn_id,
            )
        if ended:
            self.note_approvals()

    def refused_since(self, made: str | None, mark: int) -> str | None:
        """``made``, an approval of an "allow for this session" that waited for the disk,
        unless a refusal that came meanwhile covers it: that refusal ends it as well."""
        for scope, real, request in self.refusals[mark:]:
            if made is not None and self.approvals.covers(made, scope, real):
                gone = self.approvals.revoke(made)
                self.publish(
                    "notice",
                    {
                        "code": "approval-revoked",
                        "session_approval_id": made,
                        "from_approval": gone.from_approval,
                        "approval_id": request.approval_id,  # what was refused
                        "message": _REFUSED,
                    },
                    turn_id=request.turn_id,
                )
                self.note_approvals()
                return None
        return made

    def shown(self, approval: SessionApproval) -> SessionApproval:
        """``approval`` with no secret in what it names."""
        return approval.model_copy(update={"rule": self.redact(approval.rule)})

    def note_approvals(self) -> None:
        """Show in the project's list what has been given. It grants nothing."""
        if self.listed is None:
            return
        given = [
            _without_paths(self.log, self.shown(approval).model_dump(mode="json"))
            for approval in self.approvals.listed()
        ]
        self.listed = self.listed.model_copy(update={"session_approvals": given})
        self.note()

    def settings(self, again: RunSettings | None = None) -> SessionSettings:
        """What the session runs with and what its next turn changes. One that does not
        run has what it goes on with when it is opened again: ``again`` says the limits
        that it then gets, and what was chosen and not used counts."""
        chosen = {} if self.change is None else self.change[0]
        if self.over or self.closing:
            values = {**self.runs, **chosen}
            if again is not None:
                values.update(preset=again.preset, network=again.network)
            return SessionSettings(now=self._shown_settings(values))
        # one whose runtime failed has a next turn too: its next message starts the
        # runtime again, with what was chosen
        then = {k: v for k, v in chosen.items() if self.runs.get(k) != v}
        return SessionSettings(
            now=self._shown_settings(self.runs),
            next=self._shown_settings(then) if then else None,
        )

    def _shown_settings(self, values: Json) -> RunSettings:
        """``values`` as they are told, with no secret and no path: a model's name is a
        client's word or the runtime's."""
        return RunSettings.model_validate(
            {
                name: self.log.clean(self.redact.text(value))
                if name in ("model", "reasoning_effort")
                else value
                for name, value in values.items()
            }
        )

    def as_seen(self, seen: RunSettings | None, *, held: bool) -> None:
        """Refuse a message that would be worked on with other than ``seen``, which is
        what its sender saw. A value that is not known on either side is no difference.

        A ``held`` message, and one that begins a turn, gets what the next turn gets.
        One that joins a running turn gets what that turn runs with; where the person
        has stopped that turn, it may begin the next one instead, so both count."""
        if seen is None:
            return
        change, without = self.change or ({}, set())
        after = {**self.runs, **change}
        # A turn that began after the change has it, also before it has said so
        joins = bool(self.turns) and not held
        gets = [self.runs if joins and self.turns <= without else after]
        if joins and self.turns <= self.stopped:
            # the adapter may find the turn over by the time the message reaches it
            gets.append(after)
        for values in gets:
            given = self._shown_settings(values)
            for name in RunSettings.model_fields:
                saw, got = getattr(seen, name), getattr(given, name)
                if saw is not None and got is not None and saw != got:
                    raise SettingsChangedError(_OTHER_SETTINGS)
                if got is None and saw is not None and saw == self.left_out.get(name):
                    raise SettingsChangedError(_OTHER_SETTINGS)

    # ---- its line in the list ---------------------------------------------------

    def _note_if(self, event: BridgeEvent) -> None:
        """Write the list's line again where ``event`` changes what it says."""
        kind, data = event.kind, event.data
        if self.listed is None:
            return
        if kind == "session.state":
            if self.info.state in OVER:
                self.holding = False
        elif _said(kind, data):
            if self.opening:
                return
            self.opening = self.words_of(data)
        elif kind == "turn.started":
            if isinstance(model := data.get("model"), str):
                self.listed = self.listed.model_copy(update={"model": model})
        elif kind == "session.configured":
            if data.get("status") != "applied":
                return
            self.listed = self.listed.model_copy(update=self.applying)
            self.applying = {}
        elif kind != "turn.ended" and not (
            kind == "notice" and data.get("code") == "thread-started-again"
        ):
            return
        self.note()

    def words_of(self, data: Json) -> str:
        """What a message that was said gives the list to name the session by: its first
        line, as the log holds it; empty where it has no words."""
        text = data.get("text")
        return first_words(text, self.clean) if isinstance(text, str) else ""

    def clean(self, text: str) -> str:
        """``text`` without what the session's record leaves out."""
        return self.log.clean(self.redact.text(text))

    def note(self) -> None:
        """The session's line in the list is not what it is: write it."""
        if self.finished or self.listing is None or self.listed is None:
            return
        title = None if self.from_record else self.info.title
        update: Json = {
            "native_id": self.info.native_id,
            "state": self.info.state,
            "title": None if title is None else self.log.clean(title),
            "updated_at": self.clock(),
        }
        # a model chosen where no turn runs and none waits: the list has it at once, so
        # a service that starts anew knows of it
        model = None if self.change is None else self.change[0].get("model")
        if model is not None and not self.turns and self.held is None:
            update["model"] = self.log.clean(self.redact.text(model))
        self.listed = self.listed.model_copy(update=update)
        self.unlisted = True
        if self.lister is None or self.lister.done():
            self.lister = asyncio.get_running_loop().create_task(self._list())

    async def _list(self) -> None:
        while self.unlisted:
            self.unlisted = False
            assert self.listing is not None and self.listed is not None
            try:
                if (held := self.holding) is not None:
                    self.holding = None
                    await self.listing.hold(self.info.project, self.listed.run_id, held)
                await self.listing.put(self.info.project, self.listed, self.opening)
            except Exception as error:  # noqa: BLE001 - the list is for showing only
                _log.warning("a session could not be listed: %s", type(error).__name__)
                if not self.list_failed:
                    self.list_failed = True
                    self.publish(
                        "notice", {"code": "index-failed", "message": _UNLISTED}
                    )

    async def noted(self) -> None:
        """Until the list's line has been written."""
        if self.lister is not None:
            await asyncio.shield(self.lister)

    def _give(self, event: BridgeEvent) -> None:
        self.released = event.seq
        for listener in list(self.listeners):
            listener.queue.put_nowait(event)
            if listener.queue.qsize() > listener.limit:
                self.listeners.remove(listener)
                listener.queue.put_nowait(None)

    async def _send(self) -> None:
        while self.outbox:
            event, wait = self.outbox[0]
            if wait is not None:
                await wait
            self.outbox.popleft()
            self._give(event)

    async def settle(self) -> None:
        """Until listeners have been given every event there is, and the log holds it,
        and the list's line is written."""
        while True:
            await self.noted()
            await self.log.flush()  # what it finds it may tell, which is an event too
            if self.sender is None or self.sender.done():
                return
            await asyncio.shield(self.sender)

    def replay(self, after: int) -> list[BridgeEvent]:
        """What a listener that has seen ``after`` needs before the live stream. What
        is not given yet it gets there."""
        events = [e for e in self.log.after(after) if e.seq <= self.released]
        for item in self.items.values():
            if after < item.dropped_seq <= self.released:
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
            events.extend(
                piece for piece in item.pieces if after < piece.seq <= self.released
            )
        return sorted(events, key=lambda event: event.seq)

    def told(self) -> int:
        """The number of the last event that a stream from the start is given now.
        ``released`` may be far above it: a log that is opened again goes on from a
        number that no event has had."""
        events = self.replay(0)
        return events[-1].seq if events else 0

    # ---- what comes in ----------------------------------------------------------

    def take(self, event: BridgeEvent) -> None:
        """An event of the adapter's: keep count of it, then send it on."""
        data = dict(event.data)
        kind, item_id = event.kind, event.item_id
        after: list[tuple[EventKind, Json]] = []
        offered = None
        if kind == "command.started" and item_id is not None:
            if isinstance(command := data.get("command"), str):
                self.commands[item_id] = command
        elif kind == "file.changed" and item_id is not None and data.get("changes"):
            self.changes[item_id] = (
                [_named_change(c) for c in data["changes"]],
                _named_signs(data.get("agent_signs")),
            )
        ends = False  # a turn's end, told for the first time
        if kind == "turn.started" and event.turn_id:
            self.look_on(event.turn_id)
            self.runs_turn(event.turn_id)
            self._forget_recorded()
            if self.change is not None and event.turn_id not in self.change[1]:
                after.append(
                    ("session.configured", {"status": "applied", **self.change[0]})
                )
                after += self._under(self.change[0].get("preset"))
                self.runs.update(self.change[0])
                self.change = None
            # the adapter's own word for this turn
            self.runs.update(_settings_of(data))
        elif kind == "turn.ended" and event.turn_id:
            ends = event.turn_id not in self.ended
            self.turns.discard(event.turn_id)
            self.ended.add(event.turn_id)
            if not self.turns:
                self.commands.clear()
                self.changes.clear()
            if event.turn_id in self.stopped:
                data["stopped_by"] = "person"
                self.void_asked([event.turn_id])  # what it sent since the Stop too
            mark = self.marks.pop(event.turn_id, None)
            if ends:
                self.halted = mark if event.turn_id in self.stopped else None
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
            offered = self._offer(data, item_id)
        elif kind == "approval.resolved":
            self._as_answered(data)
        elif item_id is not None:
            self._follow(event, data)
        published, written = self._publish(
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
        if kind == "turn.ended" and event.turn_id:
            self.turn_over(event.turn_id, data.get("status"), written)
            if ends:
                self.tell_files(event.turn_id)
        if kind == "approval.requested":
            self._asked(str(data.get("approval_id")), offered)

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
                self.info = self.info.model_copy(update={"state": "failed"})
                self.publish("session.state", {"state": "failed"})
            self.record_open()
            if not cancelled:
                self.withdraw("session-closed")
                for pending in self.requests.open():
                    self.void(pending, "session-closed")
                self.approvals.clear()
                # A turn whose end the adapter has not told: nothing will tell it now
                for turn_id in sorted(self.turns):
                    data: Json = {"status": "interrupted"}
                    if turn_id in self.stopped:
                        data["stopped_by"] = "person"
                    self.publish("turn.ended", data, turn_id=turn_id)
                    if self.folders is not None and turn_id not in self.looking:
                        self.say_files(turn_id, {"looked": "none"})
            self.end_looks(say=not cancelled)
            await self.log.check()  # what it finds it tells, which is an event too
            await self.settle()
            self.over = True
            for listener in self.listeners:
                listener.queue.put_nowait(None)
            self.listeners.clear()


async def _expire(workspace: WorkspaceApprovals, approval_id: str) -> None:
    try:
        await workspace.expire(approval_id)
    except Exception as error:  # noqa: BLE001 - its own record ends it at a restart too
        _log.warning("a request was not expired: %s", type(error).__name__)


def _joined(held: UserTurn, more: UserTurn) -> UserTurn:
    """The held message with another added to it, under the held one's ID (ADR 0007,
    point 4): the texts with a blank line between them, the attachments one after the
    other. A message carries one workspace view: the newer one, or the held one where
    the newer message has none."""
    between = "\n\n" if held.text and more.text else ""
    shift = len((held.text + between).encode("utf-8", "surrogatepass"))
    view = any(isinstance(a, WorkspaceViewAttachment) for a in more.attachments)
    kept = [
        a
        for a in held.attachments
        if not (view and isinstance(a, WorkspaceViewAttachment))
    ]
    moved: list[Attachment] = [
        a.model_copy(update={"span": (a.span[0] + shift, a.span[1] + shift)})
        if isinstance(a, ReferenceAttachment) and a.span is not None
        else a
        for a in more.attachments
    ]
    return UserTurn(
        message_id=held.message_id,
        text=held.text + between + more.text,
        attachments=[*kept, *moved],
    )


def _added(ids: Sequence[str]) -> Json:
    return {"added": list(ids)} if ids else {}


def _digest(s: _Session, turn: UserTurn) -> str:
    """What tells a message that is asked again from another under its ID: a hash of
    the words and attachments as the client sent them. What the record leaves out is
    left out first, so that the hash tells nothing that the record does not."""
    sent = turn.model_dump(mode="json", exclude={"message_id"})
    text = s.log.clean(json.dumps(s.redact(sent), sort_keys=True))
    return hashlib.sha256(text.encode()).hexdigest()


def _may_have_arrived(error: BaseException) -> bool:
    """An adapter says where it knows that a message did not arrive: any
    ``AdapterError`` but ``DeliveryUnknownError``."""
    known = isinstance(error, AdapterError)
    return not known or isinstance(error, DeliveryUnknownError)


def _says_gone(event: BridgeEvent) -> bool:
    return event.kind == "notice" and event.data.get("code") == "conversation-gone"


def _words(turn: UserTurn) -> Json:
    """A message as an event holds it."""
    return {
        "message_id": turn.message_id,
        "text": turn.text,
        "attachments": [a.model_dump(mode="json") for a in turn.attachments],
    }


_NAMED = ("path", "kind", "move_to")  # of a file change, what is not its text


def _named_change(change: Any) -> Json:
    """A file change without its text: the file, what is done, and where it moves."""
    return {name: change[name] for name in _NAMED if change.get(name) is not None}


def _named_signs(signs: list[Json] | None) -> list[Json] | None:
    """Of the signs in a file change's event, those in what ``_named_change`` keeps."""
    if signs is None:
        return None
    return [s for s in signs if s["at"][-1] in _NAMED]


def _typed(request: ApprovalRequest, answers: Json) -> tuple[Json, Json]:
    """The answers that a reply carries, in two parts: what may be written, and what is
    marked secret. One that the request does not name is taken to be secret."""
    detail = request.detail
    plain: set[str] = set()
    if request.kind == "user-input":
        plain = {
            str(question.get("id"))
            for question in detail.get("questions") or []
            if isinstance(question, dict) and not question.get("isSecret")
        }
    elif request.kind == "mcp-elicitation":
        schema = detail.get("requested_schema")
        fields = schema.get("properties") if isinstance(schema, dict) else None
        plain = {
            name
            for name, field in (fields or {}).items()
            if not (
                isinstance(field, dict)
                and (field.get("writeOnly") or field.get("format") == "password")
            )
        }
    else:
        return {}, {}  # no other kind asks for words
    typed = {name: value for name, value in answers.items() if name in plain}
    return typed, {k: v for k, v in answers.items() if k not in plain}


def _strings(value: Any) -> list[str]:
    """Every string that ``value`` holds, keys left out."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        value = list(value.values())
    if isinstance(value, list):
        return [found for item in value for found in _strings(item)]
    return []


def _without_paths(log: EventLog, value: Any) -> Any:
    """``value`` for the list, which is in the project: without the home folder's and
    the project's paths."""
    if isinstance(value, str):
        return log.clean(value)
    if isinstance(value, dict):
        return {name: _without_paths(log, v) for name, v in value.items()}
    if isinstance(value, list):
        return [_without_paths(log, item) for item in value]
    return value


def _new_id() -> str:
    return f"agent-{uuid.uuid4().hex}"


def _cleaned(log: EventLog, policy: ExecutionPolicy) -> Json:
    """``policy`` for the list, which is in the project: its folders without the home
    folder's and the project's paths."""
    data = policy.model_dump(mode="json")
    data["extra_writable"] = [log.clean(path) for path in data["extra_writable"]]
    return data


def _settings_of(said: Mapping[str, Any]) -> Json:
    """What ``said`` says of a session's settings. A value that is none of Studio's is
    left out: the project's list, which is one source, is in the project."""
    kept: Json = {}
    for name in RunSettings.model_fields:
        if (value := said.get(name)) is not None:
            with contextlib.suppress(ValidationError):
                RunSettings.model_validate({name: value})
                kept[name] = value
    return kept


def _as_applied(s: _Session, spec: SessionSpec, version: str | None) -> ListedSession:
    """The list's line of a session that is opened, with no secret: of an MCP server
    its name and kind only."""
    return ListedSession(
        session_id=s.info.session_id,
        native_id=s.info.native_id,
        run_id=s.info.run_id,
        provider=s.info.provider,
        runtime_version=version,
        created_at=s.info.created_at,
        updated_at=s.info.updated_at,
        state=s.info.state,
        model=spec.model,
        policy=_cleaned(s.log, spec.policy),
        mcp_servers=[
            server.model_dump(include={"name", "origin", "transport", "required"})
            for server in spec.mcp_servers
        ],
        use_runtime_config=spec.use_runtime_config,
    )


_NOT_LISTED: Final = (
    "The runtime does not list the model {model}. Choose one that it lists."
)
_MODEL_GONE: Final = (
    "The runtime does not list the model {model}, so this session goes on with the "
    "runtime's own."
)
_MODEL_UNCHECKED: Final = (
    "Studio could not check the model {model}, which the project's list names, against "
    "the runtime's models, so this session goes on with the runtime's own."
)
_EFFORT_GONE: Final = (
    "The model {model} does not list the reasoning effort {effort}, so this session "
    "goes on with the model's own."
)
_GONE: Final = (
    "The runtime no longer has this conversation, so this session can be read and not "
    "continued. Start a new session to go on."
)


def _close_left_open(s: _Session) -> None:
    """Record the end of what a service that stopped left open in the session's log:
    requests are over, turns end as interrupted, and a held message comes back as
    withdrawn, with its words and attachments (ADR 0002, section 11; ADR 0007, point
    5), as does one that was about to be handed over (ADR 0020). A request that was
    answered keeps who answered: whether whoever asked got the answer is not known
    (ADR 0017)."""
    turns: dict[str, None] = {}
    ended: set[str] = set()
    requests: dict[str, BridgeEvent] = {}
    answered: dict[str, Json] = {}
    held: dict[str, BridgeEvent] = {}  # held, or noted as about to be handed over
    freed: set[str] = set()  # of those, what the runtime may have got
    for event in s.log.after(0):
        kind, data = event.kind, event.data
        if kind in ("turn.started", "input.sent") and event.turn_id:
            turns[event.turn_id] = None
        elif kind == "turn.ended" and event.turn_id:
            ended.add(event.turn_id)
            if data.get("status") == "completed":
                freed.update(held)
        if kind == "approval.requested":
            requests[str(data.get("approval_id"))] = event
        elif kind == "approval.answered":
            answered[str(data.get("approval_id"))] = data
        elif kind == "approval.resolved":
            requests.pop(str(data.get("approval_id")), None)
        elif kind == "input.held":
            held[str(data.get("message_id"))] = event
        elif kind == "input.sending":
            held[str(data.get("message_id"))] = event
            freed.add(str(data.get("message_id")))
        elif kind in ("input.sent", "input.withdrawn", "input.refused"):
            held.pop(str(data.get("message_id")), None)
            freed.discard(str(data.get("message_id")))  # what it did is known
    for approval_id, asked in requests.items():
        over: Json = {"approval_id": approval_id, "source": "void"}
        given = answered.get(approval_id, {})
        if given.get("source") in ("person", "session-approval"):
            over["source"], over["option"] = given["source"], given.get("option")
            if given.get("session_approval_id") is not None:
                over["session_approval_id"] = given["session_approval_id"]
        over["reason"] = "service-restarted"
        s.publish(
            "approval.resolved",
            over,
            turn_id=asked.turn_id,
            item_id=asked.item_id,
        )
    for turn_id in turns:
        if turn_id not in ended:
            s.publish("turn.ended", {"status": "interrupted"}, turn_id=turn_id)
            if s.folders is not None:  # the service that ran it looks no more
                s.say_files(turn_id, {"looked": "none"})
    s.ended.update(turns)
    for message_id, waiting in held.items():
        data = {
            "message_id": message_id,
            "reason": "service-restarted",
            "text": waiting.data.get("text", ""),
            "attachments": waiting.data.get("attachments", []),
        }
        for name in ("added", "digests"):
            if name in waiting.data:
                data[name] = waiting.data[name]
        if message_id in freed:  # it may have been on its way (ADR 0018)
            data["may_have_arrived"] = True
        if s.log.altered:  # the words may not be the person's
            data["record"] = "altered"
        elif s.log.unchecked:  # nobody can tell whose they are
            data["record"] = "unchecked"
        s.publish("input.withdrawn", data, turn_id=waiting.turn_id)


def _tell_untold(s: _Session) -> None:
    """Write, as they came and in that order, the ends of messages that came while no
    session was open to tell them, each with the time at which it came."""
    for kind, data, turn_id, at, notice in s.untold.values():
        s.publish(kind, data, turn_id=turn_id, at=at)
        if notice is not None:
            s.publish("notice", notice, turn_id=turn_id, at=at)
    s.untold.clear()


def _said(kind: str, data: Json) -> bool:
    """Is this the event of a message that the runtime has, or may have?"""
    if kind == "input.withdrawn":
        return bool(data.get("may_have_arrived"))
    return kind == "input.sent"


def _say_state(s: _Session) -> None:
    """Say what state a session is opened in where its log last says another. A runtime
    says what changes from here on, and the log of a session that was closed, or that a
    service that stopped left in the middle of a turn, says what is not so any more."""
    said = [e.data.get("state") for e in s.log.after(0) if e.kind == "session.state"]
    if said and said[-1] != s.info.state:
        s.publish("session.state", {"state": s.info.state})


def _recall_messages(s: _Session) -> None:
    """What the session's log says went out, or may have: none of those IDs is sent
    again (ADR 0018), nor one that was about to be handed over and of which it says no
    more (ADR 0020), nor a held one that is with the runtime now. The log is a file, so
    what it holds is taken as it is found."""
    went: list[BridgeEvent] = []
    noted: dict[str, BridgeEvent] = {}  # about to be handed over, and no more said
    for event in s.log.after(0):
        if event.kind == "input.sending" or (
            event.kind == "input.held"
            and str(event.data.get("message_id")) in s.underway
        ):
            noted[str(event.data.get("message_id"))] = event
            continue
        if event.kind in ("input.sent", "input.withdrawn", "input.refused"):
            noted.pop(str(event.data.get("message_id")), None)
        if _said(event.kind, event.data):
            went.append(event)
    for event in (*went, *noted.values()):
        data = event.data
        turn_id = event.turn_id if event.kind == "input.sent" else None
        if not s.opening:
            s.opening = s.words_of(data)
        added, digests = data.get("added"), data.get("digests")
        for one in (data.get("message_id"), *(added if type(added) is list else ())):
            if not isinstance(one, str):
                continue
            s.gone[one] = turn_id
            if isinstance(digests, dict) and isinstance(digests.get(one), str):
                s.said[one] = digests[one]


def _follow_requests(s: _Session, before: _Session | None) -> None:
    """The requests a session that is opened again has had, to say of an answer to one
    why it does not count, and of its messages what is not known yet. ``before`` is
    finished with that."""
    if before is not None:
        before.finished = before.replaced = True
        s.requests = before.requests
        s.underway, s.untold = before.underway, before.untold
        return
    for event in s.log.after(0):
        s.requests.seen(event)


def _tell_of_the_record(s: _Session, code: str, message: str) -> None:
    s.publish("notice", {"code": code, "message": message})


@contextlib.contextmanager
def _stopped_by_person(s: _Session, but: str | None = None) -> Iterator[None]:
    """Mark the turns that run as stopped by the person, unless stopping them fails.

    From here no answer counts for a request that waits, except ``but``, the one whose
    answer is the Stop, nor for one that a stopped turn asks after this
    (``_Session.stopping``). The workspace requests of the stopped turns are void at
    once (ADR 0002, section 8).
    """
    marked = s.turns - s.stopped
    s.stopped |= marked
    s.void_asked(marked)
    crossed = [
        p
        for p in s.requests.open()
        if not (p.handed or p.crossed) and p.request.approval_id != but
    ]
    for pending in crossed:
        pending.crossed = True
        if pending.request.kind == "workspace":
            if pending.request.turn_id in s.stopped:
                s.void(pending, "stopped")
            else:  # an earlier turn's, which goes on waiting
                pending.crossed = False
    try:
        yield
    except BaseException:
        s.stopped -= marked
        for pending in crossed:
            pending.crossed = False
        for pending in s.requests.open():  # one waits after all, whose answer failed
            ends = s.closing or s.stopping(pending.request.turn_id)
            if pending.untold and not ends:
                pending.untold = False
                s.not_given(pending, _NOT_DELIVERED)
        raise


class Core:
    """The sessions of the runtimes that are registered, by Studio's session ID."""

    def __init__(
        self,
        adapters: Mapping[str, AgentAdapter],
        *,
        render: Render = plain_turn,
        pin: Pin | None = None,
        logs: Callable[[str, str, SessionSpec], Awaitable[EventLog]] = memory_log,
        clock: Callable[[], datetime] | None = None,
        item_cap: int = ITEM_CAP,
        own_secrets: Sequence[str] = (),
        identify_timeout: float = IDENTIFY_TIMEOUT,
        listing: Listing | None = None,
        workspace: WorkspaceApprovals | None = None,
        folders: Folders | None = None,
    ) -> None:
        """``own_secrets`` are the service's own: no session's events hold them.

        ``pin`` gives a message that carries attachments as it is sent and recorded,
        its references pinned, or raises what a person reads for one that cannot go
        (``BridgeHost.references``): asked before the message is taken, so that none is
        held that could not go out. ``render`` makes what an adapter is handed, when a
        message goes. ``logs(session_id, run_id, spec)`` opens a session's log,
        ``listing`` is the projects' lists of their sessions, ``workspace`` the
        service's handling of a ``workspace`` request
        (``BridgeHost.workspace_approvals``), and ``folders`` what looks at a project's
        folder over each turn; without it no turn says what changed there."""
        self._folders = folders
        self._listing = listing
        self._workspace = workspace
        self._own_secrets = tuple(own_secrets)
        self._identify_timeout = identify_timeout
        self._adapters = dict(adapters)
        self._offers = Offers(self._adapters)
        self._render = render
        self._pin = pin
        self._logs = logs
        self._clock = clock or (lambda: datetime.now(UTC))
        self._cap = item_cap
        self._sessions: dict[str, _Session] = {}
        self._opening: set[str] = set()  # IDs whose sessions are being opened
        self._answering: set[asyncio.Task[RequestRecord]] = set()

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
        """Start a session. Whoever made the run ``run_id`` for it ends that run where
        this raises: a session that never opened is in no list, so nothing else does."""
        adapter = self._adapter(provider)
        _refuse_broken(spec.model, spec.reasoning_effort)
        session_id = session_id or _new_id()
        with self._taken(session_id):
            log = await self._log(session_id, run_id, spec)
            version = await self._version(adapter)
            info = await adapter.start(spec, secrets)
            identifiers = await self._identify(adapter, info.session_id)
            opened = self._open(
                adapter,
                info,
                session_id,
                run_id,
                spec,
                secrets.revealed(),
                log,
                identifiers,
                after_seq=0,
                version=version,
            )
            await self._listed(session_id)
            return opened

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
        begins_with: str | None = None,
        listed_only: bool = False,
    ) -> SessionInfo:
        """Open a stored session again, under its own ID (section 11).

        With ``fork`` the runtime leaves the conversation as it is and the session goes
        on in a new one that begins with its history: what a resume in a copied project
        is, whose conversation is another project's (ADR 0014).

        ``begins_with`` is for a session that has no line in the list yet and whose
        conversation was said something: the words to list it by.

        ``after_seq`` is a number that none of the session's events was above: its
        events number on from there (ADR 0007, point 1). A service that has not been
        restarted since the last of them passes its number, which leaves no gap.

        With ``listed_only`` the model of ``spec`` is only what the project's list says,
        which an agent can write: it is given only where the runtime lists it.
        """
        adapter = self._adapter(provider)
        _refuse_broken(spec.model, spec.reasoning_effort)
        with self._taken(session_id):
            asked = spec
            spec, dropped = await self._offered(provider, spec, listed_only)
            log = await self._log(session_id, run_id, spec)
            version = await self._version(adapter)
            resume = adapter.fork if fork else adapter.resume
            info = await resume(native_id, spec, secrets)
            identifiers = await self._identify(adapter, info.session_id)
            opened = self._open(
                adapter,
                info,
                session_id,
                run_id,
                spec,
                secrets.revealed(),
                log,
                identifiers,
                after_seq=after_seq,
                version=version,
                begins_with=begins_with,
            )
            if dropped is not None:
                code, message = dropped
                s = self._sessions[session_id]
                left = {
                    name: getattr(asked, name)
                    for name in ("model", "reasoning_effort")
                    if getattr(asked, name) is not None and getattr(spec, name) is None
                }
                s.left_out = s._shown_settings(left).model_dump(exclude_none=True)

                # short and clean: the list's line may say anything, at any length.
                names = {
                    key: shown(value, s.clean)
                    for key, value in (
                        ("model", asked.model),
                        ("effort", asked.reasoning_effort),
                    )
                    if value is not None
                }
                message = message.format(**names)
                s.publish("notice", {"code": code, "message": message})
            await self._listed(session_id)
            return opened

    def goes_on_with(self, row: ListedSession) -> tuple[str | None, str | None, bool]:
        """The model and the reasoning effort that a session that does not run goes on
        with when it is resumed: what its view names. One that is not held here is known
        by its list's line, which has no effort. The last says that the model is known
        only by that line (``resume``, ``listed_only``)."""
        s = self._sessions.get(row.session_id)
        if s is None:
            return _settings_of({"model": row.model}).get("model"), None, True
        values = {**s.runs, **(s.change[0] if s.change else {})}
        return values.get("model"), values.get("reasoning_effort"), s.model_unchecked

    async def check_model(self, provider: str, model: str | None) -> None:
        """Refuse a model that the runtime's list lacks, for a start and for a change
        of settings. Where the list cannot be had, or is empty, any name is taken, as
        the runtime takes it. With no model named nothing is asked."""
        if model is None:
            return
        try:
            models = await self._offers.models(provider)
        except Exception as error:  # noqa: BLE001 - not known is not gone
            _log.warning("the models could not be had: %s", type(error).__name__)
            return
        if models and all(listed.id != model for listed in models):
            clean = Redactor(self._own_secrets).text
            raise ModelNotListedError(_NOT_LISTED.format(model=shown(model, clean)))

    async def _offered(
        self, provider: str, spec: SessionSpec, listed_only: bool
    ) -> tuple[SessionSpec, tuple[str, str] | None]:
        """``spec`` without a model or a reasoning effort that the runtime does not
        list, and the notice that says so: the resume then goes on with the runtime's
        own. Where its models cannot be had, what was chosen here is given as it is, and
        a model that only the list's line names (``listed_only``) is not."""
        chosen, effort = spec.model, spec.reasoning_effort
        if chosen is None and effort is None:
            return spec, None
        try:
            models = await self._offers.models(provider)
        except Exception as error:  # noqa: BLE001 - not known is not gone
            _log.warning("the models could not be had: %s", type(error).__name__)
            models = []
        if chosen is None or not (models or listed_only):
            return spec, None
        model = next((m for m in models if m.id == chosen), None)
        if model is None:
            own = {"model": None, "reasoning_effort": None}
            code = "model-not-offered" if models else "model-not-checked"
            said = _MODEL_GONE if models else _MODEL_UNCHECKED
            return spec.model_copy(update=own), (code, said)
        efforts = model.reasoning_efforts
        if effort is None or not efforts or effort in efforts:
            return spec, None
        own = {"reasoning_effort": None}
        return spec.model_copy(update=own), ("effort-not-offered", _EFFORT_GONE)

    async def open_record(
        self, row: ListedSession, spec: SessionSpec, *, gone: bool = True
    ) -> SessionInfo:
        """A stored session, to read (section 11): no runtime is started and nothing can
        be sent. ``row`` is what the project's list says of it, which is only shown.

        With ``gone`` the runtime no longer has its conversation, which is said in the
        record: it is what a resume that raises ``ConversationGoneError`` is followed by.
        Without, the session is only read, and may be resumed afterwards."""
        adapter = self._adapter(row.provider)
        session_id = row.session_id
        with self._taken(session_id):
            log = await self._log(session_id, row.run_id, spec)
            before = self._sessions.get(session_id)
            redact = _Redactor(before.secrets if before else self._own_secrets)
            lost = gone or any(map(_says_gone, log.after(0)))
            state: Literal["closed", "failed"] = "closed"
            if not gone and row.state == "failed":
                state = "failed"
            info = SessionInfo(
                session_id=session_id,
                run_id=row.run_id,
                provider=row.provider,
                native_id=row.native_id,
                project=spec.project,
                title=None if row.title is None else redact.text(row.title),
                created_at=row.created_at,
                updated_at=row.updated_at,
                state=state,
                resumable=not lost,
            )
            s = self._sessions[session_id] = _Session(
                adapter,
                row.native_id,
                info,
                log=log,
                folder=spec.working_directory,
                after_seq=max(before.seq if before else 0, log.given),
                cap=self._cap,
                clock=self._clock,
                secrets=before.secrets if before else self._own_secrets,
                identifiers=before.identifiers if before else (),
            )
            s.closing = s.closed = s.over = True
            s.from_record = True  # ``info.title`` is what the list shows it by
            s.change = before.change if before else None  # chosen, and not used yet
            s.model_unchecked = before.model_unchecked if before else True
            s.listing, s.workspace = self._listing, self._workspace
            s.folders = self._folders
            _follow_requests(s, before)
            # held here before, it says itself; else the list does, which has no effort
            s.runs = (
                dict(before.runs)
                if before
                else _settings_of({**row.policy, "model": row.model})
            )
            log.watch(partial(_tell_of_the_record, s))
            if row.state != state:  # a service that stopped left it so
                s.listed, s.holding = row, False
                s.note()
            if before is None:
                _close_left_open(s)
            else:
                _tell_untold(s)
            _say_state(s)
            if gone and not any(map(_says_gone, log.after(0))):
                s.publish("notice", {"code": "conversation-gone", "message": _GONE})
            await s.settle()
            return s.info

    async def fork(
        self,
        session_id: str,
        spec: SessionSpec,
        secrets: SessionSecrets,
        *,
        new_id: str | None = None,
        run_id: str = "",
        begins_with: str | None = None,
    ) -> SessionInfo:
        """A new session that begins with another's history. ``new_id`` is its ID, for
        whoever has to record it and make its token before the runtime starts.
        ``begins_with`` is what to list it by, where the source's line says it."""
        source = self._session(session_id)
        _refuse_broken(spec.model, spec.reasoning_effort)
        new_id = new_id or _new_id()
        with self._taken(new_id):
            log = await self._log(new_id, run_id, spec)
            version = await self._version(source.adapter)
            info = await source.adapter.fork(source.info.native_id, spec, secrets)
            # the fork's history is the source's, which may quote what the source was
            # given
            values = [*source.secrets, *secrets.revealed()]
            identifiers = await self._identify(source.adapter, info.session_id)
            opened = self._open(
                source.adapter,
                info,
                new_id,
                run_id,
                spec,
                values,
                log,
                identifiers,
                after_seq=0,
                earlier=source.identifiers,
                version=version,
                begins_with=source.opening if begins_with is None else begins_with,
            )
            await self._listed(new_id)
            return opened

    async def close(self, session_id: str) -> None:
        s = self._session(session_id)
        if s.closed:
            return
        s.closing = True
        s.withdraw("session-closed")
        for pending in s.requests.open():
            if pending.request.kind == "workspace" and not pending.handed:
                s.void(pending, "session-closed")
        try:
            await s.adapter.close(s.native_session)
        except BaseException:
            s.closing = False
            raise
        if s.writing:  # what became of the message on its way is recorded
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(RECORD_LIMIT):
                    async with s.sending:
                        pass
        assert s.reader is not None
        await s.reader
        await s.settle()
        s.closed = s.finished = True

    # ---- a session nothing was said in ------------------------------------------

    async def seal_unsaid(self, session_id: str) -> bool:
        """Let no message into a session in which nothing was ever said, as it is to be
        taken away. False where something was, or is on its way, and then nothing is
        changed."""
        s = self._sessions.get(session_id)
        if s is None:
            return True  # nothing is held of it
        async with s.sending:  # a message on its way is waited for: it is being said
            if await self._spoken(s):
                return False
            s.closing = True
        return True

    async def close_unsaid(self, session_id: str) -> bool:
        """Close a session in which nothing was ever said, to take it away. False where
        something was, and then nothing is changed."""
        if not await self.seal_unsaid(session_id):
            return False
        if session_id in self._sessions:
            await self.close(session_id)
        return True

    async def forget(self, session_id: str) -> bool:
        """Take a session that is over, and in which nothing was ever said, out of its
        project's list and out of this service. False where it stays: no session that
        has a message is ever removed."""
        s = self._sessions.get(session_id)
        if s is None:
            return True
        if not s.over or await self._spoken(s):
            return False
        while s.lister is not None and not s.lister.done():
            await s.noted()  # what is being written of its line is written
        s.listing = None  # and nothing is written after it
        if self._listing is not None:
            await self._listing.remove(s.info.project, session_id)
        del self._sessions[session_id]
        return True

    async def _spoken(self, s: _Session) -> bool:
        """Has anything been said in this session? What is held here, the session's
        record and its line in the list are asked, and any of them is enough."""
        if s.opening is not None or s.held is not None or s.gone or s.turns or s.ended:
            return True
        # a runtime names what was said to it; a session that is only read shows the
        # list's name, which may be one the person gave without ever speaking
        if s.info.title is not None and not s.from_record:
            return True
        # a session that was opened again to be read has its messages in its record only
        if any(_said(event.kind, event.data) for event in s.log.after(0)):
            return True
        if self._listing is None:
            return False
        return await self._listing.said(s.info.project, s.info.session_id)

    async def settle_listing(self, project: ResourceRef) -> list[str]:
        """Set right what a service that stopped left as running in a project's list
        (ADR 0016, point 2), for the owner that opens it: the sessions that are not open
        here are closed. Returns their IDs."""
        if self._listing is None:
            return []
        mine = {name for name, s in self._sessions.items() if not s.over}
        left = await self._listing.settle(project, mine | self._opening)
        for s in self._sessions.values():
            if not s.over and s.info.project == project:
                s.holding = True  # opened while the list was looked over
                s.note()
        return [row.session_id for row in left]

    async def offers(self, *, fresh: bool = False) -> list[ProviderOffer]:
        """What each runtime offers before there is a session of it."""
        return await self._offers.all(fresh=fresh)

    async def stop_offers(self) -> None:
        """The service stops: nothing more is asked of a runtime for an offer."""
        await self._offers.close()

    async def provider_capabilities(self, provider: str) -> Capabilities:
        """What a runtime can do, before there is a session of it."""
        return await self._adapter(provider).capabilities()

    def info(self, session_id: str) -> SessionInfo:
        return self._session(session_id).info

    def notice(
        self,
        session_id: str,
        code: str,
        message: str,
        *,
        approval_id: str | None = None,
    ) -> None:
        """Say in a session what the service knows and its runtime does not."""
        about = {} if approval_id is None else {"approval_id": approval_id}
        data = {"code": code, "message": message, **about}
        self._session(session_id).publish("notice", data)

    async def capabilities(self, session_id: str) -> Capabilities:
        """What the session's runtime can do."""
        return await self._session(session_id).adapter.capabilities()

    def settings(
        self, session_id: str, again: RunSettings | None = None
    ) -> SessionSettings:
        """What the session runs with, now and from its next turn. ``again``, of a
        session that does not run: the limits that it gets when it is opened again."""
        return self._session(session_id).settings(again)

    def last_seq(self, session_id: str) -> int:
        """The highest number that a listener of the session can have been given."""
        return self._session(session_id).released

    def cleaned(self, session_id: str, text: str) -> str:
        """``text`` without what the session's record leaves out. For a session that is
        not held here: without the service's secrets and what is shaped like a token."""
        s = self._sessions.get(session_id)
        if s is None:
            return Redactor(self._own_secrets, shapes=True).text(text)
        return s.clean(text)

    def told_seq(self, session_id: str) -> int:
        """The number of the last event that the session has to tell a new stream."""
        return self._session(session_id).told()

    def ended(self, session_id: str) -> bool:
        """Whether no more events of the session will come."""
        return self._session(session_id).over

    def sessions(self) -> list[SessionInfo]:
        return [s.info for s in self._sessions.values()]

    # ---- turns ------------------------------------------------------------------

    async def send(
        self,
        session_id: str,
        turn: UserTurn,
        *,
        after_turn: bool = False,
        runs_with: RunSettings | None = None,
    ) -> str | None:
        """Give the person's message to the runtime; its turn's ID, or None where it
        is held instead (ADR 0007, point 4): where a turn runs and the runtime takes no
        input during one, or ``after_turn`` asks for it, and where a message is held
        already, to which it is added.

        A Stop that is pressed while the message is on its way stops its turn too.

        An ID is not taken twice (ADR 0018). Asked again, a message that went out
        answers its turn, a held one answers None, and one that may have arrived raises
        ``DeliveryUnknownError`` again; nothing is sent. Another message under such an
        ID raises ``MessageIdReusedError``.

        ``runs_with`` is what the person saw that a new message is worked on with.
        Where it would be worked on with something else, ``SettingsChangedError`` is
        raised and nothing is sent or held.
        """
        s = self._live(session_id)
        _refuse_broken(turn.model_dump())
        before = set(s.presses)
        async with s.sending:
            self._still(s)  # one that waited here while it was closed
            # of what the client sent: asked again, it is pinned as it was then
            one, digest = turn.message_id, _digest(s, turn)
            waits = s.held is not None and one in (s.held.message_id, *s.added)
            if waits or one in s.gone:
                if s.said.get(one, digest) != digest:
                    raise MessageIdReusedError(_REUSED)
                if waits:
                    return None
                if (turn_id := s.gone[one]) is None:
                    raise DeliveryUnknownError(_UNSURE)
                return turn_id
            s.said[one] = digest
            turn = await self._pinned(s, turn)
            takes = (await s.adapter.capabilities()).mid_turn_input
            if s.held is not None or (s.turns and (after_turn or takes == "none")):
                self._still(s)  # nothing is held by a session that is closing
                s.as_seen(runs_with, held=True)
                if s.held is None:
                    s.hold(turn)
                else:
                    s.hold(_joined(s.held, turn), [*s.added, turn.message_id])
                return None
            prepared = await self._render(s.info, turn)
            if runs_with is not None and s.turns:
                # A turn that the adapter has ended is not joined: what it has told is
                # taken in before this looks
                await asyncio.sleep(0)
            s.as_seen(runs_with, held=False)
            return await self._give(s, turn, prepared, before, runs_with)

    def _still(self, s: _Session) -> None:
        """Raise unless ``s`` is still the session that is open under its ID: one that
        was closed and opened again while something was waited for is another."""
        if self._live(s.info.session_id) is not s:
            raise SessionClosedError(f"the session {s.info.session_id!r} was closed")

    async def withdraw(
        self, session_id: str, message_id: str, *, actor: Actor
    ) -> UserTurn:
        """The person takes the held message back, and gets it whole."""
        if actor.kind != "person":
            raise person_only()
        s = self._live(session_id)
        turn = s.held
        if turn is None or turn.message_id != message_id:
            raise MessageNotHeldError(_NOT_HELD)
        s.withdraw("person")
        return turn

    def _freed(self, s: _Session, written: Awaitable[None] | None) -> None:
        deliver = self._deliver(s, written)
        s.delivering = asyncio.get_running_loop().create_task(deliver)

    async def _deliver(self, s: _Session, ended: Awaitable[None] | None) -> None:
        """Send the held message, after the turn that it waited for has completed."""
        async with s.sending:
            turn = s.held
            if turn is None:
                return
            try:
                prepared = await self._render(s.info, turn)
            except Exception as error:  # noqa: BLE001 - whatever renders it
                _log.warning("a held message was not sent: %s", type(error).__name__)
                if s.held is turn:
                    s.withdraw("send-failed")
                return
            # that the turn completed is on the disk before the runtime can have the
            # message: after a restart it is what says that it may have got it
            if ended is not None:
                with contextlib.suppress(TimeoutError):
                    async with asyncio.timeout(RECORD_LIMIT):
                        await asyncio.shield(ended)
            # withdrawn, closing or another turn, since that turn ended
            if s.held is not turn or s.closing or s.turns:
                return
            if s.presses - s.free_at:  # a Stop: it starts no work after one
                s.withdraw("turn-interrupted")
                return
            added = s.added
            s.held, s.added = None, []  # the runtime's from here: nobody takes it back
            s.underway.add(turn.message_id)
            try:
                turn_id = await self._hand_over(s, prepared)
            except asyncio.CancelledError:
                if (task := asyncio.current_task()) is not None and task.cancelling():
                    raise  # the service shuts down: the log tells it when next opened
                # the adapter's own: whether the runtime has it is not known
                s.back(turn, added, "send-failed", may_have_arrived=True)
                return
            except Exception as error:  # noqa: BLE001 - whatever sends it
                _log.warning("a held message was not sent: %s", type(error).__name__)
                unsure = _may_have_arrived(error)
                s.back(turn, added, "send-failed", may_have_arrived=unsure)
                return
            await self._sent(s, turn, prepared, turn_id, set(), s.free_at, added)

    async def _give(
        self,
        s: _Session,
        turn: UserTurn,
        prepared: PreparedTurn,
        before: set[object],
        runs_with: RunSettings | None,
    ) -> str:
        """Note a message, hand it to the runtime and record what became of it
        (ADR 0020). ``before`` holds the Stops that had been pressed when it set
        out."""
        s.writing = True  # ``close`` waits for what becomes of it to be recorded
        try:
            await s.note_sending(turn)
            # the session may have been closed, or given other settings, meanwhile
            self._still(s)
            s.as_seen(runs_with, held=False)  # nothing is awaited from here to the hand
        except BaseException:
            s.writing = False
            s.never_arrived(turn)
            raise
        running = set(s.turns)
        try:
            turn_id = await self._hand_over(s, prepared)
        except BaseException as error:  # a cancelled send too
            if _may_have_arrived(error):
                s.back(turn, (), "send-failed", may_have_arrived=True)
                if isinstance(error, Exception) and not isinstance(error, AdapterError):
                    # whoever asked is told which failure it is, not left to guess
                    raise DeliveryUnknownError(_UNSURE) from error
            else:
                s.never_arrived(turn)
            raise
        await self._sent(s, turn, prepared, turn_id, running, before)
        return turn_id

    async def _hand_over(self, s: _Session, prepared: PreparedTurn) -> str:
        """Give a message to the runtime. ``close`` waits for what follows to be
        recorded."""
        s.writing = True
        looks = s.look_ahead()
        try:
            turn_id = await s.adapter.send(s.native_session, prepared)
        except BaseException:
            if looks:
                s.look_not()
            raise
        finally:
            s.writing = False
        if looks:
            s.look_on(turn_id)
            s.look_not()  # where the turn had a look already, or has ended
        return turn_id

    async def _sent(
        self,
        s: _Session,
        turn: UserTurn,
        prepared: PreparedTurn,
        turn_id: str,
        running: set[str],
        before: set[object],
        added: Sequence[str] = (),
    ) -> None:
        """Record a message that the runtime has, in the turn that it went to."""
        s.gone.update(dict.fromkeys((turn.message_id, *added), turn_id))
        if turn_id not in s.ended:
            s.runs_turn(turn_id)
        # a Stop that came before this turn was known has not marked it
        missed = bool(s.presses - before) and turn_id not in s.stopped
        how = "new-turn"
        if turn_id in running:
            how = (await s.adapter.capabilities()).mid_turn_input
        data = {**s.message(turn, added), "how": how}
        notice = None
        if isinstance(prepared, Rendered) and prepared.left_out:
            notice = {"code": "references-left-out", "message": prepared.left_out}
        s.tell("input.sent", data, turn_id=turn_id, notice=notice)
        # not by a finished session: its runtime is gone, and the requests that it
        # would go through are the open session's
        if missed and not s.finished:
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

    async def interrupt(self, session_id: str) -> None:
        """The person pressed Stop: the turns that run read as stopped by them."""
        s = self._live(session_id)
        s.presses.add(object())  # a message on its way sees this, and stops its turn
        with _stopped_by_person(s):
            await s.adapter.interrupt(s.native_session)

    async def reply(
        self, session_id: str, reply: ApprovalReply, *, actor: Actor
    ) -> RequestRecord:
        """The person's answer to a request of either kind, and where it then stands.

        It counts once, and only the person's own does. An answer that does not count
        raises ``ApprovalRefusedError`` or ``UnknownApprovalError``, and changes
        nothing. One that allows is in the session's record before the runtime gets it
        (``broker.RECORD_LIMIT``).
        """
        # Whoever asked for the answer may have it before this returns, so a caller that
        # goes away does not take it back: it is seen through, and the record follows
        answering = asyncio.ensure_future(self._reply(session_id, reply, actor=actor))
        self._answering.add(answering)
        answering.add_done_callback(self._answered)
        return await asyncio.shield(answering)

    def _answered(self, answering: "asyncio.Task[RequestRecord]") -> None:
        self._answering.discard(answering)
        if not answering.cancelled():
            answering.exception()  # seen, also where nobody waits for it any more

    async def _reply(
        self, session_id: str, reply: ApprovalReply, *, actor: Actor
    ) -> RequestRecord:
        if actor.kind != "person":
            raise person_only()
        s = self._live(session_id)
        _refuse_broken(reply.model_dump())
        pending = s.requests.waiting(reply.approval_id)
        if s.stopping(pending.request.turn_id):  # it came after the Stop
            raise pending.stopping()
        if reply.option not in {option.id for option in pending.request.options}:
            raise AdapterError(f"the request does not offer {reply.option!r}")
        if reply.option == ALLOW_SESSION.id and reply.updated_input is not None:
            raise AdapterError("an approval for the session does not change the input")
        pending.answer, pending.covered_by = reply.option, None
        pending.source = "person"
        if reply.option in REFUSING:  # before whoever asked has it, and if not too
            s.refused(pending)
        # no runtime has a workspace request's answer to stop by, so the Stop follows
        # it (ADR 0002, section 8)
        stops = reply.option == "deny-and-stop" and pending.request.kind == "workspace"
        over = asyncio.Event()  # the no is written, or will not be
        late = None  # the Stop that does not wait long for it
        if stops:
            late = asyncio.ensure_future(self._stop_late(s, pending, over))
        try:
            if reply.option != "deny-and-stop" or pending.request.kind == "workspace":
                await self._hand(s, pending, reply)
            else:
                # a Stop too (ADR 0002, section 8), also for a message on its way
                press = object()
                s.presses.add(press)
                try:
                    with _stopped_by_person(s, but=reply.approval_id):
                        await self._hand(s, pending, reply)
                except BaseException:
                    s.presses.discard(press)  # its own only
                    raise
        except BaseException as error:
            pending.answer, pending.handed = None, False  # it waits again
            # Whoever answered gets the error; everyone else has only heard of the
            # answer. A request that ended, or that a close or a Stop ends, says so
            # itself, and of a cancelled call it is not known whether the answer arrived
            failed = isinstance(error, Exception)
            # where the no could not be kept the turn is stopped all the same, and the
            # error still says what became of the no
            over.set()
            # None where no Stop was pressed: there was no "and stop", or no turn
            reached = await self._stopped(s, pending, late) if failed and late else None
            if reached is False:
                s.stop_failed(pending, _STOP_FAILED)
            if failed and pending.reason is None and not s.closing:
                if pending.request.kind == "workspace":
                    # no runtime ends it: one that a Stop was pressed for is void from
                    # here, also where the Stop failed: it had voided what was asked
                    if reached is not None or pending.request.turn_id in s.stopped:
                        s.void(pending, "stopped")
                    else:
                        s.not_given(pending, _NOT_DELIVERED)
                elif s.stopping(pending.request.turn_id):
                    pending.untold = True  # the Stop ends it, or fails and this is told
                else:
                    s.not_given(pending, _NOT_DELIVERED)
            # their reason goes with a no that was not kept, of a request that is over
            no = pending.request.kind == "workspace" and reply.option in REFUSING
            if failed and no and reply.message and pending.reason is not None:
                s.publish(
                    "notice",
                    {
                        "code": "reason-not-delivered",
                        "approval_id": reply.approval_id,
                        "message": _REASON_NOT_KEPT,
                    },
                    turn_id=pending.request.turn_id,
                )
            raise
        over.set()
        if late and await self._stopped(s, pending, late) is False:
            s.stop_failed(pending, _NO_KEPT_STOP_FAILED)
        return pending.record()

    async def _stop_late(
        self, s: _Session, pending: Pending, over: asyncio.Event
    ) -> bool | None:
        """Stop the turn where the no of "deny and stop" is not written within
        ``_STOP_WAIT``, while the writing goes on. None where it was in time, and else
        what ``_stop_after`` says."""
        try:
            async with asyncio.timeout(_STOP_WAIT):
                await over.wait()
        except TimeoutError:
            return await self._stop_after(s, pending)
        return None

    async def _stopped(
        self, s: _Session, pending: Pending, late: "asyncio.Task[bool | None]"
    ) -> bool | None:
        """Stop the turn now, if ``late`` has not done so, and say what ``_stop_after``
        says."""
        reached = await late
        return await self._stop_after(s, pending) if reached is None else reached

    async def _stop_after(self, s: _Session, pending: Pending) -> bool | None:
        """The Stop of "deny and stop" for a ``workspace`` request, where the turn that
        asked still runs: whether it reached that turn, and None where none was to be
        stopped."""
        if pending.request.turn_id not in s.turns or s.closing:
            return None
        try:
            await self.interrupt(s.info.session_id)
        except Exception as error:  # noqa: BLE001 - whatever the stop raises
            _log.warning("a Stop after a no failed: %s", type(error).__name__)
            return False
        return True

    async def _hand(self, s: _Session, pending: Pending, reply: ApprovalReply) -> None:
        """Give an answer to whoever asked: after it is in the record, if it allows."""
        before = set(s.presses)
        refusals = len(s.refusals)  # a later one may end what this makes
        wait = s.answering(pending, reply)
        if wait is not None and reply.option not in REFUSING:
            try:
                async with asyncio.timeout(RECORD_LIMIT):
                    await asyncio.shield(wait)
            except TimeoutError:
                s.publish(
                    "notice",
                    {
                        "code": "approval-unrecorded",
                        "approval_id": pending.request.approval_id,
                        "message": _UNRECORDED,
                    },
                )
            # a Stop, a close, a Revoke or the runtime may have been quicker than the
            # disk
            if pending.reason or pending.crossed or s.closing or s.presses - before:
                raise pending.refusal()
        # also where nothing was waited for: a no or a Revoke may have ended it
        covered_by = pending.covered_by
        if covered_by is not None and not s.approvals.in_force(covered_by):
            raise pending.refusal()
        pending.handed = True
        if pending.request.kind != "workspace":
            # Made before the runtime has the answer, so that what it asks next is
            # covered. A request that is covered while this is on its way keeps an
            # approval that is dropped if giving fails: the person allowed it.
            made = None
            if pending.source == "person" and pending.answer == ALLOW_SESSION.id:
                made = s.refused_since(s.give(pending), refusals)
            if reply.option == ALLOW_SESSION.id:  # the runtime keeps nothing of it
                reply = reply.model_copy(update={"option": "allow-once"})
            try:
                await s.adapter.reply(reply)
            except BaseException:
                if made is not None:
                    s.approvals.drop(made)
                    s.note_approvals()
                raise
            return
        assert self._workspace is not None  # or there is no such request
        await self._workspace.answer(reply)
        if pending.reason is None:  # or the session ended while it was given
            s.publish(
                "approval.resolved",
                {
                    "approval_id": reply.approval_id,
                    "source": "person",
                    "reason": "answered",
                    "option": reply.option,
                },
                turn_id=pending.request.turn_id,
                item_id=pending.request.item_id,
            )

    async def _cover(self, s: _Session, pending: Pending) -> None:
        """Answer a request from an approval that the session has (ADR 0017)."""
        reply = ApprovalReply(
            approval_id=pending.request.approval_id, option="allow-once"
        )
        try:
            await self._hand(s, pending, reply)
        except Exception as error:  # noqa: BLE001 - whatever the adapter raises
            if pending.reason is None:  # the person is asked
                pending.answer, pending.handed = None, False
                pending.source, pending.covered_by = "person", None
                if not (pending.crossed or s.closing):  # and told so
                    s.not_given(pending, _NOT_GIVEN)
            if not isinstance(error, ApprovalRefusedError):
                _log.warning(
                    "a covered request was not answered: %s", type(error).__name__
                )

    def session_approvals(self, session_id: str) -> list[SessionApproval]:
        """The approvals for this session that it has, those no longer in force
        included (ADR 0017)."""
        s = self._session(session_id)
        return [s.shown(approval) for approval in s.approvals.listed()]

    async def revoke(
        self, session_id: str, session_approval_id: str, *, actor: Actor
    ) -> SessionApproval:
        """The person takes back an approval for this session, at once."""
        if actor.kind != "person":
            raise person_only()
        s = self._live(session_id)
        approval = s.approvals.revoke(session_approval_id)
        s.publish(
            "notice",
            {
                "code": "approval-revoked",
                "session_approval_id": session_approval_id,
                "from_approval": approval.from_approval,
                "message": _REVOKED,
            },
        )
        s.note_approvals()
        return s.shown(approval)

    def ask_workspace(self, session_id: str, request: ApprovalRequest) -> None:
        """A request of the workspace service's, of kind ``workspace``, for the session's
        stream (ADR 0002, section 8). The service calls this; the answer reaches it as
        ``BridgeHost.workspace_approvals.answer``, and a request that becomes void as
        ``expire``. Raises where the session is closed or the ID is taken."""
        s = self._live(session_id)
        if self._workspace is None or request.kind != "workspace":
            raise ValueError("only the workspace service's requests are asked this way")
        if request.approval_id in s.requests:
            raise ValueError(f"the request {request.approval_id!r} is asked already")
        turn_id = request.turn_id
        if turn_id is None and len(s.turns) == 1:
            turn_id = next(iter(s.turns))
        detail = request.detail
        if detail.get("agent_signs") is None:  # nothing has been removed from it yet
            detail = {**detail, "agent_signs": written_signs(detail)}
        asked = request.model_copy(
            update={"session_id": session_id, "turn_id": turn_id, "detail": detail}
        )
        s.publish(
            "approval.requested",
            asked.model_dump(mode="json"),
            turn_id=turn_id,
            item_id=asked.item_id,
        )
        if turn_id in s.stopped and turn_id in s.turns:  # the Stop came first
            s.void_asked([turn_id])
            s.void(s.requests.get(asked.approval_id), "stopped")
        elif not s.turns and s.halted is not None:  # of the turn that was stopped
            self._workspace.stopped(session_id, s.halted)
            s.void(s.requests.get(asked.approval_id), "stopped")

    def end_workspace(self, session_id: str, approval_id: str) -> None:
        """A request of the workspace service's that is not to be answered any more,
        as one whose command was decided by another way. It reads as void, withdrawn,
        or stopped where its turn was.
        Nothing happens where it has ended already, or the session is not held."""
        s = self._sessions.get(session_id)
        if s is None or approval_id not in s.requests:
            return
        pending = s.requests.get(approval_id)
        if pending.reason is None and pending.request.kind == "workspace":
            pending.handed = False  # no answer that is on its way is named for its end
            stopped = pending.request.turn_id in s.stopped
            s.void(pending, "stopped" if stopped else "withdrawn")

    def request(self, session_id: str, approval_id: str) -> RequestRecord:
        """A request and where it stands."""
        return self._session(session_id).requests.get(approval_id).record()

    def requests(self, session_id: str) -> list[RequestRecord]:
        """The requests that have not ended, the oldest first."""
        return [p.record() for p in self._session(session_id).requests.open()]

    async def configure(
        self,
        session_id: str,
        *,
        model: str | None = None,
        reasoning_effort: str | None = None,
        policy: ExecutionPolicy | None = None,
    ) -> None:
        s = self._live(session_id)
        _refuse_broken(model, reasoning_effort)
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
            if model is not None:
                s.applying["model"] = s.log.clean(s.redact.text(model))
            if policy is not None:
                s.applying["policy"] = _cleaned(s.log, policy)
            s.change = change, set(s.turns)
            # Also between a turn and the message that waited for it: that message goes
            # with the change, so whoever holds it is told before it does
            if s.turns or s.held is not None:
                s.publish("session.configured", {"status": "pending", **change})
            elif model is not None:
                s.note()

    # ---- the stream -------------------------------------------------------------

    def events(
        self, session_id: str, after: int = 0
    ) -> AsyncGenerator[BridgeEvent, None]:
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
    ) -> AsyncGenerator[BridgeEvent, None]:
        try:
            while (event := await listener.queue.get()) is not None:
                yield event
        finally:
            if listener in s.listeners:
                s.listeners.remove(listener)

    # ---- inside -----------------------------------------------------------------

    async def _log(self, session_id: str, run_id: str, spec: SessionSpec) -> EventLog:
        """The log of a session that is opened: the one it has where it was open here
        before, which has what was appended since. A project folder that moved since has
        its log opened again, to know the folder to leave out of it."""
        before = self._sessions.get(session_id)
        if before is None or before.folder != spec.working_directory:
            return await self._logs(session_id, run_id, spec)
        return before.log

    async def _version(self, adapter: AgentAdapter) -> str | None:
        """The runtime's version, for the list, where it says in time."""
        if self._listing is None:
            return None
        try:
            async with asyncio.timeout(self._identify_timeout):
                return (await adapter.discover()).version
        except Exception:  # noqa: BLE001 - it is shown, and nothing hangs on it
            return None

    async def _listed(self, session_id: str) -> None:
        """Until a session that has just opened is in the list. Its runtime runs
        already: where the opening is given up here, it is closed again."""
        try:
            await self._sessions[session_id].noted()
        except BaseException:  # the opening was given up: no session is left behind
            with contextlib.suppress(Exception):
                await self.close(session_id)
            raise

    async def _identify(
        self, adapter: AgentAdapter, native_session: str
    ) -> list[str] | None:
        """Who is signed in to the runtime, or None where it does not say in time. The
        answer goes to the session's log alone, and nothing of the session is written
        before it: its events wait in the adapter until they are asked for."""
        try:
            async with asyncio.timeout(self._identify_timeout):
                return list(await adapter.account_identifiers(native_session))
        except Exception:  # noqa: BLE001 - whatever it raises, whose words are not logged
            _log.warning("%s did not say who is signed in", adapter.provider)
            return None
        except BaseException:  # the opening was given up: no session is left behind
            with contextlib.suppress(Exception):
                await adapter.close(native_session)
            raise

    async def _pinned(self, s: _Session, turn: UserTurn) -> UserTurn:
        """``turn`` as it is sent and recorded, its references pinned (section 5)."""
        if self._pin is None or not turn.attachments:
            return turn
        return await self._pin(s.info, turn)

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
            raise SessionClosedError(f"the session {session_id!r} is closed")
        return s

    def _open_now(self, session_id: str) -> _Session | None:
        s = self._sessions.get(session_id)
        return None if s is None or s.over or s.closing else s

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
        session_id: str,
        run_id: str,
        spec: SessionSpec,
        secrets: Sequence[str],
        log: EventLog,
        identifiers: list[str] | None,
        *,
        after_seq: int,
        earlier: Sequence[str] = (),
        version: str | None = None,
        begins_with: str | None = None,
    ) -> SessionInfo:
        native_session = info.session_id
        info = info.model_copy(update={"session_id": session_id, "run_id": run_id})
        before = self._sessions.get(session_id)  # closed, and still held here
        # opened again, it has its history, and what that may quote
        held = [*(before.secrets if before else self._own_secrets), *secrets]
        s = self._sessions[session_id] = _Session(
            adapter,
            native_session,
            info,
            log=log,
            folder=spec.working_directory,
            after_seq=max(after_seq, before.seq if before else 0, log.given),
            cap=self._cap,
            clock=self._clock,
            secrets=held,
            identifiers=[
                *(before.identifiers if before else earlier),
                *(identifiers or ()),
            ],
        )
        log.hide(s.identifiers)
        if info.title is not None:  # the runtime's name for it, which may quote one
            s.info = info.model_copy(update={"title": shown(info.title, s.clean)})
        s.workspace = self._workspace
        s.folders = self._folders
        s.freed = partial(self._freed, s)
        s.now = partial(self._open_now, session_id)
        s.preset = spec.policy.preset
        s.runs = _settings_of(
            {
                "preset": spec.policy.preset,
                "network": spec.policy.network,
                "model": spec.model,
                "reasoning_effort": spec.reasoning_effort,
            }
        )
        s.cover = partial(self._cover, s)
        _follow_requests(s, before)
        # subscribed before the loop runs again: an adapter's stream is live
        stream = adapter.events(native_session)
        log.watch(partial(_tell_of_the_record, s))
        if before is None:  # not held here: the service may have stopped in its midst
            _close_left_open(s)
        else:
            _tell_untold(s)
        _say_state(s)
        _recall_messages(s)
        if begins_with is not None and not s.opening:
            s.opening = begins_with
        if identifiers is None:
            _tell_of_the_record(s, "log-identifiers", _UNIDENTIFIED)
        s.listing, s.holding = self._listing, True
        s.listed = _as_applied(s, spec, version)
        s.note()
        s.reader = asyncio.create_task(s.read(stream))
        return s.info
