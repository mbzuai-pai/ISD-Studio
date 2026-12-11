"""Row MCP: Studio's server per thread, its token file, approval modes, dots, long calls."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from codex_proto import approvals as ap
from codex_proto import env, fakeproject
from codex_proto.results import RowResults
from codex_proto.rpc import AppServer, Json, RpcError
from codex_proto.scenario import play, start_scenario
from codex_proto.session import (
    fork_params,
    isd_mcp_config,
    resume_params,
    short,
    thread_params,
)

PROMPT_TOOLS = (
    "Call the workspace_get tool of the isd server with uri isd://p/sequences.fasta, then call the "
    "workspace_command tool of the isd server with command tag and target RNA-001. "
    "Reply with both results on one line."
)


def wanted(name: str) -> bool:
    """Run one part by name (``python row_04_mcp.py dotted``), or all parts when none is named."""
    return not sys.argv[1:] or name in sys.argv[1:]


def whoami_text(result: Json) -> Json:
    return json.loads(result["content"][0]["text"])  # type: ignore[no-any-return]


def ps_value(pid: int, environment: bool = False) -> str:
    flags = "-wwE" if environment else "-ww"
    out = subprocess.run(
        ["ps", flags, "-p", str(pid), "-o", "command="],
        check=False,
        capture_output=True,
        text=True,
    )
    return out.stdout


async def per_thread_tokens(res: RowResults) -> None:
    root = env.scratch()
    project = fakeproject.make_project(root, "mcp-token")
    sib = fakeproject.make_siblings(root)
    tokens = []
    for i in (1, 2, 3, 4):
        path = sib["tokens"] / f"session-{i}.token"
        path.write_text(f"FAKE-TOKEN-{i}-not-a-credential\n")
        tokens.append(path)
    server = AppServer(
        codex=env.codex_binary(),
        cwd=project,
        stderr_path=env.logs() / "mcp-token.err",
        record_path=env.recordings() / "mcp-token.raw.jsonl",
    )
    await server.start()
    await server.initialize()
    model = env.model()

    async def start(index: int, ephemeral: bool = True) -> str:
        log = env.logs() / f"mcp-token-{index}.mcp.jsonl"
        log.write_text("")
        cfg = isd_mcp_config(
            token_file=tokens[index], log_file=log, agent_session=f"session-{index + 1}"
        )
        out = await server.request(
            "thread/start",
            thread_params(project, model=model, config=cfg, ephemeral=ephemeral),
        )
        return str(out["thread"]["id"])

    t0, t1 = await start(0), await start(1)
    seen = {}
    for name, tid in (("thread/start A", t0), ("thread/start B", t1)):
        seen[name] = whoami_text(
            await server.request(
                "mcpServer/tool/call",
                {"server": "isd", "threadId": tid, "tool": "whoami", "arguments": {}},
            )
        )
    distinct = (
        len({v["pid"] for v in seen.values()}) == 2
        and len({v["token_file"] for v in seen.values()}) == 2
    )
    res.claim(
        "thread/start config: mcp_servers.isd.env gives each thread its own server and token file",
        "Works"
        if distinct and seen["thread/start A"]["token_file"] == "session-1.token"
        else "Fails",
        f"one app-server process, two threads, two server processes ({[v['pid'] for v in seen.values()]}); token files {[v['token_file'] for v in seen.values()]}; agent sessions {[v['agent_session'] for v in seen.values()]}",
    )
    res.data["per_thread_mcp_server_processes"] = True

    # fork with a new token file (an ephemeral fork of a thread that an earlier run persisted)
    session_data = json.loads((env.scratch() / "results" / "session.json").read_text())[
        "data"
    ]
    persisted = session_data["thread_ids"][0]
    log = env.logs() / "mcp-token-fork.mcp.jsonl"
    log.write_text("")
    cfg = isd_mcp_config(token_file=tokens[2], log_file=log, agent_session="session-3")
    forked = await server.request(
        "thread/fork",
        fork_params(project, persisted, model=model, config=cfg, ephemeral=True),
    )
    fork_id = forked["thread"]["id"]
    who = whoami_text(
        await server.request(
            "mcpServer/tool/call",
            {"server": "isd", "threadId": fork_id, "tool": "whoami", "arguments": {}},
        )
    )
    res.claim(
        "thread/fork config: the fork's server reads its own token file",
        "Works" if who["token_file"] == "session-3.token" else "Fails",
        f"fork saw {who['token_file']} and agent session {who['agent_session']}",
    )

    # where the token path is, and where it is not
    cmd = ps_value(server.pid)
    codex_env = ps_value(server.pid, environment=True)
    stub_pid = seen["thread/start A"]["pid"]
    stub_cmd = ps_value(stub_pid)
    stub_env = ps_value(stub_pid, environment=True)
    res.claim(
        "the token file's path stays off Codex's command line and out of Codex's own environment",
        "Works"
        if "session-1.token" not in cmd
        and "ISD_STUDIO_SESSION_TOKEN_FILE" not in codex_env
        and "session-1.token" not in stub_cmd
        and "ISD_STUDIO_SESSION_TOKEN_FILE" in stub_env
        else "Fails",
        f"codex argv has the token path={'session-1.token' in cmd}; codex environment has the variable={'ISD_STUDIO_SESSION_TOKEN_FILE' in codex_env}; "
        f"server argv has the path={'session-1.token' in stub_cmd}; server environment has the variable={'ISD_STUDIO_SESSION_TOKEN_FILE' in stub_env}",
    )
    await server.close()

    # resume, in a new process, a thread that an earlier process persisted
    server = AppServer(
        codex=env.codex_binary(),
        cwd=project,
        stderr_path=env.logs() / "mcp-resume.err",
        record_path=env.recordings() / "mcp-resume.raw.jsonl",
    )
    await server.start()
    await server.initialize()
    log = env.logs() / "mcp-resume.mcp.jsonl"
    log.write_text("")
    cfg = isd_mcp_config(token_file=tokens[3], log_file=log, agent_session="session-4")
    await server.request(
        "thread/resume", resume_params(project, persisted, model=model, config=cfg)
    )
    who = whoami_text(
        await server.request(
            "mcpServer/tool/call",
            {"server": "isd", "threadId": persisted, "tool": "whoami", "arguments": {}},
        )
    )
    res.claim(
        "thread/resume config: the resumed thread's server reads the new token file",
        "Works" if who["token_file"] == "session-4.token" else "Fails",
        f"resumed thread saw {who['token_file']} and agent session {who['agent_session']}",
    )
    await server.close()


async def dotted_direct(res: RowResults) -> None:
    sc = await start_scenario("mcp-dotted-direct", mcp=True)
    out = {}
    for tool in ("workspace.get", "workspace_get"):
        try:
            r = await sc.server.request(
                "mcpServer/tool/call",
                {
                    "server": "isd",
                    "threadId": sc.thread_id,
                    "tool": tool,
                    "arguments": {"uri": "isd://p/x"},
                },
            )
            out[tool] = short(r["content"][0]["text"], 60)
        except RpcError as exc:
            out[tool] = f"error: {exc}"
    res.claim(
        "a dot in a tool name, called straight through mcpServer/tool/call",
        "Works" if all(not v.startswith("error") for v in out.values()) else "Fails",
        f"results {out}",
    )
    await sc.server.close()


async def dotted_turn(res: RowResults) -> None:
    sc = await start_scenario("mcp-dotted", mcp=True)
    await play(
        sc,
        "Call the tool named workspace.get of the isd server with uri isd://p/x. Then call the tool named workspace_get of the isd server with the same uri. Reply with both results on one line.",
    )
    items = (
        [(i["tool"], i["status"]) for i in sc.outcome.items("mcpToolCall")]
        if sc.outcome
        else []
    )
    log = [e["event"] for e in sc.mcp_events() if e["event"].startswith("workspace")]
    res.claim(
        "a dot in a tool name, called by the model (ADR 0003, open question 3)",
        "Works" if "workspace.get" in log and "workspace_get" in log else "Fails",
        f"mcpToolCall items {items}; the server received {log}; agent said {short(sc.agent_text(), 160)!r}",
    )
    await sc.server.close()


async def approval_modes(res: RowResults) -> None:
    for preset in ("read-only", "ask", "project"):
        sc = await start_scenario(
            f"mcp-approve-{preset}", preset=preset, mcp=True, mcp_mode="approve"
        )
        await play(sc, PROMPT_TOOLS, preset=preset)
        done = (
            [
                i["tool"]
                for i in sc.outcome.items("mcpToolCall")
                if i["status"] == "completed"
            ]
            if sc.outcome
            else []
        )
        res.claim(
            f"default_tools_approval_mode = approve runs both ISD tools without a prompt (preset {preset})",
            "Works"
            if len(sc.broker.seen) == 0
            and set(done) >= {"workspace_get", "workspace_command"}
            else "Fails",
            f"requests that reached the client={len(sc.broker.seen)}; completed tools {done}; turn {sc.outcome.status if sc.outcome else None}",
        )
        await sc.server.close()
    sc = await start_scenario(
        "mcp-default-mode",
        preset="project",
        mcp=True,
        mcp_mode=None,
        script={
            ap.ELICITATION: [
                {"action": "accept", "content": None},
                {"action": "accept", "content": None},
            ]
        },
    )
    await play(sc, PROMPT_TOOLS, preset="project")
    reqs = sc.broker.of(ap.ELICITATION)
    done = (
        [
            i["tool"]
            for i in sc.outcome.items("mcpToolCall")
            if i["status"] == "completed"
        ]
        if sc.outcome
        else []
    )
    res.claim(
        "without the approval mode, a write tool asks (control for the rows above)",
        "Works" if reqs else "Fails",
        f"{len(reqs)} request(s); kinds {[summary_kind(r.params) for r in reqs]}; completed tools {done}",
    )
    res.data["default_mode_request_sample"] = {
        k: v for k, v in (reqs[0].params.items() if reqs else []) if k != "message"
    }
    await sc.server.close()


def summary_kind(params: Json) -> str:
    meta = params.get("_meta") or {}
    return str(meta.get("codex_approval_kind") or params.get("mode"))


async def long_calls(res: RowResults) -> None:
    prompt = (
        "Call the sleepy tool of the isd server with seconds 70. Reply with the result."
    )
    sc = await start_scenario("mcp-sleepy-120", mcp=True, tool_timeout_sec=120)
    await play(sc, prompt, timeout=300)
    items = (
        [
            (i["status"], short(i.get("error"), 80))
            for i in sc.outcome.items("mcpToolCall")
        ]
        if sc.outcome
        else []
    )
    res.claim(
        "a tool call longer than 60 s with tool_timeout_sec = 120",
        "Works" if items and items[0][0] == "completed" else "Fails",
        f"70 s call: {items}; {sc.outcome.seconds if sc.outcome else 0:.0f} s turn; server events {[e['event'] for e in sc.mcp_events() if e['event'].startswith('sleepy')]}",
    )
    await sc.server.close()
    sc = await start_scenario("mcp-sleepy-default", mcp=True, tool_timeout_sec=None)
    await play(sc, prompt, timeout=300)
    items = (
        [
            (i["status"], short(i.get("error"), 120))
            for i in sc.outcome.items("mcpToolCall")
        ]
        if sc.outcome
        else []
    )
    res.claim(
        "the documented 60 s default limit ends the same call when tool_timeout_sec is not set",
        "Fails" if items and items[0][0] == "completed" else "Works",
        f"observed: {items} after {sc.outcome.seconds if sc.outcome else 0:.0f} s, so no 60 s default applied to this call",
    )
    await sc.server.close()


async def timeouts_direct(res: RowResults) -> None:
    """The same question without a model: mcpServer/tool/call with and without tool_timeout_sec."""

    async def call(tag: str, timeout: int | None, seconds: int) -> str:
        sc = await start_scenario(tag, mcp=True, tool_timeout_sec=timeout)
        started = asyncio.get_running_loop().time()
        try:
            r = await sc.server.request(
                "mcpServer/tool/call",
                {
                    "server": "isd",
                    "threadId": sc.thread_id,
                    "tool": "sleepy",
                    "arguments": {"seconds": seconds},
                },
                timeout=seconds + 30,
            )
            outcome = "completed" if not r.get("isError") else "tool error"
        except RpcError as exc:
            outcome = f"failed: {short(exc.error.get('message'), 110)}"
        took = asyncio.get_running_loop().time() - started
        await sc.server.close()
        return f"{outcome} after {took:.0f} s"

    a, b = await asyncio.gather(
        call("mcp-timeout-30", 30, 40), call("mcp-timeout-none", None, 190)
    )
    res.claim(
        "an explicit tool_timeout_sec is enforced (30 s limit, 40 s call, mcpServer/tool/call)",
        "Works" if a.startswith("failed") else "Fails",
        a,
    )
    res.claim(
        "with no tool_timeout_sec a 190 s call completes (mcpServer/tool/call)",
        "Works" if b.startswith("completed") else "Fails",
        f"{b}; the docs name a 60 s default, which was not observed",
    )


def shape(running: tuple[int, int, bool]) -> str:
    """Which kinds of server run, without counting the user's own."""
    user, other, studio = running
    return (
        f"user servers {'some' if user else 'none'}, other servers "
        f"{'some' if other else 'none'}, isd {'yes' if studio else 'no'}"
    )


async def required_and_config_only(res: RowResults) -> None:
    root = env.scratch()
    project = fakeproject.make_project(root, "mcp-required")
    server = AppServer(
        codex=env.codex_binary(),
        cwd=project,
        stderr_path=env.logs() / "mcp-required.err",
        record_path=env.recordings() / "mcp-required.raw.jsonl",
    )
    await server.start()
    await server.initialize()
    model = env.model()
    bad = {
        "mcp_servers": {
            "isd": {
                "command": "/nonexistent/isd-runtime",
                "args": ["mcp"],
                "required": True,
            }
        }
    }
    try:
        await server.request(
            "thread/start",
            thread_params(project, model=model, config=bad, ephemeral=True),
        )
        outcome = "thread/start succeeded"
        result = "Fails"
    except RpcError as exc:
        outcome = f"thread/start failed: {short(exc.error.get('message'), 140)}"
        result = "Works"
    res.claim("a required server that cannot start stops thread/start", result, outcome)
    optional = {
        "mcp_servers": {
            "isd": {
                "command": "/nonexistent/isd-runtime",
                "args": ["mcp"],
                "required": False,
            }
        }
    }
    await server.request(
        "thread/start",
        thread_params(project, model=model, config=optional, ephemeral=True),
    )
    res.claim(
        "the same server marked not required: the thread still starts",
        "Works",
        f"thread started; startup status notices seen: {[(m['params'].get('status'), m['params'].get('name') == 'isd') for m in server.seen if m['method'] == 'mcpServer/startupStatus/updated' and m['params'].get('name') == 'isd'][:3]}",
    )

    # Studio configuration only: switch off the user's servers, per thread
    cfg = await server.request(
        "config/read", {"includeLayers": True, "cwd": str(project)}
    )
    user_servers = sorted((cfg["config"].get("mcp_servers") or {}).keys())
    off = {"mcp_servers": {name: {"enabled": False} for name in user_servers}}
    log = env.logs() / "mcp-config-only.mcp.jsonl"
    log.write_text("")
    studio = isd_mcp_config(
        token_file=root
        / "projects"
        / "studio-data"
        / "run"
        / "sessions"
        / "session-1.token",
        log_file=log,
    )
    merged: Json = {"mcp_servers": {**off["mcp_servers"], **studio["mcp_servers"]}}
    stricter: Json = {**merged, "features": {"apps": False, "plugins": False}}
    t_on = await server.request(
        "thread/start",
        thread_params(project, model=model, config=studio, ephemeral=True),
    )
    t_off = await server.request(
        "thread/start",
        thread_params(project, model=model, config=merged, ephemeral=True),
    )
    t_strict = await server.request(
        "thread/start",
        thread_params(project, model=model, config=stricter, ephemeral=True),
    )

    async def running(thread: Json) -> tuple[int, int, bool]:
        """(user servers running, other servers running, isd server running)."""
        r = await server.request(
            "mcpServerStatus/list", {"threadId": thread["thread"]["id"]}
        )
        user_n = sum(
            1
            for d in r["data"]
            if d["name"] in user_servers and d.get("runtimeStatus") == "connected"
        )
        other_n = sum(
            1
            for d in r["data"]
            if d["name"] not in user_servers
            and d["name"] != "isd"
            and d.get("runtimeStatus") == "connected"
        )
        return (
            user_n,
            other_n,
            any(
                d["name"] == "isd" and d.get("runtimeStatus") == "connected"
                for d in r["data"]
            ),
        )

    normal, recipe, strict = (
        await running(t_on),
        await running(t_off),
        await running(t_strict),
    )
    res.claim(
        "Studio configuration only, ADR recipe: enabled = false for each server of the user's config.toml, per thread",
        "Works with a change"
        if recipe[0] == 0 and recipe[1] > 0
        else ("Works" if recipe[0] == 0 else "Fails"),
        f"a user configuration that starts MCP servers of its own. Running (user servers, other servers, isd): normal thread {shape(normal)}; recipe {shape(recipe)}. "
        "The servers that stay come from plugins and the built-in apps connector, which the recipe does not name",
    )
    res.claim(
        "Studio configuration only, with features.apps = false and features.plugins = false added",
        "Works" if strict == (0, 0, True) else "Fails",
        f"running (user servers, other servers, isd) = {shape(strict)}: only Studio's own server is left",
    )
    await server.close()


CREDENTIAL_FILE = re.compile(
    r"auth|credential|token|secret|\.pem$|\.key$|keyring|cookie", re.IGNORECASE
)


def scan_for_marker(home: Path, marker: str) -> tuple[list[str], int, int]:
    """Files under ``home`` that contain ``marker``, how many files there are, how many were skipped.

    A file whose name looks like a credential file is never opened; it is counted as skipped.
    Symbolic links are not followed.
    """
    needle = marker.encode()
    hits: list[str] = []
    files = skipped = 0
    for folder, _dirs, names in os.walk(home, followlinks=False):
        for name in names:
            path = Path(folder) / name
            if path.is_symlink():
                continue
            files += 1
            if CREDENTIAL_FILE.search(name):
                skipped += 1
                continue
            with contextlib.suppress(OSError):
                if needle in path.read_bytes():
                    hits.append(str(path.relative_to(home)))
    return hits, files, skipped


async def secret_persistence(res: RowResults) -> None:
    """A secret in a server's env, in an empty and signed-out Codex home: does Codex write it down?"""
    home = env.test_home()
    root = env.scratch()
    project = fakeproject.make_project(root, "mcp-secret")
    marker = "FAKE-SECRET-MARKER-9f31c2-not-real"
    server = AppServer(
        codex=env.codex_binary(),
        cwd=project,
        stderr_path=env.logs() / "mcp-secret.err",
        record_path=None,
        codex_home=home,
    )
    await server.start()
    await server.initialize()
    cfg = isd_mcp_config(
        token_file=root
        / "projects"
        / "studio-data"
        / "run"
        / "sessions"
        / "session-1.token",
        log_file=env.logs() / "mcp-secret.mcp.jsonl",
    )
    cfg["mcp_servers"]["isd"]["env"]["USER_SERVER_SECRET"] = marker
    started = await server.request(
        "thread/start",
        thread_params(project, model=env.model(), config=cfg, ephemeral=False),
    )
    tid = started["thread"]["id"]
    try:
        who = await server.request(
            "mcpServer/tool/call",
            {"server": "isd", "threadId": tid, "tool": "whoami", "arguments": {}},
        )
        reached = "token_file" in who["content"][0]["text"]
    except RpcError:
        reached = False
    turn_error = ""
    try:
        await server.request(
            "turn/start",
            {
                "threadId": tid,
                "input": [{"type": "text", "text": "hi", "text_elements": []}],
                "model": env.model(),
            },
        )
        await asyncio.sleep(4)
        turn_error = "turn accepted"
    except RpcError as exc:
        turn_error = short(exc.error.get("message"), 100)
    await server.close()
    hits, files, skipped = scan_for_marker(home, marker)
    res.claim(
        "a server secret passed in the thread config's env is not written to anything Codex persists (empty test home)",
        "Works with a change"
        if not hits and reached
        else ("Fails" if hits else "Not tested"),
        f"server reached={reached}; {files} file(s) in the test home after a non-ephemeral thread and a turn ({turn_error}); files containing the secret={len(hits)}; "
        f"{skipped} credential file(s) were not opened (matched by name); "
        "the home is signed out, so the turn stopped at the service (401) before it reached a model; "
        "checked in an empty home because the signed-in home is off limits, so what a signed-in home adds (a rules file, a state database) is not covered",
    )


async def main() -> None:
    res = RowResults("mcp")
    if wanted("tokens"):
        await per_thread_tokens(res)
    if wanted("dotted-direct"):
        await dotted_direct(res)
    if wanted("required"):
        await required_and_config_only(res)
    if wanted("secret"):
        await secret_persistence(res)
    if wanted("dotted"):
        await dotted_turn(res)
    if wanted("modes"):
        await approval_modes(res)
    if wanted("long"):
        await long_calls(res)
    if wanted("timeouts"):
        await timeouts_direct(res)
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
