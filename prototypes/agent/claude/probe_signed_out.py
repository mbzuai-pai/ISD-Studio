"""Phase 1: what `claude` does while signed out. No model call, no network call, no cost.

Run from the repository root:

    ISD_A03_TEST_HOME=... ISD_A03_SCRATCH=... ISD_A03_CLAUDE=... \\
        uv run --no-sync python -m prototypes.agent.claude.probe_signed_out

It writes raw recordings under $ISD_A03_SCRATCH/raw/ and scrubbed fixtures under
tests/fixtures/agent/claude/. Run it only while the test home is signed out: once the
owner signs in, `claude -p` makes a real model call.
"""

from __future__ import annotations

import asyncio
import json
import math
import re
import shutil
import signal
import statistics
import sys
import time
import uuid
from pathlib import Path
from typing import Any

from . import runtime
from .harness import (
    FIXTURES,
    Harness,
    collect_for,
    group_rss_sum_mb,
    jsonl,
    process_labels,
    save_fixture,
    start_client,
)
from .scrub import folder_problems
from .session_files import mint_session_files, policy_settings
from .stream_client import ClaudeProcess, ControlError, group_alive

Json = dict[str, Any]
MESSAGE_ID = "00000000-0000-4000-8000-0000000000d1"
MEMORY_METHOD = (
    "ps resident size added up over the process group: it counts pages that processes "
    "share in each of them, so it is an upper bound, not the footprint"
)


async def command_line(pid: int) -> str:
    """The process's command line as `ps` shows it (what any user on the machine sees)."""
    ps = await asyncio.create_subprocess_exec(
        "ps", "-o", "command=", "-p", str(pid), stdout=asyncio.subprocess.PIPE
    )
    out, _ = await ps.communicate()
    return out.decode().strip()


def first_line(text: str) -> str:
    lines = [line for line in text.splitlines() if line.strip()]
    return lines[0] if lines else ""


def parse_lines(text: str) -> list[Json]:
    out: list[Json] = []
    for line in text.splitlines():
        try:
            parsed = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict):
            out.append(parsed)
    return out


def stream_fixture(
    harness: Harness, name: str, client: ClaudeProcess, *extra: tuple[str, Path]
) -> None:
    scrubber = harness.scrubber(*extra)
    save_fixture(f"{name}.stream.jsonl", jsonl(scrubber, [m.line for m in client.seen]))
    if client.sent:
        save_fixture(f"{name}.stdin.jsonl", jsonl(scrubber, client.sent))
    if client.stderr_lines:
        save_fixture(f"{name}.stderr.txt", scrubber.text(client.stderr_text))


# -- a. sign-in status -------------------------------------------------------------


def record_auth(harness: Harness, results: Json) -> None:
    scrubber = harness.scrubber()
    codes: Json = {}
    for label, args in (
        ("auth-status", ["auth", "status"]),
        ("auth-status-json-flag", ["auth", "status", "--json"]),
        ("auth-status-text", ["auth", "status", "--text"]),
    ):
        code, out, err, seconds = harness.run_text(args)
        codes[label] = {
            "exit": code,
            "seconds": round(seconds, 2),
            "stderr_empty": err == "",
        }
        save_fixture(
            f"signed-out-{label}.{'txt' if label.endswith('text') else 'json'}",
            scrubber.text(out),
        )
    results["auth_status"] = codes
    exe = Path(harness.claude[0])
    status = runtime.auth_status(exe, harness.env())
    results["auth_status_parsed"] = {
        "state": status.state,
        "method": status.method,
        "subscription": status.subscription,
        "api_provider": status.api_provider,
        "exit_code": status.exit_code,
        "raw_keys": sorted(status.raw),
    }


async def record_print_attempt(harness: Harness, results: Json) -> None:
    """One `claude -p` with stream-JSON in and out while signed out."""
    spec = harness.spec(
        model=None,  # signed out nothing is billed: record the CLI's own default model
        replay_user_messages=False,
        partial_messages=False,
        setting_sources=None,
        strict_mcp_config=False,
        permission_mode="default",
    )
    client = await start_client(harness, spec, log="signed-out-print.log.jsonl")
    started = time.monotonic()
    await client.send_user("Say hello.", MESSAGE_ID)
    await client.close_stdin()
    code = await client.wait(30)
    await asyncio.sleep(0.2)
    await client.stop(2)
    stream_fixture(harness, "signed-out-print", client)
    result = next((m.raw for m in client.seen if m.type == "result"), {})
    results["print_attempt"] = {
        "exit": code,
        "seconds": round(time.monotonic() - started, 2),
        "stderr": client.stderr_text,
        "types": [[m.type, m.subtype or m.raw.get("state")] for m in client.seen],
        "result": {
            k: result.get(k)
            for k in (
                "subtype",
                "is_error",
                "terminal_reason",
                "api_error",
                "result",
                "total_cost_usd",
                "duration_ms",
            )
        },
    }


def record_no_verbose(harness: Harness, results: Json) -> None:
    args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json"]
    line = json.dumps(
        {
            "type": "user",
            "message": {"role": "user", "content": [{"type": "text", "text": "hi"}]},
        }
    )
    code, out, err, _ = harness.run_text(args, stdin=line + "\n")
    save_fixture("signed-out-no-verbose.stderr.txt", harness.scrubber().text(err))
    results["no_verbose"] = {
        "exit": code,
        "stdout_bytes": len(out),
        "stderr": err.strip(),
    }


def record_help(harness: Harness, results: Json) -> None:
    """`claude --help`, so that every claim about a flag being listed can be checked."""
    code, out, err, _ = harness.run_text(["--help"])
    save_fixture("signed-out-help.txt", harness.scrubber().text(out))
    results["help"] = {
        "exit": code,
        "lines": len(out.splitlines()),
        "stderr": err.strip(),
    }


# -- b. discovery ------------------------------------------------------------------


def record_discovery(harness: Harness, results: Json) -> None:
    exe = Path(harness.claude[0])
    cases = {
        "finder-path": runtime.discover(
            None, search_path=runtime.FINDER_PATH, env={"PATH": runtime.FINDER_PATH}
        ),
        "configured-path": runtime.discover(
            exe, search_path=runtime.FINDER_PATH, env={"PATH": runtime.FINDER_PATH}
        ),
        "path-with-install-folder": runtime.discover(
            None, search_path=harness.path(), env={"PATH": runtime.FINDER_PATH}
        ),
    }
    scrubber = harness.scrubber(
        ("claude-install", exe.resolve().parent.parent.parent.parent)
    )
    shown: Json = {}
    for label, status in cases.items():
        shown[label] = {
            "installed": status.installed,
            "executable": None
            if status.executable is None
            else scrubber.text(str(status.executable)),
            "version": status.version,
            "supported": status.supported,
            "native_binary": status.native_binary,
            "problems": status.problems,
            "candidates": [
                {"method": c.method, "where": scrubber.text(c.path), "found": c.found}
                for c in status.candidates
            ],
        }
    save_fixture("discovery.json", json.dumps(shown, indent=2))
    results["discovery"] = {
        label: {
            "installed": s["installed"],
            "version": s["version"],
            "native_binary": s["native_binary"],
        }
        for label, s in shown.items()
    }


# -- c. start-up, idle behaviour and control requests ---------------------------------


async def record_idle_control(harness: Harness, results: Json) -> None:
    """A process that has been started and told nothing."""
    spec = harness.spec(replay_user_messages=True)
    client = await start_client(harness, spec, log="signed-out-idle.log.jsonl")
    idle = await collect_for(client, 3.0)
    got: Json = {"stdout_lines_before_first_message": len(idle)}
    for label, request in (
        ("initialize", {"subtype": "initialize"}),
        ("interrupt", {"subtype": "interrupt"}),
        ("interrupt_cancel_queued", {"subtype": "interrupt", "cancel_queued": True}),
        ("mcp_status", {"subtype": "mcp_status"}),
        ("unknown_subtype", {"subtype": "no_such_request"}),
    ):
        started = time.monotonic()
        try:
            payload = await client.control(request, timeout=20)
            got[label] = {
                "ok": True,
                "seconds": round(time.monotonic() - started, 3),
                "keys": sorted(payload),
            }
            if label == "interrupt":
                got[label]["receipt"] = payload
        except (
            ControlError,
            TimeoutError,
            ConnectionError,
        ) as exc:  # unknown subtype: ControlError
            got[label] = {"ok": False, "error": str(exc)[:200]}
    initialize: Json = next(
        (
            m.raw["response"]["response"]
            for m in client.seen
            if m.raw.get("response", {}).get("response", {}).get("claude_code_version")
        ),
        {},
    )
    got["initialize_fields"] = {
        "claude_code_version": initialize.get("claude_code_version"),
        "account": initialize.get("account"),
        "current_permission_mode": initialize.get("current_permission_mode"),
        "sandbox_enabled": initialize.get("sandbox_enabled"),
        "session_state": initialize.get("session_state"),
        "model_values": [m.get("value") for m in initialize.get("models", [])],
        "model_resolved": [
            m.get("resolvedModel") for m in initialize.get("models", [])
        ],
        "effort_levels": [
            m.get("supportedEffortLevels") for m in initialize.get("models", [])
        ][:1],
        "capabilities": initialize.get("capabilities"),
    }
    closed = time.monotonic()
    await client.close_stdin()
    got["exit_after_stdin_closed"] = await client.wait(10)
    got["seconds_to_exit_after_stdin_closed"] = round(time.monotonic() - closed, 2)
    await client.stop(2)
    stream_fixture(harness, "signed-out-idle-control", client)
    results["idle_control"] = got


async def measure_start(harness: Harness, results: Json, runs: int = 20) -> None:
    """Spawn to the answer of `initialize`, and resident memory of the idle group."""
    seconds: list[float] = []
    memory: list[float] = []
    for _ in range(runs):
        started = time.monotonic()  # before the spawn, so the time includes it
        client = await start_client(harness, harness.spec())
        await client.control({"subtype": "initialize"}, timeout=30)
        seconds.append(time.monotonic() - started)
        await asyncio.sleep(0.3)
        memory.append(group_rss_sum_mb(client.pid))
        await client.stop(2)
    ordered = sorted(seconds)
    results["start_time"] = {
        "runs": runs,
        "initialize_seconds": {
            "median": round(statistics.median(ordered), 3),
            "p95_nearest_rank": round(ordered[math.ceil(0.95 * runs) - 1], 3),
            "max": round(ordered[-1], 3),
        },
        "memory_method": MEMORY_METHOD,
        "idle_group_rss_sum_mb": {
            "median": round(statistics.median(memory), 1),
            "max": max(memory),
        },
    }


async def record_signals(harness: Harness, results: Json) -> None:
    """Exit codes of an idle process for each way of ending it."""
    out: Json = {}
    ways: list[tuple[str, int | None, bool]] = [
        ("SIGINT", signal.SIGINT, False),
        ("SIGTERM", signal.SIGTERM, False),
        ("SIGHUP", signal.SIGHUP, False),
        ("SIGTERM-group", signal.SIGTERM, True),
        ("stdin-closed", None, False),
    ]
    for label, number, group in ways:
        client = await start_client(harness, harness.spec())
        await client.control({"subtype": "initialize"}, timeout=30)
        pgid = client.pid
        started = time.monotonic()
        if number is None:
            await client.close_stdin()
        else:
            client.send_signal(number, group=group)
        try:
            code: Any = await client.wait(10)
        except TimeoutError:
            code = "still running after 10 s"
        out[label] = {"exit": code, "seconds": round(time.monotonic() - started, 2)}
        await client.stop(2)
        out[label]["group_gone"] = not group_alive(pgid)
    results["signals_idle"] = out


# -- d. flags ----------------------------------------------------------------------


def flag_matrix(harness: Harness, results: Json, *, simple: bool = False) -> None:
    """Which flags this version accepts, observed through `init` and the exit code."""
    line = json.dumps(
        {
            "type": "user",
            "uuid": MESSAGE_ID,
            "message": {"role": "user", "content": [{"type": "text", "text": "hi"}]},
        }
    )
    base = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
    ]
    settings_dir = harness.scratch / "settings"
    settings_dir.mkdir(parents=True, exist_ok=True)
    sandbox_file = settings_dir / "sandbox.json"
    sandbox_file.write_text(
        json.dumps({"sandbox": {"enabled": True, "failIfUnavailable": True}})
    )
    typo_file = settings_dir / "typo.json"
    typo_file.write_text('{"permissions": {"deny": "Edit"}}')
    unknown_file = settings_dir / "unknown.json"
    unknown_file.write_text('{"permissionz": {"deny": ["Edit"]}}')
    broken_file = settings_dir / "broken.json"
    broken_file.write_text(
        '{"sandbox": {"enabled": "yes please"}, "permissions": [1,2]}'
    )
    cases: list[tuple[str, list[str]]] = [
        ("permission-mode default", ["--permission-mode", "default"]),
        ("permission-mode manual", ["--permission-mode", "manual"]),
        ("permission-mode acceptEdits", ["--permission-mode", "acceptEdits"]),
        ("permission-mode dontAsk", ["--permission-mode", "dontAsk"]),
        ("permission-mode plan", ["--permission-mode", "plan"]),
        ("permission-mode auto", ["--permission-mode", "auto"]),
        ("permission-mode invalid", ["--permission-mode", "nonsense"]),
        ("effort low", ["--effort", "low"]),
        ("effort max", ["--effort", "max"]),
        ("effort ultracode", ["--effort", "ultracode"]),
        ("effort invalid", ["--effort", "nonsense"]),
        *[(f"model {name}", ["--model", name]) for name in runtime.MODEL_ALIASES[:2]],
        ("model test model", ["--model", runtime.TEST_MODEL]),
        ("model invalid", ["--model", runtime.MODEL_ALIASES[2]]),
        ("setting-sources project,local", ["--setting-sources", "project,local"]),
        (
            "setting-sources user,project,local",
            ["--setting-sources", "user,project,local"],
        ),
        ("setting-sources empty", ["--setting-sources", ""]),
        ("setting-sources invalid", ["--setting-sources", "nonsense"]),
        ("settings sandbox file", ["--settings", str(sandbox_file)]),
        ("settings broken file", ["--settings", str(broken_file)]),
        ("settings permissions only, wrong type", ["--settings", str(typo_file)]),
        ("settings unknown key", ["--settings", str(unknown_file)]),
        ("settings invalid json string", ["--settings", "{not json"]),
        ("strict-mcp-config", ["--strict-mcp-config"]),
        ("bare", ["--bare"]),
        ("permission-prompts none", ["--permission-prompts", "none"]),
        ("permission-prompts host", ["--permission-prompts", "host"]),
        (
            "permission-prompt-tool, server absent",
            ["--permission-prompt-tool", "mcp__isd__permission_prompt"],
        ),
        ("allowedTools mcp__isd__*", ["--allowedTools", "mcp__isd__*"]),
        ("disallowedTools Edit", ["--disallowedTools", "Edit"]),
        ("add-dir", ["--add-dir", str(harness.scratch / "projects" / "outside")]),
        ("append-system-prompt", ["--append-system-prompt", "Be brief."]),
        ("session-id", ["--session-id", str(uuid.uuid4())]),
        ("session-id not a uuid", ["--session-id", "not-a-uuid"]),
        ("resume unknown id", ["--resume", str(uuid.uuid4())]),
        ("fork-session without resume", ["--fork-session"]),
        ("no-session-persistence", ["--no-session-persistence"]),
        ("include-hook-events", ["--include-hook-events"]),
        ("max-turns", ["--max-turns", "1"]),
        ("max-budget-usd", ["--max-budget-usd", "0.01"]),
        ("replay-user-messages", ["--replay-user-messages"]),
        ("include-partial-messages", ["--include-partial-messages"]),
        ("unknown flag", ["--no-such-flag"]),
    ]
    suffix = "-simple" if simple else ""
    only = {
        "permission-mode default",
        "permission-mode acceptEdits",
        "permission-mode dontAsk",
        "settings sandbox file",
        "permission-prompt-tool, server absent",
        "resume unknown id",
    }
    environment = {"CLAUDE_CODE_SIMPLE": "1"} if simple else None
    rows: list[Json] = []
    for label, extra in cases:
        if simple and label not in only:
            continue
        code, out, err, _ = harness.run_text(
            base + extra, stdin=line + "\n", timeout=60, extra=environment
        )
        messages = parse_lines(out)
        init = next((m for m in messages if m.get("subtype") == "init"), None)
        result = next((m for m in messages if m.get("type") == "result"), {})
        row: Json = {
            "case": label,
            "exit": code,
            "init": init is not None,
            "result": result.get("result"),
            "stderr": first_line(err),
        }
        if init:
            row.update(
                permissionMode=init.get("permissionMode"),
                model=init.get("model"),
                sandbox_enabled=init.get("sandbox_enabled"),
                apiKeySource=init.get("apiKeySource"),
                # Tools of the CLI itself only; a count of anything the owner set up (skills,
                # plugins, commands, servers) says how they work, so only "any" is kept.
                builtin_tools=len(
                    [t for t in init.get("tools", []) if not t.startswith("mcp__")]
                ),
                any_skills=bool(init.get("skills")),
                any_plugins=bool(init.get("plugins")),
                any_slash_commands=bool(init.get("slash_commands")),
            )
        rows.append(row)
    scrubber = harness.scrubber()
    save_fixture(
        f"signed-out-flags{suffix}.json", scrubber.text(json.dumps(rows, indent=2))
    )
    results[f"flags{suffix}"] = rows


# -- e. MCP, token file, settings ----------------------------------------------------


async def record_mcp(harness: Harness, results: Json, *, simple: bool = False) -> None:
    """Start with an owner-only MCP configuration, the stand-in server and a prompt tool."""
    suffix = "-simple" if simple else ""
    environment = {"CLAUDE_CODE_SIMPLE": "1"} if simple else None
    folder = harness.scratch / "token-dir"
    answers = harness.scratch / "answers"
    answers.mkdir(parents=True, exist_ok=True)
    log = harness.scratch / "raw" / f"standin{suffix}.log.jsonl"
    log.unlink(missing_ok=True)
    settings, mode = policy_settings(
        "ask", project_root=harness.project, token_dir=folder
    )
    files = mint_session_files(
        folder,
        session=f"s-signed-out{suffix}",
        project_id="p1",
        standin_command=[
            sys.executable,
            str(Path(__file__).parent / "isd_standin_server.py"),
        ],
        standin_env={
            "ISD_STANDIN_LOG": str(log),
            "ISD_STANDIN_ANSWER_DIR": str(answers),
        },
        settings=settings,
    )
    spec = harness.spec(
        permission_mode=mode,
        settings_file=files.settings,
        mcp_config=files.mcp_config,
        strict_mcp_config=True,
        allowed_tools=["mcp__isd__*"],
        permission_prompt_tool="mcp__isd__permission_prompt",
    )
    client = await start_client(
        harness, spec, log=f"signed-out-mcp{suffix}.log.jsonl", extra_env=environment
    )
    seen: Json = {}
    # Does the MCP server start before the first message, and when does it connect?
    for attempt in range(40):
        status = await client.control({"subtype": "mcp_status"}, timeout=20)
        servers = status.get("mcpServers", [])
        if servers and servers[0].get("status") not in ("pending", None):
            seen["mcp_status_after_seconds"] = round(attempt * 0.25, 2)
            seen["mcp_status"] = servers
            break
        await asyncio.sleep(0.25)
    seen["claude_command_line"] = await command_line(client.pid)
    seen["claude_argv_has_token_file"] = (
        str(files.token_file) in seen["claude_command_line"]
    )
    seen["claude_argv_has_token"] = files.token in seen["claude_command_line"]
    seen["claude_argv_has_mcp_config_path"] = (
        str(files.mcp_config) in seen["claude_command_line"]
    )
    seen["group_members"] = process_labels(client.pid, client.pid)
    seen["group_rss_sum_mb"] = group_rss_sum_mb(client.pid)
    seen["memory_method"] = MEMORY_METHOD
    await client.send_user("Say hello.", MESSAGE_ID)
    await client.close_stdin()
    await client.wait(30)
    await client.stop(2)
    init = next((m.raw for m in client.seen if m.subtype == "init"), {})
    seen["init"] = {
        "mcp_servers": init.get("mcp_servers"),
        "mcp_tools": [t for t in init.get("tools", []) if str(t).startswith("mcp__")],
        "permissionMode": init.get("permissionMode"),
        "sandbox_enabled": init.get("sandbox_enabled"),
    }
    stream_fixture(harness, f"signed-out-mcp{suffix}", client, ("token-dir", folder))
    scrubber = harness.scrubber(("token-dir", folder))
    entries = (
        [json.loads(line) for line in log.read_text().splitlines()]
        if log.exists()
        else []
    )
    for entry in entries:
        entry.pop("at", None)
    seen["standin_log"] = entries
    save_fixture(
        f"signed-out-mcp{suffix}.standin.log.jsonl",
        jsonl(scrubber, [json.dumps(e) for e in entries]),
    )
    seen["token_file_owner_only"] = oct(files.token_file.stat().st_mode & 0o777)
    seen["config_file_owner_only"] = oct(files.mcp_config.stat().st_mode & 0o777)
    results[f"mcp_standin{suffix}"] = seen


async def record_project_mcp(harness: Harness, results: Json) -> None:
    """A project `.mcp.json` server under `-p`, with and without `--strict-mcp-config`."""
    folder = harness.scratch / "projects" / "with-mcp"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / ".mcp.json").write_text(
        json.dumps(
            {
                "mcpServers": {
                    "project-server": {
                        "type": "stdio",
                        "command": sys.executable,
                        "args": [
                            str(Path(__file__).parent / "isd_standin_server.py"),
                            "--project-id",
                            "p2",
                            "--agent-session",
                            "from-project-file",
                        ],
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    session = mint_session_files(
        harness.scratch / "token-dir",
        session="s-strict",
        project_id="p1",
        standin_command=[
            sys.executable,
            str(Path(__file__).parent / "isd_standin_server.py"),
        ],
        standin_env={},
        settings={},
    )
    seen: Json = {}
    for label, strict, sources in (
        ("not-strict", False, "project,local"),
        ("strict", True, "project,local"),
        ("not-strict-user-sources", False, "user,project,local"),
    ):
        spec = harness.spec(
            mcp_config=session.mcp_config,
            strict_mcp_config=strict,
            setting_sources=sources,
        )
        spec.cwd = folder
        client = await start_client(harness, spec)
        servers: list[Json] = []
        for _ in range(40):
            status = await client.control({"subtype": "mcp_status"}, timeout=20)
            servers = status.get("mcpServers", [])
            if servers and all(s.get("status") != "pending" for s in servers):
                break
            await asyncio.sleep(0.25)
        seen[label] = sorted(
            (str(s["name"]), str(s["status"]), str(s.get("scope"))) for s in servers
        )
        await client.stop(2)
    save_fixture("signed-out-strict-mcp.json", json.dumps(seen, indent=2))
    results["strict_mcp"] = seen


async def record_home_writes(harness: Harness, results: Json) -> None:
    """What `claude` writes under HOME when a sandbox starts, seen from an empty HOME."""
    fresh = harness.scratch / "home-writes"
    if fresh.exists():
        shutil.rmtree(fresh)  # a folder this script made, under the scratch folder
    fresh.mkdir(parents=True)
    settings, mode = policy_settings(
        "ask", project_root=harness.project, token_dir=harness.scratch / "token-dir"
    )
    files = mint_session_files(
        harness.scratch / "token-dir",
        session="s-home",
        project_id="p1",
        standin_command=[
            sys.executable,
            str(Path(__file__).parent / "isd_standin_server.py"),
        ],
        standin_env={},
        settings=settings,
    )
    spec = harness.spec(
        permission_mode=mode,
        settings_file=files.settings,
        mcp_config=files.mcp_config,
        strict_mcp_config=True,
    )
    client = await start_client(harness, spec, home=fresh)
    await client.control({"subtype": "initialize"}, timeout=30)
    await client.send_user("Say hello.", MESSAGE_ID)
    await client.close_stdin()
    await client.wait(30)
    await client.stop(2)
    entries = sorted(
        item.relative_to(fresh).as_posix() + ("/" if item.is_dir() else "")
        for item in fresh.rglob("*")
        if len(item.relative_to(fresh).parts) <= 3
    )
    # File names that carry a time (npm's logs) are not evidence of anything.
    entries = [
        re.sub(r"/\d{4}-\d\d-\d\dT[^/]*$", "/<timestamped file>", e) for e in entries
    ]
    results["home_writes"] = {
        "claim": "with CLAUDE_CONFIG_DIR set, claude still writes under HOME",
        "sandbox_in_settings": True,
        "created_under_empty_home": sorted(set(entries)),
    }


def save_results(harness: Harness, results: Json) -> None:
    """Keep the measurements and observations behind the report as a scrubbed fixture."""
    kept = {
        key: value
        for key, value in results.items()
        if key not in ("flags", "flags-simple", "idle_control")
    }
    save_fixture(
        "signed-out-results.json",
        json.dumps(harness.scrubber().data(kept), indent=2),
    )


def check_identity() -> None:
    """Run the same check as the tests over what was just written, on this machine.

    The user, host and home checks use values read from the machine that runs them, so
    only here, on the recording machine, can they catch that machine's own names.
    """
    problems = folder_problems(FIXTURES)
    if problems:
        for name, found in problems.items():
            print(f"LEAK {name}: {'; '.join(found)}")
        raise SystemExit(1)
    print("identity check: no recording names this machine, its folders or an account")


async def main() -> None:
    harness = Harness.from_environment()
    # Whether any was set says whether the drop mattered; how many says how this
    # machine's shell is set up.
    results: Json = {
        "inherited_claude_variables_dropped": bool(runtime.inherited_claude_variables())
    }
    version = runtime.discover(Path(harness.claude[0]), env=harness.env())
    results["version"] = version.version
    auth = runtime.auth_status(Path(harness.claude[0]), harness.env())
    if auth.state != "signed-out":
        raise SystemExit(
            "The test home is signed in. This script is for the signed-out state only."
        )
    record_auth(harness, results)
    record_discovery(harness, results)
    record_no_verbose(harness, results)
    record_help(harness, results)
    await record_print_attempt(harness, results)
    await record_idle_control(harness, results)
    await record_mcp(harness, results)
    await record_mcp(harness, results, simple=True)
    await record_project_mcp(harness, results)
    await record_home_writes(harness, results)
    await record_signals(harness, results)
    await measure_start(harness, results)
    flag_matrix(harness, results)
    flag_matrix(harness, results, simple=True)
    harness.raw("signed-out-results.json").write_text(
        json.dumps(results, indent=2), encoding="utf-8"
    )
    save_results(harness, results)
    check_identity()
    print(json.dumps(results, indent=2)[:6000])


if __name__ == "__main__":
    asyncio.run(main())
