"""What leaves the adapter is scrubbed first (ADR 0002, sections 4 and 11).

Credentials never reach ``raw``, logs or fixtures. The adapter knows every value in the
session's secrets and removes it from each message it keeps; it also drops the fields
Codex uses for the signed-in account. The store scrubs again before it writes (paths, the
home folder), because it knows what the adapter cannot: this is the part only the
adapter can do, since it sees the message first.
"""

from collections.abc import Iterable
from typing import Any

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
REMOVED = "<secret>"
# A value this short would also hit ordinary words, and no real token is this short.
MIN_SECRET = 6


class Scrubber:
    """Removes account fields and the session's secret values from provider messages."""

    def __init__(self, secrets: Iterable[str] = ()) -> None:
        # longest first, so that a secret that contains another is removed whole
        self._secrets = sorted(
            {s for s in secrets if len(s) >= MIN_SECRET}, key=len, reverse=True
        )

    def __call__(self, value: Any) -> Any:
        if isinstance(value, dict):
            return {
                self.text(str(k)) if isinstance(k, str) else k: self(v)
                for k, v in value.items()
                if k not in ACCOUNT_KEYS
            }
        if isinstance(value, list):
            return [self(v) for v in value]
        if isinstance(value, str):
            return self.text(value)
        return value

    def text(self, value: str) -> str:
        for secret in self._secrets:
            if secret in value:
                value = value.replace(secret, REMOVED)
        return value
