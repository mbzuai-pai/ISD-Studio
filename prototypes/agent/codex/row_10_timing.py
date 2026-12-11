"""Row Platform and timing: start time, memory, one process per session or per project, relay delay."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

from codex_proto import env, fakeproject
from codex_proto.relay import Relay, percentile, replay
from codex_proto.results import RowResults
from codex_proto.rpc import AppServer, Json, group_members, tree_processes
from codex_proto.scenario import play, start_scenario
from codex_proto.session import thread_params

STUDIO_ONLY: Json = {"features": {"apps": False, "plugins": False}}


def wanted(name: str) -> bool:
    return not sys.argv[1:] or name in sys.argv[1:]


def pgrep(pattern: str) -> list[int]:
    out = subprocess.run(
        ["pgrep", "-f", pattern], check=False, capture_output=True, text=True
    ).stdout
    return [int(x) for x in out.split() if int(x) != os.getpid()]


def mib(kib: int) -> float:
    return round(kib / 1024, 1)


async def user_servers(server: AppServer, project: Path) -> dict[str, Json]:
    cfg = await server.request("config/read", {"cwd": str(project)})
    return {
        name: {"enabled": False} for name in (cfg["config"].get("mcp_servers") or {})
    }


async def start_times(res: RowResults, n: int = 20) -> None:
    project = fakeproject.make_project(env.scratch(), "timing")
    initialize_ms: list[float] = []
    thread_ms: list[float] = []
    for i in range(n):
        server = AppServer(
            codex=env.codex_binary(), cwd=project, stderr_path=env.logs() / "timing.err"
        )
        await server.start()
        await server.initialize()
        initialize_ms.append((server.ready_at - server.spawned_at) * 1000)
        t0 = time.monotonic()
        await server.request(
            "thread/start",
            thread_params(
                project, model=env.model(), ephemeral=True, config=STUDIO_ONLY
            ),
        )
        thread_ms.append((time.monotonic() - t0) * 1000)
        await server.close()
    stats = {
        "initialize_ms": {
            "n": n,
            "first": round(initialize_ms[0]),
            "p50": round(percentile(initialize_ms, 0.5)),
            "p95": round(percentile(initialize_ms, 0.95)),
            "max": round(max(initialize_ms)),
        },
        "thread_start_ms": {
            "n": n,
            "p50": round(percentile(thread_ms, 0.5)),
            "p95": round(percentile(thread_ms, 0.95)),
            "max": round(max(thread_ms)),
        },
    }
    res.data["start_times"] = stats
    res.claim(
        "start time of one app-server process",
        "Works",
        f"spawn to initialize response, N={n}: p50 {stats['initialize_ms']['p50']} ms, p95 {stats['initialize_ms']['p95']} ms, max {stats['initialize_ms']['max']} ms; thread/start with Studio-only configuration: p50 {stats['thread_start_ms']['p50']} ms, p95 {stats['thread_start_ms']['p95']} ms",
    )


async def memory(res: RowResults) -> None:
    project = fakeproject.make_project(env.scratch(), "timing-mem")
    model = env.model()
    table: dict[str, Json] = {}

    async def measure(server: AppServer) -> tuple[int, int, int]:
        procs = tree_processes(server.pid)
        own = next(k for pid, k, _ in procs if pid == server.pid)
        return own, sum(k for _, k, _ in procs), len(procs)

    for label, config in (
        ("Studio-only configuration", STUDIO_ONLY),
        ("the user's own configuration", {}),
    ):
        for n in (1, 2, 3, 4) if label.startswith("Studio") else (1, 2):
            # one process per session
            servers = []
            for _ in range(n):
                s = AppServer(
                    codex=env.codex_binary(),
                    cwd=project,
                    stderr_path=env.logs() / "timing.err",
                )
                await s.start()
                await s.initialize()
                cfg = dict(config)
                if label.startswith("the user"):
                    cfg = {}
                else:
                    cfg = {**STUDIO_ONLY, "mcp_servers": await user_servers(s, project)}
                await s.request(
                    "thread/start",
                    thread_params(project, model=model, ephemeral=True, config=cfg),
                )
                servers.append(s)
            await asyncio.sleep(2.0)
            rows = [await measure(s) for s in servers]
            per_session = {
                "app_server_mib": mib(sum(r[0] for r in rows)),
                "tree_mib": mib(sum(r[1] for r in rows)),
                "processes": None
                if label.startswith("the user")
                else sum(r[2] for r in rows),
            }
            for s in servers:
                await s.close()
            # one process for the project, n threads
            s = AppServer(
                codex=env.codex_binary(),
                cwd=project,
                stderr_path=env.logs() / "timing.err",
            )
            await s.start()
            await s.initialize()
            cfg = (
                {}
                if label.startswith("the user")
                else {**STUDIO_ONLY, "mcp_servers": await user_servers(s, project)}
            )
            for _ in range(n):
                await s.request(
                    "thread/start",
                    thread_params(project, model=model, ephemeral=True, config=cfg),
                )
            await asyncio.sleep(2.0)
            own, tree, count = await measure(s)
            per_project = {
                "app_server_mib": mib(own),
                "tree_mib": mib(tree),
                # how many processes the user's own configuration starts is a fact about the
                # user's machine, so only the size of the tree is kept for it
                "processes": None if label.startswith("the user") else count,
            }
            await s.close()
            table[f"{label}, {n} session(s)"] = {
                "one process per session": per_session,
                "one process per project": per_project,
            }
    res.data["memory"] = table
    one = table["Studio-only configuration, 1 session(s)"]["one process per session"]
    four_s = table["Studio-only configuration, 4 session(s)"]["one process per session"]
    four_p = table["Studio-only configuration, 4 session(s)"]["one process per project"]
    res.claim(
        "memory of one app-server process, and one process per session against one per project",
        "Works",
        f"Studio-only configuration, resident memory: 1 session {one['app_server_mib']} MiB (app-server alone); 4 sessions: {four_s['app_server_mib']} MiB as 4 processes against {four_p['app_server_mib']} MiB as one process with 4 threads "
        f"({four_s['tree_mib']} against {four_p['tree_mib']} MiB with the child processes counted)",
    )


async def cleanup(res: RowResults) -> None:
    project = fakeproject.make_project(env.scratch(), "timing-clean")
    results = {}
    for how in ("SIGTERM to the process group", "closing stdin only"):
        server = AppServer(
            codex=env.codex_binary(), cwd=project, stderr_path=env.logs() / "timing.err"
        )
        await server.start()
        await server.initialize()
        pending = asyncio.create_task(
            server.request(
                "command/exec",
                {
                    "command": ["sleep", "31"],
                    "cwd": str(project),
                    "disableTimeout": True,
                    "sandboxPolicy": {
                        "type": "workspaceWrite",
                        "writableRoots": [],
                        "networkAccess": False,
                    },
                },
                timeout=60,
            )
        )
        pending.add_done_callback(
            lambda task: task.exception()
        )  # the stop below ends it with an error
        await asyncio.sleep(1.5)
        pgid = os.getpgid(server.pid)
        before = (len(group_members(pgid)), len(pgrep("sleep 31")))
        t0 = time.monotonic()
        if how.startswith("SIGTERM"):
            await server.close()
        else:
            assert server.proc and server.proc.stdin
            server.proc.stdin.close()
            await asyncio.wait_for(server.proc.wait(), 15)
        took = time.monotonic() - t0
        await asyncio.sleep(0.5)
        after = (len(group_members(pgid)), len(pgrep("sleep 31")))
        results[how] = (
            f"(processes in the app-server's group, running commands) before {before}, {took:.2f} s after the stop {after}"
        )
        await server.close()
    res.claim(
        "closing stdin or SIGTERM to the process group ends a command running through command/exec (macOS)",
        "Works" if all(v.endswith("(0, 0)") for v in results.values()) else "Fails",
        json.dumps(results)
        + "; the command is not in the app-server's process group (see the SIGKILL check, row 13): it ended because the app-server ended it, which SIGKILL does not allow",
    )
    res.claim(
        "process-group cleanup on Linux and Windows (new session, PR_SET_PDEATHSIG, job object)",
        "Not tested",
        "needs a Linux machine and a Windows machine; the stdin-EOF exit seen here may also help there but is not a substitute for PR_SET_PDEATHSIG or a job object",
    )


async def relay_delay(res: RowResults, live: bool) -> None:
    relay = Relay()
    await (
        relay.start()
    )  # uvicorn in this loop: the runtime's pipes are read by the same loop
    if live:
        sc = await start_scenario("timing-live")
        sc.server.listeners.append(relay.feed)
        consumer = asyncio.create_task(relay.consume(lambda: 0, idle=3.0))
        await asyncio.sleep(0.3)
        await play(
            sc,
            "Run this shell command: for i in $(seq 1 120); do echo line $i; sleep 0.03; done . Then write the numbers 1 to 80 separated by spaces.",
        )
        await consumer
        live_stats = relay.stats()
        await sc.server.close()
        res.data["relay_live"] = live_stats
        res.claim(
            "delay from the runtime to a consumer through an asyncio relay and SSE (live turn)",
            "Works",
            f"{live_stats['events']} notifications of one real turn; runtime to bridge: p50 {live_stats['runtime_to_bridge']['p50_ms']} ms, p95 {live_stats['runtime_to_bridge']['p95_ms']} ms; bridge to consumer over uvicorn SSE: p95 {live_stats['bridge_to_consumer']['p95_ms']} ms; whole path p95 {live_stats['runtime_to_consumer']['p95_ms']} ms, max {live_stats['runtime_to_consumer']['max_ms']} ms",
        )
        recorded = [
            e["msg"]
            for e in sc.server.recorder.messages
            if e["dir"] == "in" and "method" in e["msg"] and "id" not in e["msg"]
        ]
    else:
        recorded = []
    await relay.stop()
    # the relay alone, under load: the same chain fed from a recording
    if not recorded:
        path = env.recordings() / "timing-live.raw.jsonl"
        recorded = [
            json.loads(ln)["msg"]
            for ln in path.read_text().splitlines()
            if json.loads(ln)["dir"] == "in"
            and "method" in json.loads(ln)["msg"]
            and "id" not in json.loads(ln)["msg"]
        ]
    events = [
        m for m in recorded if m["method"] != "mcpServer/startupStatus/updated"
    ] * 20
    for label, busy in (
        ("idle", False),
        ("with a CPU-bound thread in the same process", True),
    ):
        relay = Relay()
        await relay.start()
        stop = threading.Event()

        def spin(stop: threading.Event = stop) -> None:
            while not stop.is_set():
                sum(i * i for i in range(20000))

        thread = threading.Thread(target=spin, daemon=True)
        if busy:
            thread.start()
        await replay(relay, events, interval_ms=2.0)
        stop.set()
        stats = relay.stats()
        await relay.stop()
        res.data[f"relay_replay_{'busy' if busy else 'idle'}"] = stats
        res.claim(
            f"relay alone, replaying {len(events)} recorded events at 2 ms intervals ({label})",
            "Works",
            f"bridge to consumer: p50 {stats['bridge_to_consumer']['p50_ms']} ms, p95 {stats['bridge_to_consumer']['p95_ms']} ms, max {stats['bridge_to_consumer']['max_ms']} ms over N={stats['events']}",
        )


async def main() -> None:
    res = RowResults("timing")
    if wanted("start"):
        await start_times(res)
    if wanted("memory"):
        await memory(res)
    if wanted("cleanup"):
        await cleanup(res)
    if wanted("relay"):
        await relay_delay(res, live=True)
    if wanted("replay"):
        await relay_delay(res, live=False)
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
