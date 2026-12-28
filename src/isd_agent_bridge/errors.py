"""What an adapter raises when it is asked for something it cannot do."""

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from isd_agent_bridge.payloads import RequestRecord


class AdapterError(Exception):
    """An adapter call that cannot be carried out, with a reason a person can read.

    The bridge core turns it into an ``error`` event or a refused request. Whatever
    else goes wrong in an adapter (a bug, a crashed runtime) is not an ``AdapterError``.
    """


class ConversationGoneError(AdapterError):
    """The runtime no longer has the conversation that was to be resumed: the session
    opens read-only from its log (ADR 0002, section 11)."""


class UnknownSessionError(AdapterError):
    """The session ID is not one this adapter holds open."""


class SessionClosedError(UnknownSessionError):
    """The session is here to read, and takes nothing any more."""


class DeliveryUnknownError(AdapterError):
    """Sending a message failed, and it is not known whether the runtime got it: no
    answer in time, or its process ended in between. Any other ``AdapterError`` that
    ``send`` raises says that it did not."""


class MessageIdReusedError(AdapterError):
    """A message under an ID that another message has: nothing was sent."""


class RequestIdReusedError(AdapterError):
    """A start, resume or fork under a ``request_id`` that asked for something else:
    nothing was started."""


class UnknownApprovalError(AdapterError):
    """No request with this ID is pending: it was answered, voided or never made."""


class ApprovalRefusedError(AdapterError):
    """An answer to a request that does not count: nothing was changed. ``record`` says
    where the request stands, where the answer's sender may be told."""

    def __init__(self, message: str, record: "RequestRecord | None" = None) -> None:
        super().__init__(message)
        self.record = record


class BrokenTextError(AdapterError):
    """What was sent holds text that cannot be encoded, half of a character: nothing was
    changed and nothing recorded, and the same may be sent again with the text mended."""


class ModelNotListedError(AdapterError):
    """A start or a change of settings that names a model which the runtime's list
    lacks: nothing was started and nothing was changed."""


class SettingsChangedError(AdapterError):
    """A message that would be worked on with other than what its sender saw: nothing
    was sent, held or recorded, and its ID is not taken."""


class MessageNotHeldError(AdapterError):
    """A held message that is to be withdrawn is not held: nothing was changed."""
