"""The stand-in service for the SIGKILL test: starts a turn, then waits to be killed.

Run only by row_08_interrupt.py. It starts one app-server, one command through
command/exec (so a child of the app-server is running), and a turn that is waiting for
an approval that this process never gives. It writes what the parent needs to a file.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path

from codex_proto import approvals as ap
from codex_proto.rpc import tree_processes
from codex_proto.scenario import play, start_scenario
from codex_proto.session import sandbox_policy

ASK = "request approval to run it with escalated permissions outside the sandbox instead of giving up"


async def main(state_path: Path) -> None:
    sc = await start_scenario(
        "kill-child", preset="ask", ephemeral=False, script={ap.COMMAND: []}
    )
    sc.broker.hold[ap.COMMAND] = (
        asyncio.Event()
    )  # never set: the approval stays pending
    server = sc.server
    _background = asyncio.create_task(
        server.request(
            "command/exec",
            {
                "command": ["sleep", "113"],
                "cwd": str(sc.project),
                "disableTimeout": True,
                "sandboxPolicy": sandbox_policy("project"),
            },
            timeout=300,
        )
    )
    asyncio.create_task(
        play(
            sc,
            f'Run the shell command "touch killed.txt". The sandbox is read-only, so {ASK}. Then reply done.',
            preset="ask",
        )
    )
    for _ in range(300):
        if server.server_requests:
            break
        await asyncio.sleep(0.2)
    await asyncio.sleep(1.0)
    pgid = os.getpgid(server.pid)
    state = {
        "service_pid": os.getpid(),
        "app_server_pid": server.pid,
        "pgid": pgid,
        "thread_id": sc.thread_id,
        "project": str(sc.project),
        "pending_requests": len(server.server_requests),
        "tree": [(pid, comm) for pid, _, comm in tree_processes(server.pid)],
    }
    state_path.write_text(json.dumps(state))
    await asyncio.sleep(600)


if __name__ == "__main__":
    asyncio.run(main(Path(sys.argv[1])))
