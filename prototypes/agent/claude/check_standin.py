"""Check the stand-in MCP server on its own, with the MCP SDK's client. No model.

This tests the part of the harness that Claude Code will call: the token file is read,
the dotted tool is listed, `permission_prompt` returns one text block and no structured
content, the sleeping tool outlasts 60 s and reports progress, and a cancelled prompt
is logged. Run from the repository root:

    uv run --no-sync python -m prototypes.agent.claude.check_standin [--long] [--record]

`--record` saves the results, scrubbed, as a fixture.
"""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from mcp import Client, StdioServerParameters

from .broker import PromptBroker, allow, deny
from .harness import record_checks
from .session_files import mint_session_files

Json = dict[str, Any]
HERE = Path(__file__).parent
failures: list[str] = []
recorded: list[Json] = []


def check(name: str, ok: bool, detail: object = "") -> None:
    print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail != "" else ""))
    recorded.append({"name": name, "passed": ok, "detail": str(detail)})
    if not ok:
        failures.append(name)


async def main(long_run: bool) -> int:
    with tempfile.TemporaryDirectory() as raw:
        base = Path(raw)
        log = base / "standin.log.jsonl"
        answers = base / "answers"
        files = mint_session_files(
            base / "run",
            session="s1",
            project_id="p1",
            standin_command=[sys.executable, str(HERE / "isd_standin_server.py")],
            standin_env={
                "ISD_STANDIN_LOG": str(log),
                "ISD_STANDIN_ANSWER_DIR": str(answers),
                "ISD_STANDIN_PROGRESS_SECONDS": "1",
            },
            settings={},
        )
        entry = json.loads(files.mcp_config.read_text())["mcpServers"]["isd"]
        params = StdioServerParameters(
            command=entry["command"], args=entry["args"], env=entry["env"]
        )
        broker = PromptBroker(answers, decide=deny)
        broker.start()
        async with Client(params) as client:
            tools = {tool.name for tool in (await client.list_tools()).tools}
            check(
                "tools listed, dot kept in the name",
                tools
                >= {
                    "workspace_state",
                    "workspace.get",
                    "workspace_slow",
                    "permission_prompt",
                },
                sorted(tools),
            )
            state = await client.call_tool("workspace_state", {})
            check("token file read", '"token_ok": true' in state.content[0].text)  # type: ignore[union-attr]
            dotted = await client.call_tool("workspace.get", {"ref": "isd://p1/"})
            check("tool with a dot in its name runs", not dotted.is_error)

            prompt_args = {
                "tool_name": "Write",
                "input": {"file_path": "a.txt"},
                "tool_use_id": "t1",
            }
            denied = await client.call_tool("permission_prompt", prompt_args)
            body = json.loads(denied.content[0].text)  # type: ignore[union-attr]
            check("prompt: deny", body["behavior"] == "deny", body)
            check(
                "prompt: one text block, no structured content",
                len(denied.content) == 1 and denied.structured_content is None,
            )
            broker.decide = allow
            allowed = await client.call_tool("permission_prompt", prompt_args)
            body = json.loads(allowed.content[0].text)  # type: ignore[union-attr]
            check(
                "prompt: allow with updatedInput",
                body.get("updatedInput") == prompt_args["input"],
            )

            steps: list[float] = []

            async def on_progress(
                progress: float, total: float | None, message: str | None
            ) -> None:
                steps.append(progress)

            seconds = 65.0 if long_run else 3.5
            began = time.monotonic()
            slow = await client.call_tool(
                "workspace_slow",
                {"seconds": seconds},
                read_timeout_seconds=None,
                progress_callback=on_progress,
            )
            took = time.monotonic() - began
            check(
                f"sleeping tool ran {seconds:.0f} s",
                not slow.is_error and took >= seconds,
                round(took, 1),
            )
            check(
                "progress notifications arrived",
                len(steps) >= int(seconds) - 1,
                len(steps),
            )

            broker.decide = lambda _request: None  # leave the next prompt pending
            pending = asyncio.create_task(
                client.call_tool("permission_prompt", prompt_args)
            )
            await asyncio.sleep(1.5)
            pending.cancel()
            await asyncio.sleep(0.5)
        await broker.stop()
        events = [json.loads(line)["event"] for line in log.read_text().splitlines()]
        check(
            "start, requests and the cancelled prompt are logged",
            {"start", "permission_request", "permission_answer"} <= set(events),
            sorted(set(events)),
        )
        start = json.loads(log.read_text().splitlines()[0])
        check(
            "token is not in the server's environment or arguments",
            not start["token_in_environment"]
            and not start["token_in_argv"]
            and not start["token_path_in_argv"],
        )
    if "--record" in sys.argv:
        record_checks(
            "standin-server-results.json",
            "check_standin: the stand-in MCP server alone, with the MCP client; "
            "no claude process and no model",
            recorded,
            {"long_run": long_run},
        )
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main("--long" in sys.argv)))
