"""What is in ``BridgeEvent.data`` and ``ApprovalRequest.detail``, a model per kind.

The interface of ADR 0002 types both as plain JSON. A panel cannot be built on that for
two runtimes, so every adapter and the core put there what these models name, and no
other field: what only one runtime says stays in ``raw``. ``EVENT_DATA`` and
``REQUEST_DETAIL`` say which model goes with which kind, and the schema export carries
both.

The models are the check where Studio creates the value. The core passes ``data`` on as
it is, and a reader of a stored log accepts what it does not know (see ``BridgeModel``).
"""

import json
from datetime import datetime
from typing import Any, Literal

from pydantic import Field

from isd_agent_bridge.interface import (
    ApprovalKind,
    ApprovalRequest,
    Attachment,
    BridgeEvent,
    BridgeModel,
    EventKind,
    Json,
)

# The events that are pieces of something: they go to the live stream only, and the
# event that completes the item holds the whole (ADR 0002, section 11).
DELTA_KINDS: frozenset[EventKind] = frozenset(
    {"message.delta", "reasoning.delta", "command.output", "tool.updated"}
)

SessionState = Literal[
    "starting", "idle", "running", "awaiting-approval", "closed", "failed"
]
Preset = Literal["read-only", "ask", "project", "full"]
Network = Literal["off", "allowlist", "on"]

ResolvedBy = Literal["person", "session-approval", "policy", "void", "runtime"]
"""ADR 0002, section 9: who or what resolved a request."""

EndReason = Literal[
    "answered",  # the person answered it
    "covered",  # an earlier answer for the session covered it
    "withdrawn",  # the runtime took it back
    "turn-ended",  # its turn ended before an answer
    "stopped",  # the person stopped the turn
    "session-closed",
    "service-restarted",
]
"""Why a request ended, which ``ResolvedBy`` alone does not say."""

RequestState = Literal["waiting", "sending", "ended"]
"""``sending``: the person has answered, and the runtime has not taken the answer yet."""


class Held(BridgeModel):
    """What an item's event says when it holds less than the whole item (ADR 0007)."""

    partial: bool = False  # the item did not complete: this is as far as it got
    left_out: int | None = None  # characters the core did not keep
    left_out_at: int | None = None  # where they were, in what is kept


# ---- the session and its turns ------------------------------------------------------


class SessionStateData(BridgeModel):
    state: SessionState


class SessionConfiguredData(BridgeModel):
    """A change of model, effort or policy: requested, then in force from a turn on."""

    status: Literal["pending", "applied"]
    model: str | None = None
    reasoning_effort: str | None = None
    preset: Preset | None = None
    network: Network | None = None


class TurnStartedData(BridgeModel):
    """What the turn runs with."""

    model: str | None = None
    reasoning_effort: str | None = None
    preset: Preset | None = None
    network: Network | None = None


class TurnEndedData(BridgeModel):
    status: Literal["completed", "interrupted", "failed"]
    error: str | None = None  # the runtime's words
    error_info: Any = None  # the runtime's own code for it, where it has one
    # the core's: the person pressed Stop on this turn, whatever the status says
    stopped_by: Literal["person"] | None = None
    # Studio had to end the runtime to end the turn: it did not react in time, or did not
    # exit when it was asked to and was killed. Closing it to end a running command is
    # neither. None, or left out: not known.
    forced_shutdown: bool | None = None


class InputSentData(BridgeModel):
    """The person's message, as the runtime got it."""

    message_id: str
    how: Literal["new-turn", "steer", "queue"]
    text: str
    attachments: list[Attachment] = Field(default_factory=list)
    # the IDs of the messages that were added to it while it was held, in order
    added: list[str] = Field(default_factory=list)
    # of each of its IDs, a hash of what the client sent under it: by it a repeat of a
    # message is told from another message under the same ID
    digests: dict[str, str] = Field(default_factory=dict)


class InputHeldData(BridgeModel):
    """A message that waits for a turn to end, whole: what was added to it is in its
    text and attachments, and it keeps the first message's ID."""

    message_id: str
    text: str
    attachments: list[Attachment] = Field(default_factory=list)
    added: list[str] = Field(default_factory=list)  # their IDs, in order
    digests: dict[str, str] = Field(default_factory=dict)


class InputSendingData(InputHeldData):
    """A message that is about to be handed to the runtime, noted so that a service
    that stops here does not send it twice (ADR 0020). What becomes of it follows:
    ``input.sent``, ``input.withdrawn`` or ``input.refused``."""


class InputRefusedData(BridgeModel):
    """A noted message did not reach the runtime: its ID is free. Who sent it gets the
    error, and there is nothing else to do."""

    message_id: str


class InputWithdrawnData(BridgeModel):
    """A message that is not known to be sent: it goes back to the composer. A held one
    (ADR 0007), or one sent straight away whose arrival is not known (ADR 0018)."""

    message_id: str
    reason: Literal[
        "person",
        "turn-interrupted",
        "turn-failed",
        "send-failed",  # its turn completed, and giving it to the runtime failed
        "session-closed",
        "service-restarted",
    ]
    text: str
    attachments: list[Attachment] = Field(default_factory=list)
    added: list[str] = Field(default_factory=list)
    digests: dict[str, str] = Field(default_factory=dict)
    # it is not known whether the runtime got the message, so the panel says that it may
    # have. With send-failed, or with service-restarted where the turn that the message
    # waited for had completed. Nothing sends it again by itself
    may_have_arrived: bool = False
    # where the words are read from a record that Studio cannot answer for: something
    # else changed it, or there is nothing to check it against. The panel shows them in
    # the record; only an unchecked one may the person put back
    record: Literal["altered", "unchecked"] | None = None


# ---- what the agent writes, runs and changes ----------------------------------------


class MessageDeltaData(BridgeModel):
    text: str


class MessageCompletedData(Held):
    text: str
    phase: str | None = None  # Codex: commentary or final_answer


class ReasoningDeltaData(BridgeModel):
    text: str
    part: Literal["summary", "content"] | None = None
    index: int | None = None


class ReasoningCompletedData(Held):
    summary: list[str] = Field(default_factory=list)
    content: list[str] = Field(default_factory=list)
    # Where text was left out, in each of the two that lost some. ``left_out`` counts
    # both, and ``left_out_at``, which could mean either, is not said.
    summary_left_out_at: int | None = None
    content_left_out_at: int | None = None


class PlanStep(BridgeModel):
    step: str
    status: Literal["pending", "in-progress", "completed"]


class PlanUpdatedData(BridgeModel):
    steps: list[PlanStep] | None = None
    explanation: str | None = None
    text: str | None = None  # a plan written as text


class ToolStartedData(BridgeModel):
    tool: str
    item_type: str | None = None  # the runtime's kind of item
    server: str | None = None  # an MCP server's name
    arguments: Any = None
    query: str | None = None


class ToolUpdatedData(BridgeModel):
    """What a tool says while it runs: progress, which the end of the call replaces."""

    text: str | None = None


class ToolEndedData(Held):
    tool: str | None = None
    item_type: str | None = None
    server: str | None = None
    status: str | None = None
    result: Any = None
    error: Any = None
    duration_ms: int | None = None
    success: bool | None = None
    output: str | None = None  # what arrived in pieces, of a call that did not end


class CommandStartedData(BridgeModel):
    command: str | None = None
    cwd: str | None = None
    source: str | None = None
    actions: list[Any] | None = None
    codex_process_id: str | None = None  # Codex's own handle, not a process's ID


class CommandOutputData(BridgeModel):
    text: str
    terminal: bool = False  # what was typed into the command, not what it printed


class CommandEndedData(Held):
    status: str  # completed, failed, declined or stopped
    exit_code: int | None = None
    duration_ms: int | None = None
    output: str | None = None
    ended_by: Literal["studio"] | None = None  # Studio ended the process
    codex_process_id: str | None = None


class AgentSigns(BridgeModel):
    """The sign of a hidden part (``redact.REMOVED``) as an agent wrote it itself, in one
    text of what a person decides on. Studio does not change it: a command runs with it."""

    at: list[str | int]  # the keys and indexes that lead to the text
    count: int


class FileChange(BridgeModel):
    path: str | None = None
    kind: str | None = None  # add, delete or update
    # Lines of a difference, whatever the runtime gives. ``add``: every line of the new
    # file begins with "+". ``delete``: every line of the file that goes begins with "-".
    # ``update``: a unified diff, which Codex ends with "\n\nMoved to: <path>" where the
    # file is moved (``move_to`` holds the path too). An adapter puts the marks in where
    # its runtime gives an added or a deleted file bare; ``raw`` keeps what it sent
    diff: str | None = None
    move_to: str | None = None  # where an update moves the file


class FileChangedData(BridgeModel):
    changes: list[FileChange] | None = None
    status: str | None = None
    diff: str | None = None  # the whole turn's changes as one text
    # as ``RequestDetail.agent_signs``, for ``changes``: ``at`` begins with "changes"
    agent_signs: list[AgentSigns] | None = None


# ---- requests -----------------------------------------------------------------------


class ApprovalAnsweredData(BridgeModel):
    """An answer as it was given, written before whoever asked gets it: the record of
    what was allowed. It does not say that they have it; ``approval.resolved`` does."""

    approval_id: str
    option: str
    source: Literal["person", "session-approval"]  # who answered
    session_approval_id: str | None = None  # the earlier answer that covered it
    message: str | None = None  # the reason of a denial
    answers: Json | None = None  # what was typed, without what is marked secret
    secret_answers: list[str] | None = None  # the questions whose answer is left out
    updated_input: Json | None = None  # allowed with another input than asked
    granted: Json | None = None  # permissions: the part that was granted


class ApprovalResolvedData(BridgeModel):
    """A request is over. With ``source`` "person" or "session-approval" and ``reason``
    "answered", whoever asked has the answer. With such a source and another ``reason``,
    an answer was given and it is not known whether they got it."""

    approval_id: str
    source: ResolvedBy
    reason: EndReason
    option: str | None = None
    session_approval_id: str | None = None  # the earlier answer that covered it


class RequestRecord(BridgeModel):
    """A request and where it stands: what an answer to it gets back."""

    request: ApprovalRequest
    state: RequestState
    reason: EndReason | None = None
    option: str | None = None
    ended_at: datetime | None = None


class NetworkHost(BridgeModel):
    """A host that a command tries to reach."""

    host: str
    protocol: str | None = None  # as the runtime names it


class RequestDetail(BridgeModel):
    """What the ``detail`` of every kind of request may hold beside what it asks."""

    # The signs in the rest of ``detail`` that the agent wrote, looked for before Studio
    # removed anything: every other sign there is one that Studio put there. ``at`` is
    # within ``detail``. None, or left out: not known, as in a record from before this,
    # or where hiding made one name of two. The request's ``title`` is not looked at:
    # whose the signs in it are is not known.
    agent_signs: list[AgentSigns] | None = None


class CommandDetail(RequestDetail):
    # What the request is about. Only ``start`` asks whether the command may start; the
    # others are about one that has started (ADR 0007, point 6).
    about: Literal[
        "start",  # may the command start
        "rerun",  # it ran and was blocked: may it run again
        "input",  # may this be typed into it: ``command`` reads ``write_stdin ...``
        "sub-command",  # may it run this, which is ``command``
        "connection",  # may a running command reach a host; it names no item
    ] = "start"
    command: str | None = None
    cwd: str | None = None
    reason: str | None = None  # the agent's
    actions: list[Any] | None = None
    network: NetworkHost | None = None  # the host it tries to reach
    permissions: Any = None  # more than the session has, where the request names it
    environment: str | None = None  # where it is to run, as the runtime names it


class FileChangeDetail(RequestDetail):
    reason: str | None = None
    grant_root: str | None = None
    changes: list[FileChange] | None = None  # the files, where the item named them


class PermissionsDetail(RequestDetail):
    permissions: Any = None
    reason: str | None = None
    cwd: str | None = None


class ToolDetail(RequestDetail):
    tool: str | None = None
    server: str | None = None
    arguments: Any = None


class McpElicitationDetail(RequestDetail):
    server: str | None = None
    mode: str | None = None
    message: str | None = None
    requested_schema: Any = None
    url: str | None = None
    meta: Any = None
    tool: str | None = None  # where it asks whether a tool may be called


class UserInputDetail(RequestDetail):
    questions: list[Any] | None = None
    blocking: bool = True  # false: the turn goes on without an answer


class WorkspaceDetail(RequestDetail):
    """What the workspace service asks about (ADR 0003's ``authorize``)."""

    command: Any = None
    targets: list[Any] = Field(default_factory=list)
    reason: str | None = None


# ---- usage and the rest -------------------------------------------------------------


class TokenCounts(BridgeModel):
    total: int | None = None
    input: int | None = None
    cached_input: int | None = None
    cache_write_input: int | None = None
    output: int | None = None
    reasoning: int | None = None


class TokenUsage(BridgeModel):
    total: TokenCounts | None = None  # the session so far
    last: TokenCounts | None = None  # the last model call
    context_window: int | None = None


class RateLimit(BridgeModel):
    window: str  # which of the runtime's limits
    used_percent: float | None = None
    window_minutes: int | None = None
    resets_at: datetime | None = None


class UsageData(BridgeModel):
    tokens: TokenUsage | None = None
    rate_limits: list[RateLimit] | None = None
    cost_usd: float | None = None  # where the runtime reports one (Claude)


class TurnFile(BridgeModel):
    """A file of the project folder that changed while a turn ran (ADR 0021)."""

    path: str  # from the project folder, with "/"
    ref: str  # as the revision that records the change has it
    # Whether the folder lacked the path when the turn began. Left out where that cannot
    # be told, and for a removed file.
    new: bool | None = None


class NoticeData(Held):
    """``code`` says which notice, and which of the other fields it has."""

    code: str
    message: str | None = None
    # commands-left
    commands: list[int] | None = None
    helpers: list[int] | None = None
    not_ended: list[int] | None = None
    unconfirmed: list[str] | None = None  # items of the commands not told ended
    count: int | None = None  # commands of an earlier turn, which have no group here
    earlier_turn: bool | None = None
    # events-left-out: how many events, where ``Held.left_out`` counts characters
    left_out_events: int | None = None
    # command-output (ADR 0007), with the fields of ``Held``
    output: str | None = None
    # the start and the status of an MCP server
    server: str | None = None
    status: str | None = None
    # approval-revoked, approval-suspended: the approval, and the request whose answer
    # gave it, so that a window opened later can still say what it was for
    session_approval_id: str | None = None
    from_approval: str | None = None
    # approval-not-given, approval-unrecorded: the request it is about; approval-revoked,
    # where a refusal ended the approval: the refused request; reason-sent and
    # reason-not-delivered: the request that was denied; command-not-applied,
    # nothing-to-cancel and stop-failed after "deny and stop": the request that was
    # answered
    approval_id: str | None = None
    # reason-sent: the words Studio gives the agent in the person's name, as recorded
    text: str | None = None
    # reason-not-delivered (of the reason given with a "deny", for ``approval_id``): no
    # answer came, so the runtime may have it
    may_have_arrived: bool | None = None
    # thread-started-again
    native_id: str | None = None
    previous_native_id: str | None = None
    nothing_lost: bool | None = None
    # runtime-config
    studio_config_only: str | None = None
    layers: list[Any] | None = None
    mcp_servers: Any = None
    mcp_loaded: Any = None
    withheld: Any = None
    model: str | None = None
    # turn-files (ADR 0021), of the event's turn: whether Studio looked at the project
    # folder for it ("part": changes may be missing; "none": it did not, which says
    # nothing of what changed), and, where it looked, what changed while the turn ran
    looked: Literal["all", "part", "none"] | None = None
    # 100 at most: the deleted ones, then those not known to be new, then the new ones,
    # each by path
    files: list[TurnFile] | None = None
    more_files: int | None = None
    other_sessions: bool | None = None  # another session's turn ran meanwhile


class ErrorData(BridgeModel):
    message: str | None = None
    code: str | None = None
    will_retry: bool | None = None
    info: Any = None
    returncode: int | None = None


class ProviderData(BridgeModel):
    method: str | None = None
    item_type: str | None = None


# ---- what "allow for this session" covers ------------------------------------------


class CoveredCommand(BridgeModel):
    """This command line, in this folder, asked about in this way, and no other."""

    about: str
    command: str | None = None
    cwd: str | None = None
    host: str | None = None
    protocol: str | None = None
    permissions: Any = None
    environment: str | None = None


class CoveredFile(BridgeModel):
    path: str
    change: Literal["add", "update"]
    move_to: str | None = None


class CoveredTool(BridgeModel):
    """This tool of this server, whatever its arguments."""

    server: str
    tool: str


# ---- which goes with which ----------------------------------------------------------

EVENT_DATA: dict[EventKind, type[BridgeModel]] = {
    "session.state": SessionStateData,
    "session.configured": SessionConfiguredData,
    "turn.started": TurnStartedData,
    "turn.ended": TurnEndedData,
    "input.held": InputHeldData,
    "input.withdrawn": InputWithdrawnData,
    "input.sent": InputSentData,
    "input.sending": InputSendingData,
    "input.refused": InputRefusedData,
    "message.delta": MessageDeltaData,
    "message.completed": MessageCompletedData,
    "reasoning.delta": ReasoningDeltaData,
    "reasoning.completed": ReasoningCompletedData,
    "plan.updated": PlanUpdatedData,
    "tool.started": ToolStartedData,
    "tool.updated": ToolUpdatedData,
    "tool.ended": ToolEndedData,
    "command.started": CommandStartedData,
    "command.output": CommandOutputData,
    "command.ended": CommandEndedData,
    "file.changed": FileChangedData,
    "approval.requested": ApprovalRequest,
    "approval.answered": ApprovalAnsweredData,
    "approval.resolved": ApprovalResolvedData,
    "usage": UsageData,
    "notice": NoticeData,
    "error": ErrorData,
    "provider": ProviderData,
}

SCOPE_ITEMS: dict[str, type[BridgeModel]] = {
    "command": CoveredCommand,
    "file-change": CoveredFile,
    "tool": CoveredTool,
}

REQUEST_DETAIL: dict[ApprovalKind, type[BridgeModel]] = {
    "command": CommandDetail,
    "file-change": FileChangeDetail,
    "permissions": PermissionsDetail,
    "tool": ToolDetail,
    "mcp-elicitation": McpElicitationDetail,
    "user-input": UserInputDetail,
    "workspace": WorkspaceDetail,
}


def check_event(event: BridgeEvent) -> None:
    """Raise a ``ValueError`` where ``event`` is not what its kind's model says.

    What is checked is what goes on the wire, and strictly: no field that the model does
    not name, and no value that passes only because it can be converted.
    """
    data = event.model_dump(mode="json")["data"]
    EVENT_DATA[event.kind].model_validate_json(json.dumps(data), strict=True)
    if event.kind == "approval.requested":
        request = ApprovalRequest.model_validate(data)
        detail = json.dumps(request.detail)
        REQUEST_DETAIL[request.kind].model_validate_json(detail, strict=True)
        if request.session_scope is not None:
            model = SCOPE_ITEMS[request.session_scope.kind]
            for item in request.session_scope.items:
                model.model_validate_json(json.dumps(item), strict=True)
