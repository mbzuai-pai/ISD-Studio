"""A stand-in for ISD's MCP server (the real v2 server does not exist yet).

Claude Code starts it from an owner-only `--mcp-config` file. It does what ADR 0002 and
ADR 0003 say the real one will: read the session token from the file named in
`ISD_STUDIO_SESSION_TOKEN_FILE`, check `--project-id` and `--agent-session`, and offer a
`permission_prompt` tool for `--permission-prompt-tool`. It also offers a tool with a dot
in its name and a tool that sleeps. It logs what reached it, and never the token itself.

Run by Claude Code, not by hand: see README.md.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import signal
import stat
import sys
import time
from pathlib import Path
from typing import Any

from mcp.server import MCPServer
from mcp.server.mcpserver import Context

TOKEN_FILE_VAR = "ISD_STUDIO_SESSION_TOKEN_FILE"
LOG_VAR = "ISD_STANDIN_LOG"
ANSWER_DIR_VAR = "ISD_STANDIN_ANSWER_DIR"
PROGRESS_VAR = "ISD_STANDIN_PROGRESS_SECONDS"
WAIT_VAR = "ISD_STANDIN_WAIT_SECONDS"

_log_path: Path | None = None
_token: str | None = None


def log(event: str, **fields: Any) -> None:
    """Append one JSON line. Values are never the token."""
    if _log_path is None:
        return
    line = {"at": round(time.time(), 3), "pid": os.getpid(), "event": event, **fields}
    with _log_path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(line, default=str) + "\n")


def load_token(args: argparse.Namespace) -> dict[str, Any]:
    """Read the token file; return only facts about it (never its content)."""
    global _token
    named = os.environ.get(TOKEN_FILE_VAR)
    facts: dict[str, Any] = {"token_file_var_set": named is not None}
    if not named:
        return facts
    path = Path(named)
    try:
        info = path.stat()
        text = path.read_text(encoding="utf-8").strip()
    except OSError as exc:
        facts["token_read_error"] = type(exc).__name__
        return facts
    _token = text
    facts.update(
        token_read=True,
        token_length=len(text),
        token_sha256_prefix=hashlib.sha256(text.encode()).hexdigest()[:8],
        token_file_mode=oct(stat.S_IMODE(info.st_mode)),
        # The token must not be in this process's environment or arguments.
        token_in_environment=any(value == text for value in os.environ.values()),
        token_path_in_argv=any(named in argument for argument in sys.argv),
        token_in_argv=any(text in argument for argument in sys.argv),
    )
    return facts


def build_server(args: argparse.Namespace) -> MCPServer:
    server = MCPServer("isd-standin")
    progress_every = float(os.environ.get(PROGRESS_VAR, "0") or 0)
    counter = {"prompts": 0}

    def client_info(ctx: Context[Any, Any]) -> dict[str, Any]:
        params = getattr(ctx.request_context.session, "client_params", None)
        info = getattr(params, "client_info", None) or getattr(
            params, "clientInfo", None
        )
        return {
            "name": getattr(info, "name", None),
            "version": getattr(info, "version", None),
        }

    @server.tool(name="workspace_state", structured_output=False)
    async def workspace_state(ctx: Context[Any, Any]) -> str:
        """Report that the stand-in is running for one session (underscore name)."""
        log("tool_call", tool="workspace_state", client=client_info(ctx))
        return json.dumps(
            {
                "project_id": args.project_id,
                "agent_session": args.agent_session,
                "token_ok": _token is not None,
            }
        )

    @server.tool(name="workspace.get", structured_output=False)
    async def workspace_get_dotted(ref: str) -> str:
        """A tool with a dot in its name, to see how Claude Code names and calls it."""
        log("tool_call", tool="workspace.get", ref=ref)
        return f"resolved {ref}"

    @server.tool(name="workspace_slow", structured_output=False)
    async def workspace_slow(ctx: Context[Any, Any], seconds: float = 75.0) -> str:
        """Sleep for `seconds` (more than 60 s by default), with progress if configured."""
        log("slow_start", seconds=seconds, progress_every=progress_every)
        started = time.monotonic()
        try:
            while True:
                left = seconds - (time.monotonic() - started)
                if left <= 0:
                    break
                step = min(left, progress_every) if progress_every > 0 else left
                await asyncio.sleep(step)
                if progress_every > 0 and left > step:
                    await ctx.report_progress(
                        time.monotonic() - started, seconds, "waiting"
                    )
                    log("slow_progress", elapsed=round(time.monotonic() - started, 2))
        except asyncio.CancelledError:
            log("slow_cancelled", elapsed=round(time.monotonic() - started, 2))
            raise
        log("slow_end", elapsed=round(time.monotonic() - started, 2))
        return f"slept {seconds}"

    @server.tool(name="permission_prompt", structured_output=False)
    async def permission_prompt(
        ctx: Context[Any, Any],
        tool_name: str,
        input: dict[str, Any],
        tool_use_id: str | None = None,
    ) -> str:
        """For `--permission-prompt-tool`: ask the harness (the service stand-in)."""
        counter["prompts"] += 1
        request_id = f"{os.getpid()}-{counter['prompts']}"
        request = {
            "id": request_id,
            "tool_name": tool_name,
            "input": input,
            "tool_use_id": tool_use_id,
        }
        log("permission_request", **request)
        answer = await ask_harness(ctx, request, progress_every)
        log("permission_answer", id=request_id, answer=answer)
        # One text block and no structured content, as the documentation asks.
        return json.dumps(answer)

    return server


async def ask_harness(
    ctx: Context[Any, Any], request: dict[str, Any], progress_every: float
) -> dict[str, Any]:
    """Hand a request to the harness through the answer folder; deny if nobody answers."""
    folder = os.environ.get(ANSWER_DIR_VAR)
    deny = {"behavior": "deny", "message": "No harness answered the request."}
    if not folder:
        return deny
    base = Path(folder)
    request_file = base / f"{request['id']}.request.json"
    answer_file = base / f"{request['id']}.answer.json"
    request_file.write_text(json.dumps(request), encoding="utf-8")
    limit = float(os.environ.get(WAIT_VAR, "0") or 0)  # 0: wait for as long as it takes
    started = time.monotonic()
    last_progress = started
    try:
        while not answer_file.exists():
            if limit and time.monotonic() - started > limit:
                return deny
            await asyncio.sleep(0.05)
            now = time.monotonic()
            if progress_every > 0 and now - last_progress >= progress_every:
                last_progress = now
                await ctx.report_progress(now - started, None, "waiting for the person")
                log(
                    "permission_progress",
                    id=request["id"],
                    waited=round(now - started, 1),
                )
        decided: dict[str, Any] = json.loads(answer_file.read_text(encoding="utf-8"))
        return decided
    except asyncio.CancelledError:
        log(
            "permission_cancelled",
            id=request["id"],
            waited=round(time.monotonic() - started, 1),
        )
        raise


def main() -> None:
    global _log_path
    parser = argparse.ArgumentParser()
    parser.add_argument("--project-id", required=True)
    parser.add_argument("--agent-session", required=True)
    args = parser.parse_args()
    named_log = os.environ.get(LOG_VAR)
    _log_path = Path(named_log) if named_log else None

    def on_signal(number: int, _frame: Any) -> None:
        log("signal", name=signal.Signals(number).name)
        os._exit(128 + number)

    for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(number, on_signal)

    facts = load_token(args)
    log(
        "start",
        project_id=args.project_id,
        agent_session=args.agent_session,
        argv_length=len(sys.argv),
        # Names only: which variables Claude Code passed on to its MCP servers.
        environment_names=sorted(os.environ),
        ppid=os.getppid(),
        **facts,
    )
    server = build_server(args)
    try:
        server.run(transport="stdio")
    finally:
        log("exit")


if __name__ == "__main__":
    main()
