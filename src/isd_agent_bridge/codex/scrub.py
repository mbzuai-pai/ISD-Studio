"""What leaves the adapter is scrubbed first (ADR 0002, sections 4 and 11).

Credentials never reach ``raw``, logs or fixtures. The adapter knows every value in the
session's secrets and removes it from each message it keeps; it also drops the fields
Codex uses for the signed-in account. The store scrubs again before it writes (paths, the
home folder), because it knows what the adapter cannot: this is the part only the
adapter can do, since it sees the message first.
"""

import re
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
# The shapes tokens usually have, removed whether or not the session knows the value: a
# runtime's error message may quote a key that was never in the session's secrets (one that
# was typed in a sign-in, a token in a header). Each pattern keeps what is not secret.
TOKEN_SHAPES: tuple[tuple[re.Pattern[str], str], ...] = (
    # an OpenAI-style key: sk-..., sk-proj-...
    (re.compile(r"(?<![A-Za-z0-9])sk-[A-Za-z0-9_\-]{16,}"), REMOVED),
    # a bearer credential in a header or a message
    (re.compile(r"(?i)\b(bearer)\s+[A-Za-z0-9._~+/\-]{8,}=*"), r"\1 " + REMOVED),
    # a JSON web token: three base64url parts, the first two starting with an object's `{"`
    (
        re.compile(
            r"(?<![A-Za-z0-9_\-])eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{4,}"
        ),
        REMOVED,
    ),
)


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
        for shape, replacement in TOKEN_SHAPES:
            value = shape.sub(replacement, value)
        return value
