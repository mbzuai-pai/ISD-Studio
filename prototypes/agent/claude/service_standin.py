"""A stand-in for the Studio service, for the "SIGKILL the service mid-turn" check.

It starts one runtime (the replay stand-in or `claude`), sends a message, records the
runtime in a registry file and then waits to be killed. `check_plumbing.py` kills it
with SIGKILL and looks at what is left.

The runtime is started the way every other start of `claude` is: in the guarded
environment (the marked test home as `CLAUDE_CONFIG_DIR`, a home of its own under the
scratch folder, nothing inherited but the replay stand-in's `ISD_FAKE_*` settings) and on
the test model. So `ISD_A03_TEST_HOME` and `ISD_A03_SCRATCH` must be set, and a start
without them is refused. Run against the real `claude`, this still needs the owner's
sign-in decision before phase 2: it sends a message.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path

from . import recovery, runtime
from .harness import Harness, need
from .stream_client import ClaudeProcess, build_argv


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--registry", type=Path, required=True)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--executable", nargs="+", required=True)
    args = parser.parse_args()
    harness = Harness(
        runtime.check_test_home(need(runtime.TEST_HOME_VAR)),
        runtime.check_scratch(need("ISD_A03_SCRATCH")),
        args.executable,
        args.project,
    )
    replay_settings = {
        name: value
        for name, value in os.environ.items()
        if name.startswith("ISD_FAKE_")
    }
    client = ClaudeProcess(
        build_argv(harness.spec()),  # the test model, never the CLI's default
        env=harness.env(replay_settings),
        cwd=args.project,
    )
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
