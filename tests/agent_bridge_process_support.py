"""What the tests of the process layer share: the stand-in runtime, and ways to look at processes.

Nothing here starts a real ``codex`` or ``claude``, and nothing signals a process by a bare
number: a test holds the object that started a process, or, for a process another one
started, its number together with its start token, read when the test learned of it
(:class:`Cleanup`).
"""

import asyncio
import contextlib
import functools
import json
import os
import platform
import signal
import subprocess
import sys
import time
from collections.abc import Callable, Coroutine, Iterable, Iterator
from pathlib import Path
from typing import Any

import pytest

from isd_agent_bridge.process import LineStream, RuntimeProcess

FAKE_RUNTIME = Path(__file__).with_name("agent_bridge_fake_runtime.py")
ON_WINDOWS = sys.platform == "win32"
# a test that hangs ends here instead of holding up CI
TIMEOUT = 90.0

if not ON_WINDOWS:
    from isd_agent_bridge.process import _posix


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
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined,unused-ignore]
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.GetExitCodeProcess.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(wintypes.DWORD),
        ]
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel32.OpenProcess(
            0x1000, False, pid
        )  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        code = wintypes.DWORD()
        ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        kernel32.CloseHandle(handle)
        return bool(ok) and code.value == 259  # STILL_ACTIVE
    state = subprocess.run(
        [_posix.PS, "-o", "stat=", "-p", str(pid)],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.strip()
    return bool(state) and not state.startswith("Z")


SIGNAL_NAMES = {int(each): each.name for each in signal.Signals}


def signal_names(mask: str) -> str:
    """The signals set in a mask of ``/proc/<pid>/status`` (hexadecimal), by name."""
    bits = int(mask, 16)
    names = [SIGNAL_NAMES.get(n, f"#{n}") for n in range(1, 65) if bits >> (n - 1) & 1]
    return ",".join(names) or "none"


def signal_state(status: str) -> str:
    """Which signals a process has pending, blocked, ignored and caught, from its status text."""
    shown = []
    for line in status.splitlines():
        name, _, value = line.partition(":")
        if name in ("ShdPnd", "SigPnd", "SigBlk", "SigIgn", "SigCgt"):
            shown.append(f"{name}={signal_names(value.strip())}")
        elif name in ("State", "Threads"):
            shown.append(f"{name}={value.strip()}")
    return " ".join(shown)


def describe(pid: int, stacks: Path | None = None) -> str:
    """What the system says of a process, for the message of a test that failed.

    On Linux also its signals (a signal that is pending or blocked is not a signal that
    was ignored), what the kernel has it waiting on, and, if the stand-in was started with
    ``FAKE_RUNTIME_STACKS`` set to ``stacks``, where its threads are.
    """
    if ON_WINDOWS:
        return f"process {pid}: alive={process_is_alive(pid)}"
    shown = subprocess.run(
        [_posix.PS, "-o", "pid,ppid,pgid,sid,stat,args", "-p", str(pid)],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.strip()
    more = ""
    if platform.system() == "Linux":
        try:
            more += "; " + signal_state(Path(f"/proc/{pid}/status").read_text())
            more += f" wchan={Path(f'/proc/{pid}/wchan').read_text().strip() or '-'}"
        except OSError:
            more += "; /proc has nothing of it"
    if stacks is not None and stacks.exists() and stacks.stat().st_size:
        more += "\nits stacks:\n" + stacks.read_text(errors="replace")[-3000:]
    return f"{platform.system()} {platform.release()}; {shown or f'process {pid} is gone'}{more}"


def can_be_signalled_by_number(pid: int) -> bool:
    """False for the numbers that reach more than one process: 0, negatives, init, this runner and its group."""
    group = getattr(os, "getpgrp", lambda: -1)()
    return pid > 1 and pid not in (os.getpid(), group)


class Cleanup:
    """What a test started, held so that what is left of it is ended and nothing else is.

    A runtime is ended through its :class:`RuntimeProcess`, a service through its
    ``Popen``: both do nothing once the process has exited. A process that one of those
    started (a command, a child, a runtime that a stand-in service started) is held by its
    number and its start token, read when the test learned of it, and is ended only if the
    token still matches, so a number that has been reused is left alone. On Windows the
    job of each runtime ends what it started, so there is nothing to hold.
    """

    def __init__(self) -> None:
        self._runtimes: list[RuntimeProcess] = []
        self._popens: list[subprocess.Popen[bytes]] = []
        self._others: list[tuple[int, str | None]] = []

    def runtime(self, process: RuntimeProcess) -> None:
        self._runtimes.append(process)

    def popen(self, popen: "subprocess.Popen[bytes]") -> None:
        self._popens.append(popen)

    def process(self, pid: int | None) -> None:
        """Hold a process that something else started, by its number and its start token."""
        if pid is None or sys.platform == "win32":
            return
        self._others.append((pid, _posix.start_token(pid)))

    def end_all(self) -> None:
        with real_signals():
            for process in self._runtimes:
                process.kill()
            for popen in self._popens:
                with contextlib.suppress(OSError):
                    popen.kill()
                with contextlib.suppress(OSError, subprocess.TimeoutExpired):
                    popen.wait(timeout=5)
            for pid, token in self._others:
                end_if_the_same(pid, token)


# The calls that end what a test left. They are bound when this module is imported, before
# any test replaces ``os.kill`` or ``os.killpg`` to forbid a signal (``forbid_signals``). A
# test that fails with the replacement still in place must not have its cleanup refused too,
# or its processes run on until they end by themselves: ``Cleanup.end_all`` runs with these.
_REAL_KILL = os.kill
_REAL_KILLPG = getattr(os, "killpg", None)


@contextlib.contextmanager
def real_signals() -> Iterator[None]:
    """Run with ``os.kill`` and ``os.killpg`` as they were when this module was imported."""
    forbidding = (os.kill, getattr(os, "killpg", None))
    os.kill = _REAL_KILL
    if _REAL_KILLPG is not None:
        os.killpg = _REAL_KILLPG
    try:
        yield
    finally:
        os.kill = forbidding[0]
        if forbidding[1] is not None:
            os.killpg = forbidding[1]


def end_if_the_same(pid: int, token: str | None) -> None:
    """End ``pid``, and its session if it leads one, if it is still the process that had ``token``."""
    if sys.platform == "win32":
        return
    if token is None or not can_be_signalled_by_number(pid):
        return
    if _posix.start_token(pid) != token:
        return  # a later process has the number
    try:
        if os.getsid(pid) == pid:
            os.killpg(pid, signal.SIGKILL)
        else:
            os.kill(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def forbid_signals(
    monkeypatch: pytest.MonkeyPatch, numbers: Iterable[int]
) -> list[tuple[str, int, int]]:
    """Make a signal to one of ``numbers`` fail the test instead of being sent.

    ``os.kill`` and ``os.killpg`` are replaced for the length of the test. A call with a
    signal other than 0 to a forbidden number raises ``AssertionError`` and is listed in
    what this returns; every other call goes through. The tests of the guards use it, so
    that a guard that broke fails a test and does not signal the runner's own group.
    """
    forbidden = set(numbers)
    refused: list[tuple[str, int, int]] = []
    real_kill = os.kill
    real_killpg = getattr(os, "killpg", None)

    def kill(pid: int, sig: int) -> None:
        if sig != 0 and pid in forbidden:
            refused.append(("kill", pid, int(sig)))
            raise AssertionError(f"os.kill({pid}, {int(sig)}) was called")
        real_kill(pid, sig)

    def killpg(pgid: int, sig: int) -> None:
        if sig != 0 and pgid in forbidden:
            refused.append(("killpg", pgid, int(sig)))
            raise AssertionError(f"os.killpg({pgid}, {int(sig)}) was called")
        assert real_killpg is not None
        real_killpg(pgid, sig)

    monkeypatch.setattr(os, "kill", kill)
    if real_killpg is not None:
        monkeypatch.setattr(os, "killpg", killpg)
    return refused


async def wait_until(
    condition: Callable[[], bool],
    timeout: float = 15.0,
    what: str = "the condition",
    detail: Callable[[], str] | None = None,
) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() > deadline:
            more = f" ({detail()})" if detail is not None else ""
            raise AssertionError(f"{what} did not come true within {timeout} s{more}")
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
        self.ready = ready
        self._lines = lines

    @property
    def command(self) -> int:
        """The process ID of the command the stand-in started, which leads its own group."""
        number = self.ready["command"]
        assert number is not None, "the stand-in was not started with --command"
        return int(number)

    def started(self, name: str) -> int:
        """The process ID of ``child``, ``member`` (of a command tree) or ``holder``."""
        return int(self.ready["processes"][name])

    async def raw(self) -> bytes:
        return await asyncio.wait_for(self._lines.__anext__(), 30)

    async def next(self) -> dict[str, Any]:
        return json.loads(await self.raw())  # type: ignore[no-any-return]

    async def say(self, text: str) -> None:
        await self.process.send(text.encode() + b"\n")


async def start_fake(
    folder: Path, cleanup: Cleanup, *flags: str, **options: Any
) -> Fake:
    """Start the stand-in runtime through the layer and wait until it says it is ready."""
    process = await RuntimeProcess.start(
        [sys.executable, str(FAKE_RUNTIME), *flags],
        cwd=folder,
        env=options.pop("env", None) or runtime_environment(),
        **options,
    )
    cleanup.runtime(process)
    lines = process.lines()
    first = json.loads(await asyncio.wait_for(lines.__anext__(), 30))
    for pid in first["processes"].values():
        cleanup.process(pid)
    return Fake(process, lines, first)
