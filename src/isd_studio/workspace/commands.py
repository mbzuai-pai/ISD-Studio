"""Apply a command to a project: the one way in (ADR 0003, section 3; ADR 0006, section 4).

:meth:`Commands.execute` takes a validated ``Command``, the actor that the credential says
and whether the caller can wait for the person. It checks the targets' versions, asks the
permission gate and applies the operation in one transaction with the stored result, so that
a retry of the same command ID changes nothing and asks nobody a second time.

A command that waits is settled by :meth:`Commands.answer`, the person's alone, which
decides it again at that moment. It is void once the session that asked has ended, the turn
that asked was stopped or the service has restarted.

A rejection and a question to the person are stored too. What is not stored is a refusal
that says nothing about the command: another service owns the project, or it cannot be
written now.

A command that only sets the view is a :class:`ViewOperation` (ADR 0012, point 7). It makes
no revision, needs no pinned target and waits for nobody, and no row of ``commands`` keeps
what came of it, applied or refused: that is remembered in this service's memory for ten
minutes, at most 100 results of one sender, which is what a retry needs. After that, or
after a restart, the same command ID is a new command.

The gate and the operations are given to :class:`Commands`. Its routes are in
``isd_studio/commands_api.py``, which the released app includes only in a preview.
"""

import hashlib
import itertools
import json
import logging
import sqlite3
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, field, replace
from typing import Any, Final, Protocol

from pydantic import ValidationError

from isd_studio.workspace.answering import folder_of
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.projects import Project
from isd_studio.workspace.store import (
    CommandExists,
    Maker,
    StateChange,
    StoredCommand,
    StoreReadOnly,
    Transaction,
    timestamp,
)
from isd_studio.workspace.words import SENTENCES, say
from isd_workspace_protocol.base import RequestModel
from isd_workspace_protocol.commands import (
    ERROR_HTTP_STATUS,
    Command,
    CommandError,
    Result,
    Target,
)
from isd_workspace_protocol.refs import ParsedRef, ResourceRef, parse_ref
from isd_workspace_protocol.state import Actor, Signal

__all__ = [
    "Affected",
    "Allowed",
    "Applied",
    "Asked",
    "Commands",
    "Denied",
    "Done",
    "Found",
    "Gate",
    "Listener",
    "Operation",
    "Plan",
    "Question",
    "Refused",
    "Reply",
    "Reused",
    "Sent",
    "ViewOperation",
    "carried_out",
    "rejection",
]

log = logging.getLogger(__name__)

_PENDING: Final = "pending_approval"
_SOON: Final = 1.0
"""How long what does not wait for a project's writes waits to store what it has done."""
_SEE_ALL: Final = ("person", "local", "studio")  # who may read every command
# of a command that only sets the view: how long its result is remembered, and how many
# of one sender's are
_REMEMBERED_SECONDS: Final = 600.0
_REMEMBERED_OF_ONE: Final = 100


@dataclass(frozen=True)
class Reply:
    result: Result
    status: int
    """The HTTP status that goes with the result."""
    request: dict[str, Any] | None = None
    """What the person was asked to decide, kept with a command that had to ask."""
    unchanged: bool = False
    """A yes found the project already as the command would leave it."""


@dataclass(frozen=True)
class Found:
    """A target as the project holds it now."""

    version: str | None
    """What a pin of it names now; None for a thing that has no versions, a job."""
    made_by: Maker | None
    """Who made that version; None is "not known"."""
    label: str | None = None
    label_set_by: Maker | None = None
    """Who set ``label``; None is "not known" when there is a label."""


@dataclass(frozen=True)
class Affected:
    """A target of a command, with who made what is current."""

    uri: str
    made_by: Maker | None
    label: str | None
    label_set_by: Maker | None


@dataclass(frozen=True)
class Question:
    """What the permission gate is asked. Nothing in it is a caller's word."""

    actor: Actor
    operation: str
    project: str
    targets: tuple[Affected, ...]
    can_wait: bool
    scope: str | None = None
    """What a grant would have to name, as a job's operation."""


@dataclass(frozen=True)
class Allowed:
    pass


@dataclass(frozen=True)
class Denied:
    reason: str


@dataclass(frozen=True)
class Asked:
    """The person is to decide."""

    reason: str
    grant: str | None = None
    """What would allow it without asking, in words that can follow "To allow it, ". None
    where nothing would, as for a person's label: only the person can then do it."""


Gate = Callable[[Question], Allowed | Denied | Asked]


class Refused(Exception):
    """An operation or a check stops the command; nothing of it is kept.

    ``code`` is one of the protocol's error codes.
    """

    def __init__(
        self, code: str, message: str, current: dict[str, Any] | None = None
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.current = current


class Reused(Refused):
    """The command ID is another command's, which its project may not have stored yet:
    nothing is stored of this one."""

    def __init__(self) -> None:
        super().__init__("invalid", say("command_id_reused"))


@dataclass(frozen=True)
class Plan:
    """What a command would change, worked out before anyone is asked."""

    words: str
    """As the person reads it, such as "Change the label of dataset 7 from 'Main' to
    'Baseline'."."""
    replaces: dict[str, Any]
    """What is there now and would be replaced, as ``words`` shows it. Whoever decides the
    question later refuses when a fresh check finds something else: a dataset's pin, for
    one, does not move when its label does."""
    scope: str | None = None
    """What the gate is to look for a grant of."""
    as_run: dict[str, Any] | None = None
    """The arguments as they will be carried out, where that is not as they were sent: with
    what was chosen for the sender and without what is ignored. A card shows these, and
    the same command sent again is told by them."""
    shown: dict[str, Any] = field(default_factory=dict)
    """What a card shows of the command beyond its arguments, as it stands when the
    question is put. A yes does not depend on it."""


@dataclass(frozen=True)
class Sent:
    """A command as it arrived, for an operation that reaches beyond the project."""

    command: str  # its ID
    digest: str
    actor: Actor


@dataclass(frozen=True)
class Done:
    """A command that has been carried out and is yet to be stored in its project."""

    command: str  # its ID
    digest: str
    op: str
    actor: dict[str, str]
    changed: Sequence[str]  # what its revision lists; none where nothing changed
    record: dict[str, Any]  # as it is stored


@dataclass(frozen=True)
class Operation:
    args: type[RequestModel]
    find: Callable[[Transaction, ParsedRef], Found | None]
    """The target as it is now, or None when the project has no such thing."""
    check: Callable[
        [Transaction, Any, tuple[ParsedRef, ...], tuple[Affected, ...]], Plan | None
    ]
    """Raise :class:`Refused` for a command that cannot succeed, before the gate is asked.
    None where the project already is as the command would leave it: nobody is then asked,
    though the gate may still deny it."""
    apply: Callable[
        [Transaction, Project, Any, tuple[ParsedRef, ...]], list[ResourceRef]
    ]
    """Do it, list what changed with :meth:`Transaction.changed` and return the references,
    pinned. It may raise :class:`Refused`."""
    creates: bool = False
    prepare: Callable[[Project, Sent, Any, tuple[ParsedRef, ...]], None] | None = None
    """What the command takes that is too slow for the transaction, as looking at files
    is, done before it: as the command arrives, and again as the person allows it. It
    keeps what it finds on the arguments, and may raise :class:`Refused`."""
    ask_first: Callable[[Any], str] | None = None
    """For an operation whose look-ups cost much: the scope to ask the gate about before
    any of them, with no target, so that what it denies whatever is named costs nothing."""
    look: Callable[[Any], Callable[[], None] | None] | None = None
    """What the command reads of files that the project names, given its arguments after
    ``prepare``; None where there is nothing to read. It is done once the gate has allowed
    the command and before it is applied, outside any transaction, and may raise
    :class:`Refused`. Nothing of such a file is opened before the gate has decided."""
    at_once: (
        Callable[
            [Project, Done, tuple[ParsedRef, ...]],
            tuple[Done, Callable[[], None]] | None,
        ]
        | None
    ) = None
    """Where set, the command's effect is outside the project and does not wait for the
    project's other writes (ADR 0003, section 3): it is checked and decided from what can
    be read, carried out by this, and then stored, soon or later. It returns what is to be
    stored, which for a command carried out before is what was to be stored then, and what
    to call once it is; None where the project has the command already. It keeps what it
    was to store until then (``Commands``' ``carried``). ``apply`` is then only for a
    command that the person allows."""


@dataclass(frozen=True)
class Applied:
    """What a command that only sets the view did."""

    refs: list[ResourceRef]
    effect: str | None = None
    """As :attr:`~isd_workspace_protocol.commands.Result.effect`."""
    signal: Signal | None = None
    """What to show the person at once, said after the change is made. A retry does not
    say it again."""
    recall: Callable[[Actor, Result], Result] | None = None
    """The remembered result as a later asker is told it, where that can differ."""


@dataclass(frozen=True)
class ViewOperation:
    """An operation that only sets the view: ``workspace.open`` and its like."""

    args: type[RequestModel]
    apply: Callable[[StateChange, Project, Any, tuple[ParsedRef, ...], Actor], Applied]
    """Set it as the actor may, and say what it did. It may raise :class:`Refused`, and
    then nothing of it is kept."""
    keeps: Callable[[Actor], bool] = lambda actor: False
    """Whether this actor's command is stored like any other, applied or refused: it
    makes something that can be referred to later (ADR 0012, point 7)."""


_Kept = tuple[StoredCommand, Callable[[Actor, Result], Result] | None]
"""A remembered command, and how its result is told again where that can differ."""


class Listener(Protocol):
    """Whoever puts a command that waits to the person. It is told from whatever thread
    the command is in, so it is to return at once."""

    def waits(
        self,
        project: Project,
        command_id: str,
        approval_id: str,
        request: Mapping[str, Any],
    ) -> None:
        """A command now waits: ``request`` is what is kept for its decision."""
        ...

    def settled(self, approval_id: str) -> None:
        """A command that waited does not any more, whoever decided it."""
        ...


class _Remembered:
    """The results that no row keeps, by project and command ID."""

    def __init__(self, clock: Callable[[], float]) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        # oldest first, in all and of each sender, since a command ID is put only once
        self._held: dict[tuple[str, str], tuple[float, str, _Kept]] = {}
        self._of: dict[str, dict[tuple[str, str], None]] = {}

    def put(self, project: str, sender: str, kept: "_Kept") -> None:
        key = (project, kept[0].id)
        with self._lock:
            self._forget_the_old()
            self._held[key] = (self._clock(), sender, kept)
            theirs = self._of.setdefault(sender, {})
            theirs[key] = None
            if len(theirs) > _REMEMBERED_OF_ONE:
                self._forget(next(iter(theirs)))

    def get(self, project: str, command_id: str) -> "_Kept | None":
        with self._lock:
            self._forget_the_old()
            held = self._held.get((project, command_id))
        return None if held is None else held[2]

    def _forget_the_old(self) -> None:
        while self._held:
            key = next(iter(self._held))
            if self._clock() - self._held[key][0] < _REMEMBERED_SECONDS:
                return
            self._forget(key)

    def _forget(self, key: tuple[str, str]) -> None:
        _, sender, _ = self._held.pop(key)
        theirs = self._of[sender]
        del theirs[key]
        if not theirs:
            del self._of[sender]


class _Look(Exception):
    """The command is allowed and its files are yet to be read; the transaction is left
    without a trace."""


class _Ask(Exception):
    def __init__(self, asked: Asked, plan: Plan, args: RequestModel) -> None:
        super().__init__(asked.reason)
        self.asked = asked
        self.plan = plan
        self.args_asked = args


class Commands:
    """The commands of one service."""

    def __init__(
        self,
        gate: Gate,
        operations: Mapping[str, Operation],
        views: Mapping[str, ViewOperation] | None = None,
        *,
        clock: Callable[[], float] = time.monotonic,
        carried: Callable[[Project, str], Done | None] = lambda project, command_id: (
            None
        ),
    ) -> None:
        self._gate = gate
        # what was carried out under a command's ID and its project has yet to store
        self._carried = carried
        self._operations = operations
        self._views = {} if views is None else views
        if set(self._views) & set(operations):
            raise ValueError("An operation either writes or only sets the view")
        self._remembered = _Remembered(clock)
        # by project: one command that sets the view at a time, and no project waits
        # for another's
        self._setting: dict[str, threading.Lock] = {}
        self._service = new_ulid()  # a question asked before a restart is void
        # orders what is sent against what is voided; for each session, the spans of
        # that order whose commands can no longer be approved
        self._order = itertools.count(1)
        self._voided: dict[str, list[range]] = {}
        self._askers: set[tuple[str, str]] = set()  # a project and a session in it
        self.listener: Listener | None = None
        self._dropped: set[str] = set()  # the approval IDs that no yes counts for
        # by project, session and a hash of what was asked: the command that a session
        # waits with, so that the same one sent again under another ID is not asked
        # twice; and each of them by its approval ID, to forget it once it is settled
        self._open: dict[tuple[str, str, str], str] = {}
        self._kept: dict[str, tuple[tuple[str, str, str], str]] = {}
        self._asking: dict[str, threading.Lock] = {}  # by project

    def execute(
        self, project: Project, command: Command, actor: Actor, *, can_wait: bool
    ) -> Reply:
        digest = _digest(command)
        sent = next(self._order)  # before anything: a voiding from here on reaches it
        try:
            view = self._views.get(command.op)
            if view is not None:
                return self._set_view(project, command, digest, view, actor)
            replay = self._replay(project, command.id, digest, actor)
            if replay is not None:
                return replay
            operation = self._operations.get(command.op)
            if operation is None:
                message = say("operation_unknown", operation=command.op)
                raise Refused("invalid", message)
            try:
                args = operation.args.model_validate(command.args)
            except ValidationError as exc:
                message = say("arguments_invalid", operation=command.op)
                raise Refused("invalid", message) from exc
            targets = _targets(project, command)
            return self._apply(
                project, command, digest, operation, args, targets, actor, can_wait
            )
        except Refused as refused:
            # says nothing about the command that the ID would keep
            if refused.code == "unavailable" or isinstance(refused, Reused):
                return rejection(command.id, refused)
            return self._reject(project, command, digest, actor, refused)
        except _Ask as ask:
            return self._wait(project, command, digest, actor, sent, ask)
        except CommandExists:  # sent twice at once: the other one was first
            replay = self._replay(project, command.id, digest, actor)
            assert replay is not None
            return replay
        except StoreReadOnly:
            return _not_now(project, command.id)

    def _set_view(
        self,
        project: Project,
        command: Command,
        digest: str,
        operation: ViewOperation,
        actor: Actor,
    ) -> Reply:
        # One at a time, so that a command sent again while the first is at work finds
        # what the first came to.
        calls = folder_of(project.folder)
        with calls.waited(self._setting.setdefault(project.uuid, threading.Lock())):
            replay = self._replay(project, command.id, digest, actor)
            if replay is not None:
                return replay
            recall = None
            kept_like_any = operation.keeps(actor)
            try:
                try:
                    args = operation.args.model_validate(command.args)
                except ValidationError as exc:
                    message = say("arguments_invalid", operation=command.op)
                    raise Refused("invalid", message) from exc
                targets = _targets(project, command, pinned=False)
                with project.store.change_state() as change:
                    decision = self._gate(
                        Question(actor, command.op, project.uuid, (), can_wait=False)
                    )
                    if not isinstance(decision, Allowed):  # nothing here waits
                        raise Refused("denied", _denial(decision.reason))
                    done = operation.apply(change, project, args, targets, actor)
                    result = Result(
                        command=command.id,
                        status="applied",
                        rev=None,
                        refs=done.refs,
                        error=None,
                        effect=done.effect,
                    )
                    if kept_like_any:
                        record = {**_stored(result, 200), "actor": _who(actor)}
                        change.keep_command(command.id, digest, "applied", record)
                if done.signal is not None:
                    project.store.signal(done.signal)
                recall = done.recall
                reply = Reply(result, 200)
            except Refused as refused:
                if kept_like_any:
                    return self._reject(project, command, digest, actor, refused)
                reply = rejection(command.id, refused)
            if kept_like_any:
                return reply
            record = {**_stored(reply.result, reply.status), "actor": _who(actor)}
            kept = StoredCommand(
                command.id, digest, reply.result.status, None, record, timestamp()
            )
            sender = json.dumps(_who(actor), sort_keys=True)
            self._remembered.put(project.uuid, sender, (kept, recall))
            return reply

    def status(self, project: Project, command_id: str, actor: Actor) -> Reply | None:
        """What came of a command, stored or remembered; None for an ID that the project
        does not have, or no longer remembers, and for a session that did not send that
        command."""
        return self._replay(project, command_id, None, actor)

    def answer(
        self,
        project: Project,
        command_id: str,
        actor: Actor,
        *,
        allow: bool,
        words: str = "",
    ) -> Reply | None:
        """The person's answer to a command that waits (ADR 0003, section 3). ``words``
        are what they wrote with a no, made safe to show: the command keeps them in its
        message, as a quotation.

        The command is decided again now: what the gate denies is rejected, and anything
        else is applied, unless what the person was asked about is no longer so. Returns
        what came of the command, which for one that was settled already is what came of
        it then, or None for an ID the project does not have. Raises :class:`Refused`
        where this answer cannot be taken, and then the command still waits."""
        may = self._gate(
            Question(actor, "approvals.decide", project.uuid, (), can_wait=False)
        )
        if not isinstance(may, Allowed):
            raise Refused("denied", _denial(may.reason))
        if project.why_read_only() is not None:
            raise _cannot_write(project)
        try:
            found = self._replay(project, command_id, None, actor)
            if found is None or found.result.status != _PENDING:
                return found
            by_this_one = self._settle(project, command_id, allow, words)
            reply = self._replay(project, command_id, None, actor)
            if reply is None or by_this_one is False:
                return reply
            # what this answer settled is news to whoever gave it, not a retry's result
            first = reply.result.model_copy(update={"replayed": False})
            return replace(reply, result=first, unchanged=by_this_one is None)
        except StoreReadOnly as exc:  # closed under this request
            raise _cannot_write(project) from exc

    def mark(self) -> int:
        """A point in this service's run. A turn takes one as it starts, so that stopping
        it voids what it asked and leaves what earlier turns asked."""
        return next(self._order)

    def void_waiting(self, session_id: str, since: int = 0) -> None:
        """None of the session's commands sent from ``since`` until now can be approved
        (ADR 0003, section 3): give no ``since`` when the session has ended, and the
        stopped turn's :meth:`mark` when the person stops a turn. The next read of one, or
        answer to it, writes that down. An answer already past its last check is written
        all the same, as a command that is being applied runs to completion."""
        span = range(since, next(self._order))
        self._voided.setdefault(session_id, []).append(span)
        if not since:  # it has ended: what it asked needs no further look
            for asker in self._askers.copy():
                if asker[1] == session_id:
                    self._askers.discard(asker)
            for approval_id, (same, _) in list(self._kept.items()):
                if same[1] == session_id:
                    self._kept.pop(approval_id, None)
                    self._open.pop(same, None)

    def voided(self, session_id: str, sent: int) -> bool:
        """Whether a Stop or the session's end has voided what it sent at ``sent``."""
        return any(sent in span for span in self._voided.get(session_id, ()))

    def drop(self, approval_id: str) -> None:
        """The request of this approval ID is void: no yes counts for it from now (ADR
        0002, section 8). The next read of its command, or answer to it, writes that
        down."""
        self._dropped.add(approval_id)

    def askers(self) -> set[tuple[str, str]]:
        """The sessions that have a question of this run's that their end has not yet
        voided, each as its project's UUID and its ID. Whoever serves the commands asks,
        to :meth:`void_waiting` those of a session that has ended."""
        return self._askers.copy()

    def _settle(
        self, project: Project, command_id: str, allow: bool, words: str = ""
    ) -> bool | None:
        """Apply or reject the command that waits under ``command_id``. False where it
        had been settled by the time this came to write, and None where it was applied
        and there was nothing left for it to change."""
        stored = project.store.command(command_id)
        assert stored is not None
        if stored.status != _PENDING:
            return False  # settled since it was read
        record = stored.result
        approval_id = record["result"]["approval_id"]
        try:
            if not allow:
                denied = say("person_denied")
                if words:  # quoted, so that none of them passes for Studio's own
                    quoted = json.dumps(words, ensure_ascii=False)
                    denied = f"{denied} {say('person_wrote', words=quoted)}"
                raise Refused("denied", denied)
            idle = self._apply_asked(project, command_id, stored.digest, record)
        except Refused as refused:
            if refused.code == "unavailable":
                raise  # the command still waits
            result = _rejected(command_id, refused)
            # "expired" has no status of its own: the command keeps the one it had
            status = ERROR_HTTP_STATUS[refused.code] or record["http"]
            kept = {**record, **_stored(result, status)}
            with suppress(sqlite3.IntegrityError):  # settled while this was at work
                project.store.decide_command(command_id, "rejected", kept)
                self._settled(approval_id)
                return True
            return False
        except CommandExists:  # likewise
            return False
        self._settled(approval_id)
        return None if idle else True

    def _apply_asked(
        self, project: Project, command_id: str, digest: str, record: dict[str, Any]
    ) -> bool:
        """Apply what the person was asked about, as its sender, if it may still be and
        is still what they were told. True where there was nothing left to change."""
        asked = record["request"]
        operation = self._operations[asked["operation"]]
        sender = Actor.model_validate(asked["actor"])
        command = Command(
            protocol=1,
            id=command_id,
            op=asked["operation"],
            targets=[Target(uri=uri) for uri in asked["targets"]],
            args=asked["args"],
        )
        args = operation.args.model_validate(command.args)
        targets = _targets(project, command)
        status = 201 if operation.creates else 200
        who = _who(sender)
        if operation.prepare is not None:
            sent = Sent(command_id, digest, sender)
            operation.prepare(project, sent, args, targets)
        work = None if operation.look is None else operation.look(args)
        while True:
            try:
                with project.store.transaction(
                    who, command.op, command=command_id
                ) as tx:
                    # looked for again under the write lock: answered since, as by a
                    # second press, what came of it then is told
                    found = project.store.command(command_id)
                    if found is None or found.status != _PENDING:
                        raise CommandExists(command_id, "applied", True)
                    affected = _affected(tx, operation, command, targets)
                    plan = operation.check(tx, args, targets, affected)
                    scope = None if plan is None else plan.scope
                    now = self._gate(
                        Question(
                            sender, command.op, project.uuid, affected, True, scope
                        )
                    )
                    if isinstance(now, Denied):
                        if now.reason == "session_closed":
                            raise Refused("expired", say("question_void"))
                        raise Refused("denied", _denial(now.reason))
                    if plan is not None:
                        # a label moves without its target's version, so the pins do not tell
                        replaces = json.loads(json.dumps(plan.replaces))
                        if (plan.words, replaces) != (
                            asked["words"],
                            asked["replaces"],
                        ):
                            raise Refused("stale", say("question_outdated"))
                    # a stop may have come since the record was read
                    why = self._void(record)
                    if why is not None:
                        raise Refused("expired", say(why))
                    if work is not None:
                        raise _Look()
                    refs = operation.apply(tx, project, args, targets)
                    result = Result(
                        command=command_id,
                        status="applied",
                        rev=None,
                        refs=refs,
                        error=None,
                    )
                    record = {**_stored(result, status), "actor": who}
                    if isinstance(now, Asked) and now.reason == "changes_person_label":
                        # The person agreed to this change and to no more: the label goes on
                        # counting as whose it was (ADR 0011).
                        setter = affected[0].label_set_by
                        record["label_set_in"] = 0 if setter is None else setter.rev
                    tx.save_command(command_id, digest, "applied", record)
            except _Look:
                assert work is not None
                work()
                work = None
            else:
                return plan is None

    def _void(self, record: dict[str, Any]) -> str | None:
        """Why the command that ``record`` keeps waiting can no longer be approved, as
        the code of a sentence; None while it can."""
        if record["service"] != self._service:
            return "question_expired"
        session = record["request"]["actor"].get("session") or ""
        # a Stop's span starts at a mark; that of a session's end starts at nothing
        spans = self._voided.get(session, ())
        if any(span.start and record["sent"] in span for span in spans):
            return "question_stopped"
        dropped = record["result"]["approval_id"] in self._dropped
        if dropped or self.voided(session, record["sent"]):
            return "question_void"
        return None

    def _apply(
        self,
        project: Project,
        command: Command,
        digest: str,
        operation: Operation,
        args: RequestModel,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
        can_wait: bool,
    ) -> Reply:
        status = 201 if operation.creates else 200
        who = _who(actor)
        if operation.ask_first is not None:
            scope = operation.ask_first(args)
            first = self._gate(
                Question(actor, command.op, project.uuid, (), can_wait, scope)
            )
            if isinstance(first, Denied):
                raise Refused("denied", _denial(first.reason))
        if operation.prepare is not None:
            operation.prepare(project, Sent(command.id, digest, actor), args, targets)
        if operation.at_once is not None:
            return self._apply_at_once(
                project, command, digest, operation, args, targets, actor, can_wait
            )
        work = None if operation.look is None else operation.look(args)
        while True:
            try:
                with project.store.transaction(
                    who, command.op, command=command.id
                ) as tx:
                    # Looked for again under the write lock: stored since this request
                    # looked, it is replayed. A send never takes a waiting command over.
                    found = project.store.command(command.id)
                    if found is not None:
                        same = found.digest == digest
                        raise CommandExists(command.id, found.status, same)
                    affected = _affected(tx, operation, command, targets)
                    plan = operation.check(tx, args, targets, affected)
                    question = Question(
                        actor,
                        command.op,
                        project.uuid,
                        affected,
                        can_wait,
                        None if plan is None else plan.scope,
                    )
                    self._decide(question, plan, args)
                    if work is not None:
                        raise _Look()
                    refs = operation.apply(tx, project, args, targets)
                    result = Result(
                        command=command.id,
                        status="applied",
                        rev=None,
                        refs=refs,
                        error=None,
                    )
                    record = {**_stored(result, status), "actor": who}
                    tx.save_command(command.id, digest, "applied", record)
            except _Look:
                assert work is not None
                work()
                work = None
            else:
                break
        assert tx.revision is not None
        return Reply(result.model_copy(update={"rev": tx.revision.rev}), status)

    def _decide(
        self, question: Question, plan: Plan | None, args: RequestModel
    ) -> None:
        """Ask the gate. Raises what stops the command here: its denial, or the question
        for the person."""
        decision = self._gate(question)
        if isinstance(decision, Denied):
            raise Refused("denied", _denial(decision.reason))
        if isinstance(decision, Asked) and plan is not None:
            if question.can_wait:
                raise _Ask(decision, plan, args)
            if decision.grant is None:
                raise Refused("denied", say("needs_the_person_only"))
            raise Refused("denied", say("needs_the_person", grant=decision.grant))

    def _apply_at_once(
        self,
        project: Project,
        command: Command,
        digest: str,
        operation: Operation,
        args: RequestModel,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
        can_wait: bool,
    ) -> Reply:
        """An operation that does not wait for the project's writes (``Operation.at_once``)."""
        assert operation.at_once is not None
        with project.store.read() as db:
            tx = Transaction(db)  # to read through; nothing is written with it
            affected = _affected(tx, operation, command, targets)
            plan = operation.check(tx, args, targets, affected)
        scope = None if plan is None else plan.scope
        question = Question(actor, command.op, project.uuid, affected, can_wait, scope)
        self._decide(question, plan, args)
        carried = operation.at_once(
            project, carried_out(command, actor, changed=plan is not None), targets
        )
        if carried is None:
            raise CommandExists(command.id, "applied", True)
        done, stored = carried
        if not _may_read(actor, done.record):  # another's, sent at the same moment
            raise Reused()
        result = Result.model_validate({**done.record["result"], "rev": None})
        status = done.record["http"]
        try:
            rev = self.store_done(project, done)
        except Exception:
            log.warning(
                "Command %s was carried out and is not stored yet",
                command.id,
                exc_info=True,
            )
            return Reply(result, status)
        stored()
        return Reply(result.model_copy(update={"rev": rev}), status)

    def store_done(self, project: Project, done: Done) -> int | None:
        """Store a command that has been carried out, with its revision where it changed
        something, if the project can be had soon; and do nothing where it is stored
        already. Returns the revision it has, if any.

        Where another command has its ID by now, that one keeps the ID. What this one
        did is done all the same, so its revision is still made, and its result is not
        kept."""
        try:
            if done.changed:
                with project.store.transaction(
                    done.actor, done.op, command=done.command, wait=_SOON
                ) as tx:
                    found = project.store.command(done.command)
                    if found is not None:
                        if found.digest == done.digest or _revision_of(tx.db, done):
                            raise CommandExists(done.command, "applied", True)
                        log.warning(
                            "Command %s did %s under an ID that another command has",
                            done.command,
                            done.op,
                        )
                    for uri in done.changed:
                        tx.changed(uri)
                    if found is None:
                        tx.save_command(
                            done.command, done.digest, "applied", done.record
                        )
            else:
                project.store.record_command(
                    done.command, done.digest, "applied", done.record, wait=_SOON
                )
        except CommandExists:
            pass
        stored = project.store.command(done.command)
        if stored is not None and stored.digest != done.digest:
            with project.store.read() as db:
                return _revision_of(db, done)
        return None if stored is None else stored.rev

    def _replay(
        self, project: Project, command_id: str, digest: str | None, actor: Actor
    ) -> Reply | None:
        recall = None
        held = self._remembered.get(project.uuid, command_id)
        stored: StoredCommand | None
        if held is not None:
            stored, recall = held
        else:
            stored = project.store.command(command_id)
            if stored is None:  # carried out, perhaps, and not stored yet
                done = self._carried(project, command_id)
                if done is not None:
                    stored = StoredCommand(
                        command_id,
                        done.digest,
                        "applied",
                        None,
                        done.record,
                        timestamp(),
                    )
        if stored is None:
            return None
        another = not _may_read(actor, stored.result)
        if another and digest is None:
            return None
        if digest is not None and (another or stored.digest != digest):
            return rejection(command_id, Refused("invalid", say("command_id_reused")))
        if stored.status == _PENDING:
            why = self._void(stored.result)
            if why is not None:
                self._expire(project, command_id, stored.result, why)
                stored = project.store.command(command_id)
                assert stored is not None
        result = Result.model_validate(
            {**stored.result["result"], "rev": stored.rev, "replayed": True}
        )
        if recall is not None:
            result = recall(actor, result)
        return Reply(result, stored.result["http"], stored.result.get("request"))

    def _expire(
        self, project: Project, command_id: str, stored: dict[str, Any], why: str
    ) -> None:
        """Write down that a question is void."""
        if project.why_read_only() is not None:
            return  # the owner says it; a reader shows the question as it was stored
        expired = _rejected(command_id, Refused("expired", say(why)))
        record = {**stored, "result": _stored(expired, 0)["result"]}
        # Refused by the store when another request has expired it since it was read.
        with suppress(sqlite3.IntegrityError):
            project.store.decide_command(command_id, "rejected", record)
            self._settled(stored["result"]["approval_id"])

    def _reject(
        self,
        project: Project,
        command: Command,
        digest: str,
        actor: Actor,
        refused: Refused,
    ) -> Reply:
        result = _rejected(command.id, refused)
        status = _status(refused.code)
        return self._record(
            project, command, digest, actor, "rejected", result, status, {}
        )

    def _wait(
        self,
        project: Project,
        command: Command,
        digest: str,
        actor: Actor,
        sent: int,
        ask: _Ask,
    ) -> Reply:
        result = Result(
            command=command.id,
            status=_PENDING,
            rev=None,
            refs=[],
            error=None,
            approval_id=new_ulid(),
        )
        request = {  # what the person needs to decide, and what would then be applied
            "operation": command.op,
            "words": ask.plan.words,
            "replaces": ask.plan.replaces,
            "args": ask.args_asked.model_dump(mode="json"),
            "targets": [target.uri for target in command.targets],
            "actor": _who(actor),
            "reason": ask.asked.reason,
            "grant": ask.asked.grant,
        }
        extra = {"request": request, "service": self._service, "sent": sent}
        if actor.session is None:
            return self._record(
                project, command, digest, actor, _PENDING, result, 202, extra
            )
        args = request["args"] if ask.plan.as_run is None else ask.plan.as_run
        named = sorted(target.uri for target in command.targets)
        asked = json.dumps([command.op, named, args], sort_keys=True)
        # a hash: what was asked may be large, and is kept until the command is settled
        same = (project.uuid, actor.session, hashlib.sha256(asked.encode()).hexdigest())
        with self._asking.setdefault(project.uuid, threading.Lock()):
            first = self._open.get(same)
            if first not in (None, command.id) and self._waits(project, first):
                message = say("question_open", command=first)
                return rejection(command.id, Refused("conflict", message))
            self._askers.add((project.uuid, actor.session))
            reply = self._record(
                project, command, digest, actor, _PENDING, result, 202, extra
            )
            stored = reply.result.status == _PENDING and not reply.result.replayed
            if stored:
                assert result.approval_id is not None
                self._open[same] = command.id
                self._kept[result.approval_id] = (same, command.id)
        if stored and self.listener is not None:
            assert result.approval_id is not None
            card = {**request, "args": args, "shown": ask.plan.shown, "sent": sent}
            try:
                self.listener.waits(project, command.id, result.approval_id, card)
            except Exception:  # the command waits all the same
                log.warning("A command's question was not put", exc_info=True)
        return reply

    def _waits(self, project: Project, command_id: str) -> bool:
        """Whether a command still waits and can still be approved."""
        stored = project.store.command(command_id)
        return (
            stored is not None
            and stored.status == _PENDING
            and self._void(stored.result) is None
        )

    def _settled(self, approval_id: str) -> None:
        same, command_id = self._kept.pop(approval_id, (None, None))
        if same is not None and self._open.get(same) == command_id:
            self._open.pop(same, None)
        if self.listener is not None:
            try:
                self.listener.settled(approval_id)
            except Exception:  # what was decided is decided
                log.warning("A command's question was not ended", exc_info=True)

    def _record(
        self,
        project: Project,
        command: Command,
        digest: str,
        actor: Actor,
        state: str,
        result: Result,
        status: int,
        extra: dict[str, Any],
    ) -> Reply:
        record = {**_stored(result, status), "actor": _who(actor), **extra}
        try:
            project.store.record_command(command.id, digest, state, record)
        except CommandExists:
            replay = self._replay(project, command.id, digest, actor)
            assert replay is not None
            return replay
        except StoreReadOnly:
            return _not_now(project, command.id)
        return Reply(result, status)


def _who(actor: Actor) -> dict[str, str]:
    return actor.model_dump(exclude_none=True)


def _revision_of(db: sqlite3.Connection, done: Done) -> int | None:
    """The revision that lists, under its ID and operation, what ``done`` changed."""
    rows = db.execute(
        "SELECT rev, refs FROM revisions WHERE command = ? AND op = ?",
        (done.command, done.op),
    )
    for rev, refs in rows:
        if [ref["uri"] for ref in json.loads(refs)] == list(done.changed):
            return int(rev)
    return None


def carried_out(command: Command, actor: Actor, *, changed: bool) -> Done:
    """``command`` as it is stored once it is done: applied to its targets, with a
    revision that lists them where it changed something."""
    uris = [target.uri for target in command.targets]
    result = Result(
        command=command.id,
        status="applied",
        rev=None,
        refs=[ResourceRef(uri=uri) for uri in uris],
        error=None,
    )
    who = _who(actor)
    record = {**_stored(result, 200), "actor": who}
    return Done(
        command.id,
        _digest(command),
        command.op,
        who,
        uris if changed else [],
        record,
    )


def _may_read(actor: Actor, record: Mapping[str, Any]) -> bool:
    """Whether ``actor`` may be shown this record of a command. The person, a caller with
    the service secret and the service itself see all. Anyone else, a session or a kind
    this Studio does not know, is shown its own alone, and a record that names no sender
    is another's."""
    return actor.kind in _SEE_ALL or record.get("actor") == _who(actor)


def _digest(command: Command) -> str:
    """Of the body, so that the order of its keys and its spacing do not matter."""
    body = json.dumps(
        command.model_dump(mode="json"), sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(body.encode("ascii")).hexdigest()


def _targets(
    project: Project, command: Command, *, pinned: bool = True
) -> tuple[ParsedRef, ...]:
    """The targets taken apart: each this project's, and pinned unless the command only
    sets the view. A job has no versions and is named without one (ADR 0023)."""
    targets = tuple(parse_ref(target.uri) for target in command.targets)
    for ref in targets:
        if ref.project != project.uuid:
            message = say("target_missing", name=project.entry.name)
            raise Refused("not_found", message)
        job = len(ref.path) == 1 and ref.kind == "job"
        if pinned and ref.version is None and not job:
            code = "target_run" if ref.kind == "run" else "target_unpinned"
            raise Refused("invalid", say(code))
    return targets


def _affected(
    tx: Transaction,
    operation: Operation,
    command: Command,
    targets: tuple[ParsedRef, ...],
) -> tuple[Affected, ...]:
    """The targets as they are inside this transaction, so that nothing can change them
    between the check, the question to the gate and the write."""
    affected = []
    current: dict[str, Any] = {}
    for target, ref in zip(command.targets, targets, strict=True):
        found = operation.find(tx, ref)
        if found is None:
            raise Refused("not_found", say("target_not_there"))
        if found.version != ref.version:
            current[target.uri] = found.version
        affected.append(
            Affected(target.uri, found.made_by, found.label, found.label_set_by)
        )
    if current:
        raise Refused("stale", say("target_stale"), current)
    return tuple(affected)


def _denial(reason: str) -> str:
    """Why the gate said no, with what to do where there is a sentence for its reason."""
    code = f"denied_{reason}"
    return say(code if code in SENTENCES else "denied")


def rejection(command_id: str, refused: Refused) -> Reply:
    """The answer to a command that was not applied; nothing is stored."""
    return Reply(_rejected(command_id, refused), _status(refused.code))


def _rejected(command_id: str, refused: Refused) -> Result:
    error = CommandError(
        code=refused.code, message=refused.message, current=refused.current
    )
    return Result(command=command_id, status="rejected", rev=None, refs=[], error=error)


def _status(code: str) -> int:
    status = ERROR_HTTP_STATUS[code]
    assert status is not None
    return status


def _stored(result: Result, status: int) -> dict[str, Any]:
    """What the store keeps of a result. The revision is in a column of its own."""
    kept = result.model_dump(mode="json", exclude={"rev", "replayed"})
    return {"result": kept, "http": status}


def _not_now(project: Project, command_id: str) -> Reply:
    """This service cannot write the project, which says nothing about the command."""
    return rejection(command_id, _cannot_write(project))


def _cannot_write(project: Project) -> Refused:
    notice = project.why_read_only()
    reason = project.read_only_reason
    error = "not_owner" if reason == "not_owner" else "unavailable"
    message = say("closed", name=project.entry.name) if notice is None else str(notice)
    return Refused(error, message)
