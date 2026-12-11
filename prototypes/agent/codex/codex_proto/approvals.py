"""A scripted approval broker: answers each server request and records what it saw."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from codex_proto.rpc import Json, RpcError

COMMAND = "item/commandExecution/requestApproval"
FILE = "item/fileChange/requestApproval"
PERMISSIONS = "item/permissions/requestApproval"
ELICITATION = "mcpServer/elicitation/request"
USER_INPUT = "item/tool/requestUserInput"


@dataclass
class Seen:
    method: str
    params: Json
    reply: Json | None
    keys: list[str] = field(default_factory=list)


class Broker:
    """Answers approval requests from a script; anything not scripted is denied.

    ``script`` maps a request method to a list of replies, used in order. A reply is
    the decision string for commands and file changes (``accept``, ``acceptForSession``,
    ``decline``, ``cancel``), a dict for the others (the full result), or a callable.
    When a method's list is empty the request is denied in the form it accepts.
    """

    def __init__(self, script: dict[str, list[Any]] | None = None) -> None:
        self.script = {k: list(v) for k, v in (script or {}).items()}
        self.seen: list[Seen] = []
        self.hold: dict[
            str, Any
        ] = {}  # method -> asyncio.Event to wait on before replying

    def deny(self, method: str) -> Json | RpcError:
        if method in (COMMAND, FILE):
            return {"decision": "decline"}
        if method == PERMISSIONS:
            return {"permissions": {}, "scope": "turn"}
        if method == ELICITATION:
            return {"action": "decline", "content": None}
        if method == USER_INPUT:
            return {"answers": {}}
        return RpcError(
            method, {"code": -32601, "message": "not supported by the prototype"}
        )

    async def __call__(self, method: str, params: Json) -> Json | RpcError:
        gate = self.hold.get(method)
        if gate is not None:
            await gate.wait()
        queue = self.script.get(method)
        if queue:
            choice = queue.pop(0)
            if callable(choice):
                choice = choice(params)
            if isinstance(choice, str):
                reply: Json | RpcError = {"decision": choice}
            else:
                reply = choice
        else:
            reply = self.deny(method)
        self.seen.append(
            Seen(
                method,
                params,
                None if isinstance(reply, RpcError) else reply,
                sorted(params),
            )
        )
        return reply

    def of(self, method: str) -> list[Seen]:
        return [s for s in self.seen if s.method == method]


def summary(params: Json) -> Json:
    """The fields of a request worth showing, with long values cut."""

    def cut(v: Any) -> Any:
        return v if not isinstance(v, str) or len(v) < 160 else v[:160] + "..."

    keep = (
        "command",
        "cwd",
        "reason",
        "approvalId",
        "kind",
        "commandActions",
        "networkApprovalContext",
        "proposedExecpolicyAmendment",
        "proposedNetworkPolicyAmendments",
        "itemId",
        "permissions",
        "grantRoot",
        "serverName",
        "mode",
        "message",
        "isBlocking",
    )
    return {k: cut(params[k]) for k in keep if k in params}
