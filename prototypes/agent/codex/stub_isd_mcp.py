"""A stand-in for ISD's stdio MCP server (the real v2 server does not exist yet).

It reads the session token from the file named by ``ISD_STUDIO_SESSION_TOKEN_FILE``,
as ADR 0003 describes, and writes one JSON line to ``STUB_MCP_LOG`` for everything
that reaches it. It never writes the token itself, only a short hash of it.

Tools: ``whoami``, ``workspace_get`` and ``workspace_command`` (underscore names),
``workspace.get`` (a dot in the name), ``sleepy`` (waits, longer than 60 s if asked),
``ask_person`` (an MCP elicitation).
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.types import ToolAnnotations

ENV_VARIABLE = "ISD_STUDIO_SESSION_TOKEN_FILE"
LOG_VARIABLE = "STUB_MCP_LOG"
STARTED = time.time()


def log(event: str, **fields: Any) -> None:
    target = os.environ.get(LOG_VARIABLE)
    if not target:
        return
    entry = {"t": round(time.time(), 3), "pid": os.getpid(), "event": event, **fields}
    with open(target, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry) + "\n")


def read_token() -> tuple[str | None, str | None]:
    """(token file's name, first 8 hex digits of the token's SHA-256), or Nones."""
    named = os.environ.get(ENV_VARIABLE)
    if not named:
        return None, None
    try:
        token = Path(named).read_text().strip()
    except OSError:
        return Path(named).name, None
    return Path(named).name, hashlib.sha256(token.encode()).hexdigest()[:8]


def build(project_id: str | None, agent_session: str | None) -> MCPServer:
    server = MCPServer("isd-stub")
    read_only = ToolAnnotations(readOnlyHint=True)
    writes = ToolAnnotations(readOnlyHint=False, destructiveHint=False)

    @server.tool(annotations=read_only)
    def whoami() -> str:
        """Report which token file, project and agent session this server was started with."""
        name, digest = read_token()
        log("whoami", token_file=name, token_sha8=digest)
        return json.dumps(
            {
                "token_file": name,
                "token_sha8": digest,
                "project_id": project_id,
                "agent_session": agent_session,
                "pid": os.getpid(),
            }
        )

    @server.tool(annotations=read_only)
    def workspace_get(uri: str) -> str:
        """Read a project resource by its URI. Returns a made-up value for the prototype."""
        log("workspace_get", uri=uri)
        return json.dumps(
            {"uri": uri, "value": "GGGAAACCCUUUGGGAAACCC", "note": "made-up"}
        )

    @server.tool(name="workspace.get", annotations=read_only)
    def workspace_dot_get(uri: str) -> str:
        """The same operation under a dotted tool name."""
        log("workspace.get", uri=uri)
        return json.dumps({"uri": uri, "value": "dotted"})

    @server.tool(annotations=writes)
    def workspace_command(command: str, target: str) -> str:
        """A change to the project. The prototype only logs it."""
        log("workspace_command", command=command, target=target)
        return json.dumps({"status": "applied", "command": command, "target": target})

    @server.tool(annotations=read_only)
    async def sleepy(seconds: float, ctx: Context) -> str:  # type: ignore[type-arg]
        """Wait for ``seconds`` and then answer. Sends a progress notification every 5 s."""
        log("sleepy.start", seconds=seconds)
        started = time.time()
        while time.time() - started < seconds:
            await asyncio.sleep(min(5.0, max(0.0, seconds - (time.time() - started))))
            try:
                await ctx.report_progress(time.time() - started, seconds)
            except Exception as exc:  # noqa: BLE001 - the client may not ask for progress
                log("sleepy.progress_failed", error=str(exc))
        log("sleepy.end", seconds=seconds)
        return json.dumps({"slept": seconds})

    @server.tool(annotations=read_only)
    async def ask_person(question: str, ctx: Context) -> str:  # type: ignore[type-arg]
        """Ask the person a question through an MCP form elicitation."""
        log("ask_person.start", question=question)
        # Hand-written schema: Codex 0.160.1 rejects the "title" fields that the SDK's
        # pydantic-generated schemas carry and cancels the request without asking.
        schema: Any = {
            "type": "object",
            "properties": {"answer": {"type": "string"}},
            "required": ["answer"],
        }
        result = await ctx.session.elicit_form(question, schema)
        log("ask_person.end", action=result.action)
        return json.dumps({"action": result.action, "content": result.content})

    return server


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--project-id")
    parser.add_argument("--agent-session")
    args = parser.parse_args()
    name, digest = read_token()
    log(
        "start",
        argv=sys.argv[1:],
        token_file=name,
        token_sha8=digest,
        env_keys=sorted(
            k for k in os.environ if k.startswith(("ISD_", "STUB_", "CODEX_"))
        ),
        ppid=os.getppid(),
        cwd_name=Path.cwd().name,
    )
    build(args.project_id, args.agent_session).run(transport="stdio")


if __name__ == "__main__":
    main()
