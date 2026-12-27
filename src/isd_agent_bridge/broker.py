"""A session's requests and where each stands (ADR 0002, section 8).

The requests of both kinds, a runtime's and the workspace service's, are events of the
session's stream. ``Requests`` follows them there, so what it says of a request is what
the stream has said, and holds what the stream cannot say yet: that an answer is on its
way, and that a Stop or a close is under way, during which no answer counts. The core
answers, voids and publishes; nothing here does.
"""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Final

from pydantic import ValidationError

from isd_agent_bridge.errors import ApprovalRefusedError, UnknownApprovalError
from isd_agent_bridge.interface import ApprovalRequest, BridgeEvent, SessionScope
from isd_agent_bridge.payloads import EndReason, RequestRecord, RequestState

__all__ = ["RECORD_LIMIT", "REFUSING", "Pending", "Requests"]

REFUSING: Final = frozenset({"deny", "deny-and-stop"})
"""The options that allow nothing. Any other is one that does, one that Studio does not
know included."""

RECORD_LIMIT: Final = 2.0
"""Seconds that an answer which allows waits to be on the disk before the runtime gets
it. A refusal does not wait."""

_PERSON_ONLY: Final = "Only you can do this, in Studio's window."
_ANSWERING: Final = "This request has its answer, which is on its way."
_STOPPING: Final = "A Stop came first, so this request is not answered."
_NOT_PENDING: Final = "No request with this ID is waiting."
_ENDED: Final[dict[EndReason, str]] = {
    "answered": "This request was answered already.",
    "covered": "An answer you gave for this session covered this request.",
    "withdrawn": "The runtime took this request back, so it needs no answer.",
    "turn-ended": "The turn ended before this request was answered.",
    "stopped": "You stopped the turn, so this request no longer waits.",
    "session-closed": "The session ended, so this request no longer waits.",
    "service-restarted": "Studio restarted, so this request no longer waits.",
}


@dataclass
class Pending:
    """One request, as it stands."""

    request: ApprovalRequest
    answer: str | None = None  # the option, once someone has answered
    source: str = "person"  # who: the person, or an approval for this session
    covered_by: str | None = None  # that approval's ID
    scope: SessionScope | None = None  # what "allow for this session" would cover
    real: dict[str, str] = field(default_factory=dict)  # where its paths lead
    handed: bool = False  # the runtime, or the workspace service, has been given it
    crossed: bool = False  # a Stop or a close is under way, which voids it
    untold: bool = False  # an answer failed under a Stop, and nobody was told yet
    reason: EndReason | None = None  # set once it has ended
    option: str | None = None
    ended_at: datetime | None = None

    @property
    def state(self) -> RequestState:
        if self.reason is not None:
            return "ended"
        return "waiting" if self.answer is None else "sending"

    def record(self) -> RequestRecord:
        return RequestRecord(
            request=self.request,
            state=self.state,
            reason=self.reason,
            option=self.answer if self.state == "sending" else self.option,
            ended_at=self.ended_at,
        )

    def stopping(self) -> ApprovalRefusedError:
        """An answer to a request of a turn that a Stop is ending."""
        return ApprovalRefusedError(_STOPPING, self.record())

    def refusal(self) -> ApprovalRefusedError:
        """Why an answer does not count now."""
        if self.reason is not None:
            why = _ENDED[self.reason]
        elif self.crossed:
            why = _STOPPING
        else:
            why = _ANSWERING
        return ApprovalRefusedError(why, self.record())


def person_only() -> ApprovalRefusedError:
    return ApprovalRefusedError(_PERSON_ONLY)


class Requests:
    """A session's requests, by their ID."""

    def __init__(self) -> None:
        self._all: dict[str, Pending] = {}

    def seen(self, event: BridgeEvent) -> None:
        """Follow an event of the session, from its stream or from its log."""
        if event.kind == "approval.requested":
            try:
                request = ApprovalRequest.model_validate(event.data)
            except (
                ValidationError
            ):  # a log written by a newer Studio: nothing to answer
                return
            self._all[request.approval_id] = Pending(request)
        elif event.kind == "approval.resolved":
            pending = self._all.get(str(event.data.get("approval_id")))
            if pending is not None and pending.reason is None:
                reason = event.data.get("reason")
                pending.reason = reason if reason in _ENDED else "answered"
                pending.option = event.data.get("option")
                pending.ended_at = event.at

    def __contains__(self, approval_id: object) -> bool:
        return approval_id in self._all

    def get(self, approval_id: str) -> Pending:
        try:
            return self._all[approval_id]
        except KeyError:
            raise UnknownApprovalError(_NOT_PENDING) from None

    def waiting(self, approval_id: str) -> Pending:
        """The request, if an answer to it counts now."""
        pending = self.get(approval_id)
        if pending.state != "waiting" or pending.crossed:
            raise pending.refusal()
        return pending

    def open(self) -> list[Pending]:
        """The requests that have not ended, the oldest first."""
        return [p for p in self._all.values() if p.reason is None]
