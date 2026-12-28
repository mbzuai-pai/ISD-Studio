"""What Codex's messages mean as ADR 0002 events (section 9).

Every message from the app-server becomes at least one event and is kept in ``raw``; one
with no normalised meaning becomes a ``provider`` event, so nothing is dropped. The table
below covers every server notification of the 0.160.1 schema (A02's table, with the
kinds that the ADR and *Agent runtimes* give). ``data`` has the fields that
``isd_agent_bridge.payloads`` names for the kind, the same ones for every adapter. What
Codex sends for them:

=====================  ====================================================================================
kind                   data
=====================  ====================================================================================
``turn.started``       ``model``, ``reasoning_effort``, ``preset``, ``network``
``turn.ended``         ``status`` (``completed``, ``interrupted``, ``failed``), ``error``,
                       ``error_info``
``message.delta``      ``text``
``message.completed``  ``text``, ``phase``
``reasoning.delta``    ``text``, ``part`` (``summary``, ``content``)
``reasoning.completed``  ``summary``, ``content``
``plan.updated``       ``steps`` (``step``, ``status``), ``explanation``, or ``text``
``tool.started``       ``tool``, ``server``, ``arguments``, plus what the item carries
``tool.updated``       ``text``
``tool.ended``         ``tool``, ``status``, ``result``, ``error``, ``duration_ms``
``command.started``    ``command``, ``cwd``, ``codex_process_id``, ``source``, ``actions``
``command.output``     ``text``
``command.ended``      ``exit_code``, ``status``, ``duration_ms``, ``output``, ``codex_process_id``; or, for
                       one that Studio ended, ``status`` (``stopped``, ``declined``), ``ended_by``
``file.changed``       ``changes`` (``path``, ``kind``, ``diff``), ``status``; or ``diff``
``usage``              ``tokens`` (``total``, ``last``, ``context_window``); or ``rate_limits``
                       (``window``, ``used_percent``, ``window_minutes``, ``resets_at``)
``notice``             ``code``, ``message``; and by ``code``: ``commands-left`` has
                       ``commands``, ``helpers``, ``not_ended``; ``events-left-out`` has
                       ``left_out_events``
``error``              ``message``, ``will_retry``, ``info``
``provider``           ``method``
=====================  ====================================================================================
"""

from datetime import UTC, datetime
from typing import Any

from isd_agent_bridge.interface import EventKind, Json

# Notifications that carry one thing and need no item: method -> kind. Items are mapped by
# their type (ITEM_KINDS); the three below are handled by the session itself.
NOTIFICATION_KINDS: dict[str, EventKind] = {
    "turn/started": "turn.started",
    "turn/completed": "turn.ended",
    "item/agentMessage/delta": "message.delta",
    "item/reasoning/summaryTextDelta": "reasoning.delta",
    "item/reasoning/summaryPartAdded": "reasoning.delta",
    "item/reasoning/textDelta": "reasoning.delta",
    "turn/plan/updated": "plan.updated",
    "item/plan/delta": "plan.updated",  # labelled EXPERIMENTAL in the stable schema
    "item/mcpToolCall/progress": "tool.updated",
    "item/commandExecution/outputDelta": "command.output",
    "item/commandExecution/terminalInteraction": "command.output",
    "item/fileChange/outputDelta": "tool.updated",  # a delta, not stored
    "item/fileChange/patchUpdated": "file.changed",
    "turn/diff/updated": "file.changed",
    "serverRequest/resolved": "approval.resolved",
    # The auto-review notifications cannot be answered by the client, so they are
    # notices: an approval.requested would show an approval with no way to answer it.
    "item/autoApprovalReview/started": "notice",
    "item/autoApprovalReview/completed": "notice",
    "autoApprovalReview/strictReviewRequired": "notice",
    "thread/tokenUsage/updated": "usage",
    "account/rateLimits/updated": "usage",
    "warning": "notice",
    "guardianWarning": "notice",
    "configWarning": "notice",
    "deprecationNotice": "notice",
    "model/rerouted": "notice",
    "model/verification": "notice",
    "model/safetyBuffering/updated": "notice",
    "thread/compacted": "notice",
    "mcpServer/startupStatus/updated": "notice",
    "modelProvider/authRecoveryStarted": "notice",
    "modelProvider/authRecoveryCompleted": "notice",
    "windows/worldWritableWarning": "notice",
    "error": "error",
}

# Not mapped to a state kind on purpose: the adapter derives ``session.state`` from its
# own bookkeeping (a turn open, a request pending), and the core makes ``input.sent`` and
# ``session.configured``. These Codex messages are ``provider`` events.
PROVIDER_ONLY = frozenset(
    {
        "thread/started",
        "thread/status/changed",
        "thread/closed",
        "thread/archived",
        "thread/unarchived",
        "thread/deleted",
        "thread/settings/updated",
        "account/updated",
        # The rest of the 0.160.1 schema's notifications. Studio's session uses none of
        # what they report (realtime audio, fuzzy file search, the app list, a sign-in of
        # another process, a path watch, a command or process of its own): each stays a
        # provider event, which the agent panel may show or ignore.
        "account/gatewayOAuth/changed",
        "account/login/completed",
        "app/list/updated",
        "command/exec/outputDelta",
        "externalAgentConfig/import/completed",
        "externalAgentConfig/import/progress",
        "fs/changed",
        "fuzzyFileSearch/sessionCompleted",
        "fuzzyFileSearch/sessionUpdated",
        "hook/completed",
        "hook/started",
        "mcpServer/event/stream/notification",
        "mcpServer/oauthLogin/completed",
        "process/exited",
        "process/outputDelta",
        "project/changed",
        "remoteControl/status/changed",
        "skills/changed",
        "thread/attachment/updated",
        "thread/environment/connected",
        "thread/environment/disconnected",
        "thread/goal/cleared",
        "thread/goal/updated",
        "thread/project/updated",
        "thread/queue/changed",
        "thread/realtime/closed",
        "thread/realtime/error",
        "thread/realtime/item/completed",
        "thread/realtime/item/started",
        "thread/realtime/item/transcript/delta",
        "thread/realtime/itemAdded",
        "thread/realtime/outputAudio/delta",
        "thread/realtime/sdp",
        "thread/realtime/started",
        "thread/realtime/transcript/delta",
        "thread/realtime/transcript/done",
        "thread/reverted",
        "turn/moderationMetadata",
        "windowsSandbox/setupCompleted",
    }
)

# ThreadItem type -> (kind when started, kind when completed)
ITEM_KINDS: dict[str, tuple[EventKind, EventKind]] = {
    "userMessage": ("provider", "provider"),  # the core makes input.sent itself
    "hookPrompt": ("provider", "provider"),
    "functionCallOutput": ("provider", "provider"),
    "agentMessage": ("provider", "message.completed"),
    "reasoning": ("provider", "reasoning.completed"),
    "plan": ("provider", "plan.updated"),
    "commandExecution": ("command.started", "command.ended"),
    "fileChange": ("file.changed", "file.changed"),
    "mcpToolCall": ("tool.started", "tool.ended"),
    "dynamicToolCall": ("tool.started", "tool.ended"),
    "collabAgentToolCall": ("tool.started", "tool.ended"),
    "subAgentActivity": ("tool.started", "tool.ended"),
    "webSearch": ("tool.started", "tool.ended"),
    "imageView": ("tool.started", "tool.ended"),
    "imageGeneration": ("tool.started", "tool.ended"),
    "sleep": ("tool.started", "tool.ended"),
    "enteredReviewMode": ("provider", "provider"),
    "exitedReviewMode": ("provider", "provider"),
    "contextCompaction": ("notice", "notice"),
}


def item_kind(method: str, item: Json) -> EventKind:
    started, completed = ITEM_KINDS.get(str(item.get("type")), ("provider", "provider"))
    return started if method == "item/started" else completed


def _pick(source: Json, names: dict[str, str]) -> Json:
    return {out: source[name] for name, out in names.items() if name in source}


def _status(status: Any) -> Any:
    """Codex's status of an item or a plan step, in the spelling the panel reads."""
    return "in-progress" if status == "inProgress" else status


# Codex gives an added or a deleted file as its bare text
_MARKS = {"add": "+", "delete": "-"}


def _difference(kind: Any, text: Any) -> Any:
    """``text`` of a change as ``FileChange.diff`` says it: every line of an added file
    begins with "+" and of a deleted one with "-". A break at the end begins no line."""
    mark = _MARKS.get(kind)
    if mark is None or not isinstance(text, str) or not text:
        return text
    lines, end = (text[:-1], "\n") if text.endswith("\n") else (text, "")
    return mark + lines.replace("\n", "\n" + mark) + end


def _changes(changes: Any) -> list[Json]:
    out: list[Json] = []
    for change in changes or []:
        if isinstance(change, dict):
            kind = change.get("kind") or {}
            mapped = {
                "path": change.get("path"),
                "kind": kind.get("type"),
                "diff": _difference(kind.get("type"), change.get("diff")),
            }
            if kind.get("move_path") is not None:  # an update that moves the file
                mapped["move_to"] = kind["move_path"]
            out.append(mapped)
    return out


def turn_error(error: Any) -> Json:
    """``error`` of a ``turn.ended``: Codex's words, and its own code for them."""
    if not isinstance(error, dict):
        return {"error": None if error is None else str(error)}
    return {"error": error.get("message"), "error_info": error.get("codexErrorInfo")}


def _tokens(counts: Any) -> Json | None:
    if not isinstance(counts, dict):
        return None
    return _pick(
        counts,
        {
            "totalTokens": "total",
            "inputTokens": "input",
            "cachedInputTokens": "cached_input",
            "cacheWriteInputTokens": "cache_write_input",
            "outputTokens": "output",
            "reasoningOutputTokens": "reasoning",
        },
    )


def _rate_limits(snapshot: Any) -> list[Json] | None:
    """The windows of Codex's rate limit snapshot; the person's plan stays in ``raw``."""
    if not isinstance(snapshot, dict):
        return None
    windows: list[Json] = []
    for name in ("primary", "secondary"):
        window = snapshot.get(name)
        if isinstance(window, dict):
            named = _pick(
                window,
                {
                    "usedPercent": "used_percent",
                    "windowDurationMins": "window_minutes",
                    "resetsAt": "resets_at",
                },
            )
            if "resets_at" in named:
                named["resets_at"] = _date_time(named["resets_at"])
            windows.append({"window": name, **named})
    return windows


def _date_time(seconds: Any) -> str | None:
    """Codex's seconds since the epoch as a date-time, or none where there is none."""
    if not isinstance(seconds, int | float):
        return None
    try:
        return datetime.fromtimestamp(seconds, UTC).isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def item_data(method: str, item: Json) -> Json:
    """The ``data`` of an ``item/started`` or ``item/completed`` event."""
    kind = item_kind(method, item)
    type_ = str(item.get("type"))
    if kind == "provider":
        return {"method": method, "item_type": type_}
    if type_ == "agentMessage":
        return _pick(item, {"text": "text", "phase": "phase"})
    if type_ == "reasoning":
        return _pick(item, {"summary": "summary", "content": "content"})
    if type_ == "plan":
        return _pick(item, {"text": "text"})
    if type_ == "commandExecution":
        if method == "item/started":
            return _pick(
                item,
                {
                    "command": "command",
                    "cwd": "cwd",
                    "processId": "codex_process_id",
                    "source": "source",
                    "commandActions": "actions",
                },
            )
        ended = _pick(
            item,
            {
                "exitCode": "exit_code",
                "durationMs": "duration_ms",
                "aggregatedOutput": "output",
                "processId": "codex_process_id",
            },
        )
        return {"status": _status(item.get("status")) or "completed", **ended}
    if type_ == "fileChange":
        return {
            "status": _status(item.get("status")),
            "changes": _changes(item.get("changes")),
        }
    if type_ == "contextCompaction":
        return {"code": "context-compaction", "message": "The context was compacted."}
    # tools: the item's own fields, without its id
    tool = item.get("tool") or item.get("query") or item.get("path") or type_
    base: Json = {"tool": str(tool), "item_type": type_}
    if method == "item/started":
        base.update(
            _pick(
                item, {"server": "server", "arguments": "arguments", "query": "query"}
            )
        )
    else:
        base.update(
            _pick(
                item,
                {
                    "server": "server",
                    "result": "result",
                    "error": "error",
                    "durationMs": "duration_ms",
                    "success": "success",
                },
            )
        )
        if "status" in item:
            base["status"] = _status(item["status"])
    return base


def notification_data(method: str, params: Json) -> Json:
    """The ``data`` of a notification that is not an item."""
    if method in (
        "item/agentMessage/delta",
        "item/commandExecution/outputDelta",
        "item/fileChange/outputDelta",
        "item/plan/delta",
    ):
        return {"text": params.get("delta", "")}
    if method.startswith("item/reasoning/"):
        part = "summary" if "summary" in method else "content"
        return {
            "text": params.get("delta", ""),
            "part": part,
            "index": params.get("summaryIndex", params.get("contentIndex")),
        }
    if method == "item/commandExecution/terminalInteraction":
        return {"text": params.get("stdin", ""), "terminal": True}
    if method == "turn/plan/updated":
        return {
            "explanation": params.get("explanation"),
            "steps": [
                {
                    "step": str(s.get("step")),
                    "status": _status(s.get("status"))
                    if s.get("status") in ("inProgress", "completed")
                    else "pending",
                }
                for s in params.get("plan") or []
                if isinstance(s, dict)
            ],
        }
    if method == "item/mcpToolCall/progress":
        return {"text": params.get("message")}
    if method == "item/fileChange/patchUpdated":
        return {"changes": _changes(params.get("changes")), "status": "in-progress"}
    if method == "turn/diff/updated":
        return {"diff": params.get("diff")}
    if method == "thread/tokenUsage/updated":
        usage = params.get("tokenUsage") or {}
        return {
            "tokens": {
                "total": _tokens(usage.get("total")),
                "last": _tokens(usage.get("last")),
                "context_window": usage.get("modelContextWindow"),
            }
        }
    if method == "account/rateLimits/updated":
        return {"rate_limits": _rate_limits(params.get("rateLimits"))}
    if method == "error":
        error = params.get("error") or {}
        return {
            "message": error.get("message"),
            "will_retry": params.get("willRetry"),
            "info": error.get("codexErrorInfo"),
        }
    if method == "mcpServer/startupStatus/updated":
        # the notice names the server and says how its start went: neither is in the
        # params under a key that ``_notice_text`` reads
        name = params.get("name")
        status = params.get("status")
        reason = params.get("failureReason") or params.get("error")
        text = f"MCP server {name}: {status}"
        if isinstance(reason, str) and reason:
            text += f" ({reason})"
        return {
            "code": method,
            "message": text,
            "server": name,
            "status": status,
        }
    if NOTIFICATION_KINDS.get(method) == "notice":
        return {
            "code": method,
            "message": _notice_text(params),
        }
    return {"method": method}


def _notice_text(params: Json) -> Any:
    for key in ("message", "summary", "text", "details", "reason"):
        if isinstance(params.get(key), str):
            return params[key]
    return None
