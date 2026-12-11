"""Map Claude stream-JSON messages to ADR 0002 event kinds.

`MESSAGE_KINDS` is the table: for each (type, subtype) of a message on stdout, the kinds
it can become. Messages that carry content blocks, stream events and results map by
their inner shape; `normalise` does that and returns the (kind, data) pairs.

Three rules from ADR 0002 hold for every row, and the fixtures test checks them:

- The kinds the bridge core emits itself (section 9: `input.*`, `session.configured`,
  `approval.resolved`, and the runtime-configuration `notice`) are never produced here.
  `approval.requested` is not either: Claude's request reaches the bridge as a call to
  Studio's own `permission_prompt` tool, not as a stream message the client can answer.
- Anything a stream event or progress message becomes is a delta kind, which section 11
  does not store, so partial messages never fill the event log.
- A message of a type this table does not know raises `UnknownMessage`. In the product
  the same message would become a `provider` event (section 9) so that nothing is
  dropped; the prototype refuses, so that a Claude Code update that adds a type is noticed.
"""

from __future__ import annotations

from typing import Any

Json = dict[str, Any]


class UnknownMessage(ValueError):
    """A message, block or stream event that no row of the table describes."""


# ADR 0002's EventKind. The fixtures test reads the ADR and checks this set against it.
EVENT_KINDS = frozenset(
    {
        "session.state",
        "session.configured",
        "turn.started",
        "turn.ended",
        "input.held",
        "input.withdrawn",
        "input.sent",
        "message.delta",
        "message.completed",
        "reasoning.delta",
        "reasoning.completed",
        "plan.updated",
        "tool.started",
        "tool.updated",
        "tool.ended",
        "command.started",
        "command.output",
        "command.ended",
        "file.changed",
        "approval.requested",
        "approval.resolved",
        "usage",
        "notice",
        "error",
        "provider",
    }
)

# Section 9: events the core emits itself. `approval.requested` and `approval.resolved`
# come from the broker, which answers Studio's `permission_prompt` tool.
CORE_EMITTED = frozenset(
    {
        "input.sent",
        "input.held",
        "input.withdrawn",
        "session.configured",
        "approval.requested",
        "approval.resolved",
    }
)
# Section 11: the kinds the store leaves out of the event log; they go to the live stream.
DELTA_KINDS = frozenset(
    {"message.delta", "reasoning.delta", "command.output", "tool.updated"}
)

# (type, subtype) -> kinds. A subtype of None means the message has none.
MESSAGE_KINDS: dict[tuple[str, str | None], tuple[str, ...]] = {
    # Startup and session state
    # `init` comes with the first user message, when a turn is starting: it names the
    # model, permission mode and servers, and says nothing about whether the session is
    # idle. The state comes from `initialize` (`session_state`) and from the change
    # notice. The runtime-config notice is the core's.
    ("system", "init"): ("session.state",),
    ("system", "session_state_changed"): ("session.state",),
    ("system", "status"): ("notice",),
    # Notices
    ("system", "compact_boundary"): ("notice",),
    ("system", "api_retry"): ("notice",),
    ("system", "informational"): ("notice",),
    ("system", "model_refusal_fallback"): ("notice",),
    ("system", "model_refusal_no_fallback"): ("error",),
    ("system", "session_writes_lost"): ("error",),
    ("system", "worker_shutting_down"): ("notice",),
    ("system", "permission_denied"): ("provider",),  # a rule denial is no request
    ("system", "files_persisted"): ("provider",),
    ("system", "local_command_output"): ("provider",),
    ("system", "commands_changed"): ("provider",),
    ("system", "background_tasks_changed"): ("provider",),
    ("system", "thinking_tokens"): ("provider",),
    ("system", "plugin_install"): ("provider",),
    ("system", "hook_started"): ("provider",),
    ("system", "hook_progress"): ("provider",),
    ("system", "hook_response"): ("provider",),
    ("system", "task_started"): ("provider",),
    ("system", "task_progress"): ("provider",),
    ("system", "task_updated"): ("provider",),
    ("system", "task_notification"): ("provider",),
    ("system", "control_request_progress"): ("provider",),
    # Turns, messages and tools
    # ADR 0002 section 9: the turn starts when the replayed user message comes back, and
    # ends with `result`. The queue states are the core's `input.*` business.
    ("command_lifecycle", None): ("provider",),
    ("user", None): (
        "turn.started",
        "tool.ended",
        "command.ended",
        "file.changed",
        "provider",
    ),
    ("assistant", None): (
        "message.completed",
        "reasoning.completed",
        "tool.started",
        "command.started",
        "error",
        "provider",
    ),
    # Every stream event is a delta kind. Framing events (message and block start and
    # stop) carry no text: they are `message.delta` with `framing` set.
    ("stream_event", None): ("message.delta", "reasoning.delta", "tool.updated"),
    ("tool_progress", None): ("tool.updated",),
    ("tool_use_summary", None): ("provider",),
    ("result", "success"): ("turn.ended", "usage", "error"),
    ("result", "error_during_execution"): ("turn.ended", "usage", "error"),
    ("result", "error_max_turns"): ("turn.ended", "usage", "error"),
    ("result", "error_max_budget_usd"): ("turn.ended", "usage", "error"),
    ("result", "error_max_structured_output_retries"): ("turn.ended", "usage", "error"),
    ("rate_limit_event", None): ("usage",),
    ("prompt_suggestion", None): ("provider",),
    ("auth_status", None): ("notice",),
    ("keep_alive", None): ("provider",),
    # What the CLI asks of its host (control protocol)
    # The client answers none of these: permissions go through Studio's MCP prompt tool,
    # not `--permission-prompt-tool stdio`. The harness denies a `can_use_tool` request
    # that arrives anyway.
    ("control_request", "can_use_tool"): ("provider",),
    ("control_request", "hook_callback"): ("provider",),
    ("control_request", "elicitation"): ("provider",),
    ("control_cancel_request", None): ("provider",),
    # Answers to the adapter's own requests are not the agent's errors: a refused
    # `interrupt` or an unknown request is a `provider` event for the adapter to read. The
    # answer to `initialize` also carries the state the session is in.
    ("control_response", "success"): ("provider", "session.state"),
    ("control_response", "error"): ("provider",),
}

# Content blocks of an assistant message that have no kind of their own.
PROVIDER_BLOCKS = frozenset(
    {
        "image",
        "document",
        "mcp_tool_result",
        "web_search_tool_result",
        "web_fetch_tool_result",
        "code_execution_tool_result",
        "server_tool_result",
        "compaction",
    }
)

# Tools that run a shell command, and tools that edit files.
COMMAND_TOOLS = frozenset({"Bash", "PowerShell"})
FILE_TOOLS = frozenset({"Edit", "Write", "NotebookEdit", "MultiEdit"})


def message_key(message: Json) -> tuple[str, str | None]:
    """The table key of a message. A control request's subtype is inside `request`."""
    kind = str(message.get("type"))
    if kind == "control_request":
        request = message.get("request")
        sub = request.get("subtype") if isinstance(request, dict) else None
        return (kind, None if sub is None else str(sub))
    if kind == "control_response":
        response = message.get("response")
        sub = response.get("subtype") if isinstance(response, dict) else None
        return (kind, None if sub is None else str(sub))
    sub = message.get("subtype")
    return (kind, None if sub is None else str(sub))


def table_kinds(message: Json) -> tuple[str, ...]:
    """Every kind a message of this type may become; raises `UnknownMessage` if none."""
    key = message_key(message)
    if key not in MESSAGE_KINDS:
        raise UnknownMessage(f"no row for message type {key}")
    return MESSAGE_KINDS[key]


def _blocks(message: Json) -> list[Json]:
    body = message.get("message")
    content = body.get("content") if isinstance(body, dict) else None
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    return [block for block in content or [] if isinstance(block, dict)]


def normalise(
    message: Json,
    tool_names: dict[str, str] | None = None,
    *,
    strict: bool = True,
    turn_errors: list[str] | None = None,
) -> list[tuple[str, Json]]:
    """Turn one message into (kind, data) pairs. `tool_names` joins tool_result to tool_use.

    `turn_errors` is a list the caller keeps for the turn in progress: the mapper adds to
    it when a message gives an `error`, and the `result` that ends the turn gives its own
    `error` only if the list is empty, then clears it. A caller that passes none gets an
    `error` from every failed `result`, which can repeat one the turn already gave, and
    never loses one.

    With `strict` (the default) a message that the table does not describe raises
    `UnknownMessage`. With `strict=False` it becomes a `provider` event, as in the product.
    """
    tool_names = tool_names if tool_names is not None else {}
    turn_errors = turn_errors if turn_errors is not None else []
    key = message_key(message)
    kind = key[0]
    if key not in MESSAGE_KINDS:
        if strict:
            raise UnknownMessage(f"no row for message type {key}")
        return [("provider", {"message": message})]
    out: list[tuple[str, Json]] = []
    if key == ("system", "session_state_changed"):
        out.append(("session.state", {"state": message.get("state")}))
    elif kind == "control_response":
        out += _control_response(message)
    elif key == ("system", "init"):
        out.append(
            (
                "session.state",
                {
                    "model": message.get("model"),
                    "permission_mode": message.get("permissionMode"),
                    "mcp_servers": message.get("mcp_servers"),
                },
            )
        )
    elif kind == "command_lifecycle":
        out.append(
            (
                "provider",
                {
                    "message_id": message.get("command_uuid"),
                    "state": message.get("state"),
                },
            )
        )
    elif kind == "assistant":
        out += _assistant(message, tool_names, strict, turn_errors)
    elif kind == "user":
        out += _user(message, tool_names)
    elif kind == "stream_event":
        out += _stream_event(message, strict)
    elif kind == "tool_progress":
        out.append(
            (
                "tool.updated",
                {"item_id": message.get("tool_use_id"), "progress": message},
            )
        )
    elif kind == "result":
        out.append(
            (
                "usage",
                {
                    "usage": message.get("usage"),
                    "cost_usd": message.get("total_cost_usd"),
                    "model_usage": message.get("modelUsage"),
                },
            )
        )
        # The signed-out failure (`no_credential`) has `subtype` `success` and `is_error`
        # true: read the other fields.
        out.append(
            (
                "turn.ended",
                {
                    "result": message.get("subtype"),
                    "is_error": message.get("is_error"),
                    "terminal_reason": message.get("terminal_reason"),
                },
            )
        )
        # An API failure is announced by the CLI's own synthetic assistant message, which
        # already gave the `error` of this turn: a second one here would show it twice.
        # A turn that failed without such a message (a failed tool, `error_max_turns`, a
        # budget, an API error that came with no message) has none yet, so this is its.
        if message.get("is_error") and not turn_errors:
            out.append(("error", {"text": message.get("result")}))
        turn_errors.clear()
    else:
        for mapped in table_kinds(message):
            out.append((mapped, {"message": message}))
    return out


def _control_response(message: Json) -> list[tuple[str, Json]]:
    """The answer to one of the adapter's requests: a `provider` event, and the session's
    state if it is in the answer (`initialize` returns `session_state`)."""
    out: list[tuple[str, Json]] = [("provider", {"message": message})]
    response = message.get("response")
    inner = response.get("response") if isinstance(response, dict) else None
    if isinstance(inner, dict) and inner.get("session_state"):
        out.append(("session.state", {"state": inner["session_state"]}))
    return out


def _assistant(
    message: Json,
    tool_names: dict[str, str],
    strict: bool,
    turn_errors: list[str],
) -> list[tuple[str, Json]]:
    out: list[tuple[str, Json]] = []
    if message.get("error") or message.get("is_api_error_message"):
        # The CLI's own message about a failure of the request (model `<synthetic>`): the
        # text in it is the error, not something the agent said, so it is one `error`
        # and no `message.completed`.
        texts = [b.get("text") for b in _blocks(message) if b.get("type") == "text"]
        out.append(
            (
                "error",
                {
                    "code": message.get("error"),
                    "api_error": message.get("api_error"),
                    "text": " ".join(str(t) for t in texts if t) or None,
                },
            )
        )
        turn_errors.append("assistant")
        return out
    for block in _blocks(message):
        block_type = block.get("type")
        if block_type == "text":
            out.append(("message.completed", {"text": block.get("text")}))
        elif block_type in ("thinking", "redacted_thinking"):
            out.append(("reasoning.completed", {"text": block.get("thinking")}))
        elif block_type in ("tool_use", "server_tool_use", "mcp_tool_use"):
            name = str(block.get("name"))
            tool_names[str(block.get("id"))] = name
            started = "command.started" if name in COMMAND_TOOLS else "tool.started"
            out.append(
                (
                    started,
                    {
                        "item_id": block.get("id"),
                        "tool": name,
                        "input": block.get("input"),
                    },
                )
            )
        elif block_type in PROVIDER_BLOCKS or not strict:
            out.append(("provider", {"block": block}))
        else:
            raise UnknownMessage(f"no row for assistant content block {block_type!r}")
    return out


def _user(message: Json, tool_names: dict[str, str]) -> list[tuple[str, Json]]:
    out: list[tuple[str, Json]] = []
    results = [b for b in _blocks(message) if b.get("type") == "tool_result"]
    if not results:
        # Only the replay of a message the adapter wrote starts a turn.
        mapped = "turn.started" if message.get("isReplay") else "provider"
        out.append((mapped, {"message_id": message.get("uuid")}))
        return out
    for block in results:
        tool_id = str(block.get("tool_use_id"))
        name = tool_names.get(tool_id, "")
        ended = "command.ended" if name in COMMAND_TOOLS else "tool.ended"
        data = {
            "item_id": tool_id,
            "tool": name,
            "is_error": block.get("is_error", False),
        }
        out.append((ended, data))
        if ended == "tool.ended" and name in FILE_TOOLS and not data["is_error"]:
            out.append(
                ("file.changed", {"item_id": tool_id, "tool": name, "advisory": True})
            )
    return out


FRAMING_EVENTS = frozenset(
    {
        "message_start",
        "message_delta",
        "message_stop",
        "content_block_start",
        "content_block_stop",
    }
)


def _stream_event(message: Json, strict: bool) -> list[tuple[str, Json]]:
    event = message.get("event")
    event = event if isinstance(event, dict) else {}
    event_type = event.get("type")
    index = event.get("index")
    if event_type in FRAMING_EVENTS:
        return [("message.delta", {"text": "", "framing": event_type, "index": index})]
    if event_type == "content_block_delta":
        delta = event.get("delta")
        delta = delta if isinstance(delta, dict) else {}
        kind = delta.get("type")
        if kind == "text_delta":
            return [("message.delta", {"text": delta.get("text"), "index": index})]
        if kind == "citations_delta":
            return [("message.delta", {"text": "", "citation": True, "index": index})]
        if kind == "thinking_delta":
            return [
                ("reasoning.delta", {"text": delta.get("thinking"), "index": index})
            ]
        if kind == "signature_delta":
            return [
                ("reasoning.delta", {"text": "", "signature": True, "index": index})
            ]
        if kind == "input_json_delta":
            return [
                (
                    "tool.updated",
                    {"partial_json": delta.get("partial_json"), "index": index},
                )
            ]
    if strict:
        raise UnknownMessage(f"no row for stream event {event_type!r}")
    return [("provider", {"event_type": event_type})]
