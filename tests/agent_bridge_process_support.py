"""What the tests of the process layer share: the stand-in runtime, and ways to look at processes.

Nothing here starts a real ``codex`` or ``claude``.
"""

import asyncio
import functools
import json
import os
import subprocess
import sys
import time
from collections.abc import Callable, Coroutine
from pathlib import Path
from typing import Any

from isd_agent_bridge.process import LineStream, RuntimeProcess

FAKE_RUNTIME = Path(__file__).with_name("agent_bridge_fake_runtime.py")
ON_WINDOWS = sys.platform == "win32"
# a test that hangs ends here instead of holding up CI
TIMEOUT = 90.0


def scenario(
    test: Callable[..., Coroutine[Any, Any, None]],
) -> Callable[..., None]:
    """Run an async test body to its end, with a limit."""

    @functools.wraps(test)
    def run(*args: Any, **kwargs: Any) -> None:
        asyncio.run(asyncio.wait_for(test(*args, **kwargs), TIMEOUT))

    return run


def process_is_alive(pid: int) -> bool:
    """True while the process runs. A process that has exited and waits to be reaped is not alive."""
    if ON_WINDOWS:
        import ctypes

        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined,unused-ignore]
        handle = kernel32.OpenProcess(
            0x1000, False, pid
        )  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        code = ctypes.c_ulong()
        ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        kernel32.CloseHandle(handle)
        return bool(ok) and code.value == 259  # STILL_ACTIVE
    state = subprocess.run(
        ["ps", "-o", "stat=", "-p", str(pid)],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.strip()
    return bool(state) and not state.startswith("Z")


def force_end(pid: int) -> None:
    """End a process, and what it leads, whatever state it is in. For cleaning up after a test."""
    if ON_WINDOWS:
        subprocess.run(
            ["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, check=False
        )
        return
    import signal

    for send in (os.killpg, os.kill):
        try:
            send(pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass


async def wait_until(
    condition: Callable[[], bool], timeout: float = 15.0, what: str = "the condition"
) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError(f"{what} did not come true within {timeout} s")
        await asyncio.sleep(0.05)


def runtime_environment() -> dict[str, str]:
    """An environment the stand-in runtime can start with, on every system."""
    keep = (
        "PATH",
        "SystemRoot",
        "SYSTEMROOT",
        "TMP",
        "TEMP",
        "HOME",
        "VIRTUAL_ENV",
        "LANG",
    )
    return {name: value for name, value in os.environ.items() if name in keep}


class Fake:
    """A started stand-in runtime and the lines it prints."""

    def __init__(
        self,
        process: RuntimeProcess,
        lines: LineStream,
        ready: dict[str, Any],
    ) -> None:
        self.process = process
        self.command: int | None = ready["command"]
        self._lines = lines

    async def raw(self) -> bytes:
        return await asyncio.wait_for(self._lines.__anext__(), 30)

    async def next(self) -> dict[str, Any]:
        return json.loads(await self.raw())  # type: ignore[no-any-return]

    async def say(self, text: str) -> None:
        await self.process.send(text.encode() + b"\n")


async def start_fake(
    folder: Path, cleanup: list[int], *flags: str, **options: Any
) -> Fake:
    """Start the stand-in runtime through the layer and wait until it says it is ready."""
    process = await RuntimeProcess.start(
        [sys.executable, str(FAKE_RUNTIME), *flags],
        cwd=folder,
        env=options.pop("env", None) or runtime_environment(),
        **options,
    )
    cleanup.append(process.pid)
    lines = process.lines()
    first = json.loads(await asyncio.wait_for(lines.__anext__(), 30))
    if first.get("command"):
        cleanup.append(first["command"])
    return Fake(process, lines, first)
