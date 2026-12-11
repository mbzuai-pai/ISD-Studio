"""Map Codex app-server messages to ADR 0002 event kinds.

The table covers every server notification and server request in the schema that
``codex app-server generate-json-schema`` printed for Codex 0.160.1. Anything the ADR
has no kind for becomes ``provider``, so nothing is dropped.
"""

from __future__ import annotations

from typing import Any

Json = dict[str, Any]

# notification method -> event kind
NOTIFICATION_KINDS: dict[str, str] = {
    # session
    "thread/started": "session.state",
    "thread/status/changed": "session.state",
    "thread/closed": "session.state",
    "thread/archived": "session.state",
    "thread/unarchived": "session.state",
    "thread/deleted": "session.state",
    "thread/settings/updated": "provider",  # the core emits session.configured itself
    # turn
    "turn/started": "turn.started",
    "turn/completed": "turn.ended",
    # messages and reasoning
    "item/agentMessage/delta": "message.delta",
    "item/reasoning/summaryTextDelta": "reasoning.delta",
    "item/reasoning/summaryPartAdded": "reasoning.delta",
    "item/reasoning/textDelta": "reasoning.delta",
    # plan
    "turn/plan/updated": "plan.updated",
    "item/plan/delta": "plan.updated",  # labelled EXPERIMENTAL in the stable schema
    # tools and commands
    "item/mcpToolCall/progress": "tool.updated",
    "item/commandExecution/outputDelta": "command.output",
    "item/commandExecution/terminalInteraction": "command.output",
    # files
    "item/fileChange/outputDelta": "tool.updated",  # a delta, not stored; file.changed is stored
    "item/fileChange/patchUpdated": "file.changed",
    "turn/diff/updated": "file.changed",
    # approvals
    "serverRequest/resolved": "approval.resolved",
    # The three auto-review notifications cannot be answered by the client, so they are
    # notices: an approval.requested would show an approval with no way to answer it.
    "item/autoApprovalReview/started": "notice",
    "item/autoApprovalReview/completed": "notice",
    "autoApprovalReview/strictReviewRequired": "notice",
    # usage
    "thread/tokenUsage/updated": "usage",
    "account/rateLimits/updated": "usage",
    # notices and errors
    "warning": "notice",
    "guardianWarning": "notice",
    "configWarning": "notice",
    "deprecationNotice": "notice",
    "model/rerouted": "notice",
    "model/verification": "notice",
    "model/safetyBuffering/updated": "notice",
    "thread/compacted": "notice",
    "mcpServer/startupStatus/updated": "notice",
    "windows/worldWritableWarning": "notice",
    "error": "error",
    # item/started and item/completed are mapped by the item's type, see ITEM_KINDS
    "item/started": "item",
    "item/completed": "item",
    # everything else is shown by a provider-specific component
    "skills/changed": "provider",
    "thread/reverted": "provider",
    "thread/name/updated": "provider",
    "thread/attachment/updated": "provider",
    "thread/goal/updated": "provider",
    "thread/goal/cleared": "provider",
    "thread/queue/changed": "provider",
    "project/changed": "provider",
    "thread/project/updated": "provider",
    "thread/environment/connected": "provider",
    "thread/environment/disconnected": "provider",
    "hook/started": "provider",
    "hook/completed": "provider",
    "command/exec/outputDelta": "provider",
    "process/outputDelta": "provider",
    "process/exited": "provider",
    "mcpServer/oauthLogin/completed": "provider",
    "mcpServer/event/stream/notification": "provider",
    "account/updated": "provider",
    "account/gatewayOAuth/changed": "provider",
    "account/login/completed": "provider",
    "app/list/updated": "provider",
    "remoteControl/status/changed": "provider",
    "externalAgentConfig/import/progress": "provider",
    "externalAgentConfig/import/completed": "provider",
    "fs/changed": "provider",
    "modelProvider/authRecoveryStarted": "provider",
    "modelProvider/authRecoveryCompleted": "provider",
    "turn/moderationMetadata": "provider",
    "fuzzyFileSearch/sessionUpdated": "provider",
    "fuzzyFileSearch/sessionCompleted": "provider",
    "thread/realtime/started": "provider",
    "thread/realtime/itemAdded": "provider",
    "thread/realtime/item/started": "provider",
    "thread/realtime/item/transcript/delta": "provider",
    "thread/realtime/item/completed": "provider",
    "thread/realtime/transcript/delta": "provider",
    "thread/realtime/transcript/done": "provider",
    "thread/realtime/outputAudio/delta": "provider",
    "thread/realtime/sdp": "provider",
    "thread/realtime/error": "provider",
    "thread/realtime/closed": "provider",
    "windowsSandbox/setupCompleted": "provider",
}

# server request method -> event kind (the request itself is ``approval.requested``)
REQUEST_KINDS: dict[str, tuple[str, str]] = {
    "item/commandExecution/requestApproval": ("approval.requested", "command"),
    "item/fileChange/requestApproval": ("approval.requested", "file-change"),
    "item/permissions/requestApproval": ("approval.requested", "permissions"),
    "mcpServer/elicitation/request": ("approval.requested", "mcp-elicitation"),
    "item/tool/requestUserInput": ("approval.requested", "user-input"),
    "item/tool/call": ("provider", "dynamic-tool"),
    "account/chatgptAuthTokens/refresh": ("provider", "refused"),
    "attestation/generate": ("provider", "refused"),
    "applyPatchApproval": ("approval.requested", "file-change"),  # legacy v1 request
    "execCommandApproval": ("approval.requested", "command"),  # legacy v1 request
}

# ThreadItem type -> (kind when started, kind when completed)
ITEM_KINDS: dict[str, tuple[str, str]] = {
    "userMessage": ("provider", "provider"),  # the core emits input.sent itself
    "hookPrompt": ("provider", "provider"),
    "agentMessage": ("message.delta", "message.completed"),
    "functionCallOutput": ("provider", "provider"),
    "plan": ("plan.updated", "plan.updated"),
    "reasoning": ("reasoning.delta", "reasoning.completed"),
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


def classify(message: Json) -> str:
    """The ADR 0002 event kind of one server message (a notification or a server request)."""
    method = str(message.get("method", ""))
    if "id" in message:
        return REQUEST_KINDS.get(method, ("provider", ""))[0]
    kind = NOTIFICATION_KINDS.get(method, "provider")
    if kind == "item":
        item = (message.get("params") or {}).get("item") or {}
        started, completed = ITEM_KINDS.get(
            str(item.get("type")), ("provider", "provider")
        )
        return started if method == "item/started" else completed
    return kind
