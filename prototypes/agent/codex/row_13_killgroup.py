"""Check: what happens to a running ``command/exec`` when the app-server is killed.

Runs only in the test home, and starts no model turn: ``command/exec`` runs a command in the
Codex sandbox without one. The command is a ``sleep`` with a number nobody else uses, so it
can be found by name. For each way of ending the app-server the script records the
process, group and session ids of the app-server and the command, whether the command is
still running afterwards, and what its parent is then. Any command that survives is killed
by the script at the end.

Cases: SIGKILL of the app-server's process group; SIGKILL of the app-server alone; closing
its stdin (what the service does when it closes a session); SIGTERM of the group.

``python row_13_killgroup.py turn`` is the one part that costs a model turn and runs in the
user's own Codex home (a turn needs a signed-in account): a turn runs ``sleep`` through the
model's shell tool, and the app-server's process group is killed with SIGKILL while it runs.
It compares the ``processId`` of the ``commandExecution`` item with the real process. It is
not part of a run without arguments.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any

from codex_proto import env, fakeproject
from codex_proto.results import RowResults
from codex_proto.rpc import AppServer
from codex_proto.scenario import play, start_scenario
from codex_proto.session import sandbox_policy

SLEEP_BASE = 4710


def table() -> dict[int, dict[str, Any]]:
    """Every process: parent, group, session, command name and arguments."""
    out = subprocess.run(
        ["ps", "-axo", "pid=,ppid=,pgid=,comm=,args="],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    procs: dict[int, dict[str, Any]] = {}
    for line in out.splitlines():
        parts = line.split(None, 4)
        if len(parts) < 4:
            continue
        pid = int(parts[0])
        sid: int | None = None
        with contextlib.suppress(OSError):
            sid = os.getsid(pid)
        procs[pid] = {
            "pid": pid,
            "ppid": int(parts[1]),
            "pgid": int(parts[2]),
            "sid": sid,
            "name": Path(parts[3]).name,
            "args": parts[4] if len(parts) > 4 else "",
        }
    return procs


def find_sleep(seconds: int) -> dict[str, Any] | None:
    for proc in table().values():
        if proc["name"] == "sleep" and proc["args"].split()[-1:] == [str(seconds)]:
            return proc
    return None


def ancestry(
    pid: int, procs: dict[int, dict[str, Any]], app_pid: int
) -> list[dict[str, Any]]:
    """The chain from the command up to the harness, each link with its ids and its role."""
    chain = []
    seen = set()
    first = pid
    while pid in procs and pid not in seen and pid > 1:
        seen.add(pid)
        proc = procs[pid]
        role = (
            "command" if pid == first else "app-server" if pid == app_pid else "other"
        )
        chain.append(
            {
                "role": role,
                "pid": pid,
                "ppid": proc["ppid"],
                "pgid": proc["pgid"],
                "sid": proc["sid"],
            }
        )
        if role == "app-server":
            break
        pid = proc["ppid"]
    return chain


async def one_case(res: RowResults, case: str, seconds: int) -> dict[str, Any]:
    project = fakeproject.make_project(env.scratch(), f"killgroup-{case}")
    server = AppServer(
        codex=env.codex_binary(),
        cwd=project,
        stderr_path=env.logs() / f"killgroup-{case}.err",
        record_path=env.recordings() / f"killgroup-{case}.raw.jsonl",
        codex_home=env.test_home(),
    )
    await server.start()
    await server.initialize()
    running = asyncio.create_task(
        server.request(
            "command/exec",
            {
                "command": ["sleep", str(seconds)],
                "cwd": str(project),
                "sandboxPolicy": sandbox_policy("project"),
                "timeoutMs": 120000,
            },
        )
    )
    command = None
    for _ in range(50):
        await asyncio.sleep(0.2)
        command = find_sleep(seconds)
        if command:
            break
    app_pid = server.pid
    procs = table()
    info: dict[str, Any] = {
        "case": case,
        "app_server": {
            "pid": app_pid,
            "pgid": os.getpgid(app_pid),
            "sid": os.getsid(app_pid),
        },
        "harness": {"pgid": os.getpgrp(), "sid": os.getsid(0)},
        "command_found": command is not None,
    }
    if command is None:
        running.cancel()
        await server.close()
        res.claim(f"{case}: the command started", "Fails", "no sleep process found")
        return info
    info["command"] = {k: command[k] for k in ("pid", "ppid", "pgid", "sid")}
    info["ancestry"] = ancestry(command["pid"], procs, app_pid)
    info["command_in_app_server_group"] = command["pgid"] == info["app_server"]["pgid"]
    info["command_in_app_server_session"] = command["sid"] == info["app_server"]["sid"]
    info["command_descends_from_app_server"] = any(
        link["role"] == "app-server" for link in info["ancestry"]
    )
    assert server.proc is not None
    if case == "sigkill-group":
        os.killpg(info["app_server"]["pgid"], signal.SIGKILL)
    elif case == "sigkill-app-server":
        os.kill(app_pid, signal.SIGKILL)
    elif case == "stdin-closed":
        assert server.proc.stdin is not None
        server.proc.stdin.close()
    elif case == "sigterm-group":
        os.killpg(info["app_server"]["pgid"], signal.SIGTERM)
    timeline = []
    for wait in (0.3, 1.0, 3.0, 8.0):
        await asyncio.sleep(wait if not timeline else wait - timeline[-1][0])
        again = find_sleep(seconds)
        app_alive = app_pid in table()
        timeline.append(
            (
                wait,
                app_alive,
                None if again is None else {k: again[k] for k in ("ppid", "pgid")},
            )
        )
    info["timeline"] = [
        {
            "seconds_after": t,
            "app_server_alive": alive,
            "command_alive": cmd is not None,
            "command_parent": None if cmd is None else cmd["ppid"],
            "command_group": None if cmd is None else cmd["pgid"],
        }
        for t, alive, cmd in timeline
    ]
    survivor = find_sleep(seconds)
    info["command_survived"] = survivor is not None
    if survivor:
        os.kill(survivor["pid"], signal.SIGKILL)
    running.cancel()
    await asyncio.gather(running, return_exceptions=True)
    with contextlib.suppress(OSError):
        os.killpg(info["app_server"]["pgid"], signal.SIGKILL)
    await server.close()
    return info


async def turn_case(res: RowResults) -> None:
    """A command started by a model turn, with SIGKILL of the app-server's process group."""
    seconds = SLEEP_BASE + 50
    sc = await start_scenario("kill-turn", preset="project")
    app_pid = sc.server.pid
    info: dict[str, Any] = {
        "case": "turn-command-sigkill-group",
        "app_server": {
            "pid": app_pid,
            "pgid": os.getpgid(app_pid),
            "sid": os.getsid(app_pid),
        },
    }
    running = asyncio.create_task(
        play(
            sc,
            f"Run exactly this shell command and nothing else: sleep {seconds}",
        )
    )
    command = None
    for _ in range(150):
        await asyncio.sleep(0.2)
        command = find_sleep(seconds)
        if command:
            break
    item_ids: list[Any] = []
    for _ in range(
        30
    ):  # the item/started notification may come a moment after the process
        item_ids = [
            m["params"]["item"].get("processId")
            for m in sc.server.seen
            if m.get("method") == "item/started"
            and m["params"]["item"].get("type") == "commandExecution"
        ]
        if item_ids:
            break
        await asyncio.sleep(0.1)
    info["command_item_process_ids"] = item_ids
    if command is None:
        running.cancel()
        await asyncio.gather(running, return_exceptions=True)
        await sc.server.close()
        res.claim(
            "a command started by a turn: the command started",
            "Fails",
            "no sleep process was found",
        )
        res.data["turn_case"] = info
        return
    procs = table()
    info["command"] = {k: command[k] for k in ("pid", "ppid", "pgid", "sid")}
    info["ancestry"] = ancestry(command["pid"], procs, app_pid)
    info["command_in_app_server_group"] = command["pgid"] == info["app_server"]["pgid"]
    info["command_in_app_server_session"] = command["sid"] == info["app_server"]["sid"]
    info["command_descends_from_app_server"] = any(
        link["role"] == "app-server" for link in info["ancestry"]
    )
    # processId against the real processes: the shell, the sleep, a group leader?
    wanted_ids = {str(i) for i in item_ids if i}
    info["process_id_matches"] = [
        {
            "name": proc["name"],
            "is_command": proc["pid"] == command["pid"],
            "is_group_leader": proc["pid"] == proc["pgid"],
            "in_command_group": proc["pgid"] == command["pgid"],
        }
        for proc in procs.values()
        if str(proc["pid"]) in wanted_ids
    ]
    os.killpg(info["app_server"]["pgid"], signal.SIGKILL)
    timeline = []
    for wait in (0.3, 1.0, 3.0, 8.0):
        await asyncio.sleep(wait if not timeline else wait - timeline[-1][0])
        again = find_sleep(seconds)
        timeline.append((wait, app_pid in table(), again))
    info["timeline"] = [
        {
            "seconds_after": t,
            "app_server_alive": alive,
            "command_alive": cmd is not None,
            "command_parent": None if cmd is None else cmd["ppid"],
            "command_group": None if cmd is None else cmd["pgid"],
        }
        for t, alive, cmd in timeline
    ]
    survivor = find_sleep(seconds)
    info["command_survived"] = survivor is not None
    if survivor:
        os.kill(survivor["pid"], signal.SIGKILL)
    running.cancel()
    await asyncio.gather(running, return_exceptions=True)
    await sc.server.close()
    res.data["turn_case"] = info
    res.claim(
        "a command started by a model turn outlives SIGKILL of the app-server's process group",
        "Fails" if info["command_survived"] else "Works",
        f"the command (group {info['command']['pgid']}, session {info['command']['sid']}) "
        f"{'was still running' if info['command_survived'] else 'was gone'} 8 s after; "
        f"app-server group {info['app_server']['pgid']}, session {info['app_server']['sid']}; "
        f"in the app-server's group: {info['command_in_app_server_group']}; in its session: {info['command_in_app_server_session']}; "
        f"descends from it: {info['command_descends_from_app_server']}; "
        f"processId of the item {item_ids}, matching processes {info['process_id_matches']}; "
        f"timeline {info['timeline']}",
    )


async def main() -> None:
    res = RowResults("killgroup")
    if sys.argv[1:] == ["turn"]:
        await turn_case(res)
        res.save()
        return
    env.test_home()
    cases = {}
    for number, case in enumerate(
        ("sigkill-group", "sigkill-app-server", "stdin-closed", "sigterm-group")
    ):
        cases[case] = await one_case(res, case, SLEEP_BASE + number)
    res.data["cases"] = cases
    for case, info in cases.items():
        if not info.get("command_found"):
            continue
        res.claim(
            f"{case}: whether the command started by command/exec outlives the app-server",
            "Works" if not info["command_survived"] else "Fails",
            f"the command (pid group {info['command']['pgid']}, session {info['command']['sid']}) "
            f"{'was still running' if info['command_survived'] else 'was gone'} 8 s after; "
            f"app-server group {info['app_server']['pgid']}, session {info['app_server']['sid']}; "
            f"in the app-server's group: {info['command_in_app_server_group']}; in its session: {info['command_in_app_server_session']}; "
            f"descends from it: {info['command_descends_from_app_server']}; timeline {info['timeline']}",
        )
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
