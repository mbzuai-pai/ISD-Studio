"""Studio's settings for a Codex thread and a turn (ADR 0002, sections 5, 6 and 7).

Everything here is a pure function of the session spec: it builds the parameters of
``thread/start``, ``thread/resume``, ``thread/fork`` and ``turn/start``, and never reads or
writes a file of the user's. Studio's settings go to Codex per process and per thread
(``config`` on the thread calls), never into ``config.toml``.
"""

from collections.abc import Mapping, Sequence
from pathlib import Path

from isd_agent_bridge.errors import AdapterError
from isd_agent_bridge.interface import (
    ExecutionPolicy,
    Json,
    McpServer,
    PreparedTurn,
    SessionSpec,
)

# ADR 0002, section 7: the preset and what it asks Codex for: (sandbox, approvalPolicy).
PRESET_MODES: dict[str, tuple[str, str]] = {
    "read-only": ("read-only", "never"),
    "ask": ("read-only", "on-request"),
    "project": ("workspace-write", "on-request"),
    "full": ("danger-full-access", "never"),
}

# Studio's own MCP server. The name is reserved (McpServer).
STUDIO_SERVER = "isd"

# How long Codex lets one call of Studio's tool run. It is set above the wait of ADR 0003
# (how long an agent's tool call waits for an approval before it returns the pending
# status, which F04 decides), so that Codex never ends the call first. A02 saw no limit
# when none is set, and an explicit value enforced; it tried 30 s and 120 s.
STUDIO_TOOL_TIMEOUT = 7200

# Keys the adapter sets itself. ``SessionSpec.provider_options`` is passed through untouched
# (ADR 0002, section 2), but it cannot reach any of these: a policy that the core checked
# must not be changed on the way to the runtime.
RESERVED_OPTIONS = frozenset(
    {
        "approvalPolicy",
        "approvalsReviewer",
        "baseInstructions",
        "config",
        "cwd",
        "developerInstructions",
        "ephemeral",
        "excludeTurns",
        "lastTurnId",
        "model",
        "sandbox",
        "threadId",
    }
)


def mode_and_approval(preset: str) -> tuple[str, str]:
    try:
        return PRESET_MODES[preset]
    except KeyError:
        raise AdapterError(f"Codex has no execution preset {preset!r}") from None


def sandbox_policy(
    policy: ExecutionPolicy, temp_dir: Path | None, *, exclude_system_temp: bool = True
) -> Json:
    """The ``sandboxPolicy`` of ``turn/start``: ``thread/start`` takes only the mode.

    Under ``project`` Codex's own temporary-folder exclusions are on (``/tmp`` and
    ``$TMPDIR`` stay read-only, because other programs' files, among them the worker
    scripts that the one-file service unpacks there, live in them) and the session's own
    folder is a writable root, which is what the app-server's ``TMPDIR`` names, so that a
    build or plotting tool still has a place to write.
    """
    network = policy.network == "on"
    if policy.network == "allowlist":
        raise AdapterError("Codex has no per-domain network allow-list")
    if policy.preset in ("read-only", "ask"):
        return {"type": "readOnly", "networkAccess": network}
    if policy.preset == "project":
        roots = [str(path) for path in policy.extra_writable]
        if temp_dir is not None:
            roots.append(str(temp_dir))
        return {
            "type": "workspaceWrite",
            "writableRoots": roots,
            "networkAccess": network,
            "excludeTmpdirEnvVar": exclude_system_temp,
            "excludeSlashTmp": exclude_system_temp,
        }
    if policy.preset == "full":
        return {"type": "dangerFullAccess"}
    raise AdapterError(f"Codex has no execution preset {policy.preset!r}")


def merge(base: Json, extra: Json) -> Json:
    """Merge two ``config`` fragments; nested tables (``mcp_servers``, ``features``) merge."""
    merged: Json = dict(base)
    for key, value in extra.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = merge(merged[key], value)
        else:
            merged[key] = value
    return merged


def mcp_entries(
    servers: Sequence[McpServer],
    *,
    tool_timeout: int = STUDIO_TOOL_TIMEOUT,
) -> tuple[Json, list[Json]]:
    """The ``mcp_servers`` table of the thread ``config``, and what was left out.

    Studio's own server runs its tools without a second prompt (``approve``): only the
    workspace service's ``authorize`` decides about them. A user-authorised server whose
    secrets Studio would have to put in its ``env`` is left out: ADR 0002, section 6, says
    Studio passes no such secret to Codex until a signed-in home has been checked for
    files that keep it. Each omission is returned so that the session can say so.
    """
    entries: Json = {}
    withheld: list[Json] = []
    for server in servers:
        entry: Json = {"required": server.required}
        if server.transport == "stdio":
            if not server.command:
                raise AdapterError(f"MCP server {server.name!r} has no command")
            entry["command"] = server.command
            if server.args:
                entry["args"] = list(server.args)
            if server.env:
                entry["env"] = dict(server.env)
        else:
            if not server.url:
                raise AdapterError(f"MCP server {server.name!r} has no URL")
            entry["url"] = server.url
        if server.origin == "studio":
            # the person's own entry of the same name is merged with this one, and may
            # have it off
            entry["enabled"] = True
            entry["default_tools_approval_mode"] = "approve"
            entry["tool_timeout_sec"] = tool_timeout
        elif server.secret_env:
            withheld.append(
                {
                    "server": server.name,
                    "reason": "its secrets are not passed to Codex yet",
                    "required": server.required,
                }
            )
            continue
        entries[server.name] = entry
    return entries, withheld


def thread_config(
    spec: SessionSpec,
    project_root: Path,
    *,
    servers: Json,
    user_servers: Sequence[str] = (),
) -> Json:
    """The ``config`` of ``thread/start``, ``thread/resume`` and ``thread/fork``.

    ``user_servers`` is what ``config/read`` reported for the project folder; it is used
    only under "Studio configuration only", which switches those servers, the apps and the
    plugins off for this thread, except a server whose name Studio passes itself (a user
    who has a server called ``isd`` must not switch off Studio's own: the two entries are
    merged by name). The user's rules, hooks and profiles, and the rest of ``config.toml``
    (``notify``, ``shell_environment_policy``), may still apply.
    """
    config: Json = {
        # Without this entry, a thread with the workspace-write sandbox makes Codex write
        # trust_level = "trusted" for the folder into the user's config.toml (A02).
        "projects": {str(project_root): {"trust_level": "untrusted"}},
    }
    if spec.reasoning_effort:
        config["model_reasoning_effort"] = spec.reasoning_effort
    if spec.policy.network == "off":
        # Web search is "cached" by default and does not follow networkAccess.
        config["web_search"] = "disabled"
    if not spec.use_runtime_config:
        config["features"] = {"apps": False, "plugins": False}
        config["mcp_servers"] = {
            name: {"enabled": False} for name in user_servers if name not in servers
        }
    return merge(config, {"mcp_servers": servers} if servers else {})


def thread_params(
    spec: SessionSpec,
    project_root: Path,
    config: Json,
    *,
    thread_id: str | None = None,
    fork: bool = False,
) -> Json:
    """The parameters of ``thread/start``, or ``thread/resume`` / ``thread/fork`` with ``thread_id``."""
    clash = RESERVED_OPTIONS & set(spec.provider_options)
    if clash:
        raise AdapterError(
            "provider_options may not set " + ", ".join(sorted(clash)) + ": "
            "Studio sets them from the session's policy"
        )
    mode, approval = mode_and_approval(spec.policy.preset)
    params: Json = dict(spec.provider_options)
    params.update(
        {
            "cwd": str(project_root),
            "sandbox": mode,
            "approvalPolicy": approval,
            # So that a user's approvals_reviewer = "auto_review" cannot send Studio's
            # approvals to a reviewer agent (ADR 0002, section 7).
            "approvalsReviewer": "user",
            "config": config,
        }
    )
    if spec.model:
        params["model"] = spec.model
    if spec.instructions:
        params["developerInstructions"] = spec.instructions
    if thread_id is None:
        params["ephemeral"] = False
    else:
        params["threadId"] = thread_id
        params["excludeTurns"] = True
        if fork:
            params["ephemeral"] = False
    return params


def text_elements(text: str, mentions: Sequence[tuple[int, int, str]]) -> list[Json]:
    """Codex's ``text_elements`` for the mentions of a message.

    A range is UTF-8 byte offsets, the unit Codex uses. Codex 0.160.1 accepts a range past
    the end of the text, so each one is checked here, and a range that cuts a character in
    two is refused as well.
    """
    data = text.encode("utf-8")
    elements: list[Json] = []
    last_end = 0
    for start, end, label in sorted(mentions):
        if not 0 <= start < end <= len(data):
            raise AdapterError(f"the mention {label!r} lies outside the message")
        if start < last_end:
            raise AdapterError(f"the mention {label!r} overlaps another")
        for edge in (start, end):
            if edge < len(data) and (data[edge] & 0xC0) == 0x80:
                raise AdapterError(f"the mention {label!r} cuts a character in two")
        elements.append(
            {"byteRange": {"start": start, "end": end}, "placeholder": label}
        )
        last_end = end
    return elements


def turn_input(turn: PreparedTurn) -> list[Json]:
    """The ``input`` of ``turn/start``: the person's text, the context block, the images.

    The person's text goes unchanged, with its mentions as ``text_elements``. The context
    block is a second ``text``. No ``mention`` input is sent: in A02 a file path there had
    no effect, so the block carries every reference.
    """
    items: list[Json] = [
        {
            "type": "text",
            "text": turn.text,
            "text_elements": text_elements(turn.text, turn.mentions),
        }
    ]
    if turn.context.strip():
        items.append({"type": "text", "text": turn.context, "text_elements": []})
    items.extend({"type": "localImage", "path": str(path)} for path in turn.images)
    return items


def turn_params(
    thread_id: str,
    turn: PreparedTurn,
    *,
    model: str | None,
    effort: str | None,
    policy: ExecutionPolicy,
    temp_dir: Path | None,
) -> Json:
    _, approval = mode_and_approval(policy.preset)
    params: Json = {
        "threadId": thread_id,
        "input": turn_input(turn),
        "approvalPolicy": approval,
        "sandboxPolicy": sandbox_policy(policy, temp_dir),
    }
    if model:
        params["model"] = model
    if effort:
        params["effort"] = effort
    return params


def process_environment(
    base: Mapping[str, str], temp_dir: Path | None
) -> dict[str, str]:
    """The app-server's environment: the service's, with the session's temporary folder.

    Nothing of the session's secrets is in it (ADR 0002, section 3): every command the
    agent runs and every MCP server the runtime starts inherits it.
    """
    env = dict(base)
    if temp_dir is not None:
        for name in ("TMPDIR", "TMP", "TEMP"):
            env[name] = str(temp_dir)
    return env
