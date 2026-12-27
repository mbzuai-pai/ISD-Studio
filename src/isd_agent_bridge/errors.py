"""What an adapter raises when it is asked for something it cannot do."""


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


class UnknownApprovalError(AdapterError):
    """No request with this ID is pending: it was answered, voided or never made."""
