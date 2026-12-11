"""One runtime process: how it starts, how its pipes are read, and how it is stopped.

Pipes are read and written by threads that hand their results to the event loop, not by
``asyncio.create_subprocess_exec``. That needs the loop to implement subprocesses, which
the selector loop does not on Windows, and a service that runs under uvicorn does not get
to choose its loop. A thread per pipe works under any loop on every system (ADR 0002,
section 3; Agent runtimes, "Still unproven for Codex": pipes under the Windows event loop).

The stop is ADR 0002, section 3, step 2: close the runtime's input, signal its group, and
if it has not exited after a grace period end it and the command groups the bridge
recorded for it. On Windows the job object (``_windows.py``) ends the tree instead.
"""

import asyncio
import concurrent.futures
import dataclasses
import io
import itertools
import queue
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from collections.abc import Callable, Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any, Literal

from isd_agent_bridge.process import _posix, _windows

# The grace period for a runtime to exit after its input is closed and its group signalled.
# The prototype used 3 s and A02 saw the app-server end a command within 0.3 s on macOS
# (ADR 0002, section 3); this keeps 3 s.
EXIT_GRACE = 3.0
# The grace period for a turn to end after ``turn/interrupt`` before the runtime is closed.
# A02 saw ``turn/completed`` 2 ms after the request during a command. What a long MCP tool
# call does has not been seen on a real Codex, so this is a guess that a real turn settles.
INTERRUPT_GRACE = 5.0
# How long to wait for the exit after the final kill, and for the output to be read to the end.
KILL_WAIT = 2.0
OUTPUT_WAIT = 2.0
# One line of a runtime's output, in bytes. A longer one is dropped and reported.
MAX_LINE = 32 * 1024 * 1024
# What is kept of a runtime's standard error.
STDERR_KEEP = 64 * 1024

_UNSUPPORTED = (".cmd", ".bat")


class ProcessError(Exception):
    """Something about a runtime process went wrong."""


class InputClosed(ProcessError):
    """The runtime's input is closed or broken: nothing more can be sent."""


class LineTooLong(ProcessError):
    """The runtime wrote a line longer than the limit."""


class UnsupportedExecutable(ProcessError):
    """A program that cannot be started safely."""


@dataclasses.dataclass(frozen=True)
class StopReport:
    """What a stop did, for the adapter to tell the core (ADR 0002, section 3)."""

    outcome: Literal["already-exited", "exited", "killed"]
    # "exited": it left within the grace period; "killed": it had to be ended by force
    returncode: int | None
    waited: float  # seconds from the request to the exit
    output_ended: bool  # its output was read to the end
    commands_ended: tuple[int, ...] = ()  # recorded command groups that the stop ended
    commands_left: tuple[int, ...] = ()  # recorded command groups still alive after it


def check_executable(program: str, *, windows: bool | None = None) -> None:
    """Refuse a Windows batch file: its arguments go through ``cmd.exe``'s own parsing.

    ADR 0002 (Agent runtimes) starts ``codex.exe``, never the npm ``.cmd`` shim.
    """
    on_windows = sys.platform == "win32" if windows is None else windows
    if on_windows and program.lower().endswith(_UNSUPPORTED):
        raise UnsupportedExecutable(
            f"{Path(program).name} is a batch file; start the program it runs"
        )


# Every runtime starts from this one thread. PR_SET_PDEATHSIG follows the thread that
# started the child, so the thread must live as long as the service (ADR 0002, section 3).
_spawn_lock = threading.Lock()
_spawn_pool: concurrent.futures.ThreadPoolExecutor | None = None


def _spawner() -> concurrent.futures.ThreadPoolExecutor:
    global _spawn_pool
    with _spawn_lock:
        if _spawn_pool is None:
            _spawn_pool = concurrent.futures.ThreadPoolExecutor(
                max_workers=1, thread_name_prefix="isd-agent-spawner"
            )
        return _spawn_pool


_EOF = object()


class LineStream:
    """The lines of a runtime's output. Every stream of one runtime reads the same lines."""

    def __init__(self, lines: "asyncio.Queue[Any]") -> None:
        self._lines = lines

    def __aiter__(self) -> "LineStream":
        return self

    async def __anext__(self) -> bytes:
        item = await self._lines.get()
        if item is _EOF:
            self._lines.put_nowait(_EOF)  # the end is seen by every reader
            raise StopAsyncIteration
        if isinstance(item, Exception):
            raise item
        assert isinstance(item, bytes)
        return item


_names = itertools.count(1)


class RuntimeProcess:
    """A runtime that the bridge started. Use :meth:`start`."""

    def __init__(
        self,
        popen: "subprocess.Popen[bytes]",
        loop: asyncio.AbstractEventLoop,
        job: Any,
        max_line: int,
    ) -> None:
        self._popen = popen
        self._loop = loop
        self._job = job  # a Windows job object, or None
        self._max_line = max_line
        self._lines: asyncio.Queue[Any] = asyncio.Queue()
        self._exited = asyncio.Event()
        self._output_ended = asyncio.Event()
        self._input_closed = False
        self._input_broken = False
        self._input: queue.Queue[tuple[bytes, asyncio.Future[None]] | None] = (
            queue.Queue()
        )
        self._stderr: deque[bytes] = deque()
        self._stderr_size = 0
        self._stderr_lock = threading.Lock()
        self.pid = popen.pid
        self.started: str | None = _start_token(popen.pid)
        suffix = next(_names)
        self._threads = [
            threading.Thread(
                target=self._read_output, name=f"isd-out-{suffix}", daemon=True
            ),
            threading.Thread(
                target=self._read_errors, name=f"isd-err-{suffix}", daemon=True
            ),
            threading.Thread(
                target=self._write_input, name=f"isd-in-{suffix}", daemon=True
            ),
            threading.Thread(
                target=self._wait_for_exit, name=f"isd-wait-{suffix}", daemon=True
            ),
        ]
        for thread in self._threads:
            thread.start()

    @classmethod
    async def start(
        cls,
        argv: Sequence[str],
        *,
        cwd: Path,
        env: Mapping[str, str],
        max_line: int = MAX_LINE,
    ) -> "RuntimeProcess":
        """Start a runtime with exactly this environment, in a session or job of its own."""
        if not argv:
            raise ProcessError("no program to start")
        check_executable(argv[0])
        if not cwd.is_absolute():
            raise ProcessError("the working directory is absolute")
        loop = asyncio.get_running_loop()
        try:
            options = (
                _windows.spawn_options()
                if sys.platform == "win32"
                else _posix.spawn_options()
            )
        except OSError as error:
            raise ProcessError(f"cannot start {Path(argv[0]).name}: {error}") from error

        def spawn() -> "subprocess.Popen[bytes]":
            return subprocess.Popen(
                list(argv),
                cwd=cwd,
                env=dict(env),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                **options,
            )

        spawning = loop.run_in_executor(_spawner(), spawn)
        try:
            popen = await asyncio.shield(spawning)
        except asyncio.CancelledError:
            # the child may still be made, and nothing else knows of it: end it when it is
            spawning.add_done_callback(_end_abandoned)
            raise
        except OSError as error:
            raise ProcessError(
                f"cannot start {Path(argv[0]).name}: {error.strerror or error}"
            ) from error
        except subprocess.SubprocessError as error:
            # a step between fork and exec failed: on Linux, the parent-death signal
            raise ProcessError(
                f"cannot start {Path(argv[0]).name}: a step before it started failed ({error})"
            ) from error
        job = _put_in_job(popen.pid) if sys.platform == "win32" else None
        return cls(popen, loop, job, max_line)

    # ---- state ------------------------------------------------------------------

    @property
    def returncode(self) -> int | None:
        return self._popen.returncode

    @property
    def exited(self) -> bool:
        return self._exited.is_set()

    @property
    def in_job(self) -> bool:
        """True on Windows while the runtime is in the job object that ends it and its commands."""
        return self._job is not None

    @property
    def input_open(self) -> bool:
        return not (self._input_closed or self._input_broken)

    def stderr_tail(self) -> str:
        """The end of what the runtime wrote to its standard error, decoded leniently.

        It may hold anything the runtime printed, so the caller scrubs it before it is
        logged or shown.
        """
        with self._stderr_lock:
            return b"".join(self._stderr).decode("utf-8", errors="replace")

    # ---- output and input -------------------------------------------------------

    def lines(self) -> "LineStream":
        """The runtime's output, a line at a time, without the line ending, until it ends.

        A line over the limit raises :class:`LineTooLong` and is dropped; the stream
        goes on with the next line.
        """
        return LineStream(self._lines)

    async def send(self, data: bytes) -> None:
        """Write to the runtime's input and wait until it has been written."""
        if not self.input_open:
            raise InputClosed("the runtime's input is closed")
        done: asyncio.Future[None] = self._loop.create_future()
        self._input.put((data, done))
        await done

    def close_input(self) -> None:
        """Close the runtime's input. A runtime reads that as the request to exit."""
        if not self._input_closed:
            self._input_closed = True
            self._input.put(None)

    async def wait(self) -> int:
        await self._exited.wait()
        assert self._popen.returncode is not None
        return self._popen.returncode

    async def output_ended(self, timeout: float = OUTPUT_WAIT) -> bool:
        """Wait until the output has been read to the end. False if it did not end in time."""
        try:
            await asyncio.wait_for(self._output_ended.wait(), timeout)
        except TimeoutError:
            return False
        return True

    # ---- stopping ---------------------------------------------------------------

    async def stop(
        self, *, grace: float = EXIT_GRACE, command_groups: Iterable[int] = ()
    ) -> StopReport:
        """Close the runtime's input, signal its group, and end it by force after ``grace`` seconds.

        This is the stop of ADR 0002, section 3, step 2. ``command_groups`` are the groups
        of the commands the bridge recorded for it; they are ended after a forced end,
        and reported when they outlive a clean one. On Windows there are no groups: the
        job object holds the runtime and everything it started.
        """
        began = time.monotonic()
        groups = tuple(dict.fromkeys(command_groups))
        if self._exited.is_set():
            return await self._report("already-exited", began, groups, ended=())
        self.close_input()
        self._ask_to_exit()
        try:
            await asyncio.wait_for(self._exited.wait(), grace)
        except TimeoutError:
            pass
        if self._exited.is_set():
            return await self._report("exited", began, groups, ended=())
        self.kill()
        try:
            await asyncio.wait_for(self._exited.wait(), KILL_WAIT)
        except TimeoutError:
            raise ProcessError("the runtime did not exit after it was killed") from None
        ended = await self._end_groups(groups)
        return await self._report("killed", began, groups, ended=ended)

    async def stop_unless(
        self,
        ended: asyncio.Event,
        *,
        wait: float = INTERRUPT_GRACE,
        grace: float = EXIT_GRACE,
        command_groups: Iterable[int] = (),
    ) -> StopReport | None:
        """Stop the runtime unless ``ended`` is set within ``wait`` seconds.

        This is step 3 of ADR 0002, section 3: after ``turn/interrupt`` the adapter waits
        for the turn to end, and closes the runtime if it does not. None means the turn
        ended and nothing was stopped.
        """
        try:
            await asyncio.wait_for(ended.wait(), wait)
        except TimeoutError:
            return await self.stop(grace=grace, command_groups=command_groups)
        return None

    def kill(self) -> None:
        """End the runtime and what it started by force, without waiting."""
        if self._popen.poll() is not None:
            return
        if sys.platform == "win32":
            if self._job is not None and self._job.terminate():
                return
            _windows.taskkill_tree(self.pid)
        else:
            if not _posix.signal_group(self.pid, signal.SIGKILL):
                _posix.signal_process(self.pid, signal.SIGKILL)

    def _ask_to_exit(self) -> None:
        # Windows has no signal to send: the closed input is the request, and the job
        # object is the force. On macOS and Linux A02 closed the input and sent SIGTERM
        # to the group, one right after the other.
        if sys.platform != "win32" and self._popen.poll() is None:
            if not _posix.signal_group(self.pid, signal.SIGTERM):
                _posix.signal_process(self.pid, signal.SIGTERM)

    async def _end_groups(self, groups: tuple[int, ...]) -> tuple[int, ...]:
        if sys.platform == "win32" or not groups:
            return ()
        return tuple([g for g in groups if await _posix.end_group(g, grace=0.5)])

    async def _report(
        self,
        outcome: Literal["already-exited", "exited", "killed"],
        began: float,
        groups: tuple[int, ...],
        *,
        ended: tuple[int, ...],
    ) -> StopReport:
        if self._job is not None:
            self._job.close()
            self._job = None
        left: tuple[int, ...] = ()
        if sys.platform != "win32":
            left = tuple(g for g in groups if g not in ended and _posix.group_exists(g))
        return StopReport(
            outcome=outcome,
            returncode=self._popen.returncode,
            waited=time.monotonic() - began,
            output_ended=await self.output_ended(),
            commands_ended=ended,
            commands_left=left,
        )

    # ---- the threads ------------------------------------------------------------

    def _post(self, call: Callable[..., Any], *args: Any) -> None:
        """Run ``call`` on the loop; drop it if the loop is already closed."""
        try:
            self._loop.call_soon_threadsafe(call, *args)
        except RuntimeError:
            pass

    def _read_output(self) -> None:
        stream = self._popen.stdout
        assert stream is not None
        pending = bytearray()
        dropped = 0
        try:
            while True:
                part = stream.readline(65536)
                if not part:
                    break
                complete = part.endswith(b"\n")
                if dropped:
                    dropped += len(part)
                else:
                    pending += part
                    if len(pending) > self._max_line:
                        dropped = len(pending)
                        pending.clear()
                if not complete:
                    continue
                if dropped:
                    self._post(
                        self._lines.put_nowait,
                        LineTooLong(f"a line of {dropped} bytes"),
                    )
                    dropped = 0
                else:
                    self._post(self._lines.put_nowait, bytes(pending).rstrip(b"\r\n"))
                    pending.clear()
            if pending and not dropped:
                self._post(self._lines.put_nowait, bytes(pending).rstrip(b"\r\n"))
        except (OSError, ValueError):
            pass
        finally:
            self._post(self._lines.put_nowait, _EOF)
            self._post(self._output_ended.set)

    def _read_errors(self) -> None:
        stream = self._popen.stderr
        assert isinstance(stream, io.BufferedReader)
        try:
            while True:
                part = stream.read1(4096)
                if not part:
                    break
                with self._stderr_lock:
                    self._stderr.append(part)
                    self._stderr_size += len(part)
                    while self._stderr_size > STDERR_KEEP and len(self._stderr) > 1:
                        self._stderr_size -= len(self._stderr.popleft())
        except (OSError, ValueError):
            pass

    def _write_input(self) -> None:
        stream = self._popen.stdin
        assert stream is not None
        try:
            while True:
                item = self._input.get()
                if item is None:
                    break
                data, done = item
                try:
                    if self._input_broken:
                        raise BrokenPipeError
                    stream.write(data)
                    stream.flush()
                except (OSError, ValueError) as error:
                    self._input_broken = True
                    self._post(
                        _fail, done, InputClosed(f"the runtime's input broke: {error}")
                    )
                else:
                    self._post(_succeed, done)
        finally:
            self._input_broken = True
            while True:  # whatever was queued behind the close or the break
                try:
                    item = self._input.get_nowait()
                except queue.Empty:
                    break
                if item is not None:
                    self._post(
                        _fail, item[1], InputClosed("the runtime's input is closed")
                    )
            try:
                stream.close()
            except (OSError, ValueError):
                pass

    def _wait_for_exit(self) -> None:
        self._popen.wait()
        self._post(self._exited.set)


def _end_abandoned(spawning: "asyncio.Future[subprocess.Popen[bytes]]") -> None:
    """End a runtime that was started for a caller that had been cancelled by then."""
    if spawning.cancelled() or spawning.exception() is not None:
        return
    popen = spawning.result()
    try:
        if sys.platform == "win32":
            _windows.taskkill_tree(popen.pid)
        else:
            _posix.signal_group(popen.pid, signal.SIGKILL)
            popen.kill()
        popen.wait(timeout=KILL_WAIT)
    except (OSError, subprocess.TimeoutExpired):
        pass
    for stream in (popen.stdin, popen.stdout, popen.stderr):
        if stream is not None:
            stream.close()


def _start_token(pid: int) -> str | None:
    return None if sys.platform == "win32" else _posix.start_token(pid)


def _put_in_job(pid: int) -> Any:
    """Make the session's job and put the runtime in it; None if that cannot be done.

    The runtime is put in the job after it started, so a process that it started in the
    first moments, before this call, is not in it. ``taskkill /T`` is the fallback for a
    runtime that could not be put in a job at all.
    """
    try:
        job = _windows.Job()
    except OSError:
        return None
    if not job.assign(pid):
        job.close()
        return None
    return job


def _succeed(future: "asyncio.Future[None]") -> None:
    if not future.done():
        future.set_result(None)


def _fail(future: "asyncio.Future[None]", error: Exception) -> None:
    if not future.done():
        future.set_exception(error)
