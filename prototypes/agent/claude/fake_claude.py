"""A replay stand-in for `claude -p --input-format stream-json` (no model, no network).

It prints documented stream-JSON lines from a scenario file and reads stdin the way
Claude Code does, so the plumbing (pipes, process groups, interrupts, the harness
standing in for the service) can be tested without a model. Its lines are synthetic:
they are shaped from the documentation and from the signed-out recording, not recorded
from a model. Phase 2 replaces them with real, scrubbed recordings.

Behaviour is chosen by environment variables the harness sets:

- ISD_FAKE_SCENARIO: a JSONL file of lines to print for each user message. A line with
  `_delay` waits that many seconds, `_wait` ("interrupt") holds the turn until it is
  interrupted, `_spawn` starts a `sleep` in the same process group.
- ISD_FAKE_TRANSCRIPT: a file the "runtime" appends to for every line it prints, like
  Claude's own transcript; the SIGKILL check sees whether anything is appended later.
- ISD_FAKE_CHILD_PIDS: a file that receives the PID of every `sleep` it starts.
- ISD_FAKE_ON_EOF: "finish" (default) ends the turn then exits; "exit" exits at once.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

SESSION = "00000000-0000-4000-8000-0000000000aa"
HERE = Path(__file__).parent

state: dict[str, Any] = {
    "turn": 0,
    "interrupt": threading.Event(),
    "busy": threading.Event(),
    "queued": [],  # (message uuid, text) of messages that arrived during a turn
    "init_sent": False,
}
out_lock = threading.Lock()


def emit(message: dict[str, Any]) -> None:
    # Claude Code stamps most lines with `written_at` (UTC, milliseconds).
    now = time.time()
    message.setdefault(
        "written_at",
        time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(now))
        + f".{int(now % 1 * 1000):03d}Z",
    )
    line = json.dumps(message, separators=(",", ":"))
    with out_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()
        transcript = os.environ.get("ISD_FAKE_TRANSCRIPT")
        if transcript:
            with open(transcript, "a", encoding="utf-8") as handle:
                handle.write(line + "\n")


def scenario_lines() -> list[dict[str, Any]]:
    path = Path(
        os.environ.get("ISD_FAKE_SCENARIO", HERE / "replay" / "synthetic-turn.jsonl")
    )
    return [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line
    ]


def fill(value: Any, session: str, message: str, text: str) -> Any:
    if isinstance(value, str):
        return (
            value.replace("$SESSION", session)
            .replace("$MESSAGE", message)
            .replace("$TEXT", text)
        )
    if isinstance(value, list):
        return [fill(item, session, message, text) for item in value]
    if isinstance(value, dict):
        return {key: fill(item, session, message, text) for key, item in value.items()}
    return value


def spawn_child() -> None:
    # Same process group as this script. Claude Code gives a command its own pipes; with
    # ISD_FAKE_CHILD_INHERITS_PIPES=1 the command holds this process's pipes open instead.
    quiet = (
        None if os.environ.get("ISD_FAKE_CHILD_INHERITS_PIPES") else subprocess.DEVNULL
    )
    child = subprocess.Popen(
        ["sleep", "600"], stdin=subprocess.DEVNULL, stdout=quiet, stderr=quiet
    )
    where = os.environ.get("ISD_FAKE_CHILD_PIDS")
    if where:
        with open(where, "a", encoding="utf-8") as handle:
            handle.write(f"{child.pid}\n")


def play_turns(session: str, message: str, text: str) -> None:
    """Play one turn, then the turns queued behind it, as Claude Code does."""
    state["busy"].set()
    try:
        play_turn(session, message, text)
        while state["queued"]:
            next_message, next_text = state["queued"].pop(0)
            play_turn(session, next_message, next_text)
    finally:
        state["busy"].clear()


def play_turn(session: str, message: str, text: str) -> None:
    state["interrupt"].clear()
    state["turn"] += 1
    interrupted = False
    for item in scenario_lines():
        if "_delay" in item:
            if state["interrupt"].wait(float(item["_delay"])):
                interrupted = True
                break
            continue
        if item.get("_spawn"):
            spawn_child()
            continue
        if "_wait" in item:
            if state["interrupt"].wait(float(item.get("seconds", 3600))):
                interrupted = True
                break
            continue
        if item.get("type") == "system" and item.get("subtype") == "init":
            if state["init_sent"]:
                continue
            state["init_sent"] = True
        emit(fill(item, session, message, text))
    if interrupted:
        emit(
            {
                "type": "result",
                "subtype": "error_during_execution",
                "is_error": True,
                "terminal_reason": "aborted_streaming",
                "session_id": session,
                "result": "",
                "usage": {"input_tokens": 0, "output_tokens": 0},
                "total_cost_usd": 0,
                "permission_denials": [],
            }
        )


def control(request_id: str, request: dict[str, Any]) -> None:
    subtype = request.get("subtype")
    if subtype == "initialize":
        body: dict[str, Any] = {
            "claude_code_version": "0.0.0-replay",
            "pid": os.getpid(),
            "models": [{"value": "default", "resolvedModel": "replay-model"}],
            "account": {"tokenSource": "none", "apiProvider": "firstParty"},
            "session_state": "idle",
            "capabilities": ["interrupt_receipt_v1", "interrupt_cancel_queued_v1"],
        }
    elif subtype == "interrupt":
        waiting = [uuid for uuid, _ in state["queued"]]
        if request.get("cancel_queued"):
            state["queued"].clear()
            body = {"still_queued": [], "cancelled": waiting}
        else:
            body = {"still_queued": waiting}
        # The receipt comes before the interrupted turn's result.
        emit_response(request_id, body)
        state["interrupt"].set()
        return
    elif subtype == "mcp_status":
        body = {"mcpServers": []}
    else:
        emit(
            {
                "type": "control_response",
                "response": {
                    "subtype": "error",
                    "request_id": request_id,
                    "error": f"Unsupported control request subtype: {subtype}",
                    "error_code": "unsupported_request",
                },
            }
        )
        return
    emit_response(request_id, body)


def emit_response(request_id: str, body: dict[str, Any]) -> None:
    emit(
        {
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": request_id,
                "response": body,
            },
        }
    )


def on_sigint(_number: int, _frame: Any) -> None:
    if state["busy"].is_set():
        state["interrupt"].set()  # SIGINT ends the turn, not the process
    else:
        os._exit(130)


def on_sigterm(_number: int, _frame: Any) -> None:
    os._exit(143)  # no result for the unfinished turn, as the documentation says


def main() -> int:
    signal.signal(signal.SIGINT, on_sigint)
    signal.signal(signal.SIGTERM, on_sigterm)
    argv = sys.argv[1:]
    log = os.environ.get("ISD_FAKE_ARGV_LOG")
    if log:
        Path(log).write_text(json.dumps(argv), encoding="utf-8")
    if "--version" in argv:
        print("0.0.0-replay (Claude Code replay stand-in)")
        return 0
    session = SESSION
    for flag in ("--session-id", "--resume"):
        if flag in argv:
            session = argv[argv.index(flag) + 1]
    workers: list[threading.Thread] = []
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        message = json.loads(raw)
        if message.get("type") == "control_request":
            control(str(message.get("request_id")), message.get("request") or {})
        elif message.get("type") == "user":
            blocks = message.get("message", {}).get("content", [])
            text = " ".join(
                b.get("text", "") for b in blocks if b.get("type") == "text"
            )
            if state["busy"].is_set():
                state["queued"].append((str(message.get("uuid") or ""), text))
                emit(
                    {
                        "type": "command_lifecycle",
                        "command_uuid": message.get("uuid"),
                        "state": "queued",
                        "session_id": session,
                    }
                )
                continue
            worker = threading.Thread(
                target=play_turns,
                args=(session, str(message.get("uuid") or ""), text),
                daemon=True,
            )
            worker.start()
            workers.append(worker)
    # stdin closed
    if os.environ.get("ISD_FAKE_ON_EOF", "finish") == "finish":
        for worker in workers:
            worker.join()
    return 0


if __name__ == "__main__":
    sys.exit(main())
