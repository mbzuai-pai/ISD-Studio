"""What leaves the adapter is scrubbed first (ADR 0002, sections 4 and 11).

Credentials never reach ``raw``, logs or fixtures. The adapter knows every value in the
session's secrets and removes it from each message it keeps; it also drops the fields
Codex uses for the signed-in account. The store scrubs again before it writes (paths, the
home folder), because it knows what the adapter cannot: this is the part only the
adapter can do, since it sees the message first.
"""

from collections.abc import Iterable

from isd_agent_bridge.redact import Redactor

# Fields that identify a person or an account. The ADR names the e-mail; 0.160.1 also
# returns the account's workspace routing, whose chatgptAccountId is an identifier.
ACCOUNT_KEYS = frozenset(
    {
        "email",
        "workspaceRouting",
        "chatgptAccountId",
        "accountId",
        "organizationId",
    }
)


def account_identifiers(answer: object) -> list[str]:
    """The e-mail and the IDs that an ``account/read`` answer holds."""
    found: list[str] = []
    if isinstance(answer, dict):
        for key, value in answer.items():
            if key in ACCOUNT_KEYS and isinstance(value, str):
                found.append(value)
            else:
                found.extend(account_identifiers(value))
    elif isinstance(answer, list):
        for item in answer:
            found.extend(account_identifiers(item))
    return found


class Scrubber(Redactor):
    """Removes account fields, the session's secret values and what looks like a token
    from provider messages."""

    def __init__(self, secrets: Iterable[str] = ()) -> None:
        super().__init__(secrets, shapes=True, drop_keys=ACCOUNT_KEYS)
