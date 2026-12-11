"""Owner-only files for one session: the token, the MCP configuration and the settings.

ADR 0002, sections 3 and 7. The token file and the MCP configuration file sit in one
folder (`run/sessions/` of the data directory in Studio); only the configuration file's
path is on the command line, and only the token file's path is in the configuration.
"""

from __future__ import annotations

import json
import os
import secrets
import stat
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

Json = dict[str, Any]
Preset = Literal["read-only", "ask", "project"]
# "full" (bypassPermissions, no sandbox) is not built: this prototype never uses it.

TOKEN_FILE_VAR = "ISD_STUDIO_SESSION_TOKEN_FILE"


def private_folder(path: Path) -> Path:
    """Create a folder only the owner can enter."""
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(path, 0o700)
    return path


def write_private(path: Path, text: str) -> Path:
    """Write a file that is never readable by anyone else, not even briefly."""
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
    descriptor = os.open(path, flags, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(text)
    os.chmod(path, 0o600)
    return path


def is_owner_only(path: Path) -> bool:
    mode = stat.S_IMODE(path.stat().st_mode)
    return mode & 0o077 == 0


@dataclass
class SessionFiles:
    folder: Path
    token_file: Path
    mcp_config: Path
    settings: Path
    token: str


def mint_session_files(
    folder: Path,
    *,
    session: str,
    project_id: str,
    standin_command: list[str],
    standin_env: dict[str, str],
    settings: Json,
) -> SessionFiles:
    """What the service writes when it starts a session (a stand-in for the real one)."""
    private_folder(folder)
    token = secrets.token_hex(32)
    token_file = write_private(folder / f"{session}.token", token + "\n")
    config = mcp_config(
        token_file=token_file,
        standin_command=standin_command,
        project_id=project_id,
        session=session,
        env=standin_env,
    )
    config_file = write_private(
        folder / f"{session}.mcp.json", json.dumps(config, indent=2)
    )
    settings_file = write_private(
        folder / f"{session}.settings.json", json.dumps(settings)
    )
    return SessionFiles(folder, token_file, config_file, settings_file, token)


def mcp_config(
    *,
    token_file: Path,
    standin_command: list[str],
    project_id: str,
    session: str,
    env: dict[str, str],
) -> Json:
    """The `isd` entry: the token file's path in its `env`, no token anywhere."""
    command, *rest = standin_command
    return {
        "mcpServers": {
            "isd": {
                "type": "stdio",
                "command": command,
                "args": [*rest, "--project-id", project_id, "--agent-session", session],
                "env": {TOKEN_FILE_VAR: str(token_file), **env},
            }
        }
    }


def policy_settings(
    preset: Preset,
    *,
    project_root: Path,
    token_dir: Path,
    data_dir: Path | None = None,
    grants: list[Path] | None = None,
    network: Literal["off", "allowlist", "on"] = "off",
    allowed_domains: list[str] | None = None,
    sandbox: bool = True,
) -> tuple[Json, str]:
    """The `--settings` JSON and the `--permission-mode` for one preset (ADR 0002, 7).

    Every filesystem entry is an absolute path, since the documentation defines relative
    ones only for project and user settings.
    """
    grants = grants or []
    isd_dir = str(project_root / ".isd")
    deny_read = [str(token_dir)] + ([str(data_dir)] if data_dir else [])
    deny_write = [isd_dir]
    deny: list[str] = ["Edit(./.isd/**)"]
    ask: list[str] = []
    allow: list[str] = []
    sandbox_settings: Json = {
        "enabled": sandbox,
        "failIfUnavailable": sandbox,
        "filesystem": {"denyRead": deny_read, "denyWrite": deny_write},
    }
    if preset == "read-only":
        mode = "dontAsk"
        deny.append("Edit")
        deny_write.append(str(project_root))
        sandbox_settings["allowUnsandboxedCommands"] = False
    elif preset == "ask":
        mode = "default"
        ask.append("Bash(dangerouslyDisableSandbox:true)")
    else:
        mode = "acceptEdits"
        sandbox_settings["autoAllowBashIfSandboxed"] = True
        sandbox_settings["filesystem"]["allowWrite"] = [str(path) for path in grants]
        ask.append("Bash(dangerouslyDisableSandbox:true)")
    if network == "off":
        deny += ["WebFetch", "WebSearch"]
    elif network == "allowlist":
        sandbox_settings["network"] = {"allowedDomains": list(allowed_domains or [])}
        allow += [f"WebFetch(domain:{domain})" for domain in allowed_domains or []]
    permissions: Json = {
        "deny": deny,
        "blockReadsOutsideWorkingDirectories": True,
        "blockWritesOutsideWorkingDirectories": True,
    }
    if ask:
        permissions["ask"] = ask
    if allow:
        permissions["allow"] = allow
    return {"sandbox": sandbox_settings, "permissions": permissions}, mode
