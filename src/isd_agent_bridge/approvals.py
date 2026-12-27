"""Approvals for this session (ADR 0002, section 8; ADR 0017).

What "allow for this session" covers for a request, and which of the approvals a session
has given are in force. They are held in memory, for as long as the session is held
open. The list of a project's sessions shows what was given and grants nothing.

A request is offered "allow-session" only where the rule can name, as data, exactly what
it covers. What is shown of a rule may have secrets hidden; what is matched has not.
"""

import os
import uuid
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Final, cast

from isd_agent_bridge.errors import UnknownApprovalError
from isd_agent_bridge.interface import (
    ApprovalKind,
    ApprovalOption,
    Json,
    SessionApproval,
    SessionScope,
)
from isd_agent_bridge.redact import REMOVED

ALLOW_SESSION: Final = ApprovalOption(
    id="allow-session", label="Allow for this session"
)

# by what each preset lets go on without asking, the least first
_RANK: Final = {"read-only": 0, "ask": 1, "project": 2, "full": 3}
_ASKS: Final = frozenset({"ask", "project"})
"""Under the other presets nothing is asked for, and no approval is in force."""

_NOT_APPROVED: Final = "This session has no approval of that name."


def asks(preset: str) -> bool:
    return preset in _ASKS


def tighter(preset: str, than: str) -> bool:
    """Whether ``preset`` allows less than ``than``. One that is not known allows the
    least, so that a change to it ends every approval."""
    return _RANK.get(preset, -1) < _RANK.get(than, -1)


def scope_of(kind: str, detail: Json, *, command: str | None) -> SessionScope | None:
    """What "allow for this session" would cover for a request of ``kind``, or None where
    it is not offered. ``command`` is that of the item which the request names, for a
    request to run it again that does not repeat it."""
    if kind == "command":
        return _command(detail, command)
    if kind == "file-change":
        return _files(detail)
    if kind == "tool":
        return _tool(detail)
    if kind == "mcp-elicitation":
        # a form asks for words of the person's; a tool's approval has no field
        schema = detail.get("requested_schema")
        if isinstance(schema, dict) and schema.get("properties"):
            return None
        return _tool(detail)
    return None  # permissions, questions, the workspace's own (it has its grants)


def _command(detail: Json, item_command: str | None) -> SessionScope | None:
    network = detail.get("network")
    network = network if isinstance(network, dict) else {}
    about = detail.get("about") or "start"
    if about == "input":
        # the line says what is typed, and not into what it goes
        return None
    if network and not network.get("host"):
        return None  # access to a host that the request does not name
    line = detail.get("command")
    if line is None and about == "rerun":
        line = item_command
    # only a connection may name no command: then it is the host that is covered
    hosts_only = line is None and about == "connection" and network.get("host")
    if not hosts_only and not (isinstance(line, str) and line):
        return None
    item = {
        "about": about,
        "command": line,
        "cwd": detail.get("cwd"),
        "host": network.get("host"),
        "protocol": network.get("protocol"),
        "permissions": detail.get("permissions"),
        "environment": detail.get("environment"),
    }
    return SessionScope(
        kind="command", items=[{k: v for k, v in item.items() if v is not None}]
    )


def _files(detail: Json) -> SessionScope | None:
    changes = detail.get("changes")
    if detail.get("grant_root") is not None or not changes:
        return None  # a whole folder is asked for, or no file is named
    items: list[Json] = []
    for change in changes:
        path, kind = change.get("path"), change.get("kind")
        if not isinstance(path, str) or not path or kind not in ("add", "update"):
            return None  # a removal, or a change of a kind that is not known
        item = {"path": path, "change": kind}
        if change.get("move_to") is not None:
            item["move_to"] = str(change["move_to"])
        items.append(item)
    return SessionScope(kind="file-change", items=items)


def _tool(detail: Json) -> SessionScope | None:
    server, tool = detail.get("server"), detail.get("tool")
    if not (isinstance(server, str) and server and isinstance(tool, str) and tool):
        return None
    return SessionScope(kind="tool", items=[{"server": server, "tool": tool}])


def hidden(value: Any) -> bool:
    """Whether a part of ``value`` was hidden, at any depth. Two requests that differ
    only there read the same, and the person cannot see which one they allow."""
    if isinstance(value, str):
        return REMOVED in value
    if isinstance(value, dict):
        return any(hidden(key) or hidden(item) for key, item in value.items())
    if isinstance(value, list):
        return any(hidden(item) for item in value)
    return False


def leads_to(folder: Path, scope: SessionScope) -> dict[str, str] | None:
    """Where each path of a file change leads now, or None where an approval cannot be
    for it: a card shows the name, so a path that goes through a link would be wider
    than what it says. An approval holds only while each path leads where it led."""
    if scope.kind != "file-change":
        return {}
    found: dict[str, str] = {}
    try:
        root = os.path.realpath(folder)  # the folder itself may be reached by a link
        for item in scope.items:
            for path in (item["path"], item.get("move_to")):
                if path is None:
                    continue
                named = os.path.normpath(os.path.join(folder, path))
                # where it leads as the system opens it: a link before a ".." is
                # followed first, which a name made shorter by hand would hide
                real = os.path.realpath(os.path.join(folder, path))
                expected = named
                for base in (str(folder), root):
                    if named.startswith(os.path.join(base, "")):
                        expected = os.path.join(root, os.path.relpath(named, base))
                        break
                if os.path.normcase(real) != os.path.normcase(expected):
                    return None
                found[path] = real
    except (OSError, ValueError):
        return None
    return found


@dataclass
class _Given:
    approval: SessionApproval
    real: dict[str, str]

    def covers(self, scope: SessionScope, real: dict[str, str]) -> bool:
        rule = self.approval.rule
        return (
            self.approval.suspended_by is None
            and rule["kind"] == scope.kind
            and all(item in rule["items"] for item in scope.items)
            and all(self.real.get(path) == where for path, where in real.items())
        )


class Approvals:
    """The approvals of one session that is held open."""

    def __init__(self) -> None:
        self._given: dict[str, _Given] = {}

    def covering(self, scope: SessionScope, real: dict[str, str]) -> str | None:
        """An approval in force that covers all of ``scope``, by its ID."""
        return next(iter(self.every_covering(scope, real)), None)

    def every_covering(self, scope: SessionScope, real: dict[str, str]) -> list[str]:
        """Each of them. Two may cover the same: one given for two files does, after
        one that was given for the first."""
        return [i for i, given in self._given.items() if given.covers(scope, real)]

    def give(
        self,
        scope: SessionScope,
        real: dict[str, str],
        from_approval: str,
        at: datetime,
    ) -> str | None:
        """Keep the person's answer. The new approval's ID, or None where one in force
        covers it already."""
        if self.covering(scope, real) is not None:
            return None
        given_id = f"session-approval-{uuid.uuid4().hex[:12]}"
        approval = SessionApproval(
            session_approval_id=given_id,
            kind=cast(ApprovalKind, scope.kind),  # one of the three that are offered
            rule=scope.model_dump(mode="json"),
            from_approval=from_approval,
            given_at=at,
        )
        self._given[given_id] = _Given(approval, real)
        return given_id

    def in_force(self, given_id: str) -> bool:
        given = self._given.get(given_id)
        return given is not None and given.approval.suspended_by is None

    def covers(self, given_id: str, scope: SessionScope, real: dict[str, str]) -> bool:
        """Whether the approval ``given_id``, in force, covers all of ``scope``."""
        given = self._given.get(given_id)
        return given is not None and given.covers(scope, real)

    def drop(self, given_id: str) -> None:
        self._given.pop(given_id, None)

    def revoke(self, given_id: str) -> SessionApproval:
        given = self._given.pop(given_id, None)
        if given is None:
            raise UnknownApprovalError(_NOT_APPROVED)
        return given.approval

    def suspend(self, preset: str) -> list[str]:
        """End the force of every approval, for good, because the limits are tighter
        now. They stay listed. The IDs of those that were in force."""
        ended = [i for i, g in self._given.items() if g.approval.suspended_by is None]
        for given_id in ended:
            given = self._given[given_id]
            given.approval = given.approval.model_copy(update={"suspended_by": preset})
        return ended

    def listed(self) -> list[SessionApproval]:
        return [given.approval for given in self._given.values()]

    def clear(self) -> None:
        self._given.clear()
