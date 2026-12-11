"""Turn ``account/read`` into what the bridge keeps: no e-mail, no account identifier."""

from __future__ import annotations

from typing import Any

Json = dict[str, Any]

# Fields that identify a person or an account. The ADR names the e-mail; 0.160.1 also
# returns the account's workspace routing, whose chatgptAccountId is an identifier.
DROPPED = {
    "email",
    "workspaceRouting",
    "chatgptAccountId",
    "accountId",
    "organizationId",
}


def auth_status(account_read: Json) -> Json:
    """The AuthStatus of ADR 0002, from one ``account/read`` result."""
    account = account_read.get("account")
    if not account:
        return {
            "state": "signed-out",
            "method": None,
            "subscription": None,
            "plan": None,
            "raw": scrub(account_read),
        }
    method = account.get("type")
    return {
        "state": "signed-in",
        "method": method,
        "subscription": method == "chatgpt",
        "plan": account.get("planType"),
        "raw": scrub(account_read),
    }


def scrub(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: scrub(v) for k, v in value.items() if k not in DROPPED}
    if isinstance(value, list):
        return [scrub(v) for v in value]
    return value
