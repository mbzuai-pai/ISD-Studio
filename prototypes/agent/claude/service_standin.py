"""A stand-in for the Studio service, for the "SIGKILL the service mid-turn" check.

It starts one runtime (the replay stand-in or `claude`), sends a message, records the
runtime in a registry file and then waits to be killed. `check_plumbing.py` kills it
with SIGKILL and looks at what is left.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path

from . import recovery
from .stream_client import ClaudeProcess, SessionSpec, build_argv


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--registry", type=Path, required=True)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--executable", nargs="+", required=True)
    args = parser.parse_args()
    spec = SessionSpec(cwd=args.project, executable=args.executable)
    client = ClaudeProcess(build_argv(spec), env=dict(os.environ), cwd=args.project)
    await client.start()
    await client.send_user(
        "work for a long time", "00000000-0000-4000-8000-0000000000e1"
    )
    recovery.register(args.registry, "session-1", client.pid, os.getpid())
    sys.stdout.write("ready\n")
    sys.stdout.flush()
    while True:
        await asyncio.sleep(3600)


if __name__ == "__main__":
    asyncio.run(main())
