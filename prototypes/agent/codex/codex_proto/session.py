"""Studio's settings for a thread and a turn, and a helper that runs one turn."""

from __future__ import annotations

import time
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from codex_proto.rpc import AppServer, Json

# ADR 0002, section 7: the preset and what it asks Codex for.
PRESETS: dict[str, tuple[str, str]] = {
    "read-only": ("read-only", "never"),
    "ask": ("read-only", "on-request"),
    "project": ("workspace-write", "on-request"),
}


def sandbox_policy(
    preset: str, writable_roots: Sequence[Path] = (), network: bool = False
) -> Json:
    """The ``sandboxPolicy`` of ``turn/start``; ``thread/start`` takes only the mode."""
    if preset in ("read-only", "ask"):
        return {"type": "readOnly", "networkAccess": network}
    if preset == "project":
        return {
            "type": "workspaceWrite",
            "writableRoots": [str(p) for p in writable_roots],
            "networkAccess": network,
        }
    raise ValueError(f"preset {preset!r} is not run by the prototype")


def trust_entry(project: Path, level: str | None = "untrusted") -> Json:
    """The thread ``config`` fragment that settles the project's trust for this thread.

    Without it, Codex writes ``projects."<folder>".trust_level = "trusted"`` into the user's
    ``config.toml`` when a thread starts with the ``workspace-write`` sandbox. ``level`` None
    leaves the entry out; the trust check uses that to show what Codex does then.
    """
    if level is None:
        return {}
    return {"projects": {str(project): {"trust_level": level}}}


def merge_config(base: Json, extra: Json | None) -> Json:
    """Merge two thread ``config`` fragments; nested tables (mcp_servers, features, projects) merge."""
    merged: Json = {**base}
    for key, value in (extra or {}).items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = merge_config(merged[key], value)
        else:
            merged[key] = value
    return merged


async def studio_only_config(server: AppServer, project: Path) -> Json:
    """Per-thread ``config`` for "Studio configuration only".

    Switches off every MCP server of the user's own configuration (found with ``config/read``;
    each is set to ``enabled = false`` for this thread, nothing is written to a user file) and
    the apps and plugins features. Studio's own server is added by the caller.
    """
    cfg = await server.request("config/read", {"cwd": str(project)})
    user_servers = (cfg["config"].get("mcp_servers") or {}).keys()
    config: Json = {"features": {"apps": False, "plugins": False}}
    if user_servers:
        config["mcp_servers"] = {name: {"enabled": False} for name in user_servers}
    return config


def studio_config(
    project: Path,
    *,
    effort: str = "low",
    config: Json | None = None,
    trust: str | None = "untrusted",
) -> Json:
    """Studio's per-thread ``config``: effort, no web search, the trust entry, then the caller's."""
    base: Json = {
        "model_reasoning_effort": effort,
        "web_search": "disabled",
        **trust_entry(project, trust),
    }
    return merge_config(base, config)


def _thread_fields(
    project: Path,
    *,
    model: str,
    preset: str,
    effort: str,
    config: Json | None,
    reviewer: str | None,
    trust: str | None,
) -> Json:
    mode, approval = PRESETS[preset]
    fields: Json = {
        "cwd": str(project),
        "model": model,
        "sandbox": mode,
        "approvalPolicy": approval,
        "config": studio_config(project, effort=effort, config=config, trust=trust),
    }
    if reviewer is not None:
        fields["approvalsReviewer"] = reviewer
    return fields


def thread_params(
    project: Path,
    *,
    model: str,
    preset: str = "project",
    effort: str = "low",
    config: Json | None = None,
    ephemeral: bool = False,
    instructions: str | None = None,
    reviewer: str | None = "user",
    trust: str | None = "untrusted",
) -> Json:
    """The parameters of ``thread/start``."""
    params = _thread_fields(
        project,
        model=model,
        preset=preset,
        effort=effort,
        config=config,
        reviewer=reviewer,
        trust=trust,
    )
    params["ephemeral"] = ephemeral
    if instructions:
        params["developerInstructions"] = instructions
    return params


def resume_params(
    project: Path,
    thread_id: str,
    *,
    model: str,
    preset: str = "project",
    effort: str = "low",
    config: Json | None = None,
    reviewer: str | None = "user",
    exclude_turns: bool = True,
    trust: str | None = "untrusted",
) -> Json:
    """The parameters of ``thread/resume``: the same settings as a start, trust entry included."""
    params = _thread_fields(
        project,
        model=model,
        preset=preset,
        effort=effort,
        config=config,
        reviewer=reviewer,
        trust=trust,
    )
    params.update({"threadId": thread_id, "excludeTurns": exclude_turns})
    return params


def fork_params(
    project: Path,
    thread_id: str,
    *,
    model: str,
    preset: str = "project",
    effort: str = "low",
    config: Json | None = None,
    reviewer: str | None = "user",
    exclude_turns: bool = True,
    ephemeral: bool = False,
    trust: str | None = "untrusted",
) -> Json:
    """The parameters of ``thread/fork``: the same settings as a start, trust entry included."""
    params = resume_params(
        project,
        thread_id,
        model=model,
        preset=preset,
        effort=effort,
        config=config,
        reviewer=reviewer,
        exclude_turns=exclude_turns,
        trust=trust,
    )
    params["ephemeral"] = ephemeral
    return params


def text_input(text: str, elements: list[Json] | None = None) -> Json:
    return {"type": "text", "text": text, "text_elements": elements or []}


@dataclass
class TurnOutcome:
    turn_id: str
    status: str
    started_at: float
    ended_at: float
    notifications: list[Json] = field(default_factory=list)
    completed: Json = field(default_factory=dict)

    @property
    def seconds(self) -> float:
        return self.ended_at - self.started_at

    def methods(self) -> list[str]:
        return [str(n["method"]) for n in self.notifications]

    def items(self, kind: str) -> list[Json]:
        out = []
        for n in self.notifications:
            if n["method"] == "item/completed" and n["params"]["item"]["type"] == kind:
                out.append(n["params"]["item"])
        return out


async def run_turn(
    server: AppServer,
    thread_id: str,
    text: str,
    *,
    model: str,
    preset: str = "project",
    effort: str = "low",
    writable_roots: Sequence[Path] = (),
    network: bool = False,
    inputs: list[Json] | None = None,
    extra: Json | None = None,
    timeout: float = 180.0,
) -> TurnOutcome:
    """Start a turn and wait for ``turn/completed``. Server requests go to the server's handler."""
    mark = len(server.seen)
    params: Json = {
        "threadId": thread_id,
        "input": inputs if inputs is not None else [text_input(text)],
        "model": model,
        "effort": effort,
        "sandboxPolicy": sandbox_policy(preset, writable_roots, network),
        "approvalPolicy": PRESETS[preset][1],
    }
    params.update(extra or {})
    started = time.monotonic()
    from codex_proto import env

    with (env.scratch() / "turns.log").open("a", encoding="utf-8") as ledger:
        ledger.write(f"{time.strftime('%H:%M:%S')} {model} {effort} {text[:50]!r}\n")
    result = await server.request("turn/start", params)
    turn_id: str = result["turn"]["id"]
    done = await server.wait_notification(
        lambda m: (
            m["method"] == "turn/completed" and m["params"]["turn"]["id"] == turn_id
        ),
        timeout,
        start=mark,
    )
    ended = time.monotonic()
    return TurnOutcome(
        turn_id=turn_id,
        status=str(done["params"]["turn"]["status"]),
        started_at=started,
        ended_at=ended,
        notifications=list(server.seen[mark:]),
        completed=done,
    )


def short(value: Any, limit: int = 300) -> str:
    text = value if isinstance(value, str) else repr(value)
    return text if len(text) <= limit else text[:limit] + "..."


STUB_SERVER = Path(__file__).resolve().parent.parent / "stub_isd_mcp.py"


def isd_mcp_config(
    *,
    token_file: Path,
    log_file: Path,
    project_id: str = "00000000-0000-0000-0000-000000000001",
    agent_session: str = "session-1",
    approval_mode: str | None = "approve",
    tool_timeout_sec: int | None = 120,
    required: bool = False,
    name: str = "isd",
    command: str | None = None,
) -> Json:
    """The ``config`` fragment that adds Studio's server to one thread.

    Only the token file's path is passed, in the server entry's ``env``. The path is not
    a secret; the token stays in the file.
    """
    import sys

    entry: Json = {
        "command": command or sys.executable,
        "args": [
            str(STUB_SERVER),
            "--project-id",
            project_id,
            "--agent-session",
            agent_session,
        ],
        "env": {
            "ISD_STUDIO_SESSION_TOKEN_FILE": str(token_file),
            "STUB_MCP_LOG": str(log_file),
        },
        "required": required,
    }
    if approval_mode is not None:
        entry["default_tools_approval_mode"] = approval_mode
    if tool_timeout_sec is not None:
        entry["tool_timeout_sec"] = tool_timeout_sec
    return {"mcp_servers": {name: entry}}
