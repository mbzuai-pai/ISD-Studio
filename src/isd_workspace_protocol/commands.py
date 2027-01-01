"""Commands and their results (ADR 0003, section 3; details, "Error codes and HTTP statuses")."""

from typing import Annotated, Any, Final, Literal, get_args

from pydantic import (
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from isd_workspace_protocol.base import (
    PROTOCOL_VERSION,
    ProtocolModel,
    ProtocolVersion,
    RequestModel,
    Ulid,
)
from isd_workspace_protocol.refs import RefError, ResourceRef, canonical_ref

__all__ = [
    "ERROR_HTTP_STATUS",
    "Command",
    "CommandError",
    "ErrorCode",
    "Result",
    "ResultEffect",
    "ResultStatus",
    "Target",
]

ErrorCode = Literal[
    "invalid",
    "not_found",
    "stale",
    "gone",
    "conflict",
    "not_owner",
    "denied",
    "expired",
    "unavailable",
]
"""The error codes of protocol 1. A reader accepts any string (see ``CommandError``)."""

ResultStatus = Literal["applied", "rejected", "pending_approval"]
"""The statuses of protocol 1. A reader accepts any string (see ``Result``)."""

ResultEffect = Literal[
    "opened",
    "closed",
    "shown",
    "asked",
    "highlighted",
    "set",
    "selected",
    "marked",
    "frozen",
]
"""What a command that only sets the view can have done. A reader accepts any string (see
``Result``)."""

ERROR_HTTP_STATUS: Final[dict[str, int | None]] = {
    "invalid": 422,
    "not_found": 404,
    "stale": 409,
    "gone": 410,
    "conflict": 409,
    "not_owner": 409,
    "denied": 403,
    "expired": None,  # reported on the stream and by workspace_command, not by a status
    "unavailable": 503,
}
"""The HTTP status of each rejection. ``applied`` is 200 (201 when it created a
resource), ``pending_approval`` is 202, and a replay has the status of the original."""

# An operation is <area>.<name> in lowercase, such as artifacts.register.
Operation = Annotated[
    str, StringConstraints(pattern=r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$")
]


class Target(ResourceRef):
    """A reference in a command: it is being created, so it is checked in full.

    A kind, a nesting or a version form that protocol 1 does not have is ``invalid``
    here, and so is an unknown field, as in the command. Every other reference in the
    protocol is read, and is checked for spelling only.
    """

    model_config = ConfigDict(extra="forbid")

    @field_validator("uri")
    @classmethod
    def _check_uri(cls, value: str) -> str:
        try:
            return canonical_ref(value)
        except RefError as exc:
            raise ValueError(f"{exc} ({exc.reason})") from exc


class Command(RequestModel):
    """A change to state Studio holds, sent to ``POST /workspace/projects/{project}/commands``."""

    protocol: ProtocolVersion
    id: Ulid
    """Chosen by the caller: the idempotency key. A retry resends the identical body."""
    op: Operation
    """The operation, such as ``artifacts.register``."""
    targets: list[Target] = Field(default_factory=list)
    """Every resource the command changes or depends on, pinned: the stale check."""
    base_rev: int | None = Field(default=None, ge=0)
    """Advisory: the latest revision the caller saw."""
    args: dict[str, Any] = Field(default_factory=dict)
    """The operation's arguments. This model does not check them: an operation's own
    argument model types a reference that it stores as ``Target``, never ``ResourceRef``,
    so that a reference being created is checked in full."""


class CommandError(ProtocolModel):
    """Why a command was rejected."""

    code: ErrorCode | str
    """One of the codes of protocol 1, or one a newer Studio added: a reader accepts any
    string. An unknown code is still a rejection: the command did not take effect."""
    message: str
    current: dict[str, Any] | None = None
    """What the caller needs to try again, such as the targets' current versions
    for ``stale``."""


class Result(ProtocolModel):
    """What came of a command."""

    protocol: ProtocolVersion = PROTOCOL_VERSION
    command: Ulid
    """The command's ID."""
    status: ResultStatus | str
    """``applied``, ``rejected`` or ``pending_approval``, or a status a newer Studio
    added: a reader accepts any string. An unknown status means the command is not known
    to have applied, so the client reads the state again."""
    rev: int | None
    """The revision the command made, when it made one. Null also where it is not stored
    yet, as a cancel that did not wait for the project's writes can be: send the same ID
    again, or read the job."""
    refs: list[ResourceRef]
    """The resources it made or changed, pinned."""
    error: CommandError | None
    """Set when, and only when, the command was rejected."""
    approval_id: str | None = None
    """The approval to follow, when the status is ``pending_approval``."""
    replayed: bool = False
    """True when this is the stored result of a command ID the service already knew."""
    effect: ResultEffect | str | None = None
    """For a command that only sets the view, what it did (ADR 0003, section 5). Null for
    any other command, and for the ``workspace.focus`` of a session that may not see the
    person's view, which is not told whether it was shown (ADR 0012, point 5)."""

    @model_validator(mode="after")
    def _a_rejection_has_an_error(self) -> "Result":
        known = self.status in get_args(ResultStatus)
        if known and (self.status == "rejected") != (self.error is not None):
            raise ValueError("A result has an error exactly when it is rejected")
        return self
