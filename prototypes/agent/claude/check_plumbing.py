"""Check the plumbing against the replay stand-in. No model, no network, no cost.

It exercises the client, the interrupt request and the signals, process-group cleanup,
an asyncio relay, and "SIGKILL the service mid-turn" with the harness standing in for
the service. The replay stand-in imitates the documented behaviour; a pass here shows
that the harness works, not that Claude Code behaves that way. Run from the repository
root:

    uv run --no-sync python -m prototypes.agent.claude.check_plumbing [--record]

`--record` saves the results, scrubbed, as a fixture.
"""

from __future__ import annotations

import asyncio
import json
import os
import signal
import statistics
import subprocess
import sys
import tempfile
import time
from collections.abc import AsyncIterator
from datetime import datetime
from pathlib import Path
from typing import Any

from . import event_map, recovery, runtime
from .harness import FAKE_CLAUDE, HERE, REPO, record_checks
from .stream_client import (
    ClaudeProcess,
    SessionSpec,
    StreamMessage,
    build_argv,
    group_alive,
)

Json = dict[str, Any]
TURN = HERE / "replay" / "synthetic-turn.jsonl"
LONG_TOOL = HERE / "replay" / "synthetic-long-tool.jsonl"
failures: list[str] = []
results: Json = {}
recorded: list[Json] = []


def check(name: str, ok: bool, detail: object = "") -> None:
    print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail != "" else ""))
    recorded.append({"name": name, "passed": ok, "detail": str(detail)})
    if not ok:
        failures.append(name)


def replay_env(base: Path, scenario: Path, **more: str) -> dict[str, str]:
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(
            base
        ),  # never the real home, even for a stand-in that writes nothing
        "LANG": runtime.CHILD_LANG,
        "TZ": runtime.CHILD_TZ,
        "ISD_FAKE_SCENARIO": str(scenario),
        "ISD_FAKE_TRANSCRIPT": str(base / "transcript.jsonl"),
        "ISD_FAKE_CHILD_PIDS": str(base / "children.txt"),
    }
    env.update(more)
    return env


async def start(base: Path, scenario: Path, **more: str) -> ClaudeProcess:
    spec = SessionSpec(cwd=base, executable=[sys.executable, str(FAKE_CLAUDE)])
    client = ClaudeProcess(
        build_argv(spec), env=replay_env(base, scenario, **more), cwd=base
    )
    await client.start()
    return client


def is_result(message: StreamMessage) -> bool:
    return message.type == "result"


def child_pids(base: Path) -> list[int]:
    path = base / "children.txt"
    return [int(x) for x in path.read_text().split()] if path.exists() else []


def alive(pid: int) -> bool:
    """True for a running process; a zombie that has only to be reaped is not alive."""
    state = subprocess.run(
        ["ps", "-o", "stat=", "-p", str(pid)],
        check=False,
        capture_output=True,
        text=True,
    ).stdout.strip()
    return bool(state) and not state.startswith("Z")


# -- the turn, its events and the message IDs -----------------------------------------


async def check_turn(base: Path) -> None:
    client = await start(base, TURN)
    message_id = await client.send_user("Look at the table.")
    done = await client.read_until(is_result, 10)
    await asyncio.sleep(0.2)
    kinds: list[str] = []
    names: dict[str, str] = {}
    turn_errors: list[str] = []
    for message in client.seen:
        for kind, _data in event_map.normalise(
            message.raw, names, turn_errors=turn_errors
        ):
            kinds.append(kind)
    check(
        "every line maps to an ADR event kind",
        set(kinds) <= event_map.EVENT_KINDS,
        sorted(set(kinds)),
    )
    started = [
        m
        for m in client.seen
        if m.type == "command_lifecycle" and m.raw["state"] == "started"
    ]
    replayed = [m for m in client.seen if m.type == "user" and m.raw.get("isReplay")]
    check(
        "turn correlated by the message UUID (command_lifecycle)",
        bool(started) and started[0].raw["command_uuid"] == message_id,
    )
    check(
        "turn correlated by the replayed user message",
        bool(replayed) and replayed[0].raw["uuid"] == message_id,
    )
    check("a result ends the turn", done[-1].raw["subtype"] == "success")
    await client.stop(2)


# -- interrupt, signals --------------------------------------------------------------


async def check_interrupt(base: Path) -> None:
    client = await start(base, LONG_TOOL)
    await client.send_user("run a long command")
    await client.read_until(lambda m: m.type == "assistant", 5)
    started = time.monotonic()
    receipt = await client.interrupt()
    check(
        "interrupt request answered with a receipt", "still_queued" in receipt, receipt
    )
    tail = await client.read_until(is_result, 5)
    results["interrupt_seconds"] = round(time.monotonic() - started, 3)
    check(
        "interrupted turn ends with a result",
        tail[-1].raw.get("terminal_reason") == "aborted_streaming",
    )
    check(
        "the process keeps reading stdin after the interrupt", client.returncode is None
    )
    await client.stop(2)


async def check_signals(base: Path) -> None:
    client = await start(base, LONG_TOOL)
    await client.send_user("run a long command")
    await client.read_until(lambda m: m.type == "assistant", 5)
    client.send_signal(signal.SIGINT)
    await client.read_until(is_result, 5)
    check(
        # The stand-in was written from the documents, which say SIGINT ends the turn
        # and not the process. The real `claude` was seen to end the process on SIGINT
        # before any message; during a turn it waits for the sign-in. So this checks
        # that the client survives a stand-in that behaves as documented.
        "the stand-in's SIGINT behaviour, as documented: the process stays",
        client.returncode is None,
    )
    await client.stop(2)

    client = await start(base, LONG_TOOL)
    await client.send_user("run a long command")
    await client.read_until(lambda m: m.type == "assistant", 5)
    client.send_signal(signal.SIGTERM)
    code = await client.wait(5)
    await asyncio.sleep(0.2)
    check(
        "SIGTERM exits with 143 and no result",
        code == 143 and not any(m.type == "result" for m in client.seen),
        code,
    )
    await client.stop(2)


async def check_group_cleanup(base: Path) -> None:
    (base / "children.txt").unlink(missing_ok=True)
    client = await start(base, LONG_TOOL)
    await client.send_user("run a long command")
    await client.read_until(lambda m: m.type == "assistant", 5)
    await asyncio.sleep(0.3)
    kids = child_pids(base)
    pgid = client.pid
    check(
        "a command started by the runtime is in the runtime's group",
        bool(kids) and all(os.getpgid(k) == pgid for k in kids),
    )
    os.kill(client.pid, signal.SIGKILL)  # the leader alone
    await client.wait(5)
    check(
        "killing only the leader leaves its command running",
        all(alive(k) for k in kids),
    )
    client.send_signal(signal.SIGKILL, group=True)
    await asyncio.sleep(0.3)
    check(
        "signalling the group ends the command too",
        not any(alive(k) for k in kids) and not group_alive(pgid),
    )
    await client.stop(1)


async def check_pipe_holder(base: Path) -> None:
    """A command that inherited the runtime's pipes keeps them open after the runtime dies."""
    (base / "children.txt").unlink(missing_ok=True)
    client = await start(base, LONG_TOOL, ISD_FAKE_CHILD_INHERITS_PIPES="1")
    await client.send_user("run a long command")
    await client.read_until(lambda m: m.type == "assistant", 5)
    await asyncio.sleep(0.3)
    kids = child_pids(base)
    os.kill(client.pid, signal.SIGKILL)
    try:
        await client.wait(1.5)
        waited = True
    except TimeoutError:
        waited = False
    results["wait_after_leader_killed_with_pipe_holder"] = waited
    check(
        "a pipe-holding command keeps asyncio's wait() from returning",
        not waited,
        "wait() timed out",
    )
    began = time.monotonic()
    await client.stop(1)
    check(
        "stop() still ends the group",
        not any(alive(k) for k in kids),
        f"{time.monotonic() - began:.1f} s",
    )


# -- SIGKILL the service mid-turn -----------------------------------------------------


def check_service_kill(base: Path, on_eof: str) -> None:
    folder = base / f"service-{on_eof}"
    folder.mkdir()
    registry = folder / "registry.json"
    # The service starts its runtime in the guarded environment, which needs the test home
    # and the scratch folder named: `service_standin` refuses to start without them.
    env = replay_env(
        folder,
        LONG_TOOL,
        ISD_FAKE_ON_EOF=on_eof,
        **{
            name: os.environ[name]
            for name in (runtime.TEST_HOME_VAR, "ISD_A03_SCRATCH")
            if name in os.environ
        },
    )
    service = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "prototypes.agent.claude.service_standin",
            "--registry",
            str(registry),
            "--project",
            str(folder),
            "--executable",
            sys.executable,
            str(FAKE_CLAUDE),
        ],
        cwd=REPO,
        env={**env, "PYTHONPATH": str(REPO)},
        stdout=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    assert service.stdout is not None
    ready = service.stdout.readline().strip()
    check(f"[{on_eof}] service started a runtime", ready == "ready")
    time.sleep(0.8)
    (record,) = recovery.load(registry)
    before = (folder / "transcript.jsonl").stat().st_size
    kids = child_pids(folder)
    os.kill(service.pid, signal.SIGKILL)  # the service dies; nothing cleans up
    service.wait()
    time.sleep(0.8)
    leader_alive = recovery.process_start_time(record.pid) == record.started
    results[f"service_kill_{on_eof}"] = {
        "runtime_survived": leader_alive,
        "command_survived": any(alive(k) for k in kids),
    }
    check(
        f"[{on_eof}] the runtime's group outlives the killed service",
        group_alive(record.pgid),
        f"leader alive: {leader_alive}",
    )
    ended = recovery.reap_orphans(registry)
    time.sleep(0.3)
    check(
        f"[{on_eof}] reap_orphans ends the group",
        bool(ended)
        and not group_alive(record.pgid)
        and not any(alive(k) for k in kids),
    )
    size = (folder / "transcript.jsonl").stat().st_size
    time.sleep(1.0)
    check(
        f"[{on_eof}] nothing is appended after the cleanup",
        (folder / "transcript.jsonl").stat().st_size == size,
        f"{before} -> {size}",
    )


# -- delay from the runtime to a consumer: asyncio relay behind uvicorn ----------------


async def check_relay(base: Path, lines: int = 3000) -> None:
    """Runtime -> pipe -> asyncio -> uvicorn SSE stream -> consumer, as ADR 0002 draws it.

    The delay of a line is the time it reaches the consumer minus its `written_at`, which
    the runtime stamps when it writes the line (Claude Code does so too).
    """
    import uvicorn
    from fastapi import FastAPI
    from fastapi.responses import StreamingResponse

    scenario = base / "burst.jsonl"
    delta = {
        "type": "stream_event",
        "event": {
            "type": "content_block_delta",
            "index": 0,
            "delta": {"type": "text_delta", "text": "x"},
        },
    }
    scenario.write_text(
        "\n".join(json.dumps(delta) for _ in range(lines)) + "\n", encoding="utf-8"
    )
    app = FastAPI()
    holder: dict[str, ClaudeProcess] = {}

    async def events() -> AsyncIterator[bytes]:
        client = await start(base, scenario)
        holder["client"] = client
        await client.send_user("burst")
        sent = 0
        while sent < lines:
            message = await client.next_message(10)
            if message is None:
                break
            if message.type == "stream_event":
                sent += 1
                yield b"data: " + message.line.encode() + b"\n\n"

    @app.get("/events")
    async def stream() -> StreamingResponse:
        return StreamingResponse(events(), media_type="text/event-stream")

    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning")
    )
    serving = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.02)
    port = server.servers[0].sockets[0].getsockname()[1]
    delays: list[float] = []
    reader, writer = await asyncio.open_connection("127.0.0.1", port)
    writer.write(
        b"GET /events HTTP/1.1\r\nHost: localhost\r\nAccept: text/event-stream\r\n\r\n"
    )
    await writer.drain()
    while len(delays) < lines:
        raw = await asyncio.wait_for(reader.readline(), 20)
        if not raw:
            break
        if raw.startswith(b"data: "):
            stamp = json.loads(raw[6:])["written_at"]
            delays.append(
                (time.time() - datetime.fromisoformat(stamp).timestamp()) * 1000
            )
    writer.close()
    if "client" in holder:
        await holder["client"].stop(2)
    server.should_exit = True
    await serving
    ordered = sorted(delays)
    summary = {
        "lines": len(ordered),
        "median_ms": round(statistics.median(ordered), 1),
        "p95_ms": round(ordered[int(0.95 * len(ordered))], 1),
        "p99_ms": round(ordered[int(0.99 * len(ordered))], 1),
        "max_ms": round(ordered[-1], 1),
    }
    results["relay_replay_uvicorn_sse"] = summary
    check(
        "every line reached the consumer through uvicorn",
        len(ordered) == lines,
        summary,
    )


async def main() -> int:
    missing = [
        name
        for name in (runtime.TEST_HOME_VAR, "ISD_A03_SCRATCH")
        if not os.environ.get(name)
    ]
    if missing:
        # `service_standin` starts its runtime in the guarded environment and refuses
        # without these, so the SIGKILL check cannot run: say so before anything starts.
        print(
            "Set " + " and ".join(missing) + "; see prototypes/agent/claude/README.md."
        )
        return 2
    with tempfile.TemporaryDirectory() as raw:
        base = Path(raw)
        await check_turn(base)
        await check_interrupt(base)
        await check_signals(base)
        await check_group_cleanup(base)
        await check_pipe_holder(base)
        for on_eof in ("finish", "exit"):
            await asyncio.to_thread(check_service_kill, base, on_eof)
        await check_relay(base)
    print(json.dumps(results, indent=2))
    if "--record" in sys.argv:
        record_checks(
            "replay-plumbing-results.json",
            "check_plumbing against the replay stand-in `fake_claude.py`, not Claude Code; "
            "the relay consumer runs in the same process as the server, so it is not the panel",
            recorded,
            {"measurements": results},
        )
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
