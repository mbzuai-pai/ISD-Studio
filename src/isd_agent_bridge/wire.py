"""What the ``/agent/*`` routes take and answer (ADR 0002, section 1).

The routes are the service's (``isd_studio.agent_api``). Their shapes are here, so that
the panel's TypeScript types are generated with the bridge's others.
"""

from typing import Final, Literal

from pydantic import Field

from isd_agent_bridge.interface import (
    ApprovalReply,
    Attachment,
    BridgeModel,
    Capabilities,
    Json,
    RuntimeStatus,
    SessionInfo,
    UserTurn,
)
from isd_agent_bridge.names import MAX_NAME
from isd_agent_bridge.payloads import RequestRecord

__all__ = [
    "MAX_ATTACHMENTS",
    "MAX_BODY",
    "MAX_ID",
    "MAX_REASON",
    "MAX_TEXT",
    "AgentError",
    "AgentErrorCode",
    "ConfigureSession",
    "ForkSession",
    "MessageRequest",
    "ReplyRequest",
    "ResumeSession",
    "Sent",
    "SessionView",
    "StartSession",
    "StreamEnd",
    "StreamReset",
]

MAX_ID: Final = 200
"""Characters of an ID that the panel makes, and of an option's name."""
MAX_TEXT: Final = 200_000
"""Characters of one message."""
MAX_ATTACHMENTS: Final = 32
MAX_REASON: Final = 4_000
"""Characters of what a denial says to the agent."""
MAX_BODY: Final = 2 * 1024 * 1024
"""Bytes of one request. A longer one gets 413; a field over its limit gets 422."""

_ID = Field(min_length=1, max_length=MAX_ID)

# Every code, and no other. A refusal that any route of the service can give (a project
# that is not there, a request that is wrong, a failure) has none.
AgentErrorCode = Literal[
    "denied",
    "unknown_session",
    "unknown_approval",
    "session_closed",
    "message_id_reused",
    "request_id_reused",
    "delivery_unknown",
    "approval_refused",
    "not_held",
    "broken_text",
    "settings_changed",
    "model_not_listed",
    "refused",
]


class AgentError(BridgeModel):
    """Why an ``/agent/*`` route did not do what it was asked."""

    detail: str  # words for the person
    code: AgentErrorCode
    record: RequestRecord | None = (
        None  # where the request stands, for a refused answer
    )


class RunSettings(BridgeModel):
    """The limits and the model of a session's turns. None: not known, which for the
    model and the effort is also where nobody chose one and no turn has named it."""

    preset: Literal["read-only", "ask", "project", "full"] | None = None
    network: Literal["off", "allowlist", "on"] | None = None
    model: str | None = None
    reasoning_effort: str | None = None


class MessageRequest(UserTurn):
    """A message to send. ``message_id`` is taken once (ADR 0018): a request that got no
    answer is safely made again as it was."""

    message_id: str = _ID
    text: str = Field(max_length=MAX_TEXT)
    attachments: list[Attachment] = Field(
        default_factory=list, max_length=MAX_ATTACHMENTS
    )
    after_turn: bool = False  # hold it until the turn that runs completes
    runs_with: RunSettings | None = Field(
        default=None,
        description=(
            "What the person saw that this message is worked on with. Of a message "
            "that begins a turn or is held, that is what the next turn gets; of one "
            "that joins the running turn, what that turn runs with, and where the "
            "person has stopped that turn, also what the next turn gets. A held "
            "message goes with what is chosen for the next turn by the time it goes. A "
            "field that is "
            "null is not compared, nor is one that the service does not know, such as "
            "a model that nobody named. Where one differs, the message is refused with "
            "``settings_changed``: nothing is sent, held or recorded, and the same "
            "``message_id`` may be sent again. A message asked again under an ID that "
            "has gone out or is held is not compared."
        ),
    )

    def turn(self) -> UserTurn:
        return UserTurn(
            message_id=self.message_id, text=self.text, attachments=self.attachments
        )


class Sent(BridgeModel):
    turn_id: str | None  # None: the message is held


class ReplyRequest(BridgeModel):
    """``ApprovalReply`` without the request's ID, which the path names."""

    option: str = _ID
    message: str | None = Field(default=None, max_length=MAX_REASON)
    updated_input: Json | None = None
    answers: Json | None = None
    granted: Json | None = None
    scope: Literal["turn", "session"] | None = None

    def reply(self, approval_id: str) -> ApprovalReply:
        return ApprovalReply(approval_id=approval_id, **dict(self))


class SessionSettings(BridgeModel):
    """What a session runs with. A change applies from the next turn (ADR 0002,
    section 9), so there may be two. A session that does not run has no next turn:
    ``now`` is then what it goes on with when it is opened again. Its preset and network
    are those that opening it gives. Its model and effort are those chosen last, which
    resuming it gives to the runtime, unless the runtime does not list them. One
    whose runtime failed and that has not ended has a next turn: its next message starts
    the runtime again."""

    now: RunSettings
    next: RunSettings | None = None  # only what the next turn changes


class SessionView(BridgeModel):
    """A session, what its runtime can do, which the composer asks before typing, and
    what it runs with."""

    info: SessionInfo
    capabilities: Capabilities
    settings: SessionSettings
    last_seq: int = Field(
        ge=0,
        description=(
            "Where the past ends: the number of the last event that a stream of the "
            "session had to give when this view was made, 0 where it had none. A stream "
            "from the start, opened after this answer, has told the past once it has "
            "given this number or a higher one, or has ended. The pieces of an item "
            "that has ended are not told again; its end is. An event that had its "
            "number and still waited for the disk counts as news: for a moment this "
            "number may be low, and it is never high."
        ),
    )


class ProviderAuth(BridgeModel):
    """:class:`~isd_agent_bridge.interface.AuthStatus` without the runtime's answer."""

    state: Literal["signed-in", "signed-out", "unknown"]
    method: str | None
    subscription: bool | None
    plan: str | None
    sign_in_pending: str | None
    error: str | None
    how_to_sign_in: str | None


class ProviderModel(BridgeModel):
    """A model that a session can be started with."""

    id: str
    label: str
    default: bool
    reasoning_efforts: list[str]


class ProviderOffer(BridgeModel):
    """What one runtime offers before there is a session of it. A part that cannot be had
    is None, and ``problems`` says why, under the part's name."""

    provider: str
    status: RuntimeStatus | None
    auth: ProviderAuth | None
    capabilities: Capabilities | None
    models: list[ProviderModel] | None
    problems: dict[str, str]
    tested_version: str | None = Field(
        description=(
            "The version of the runtime to install: the newest that Studio was tested "
            "with. None where Studio holds it to no range."
        )
    )


class _Choice(BridgeModel):
    """What the person chooses for a session. None leaves it as it is."""

    model: str | None = Field(default=None, max_length=MAX_ID)
    reasoning_effort: str | None = Field(default=None, max_length=MAX_ID)
    preset: Literal["read-only", "ask", "project", "full"] | None = None
    network: Literal["off", "allowlist", "on"] | None = None


class ConfigureSession(_Choice):
    pass


class StartSession(_Choice):
    # one start for one ID: a client that lost the answer asks again with it
    request_id: str = _ID
    provider: str = _ID


class ResumeSession(BridgeModel):
    request_id: str = _ID


class ForkSession(BridgeModel):
    request_id: str = _ID


class WithdrawStart(BridgeModel):
    """A start to take back, by the ``request_id`` it was asked under."""

    request_id: str = _ID


class Withdrawn(BridgeModel):
    """What became of a start that was taken back."""

    session_id: str | None = None  # the session it had made, where it had one
    kept: bool = False  # something was said in it, so it stays as it is


class NameSession(BridgeModel):
    """The person's name for a session; an empty one takes it back."""

    name: str = Field(max_length=MAX_NAME)


class StreamReset(BridgeModel):
    """The data of the stream's ``reset``: the client has a number that the session
    never gave. It drops what it has and reads from 0."""

    after: int
    last: int


class StreamEnd(BridgeModel):
    """The data of the stream's ``end``: nothing more comes of this session, so the
    client does not connect again."""

    state: str
