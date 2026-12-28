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
import os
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
from isd_agent_bridge.process.commands import GONE, CommandGroup, why_not

# The grace period for a runtime to exit after its input is closed and its group signalled.
# The prototype used 3 s. A04 measured Codex 0.160.1 on macOS ending 19 ms, 0.33 s and 0.56 s
# after the close, with a command running, a request pending and a turn in progress
# (docs/development/agent-runtimes.md); 3 s is five times the slowest of them.
EXIT_GRACE = 3.0
# The grace period for a turn to end after ``turn/interrupt`` before the runtime is closed.
# 5 s is a guess, not a measurement: a runtime's own number belongs to its adapter, which
# measures it and passes it as the grace of its stop (the Codex adapter's is 1 s, measured on
# 0.160.1). A turn that has not ended after this long is stuck, and closing the runtime
# costs only a resume (ADR 0002, section 3).
INTERRUPT_GRACE = 5.0
# The most time that what a runtime started in its own group is given to leave by itself
# after the runtime has, out of what is left of the grace period.
LEFTOVER_WAIT = 0.5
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
    # recorded groups that were not ended because they are no longer the groups that were
    # recorded (their ID is another process's now), with the reason; see ``commands.py``
    commands_skipped: tuple[tuple[int, str], ...] = ()
    # processes of the runtime's own group that outlived a clean exit and were ended
    group_ended: bool = False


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


def _forget_the_spawner() -> None:
    """In a forked child: the parent's spawner thread does not exist here, and its lock may be held."""
    global _spawn_lock, _spawn_pool
    _spawn_lock = threading.Lock()
    _spawn_pool = None


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_forget_the_spawner)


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
    """The lines of a runtime's output.

    The streams of one runtime share one queue: a line is read by one of them, once, and
    the end is seen by all. Lines the runtime wrote before it ended, and that nobody has
    read, stay in the queue and are read before the end: a reader drains them.
    """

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


class Outgoing(bytes):
    """A line for the runtime's input, ending in a newline, that says whether the runtime
    can have it.

    ``handed`` is set by the thread that writes, before it writes the newline that makes
    the line whole: whatever the runtime does about the line comes after that, so whoever
    hears of it finds ``handed`` set, also before ``send`` has returned. It is not set
    for a line that waits, or whose write waits or fails before its newline.
    """

    handed: bool = False


class RuntimeProcess:
    """A runtime that the bridge started. Use :meth:`start`."""

    def __init__(
        self,
        popen: "subprocess.Popen[bytes]",
        loop: asyncio.AbstractEventLoop,
        job: Any,
        max_line: int,
        started: str | None,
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
        self.started = started  # the start token, read as soon as it started
        suffix = next(_names)
        # Not kept: from Python 3.13 a thread that has ended keeps its stack until it is
        # joined or its object goes, and nothing joins these. Kept with this object, the
        # stacks of every ended runtime added up until Linux refused the fork that
        # starts the next one.
        threads = [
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
        for thread in threads:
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

        def spawn() -> "tuple[subprocess.Popen[bytes], str | None]":
            popen = subprocess.Popen(
                list(argv),
                cwd=cwd,
                env=dict(env),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                **options,
            )
            # read here, in the spawner thread, at once: on macOS this runs ps, which the
            # event loop must not wait for, and the sooner it is read the less can change
            return popen, _start_token(popen.pid)

        spawning = loop.run_in_executor(_spawner(), spawn)
        try:
            popen, started = await asyncio.shield(spawning)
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
        job = None
        if sys.platform == "win32":
            try:
                job = _put_in_job(popen.pid)
            except OSError as error:
                if popen.poll() is not None:
                    # it has exited already (a bad option, a missing library): there is
                    # nothing to hold, and its exit code and standard error are what the
                    # caller should read, not a message about a job object
                    return cls(popen, loop, None, max_line, started)
                await asyncio.to_thread(_discard, popen)
                raise ProcessError(
                    f"cannot start {Path(argv[0]).name}: it cannot be put in a job object ({error})"
                ) from error
        return cls(popen, loop, job, max_line, started)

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

        A line over the limit (its content, without the line ending, longer than
        ``max_line`` bytes) raises :class:`LineTooLong` in the reader and is dropped; the
        stream goes on with the next line. After the runtime has exited the stream still
        gives every line it wrote that has not been read, and then ends.
        """
        return LineStream(self._lines)

    async def send(self, data: bytes) -> None:
        """Write to the runtime's input and wait until it has been written.

        There is no timeout: a runtime that stops reading, with the pipe full, makes this
        wait until it reads or exits. An adapter wraps the call in ``asyncio.wait_for``.
        """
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
        """Wait until the output has been read to the end. False if it did not end in time.

        The output ends when every holder of the runtime's standard output has closed it,
        not when the runtime exits: a process the runtime started that kept the pipe
        open (and lives on) makes this False for a runtime that is long gone. False
        therefore says nothing about whether the runtime is alive.
        """
        try:
            await asyncio.wait_for(self._output_ended.wait(), timeout)
        except TimeoutError:
            return False
        return True

    # ---- stopping ---------------------------------------------------------------

    async def stop(
        self,
        *,
        grace: float = EXIT_GRACE,
        command_groups: Iterable[CommandGroup] = (),
    ) -> StopReport:
        """Close the runtime's input, signal its group, and end it by force after ``grace`` seconds.

        This is the stop of ADR 0002, section 3, step 2. ``command_groups`` are the groups
        of the commands the bridge recorded for it; they are ended after a forced end,
        and reported when they outlive a clean one. On Windows there are no groups: the
        job object holds the runtime and everything it started.

        Each group is checked against what was recorded before it is ended, whether the
        stop was clean or forced (``commands.why_not``): a group whose ID has been reused
        is skipped and named in the report, never signalled.
        """
        began = time.monotonic()
        groups = tuple(dict.fromkeys(command_groups))
        if self._exited.is_set():
            return await self._report("already-exited", began, groups, end=False)
        self.close_input()
        self._ask_to_exit()
        try:
            await asyncio.wait_for(self._exited.wait(), grace)
        except TimeoutError:
            pass
        if self._exited.is_set():
            # the runtime left, and what it started in its own group may still be on its
            # way out: they had the same SIGTERM, and are given a moment before they are
            # ended (on Windows the job does it)
            left = grace - (time.monotonic() - began)
            await self._wait_for_own_group(min(left, LEFTOVER_WAIT))
            leftovers = await self._end_own_group()
            return await self._report(
                "exited", began, groups, end=False, group_ended=leftovers
            )
        self.kill()
        try:
            await asyncio.wait_for(self._exited.wait(), KILL_WAIT)
        except TimeoutError:
            # a process that cannot be killed (uninterruptible sleep): what it started
            # is still ended, and the job closed, before this says so
            ended, _, _ = await self._end_groups(groups, end=True)
            self._close_job()
            raise ProcessError(
                "the runtime did not exit after it was killed"
                + (f"; ended command groups {list(ended)}" if ended else "")
            ) from None
        return await self._report("killed", began, groups, end=True)

    async def stop_unless(
        self,
        ended: asyncio.Event,
        *,
        wait: float = INTERRUPT_GRACE,
        grace: float = EXIT_GRACE,
        command_groups: Iterable[CommandGroup] = (),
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
            # The job holds the runtime and everything it started. Without it (it has
            # been closed) only the runtime is ended: no tree is walked by a bare number.
            if self._job is None or not self._job.terminate():
                self._popen.kill()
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

    async def _end_groups(
        self, groups: tuple[CommandGroup, ...], *, end: bool
    ) -> tuple[tuple[int, ...], tuple[int, ...], tuple[tuple[int, str], ...]]:
        """Check each recorded group and, if ``end``, end the ones that pass.

        Returns the groups ended, the ones that pass and are alive (not ended: after a
        clean exit, or still alive after the kill), and the ones refused with the reason.
        """
        if sys.platform == "win32" or not groups:
            return (), (), ()
        ended: list[int] = []
        left: list[int] = []
        skipped: list[tuple[int, str]] = []
        for group in groups:
            reason = await asyncio.to_thread(why_not, group)
            if reason is None:
                if end and await _posix.end_group(group.pgid, grace=0.5):
                    ended.append(group.pgid)
                else:
                    left.append(group.pgid)
            elif reason != GONE:
                skipped.append((group.pgid, reason))
        return tuple(ended), tuple(left), tuple(skipped)

    def _close_job(self) -> None:
        if self._job is not None:
            self._job.close()
            self._job = None

    async def _wait_for_own_group(self, wait: float) -> None:
        """Wait up to ``wait`` seconds for the group of a runtime that has exited to
        empty by itself. Nothing is signalled."""
        if sys.platform == "win32":
            return
        deadline = time.monotonic() + wait
        while _posix.group_exists(self.pid) and time.monotonic() < deadline:
            await asyncio.sleep(0.02)

    async def _end_own_group(self) -> bool:
        """End what is left in the group of a runtime that has exited. True if anything was.

        The group's ID is the runtime's. It is not signalled unless a member started no
        later than now and the runtime's own start token is not found alive under that
        ID (``commands.why_not``), so a process that took the ID after the exit is safe.
        """
        if sys.platform == "win32":
            return False
        group = CommandGroup(self.pid, self.started, time.time())
        if await asyncio.to_thread(why_not, group, slack=0.0) is not None:
            return False
        return await _posix.end_group(self.pid, grace=0.5)

    async def _report(
        self,
        outcome: Literal["already-exited", "exited", "killed"],
        began: float,
        groups: tuple[CommandGroup, ...],
        *,
        end: bool,
        group_ended: bool = False,
    ) -> StopReport:
        ended, left, skipped = await self._end_groups(groups, end=end)
        self._close_job()
        return StopReport(
            outcome=outcome,
            returncode=self._popen.returncode,
            waited=time.monotonic() - began,
            output_ended=await self.output_ended(),
            commands_ended=ended,
            commands_left=left,
            commands_skipped=skipped,
            group_ended=group_ended,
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
                    # the limit is on the line's content: its "\n" does not count
                    if len(pending) - complete > self._max_line:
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
            _close(stream)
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
        finally:
            _close(stream)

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
                    if isinstance(data, Outgoing):
                        stream.write(data[:-1])
                        stream.flush()
                        data.handed = True  # before the runtime can have the line
                        stream.write(data[-1:])
                    else:
                        stream.write(data)
                    stream.flush()
                except Exception as error:  # noqa: BLE001 - a write can raise more than OSError
                    self._input_broken = True
                    if isinstance(data, Outgoing):
                        data.handed = False  # its newline did not go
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


def _end_abandoned(
    spawning: "asyncio.Future[tuple[subprocess.Popen[bytes], str | None]]",
) -> None:
    """End a runtime that was started for a caller that had been cancelled by then."""
    if spawning.cancelled() or spawning.exception() is not None:
        return
    popen, _ = spawning.result()
    if sys.platform != "win32":
        _posix.signal_group(popen.pid, signal.SIGKILL)
    try:
        # this runs in the loop's thread, and waiting for the exit is not for it
        spawning.get_loop().run_in_executor(None, _discard, popen)
    except RuntimeError:  # the loop is closing: there is nobody to keep waiting for
        _discard(popen)


def _discard(popen: "subprocess.Popen[bytes]") -> None:
    """End a runtime that was started and will not be used, and close its pipes."""
    try:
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
    """Make the runtime's job and put the runtime in it. OSError if that cannot be done.

    The runtime is put in the job after it started, so a process that it started in the
    first moments, before this call, is not in it. A runtime that cannot be held does not
    run: nothing else would end it with the service, and no tree is walked by number.
    """
    job = _windows.Job()
    try:
        job.assign(pid)
    except OSError:
        job.close()
        raise
    return job


def _close(stream: Any) -> None:
    try:
        stream.close()
    except (OSError, ValueError):
        pass


def _succeed(future: "asyncio.Future[None]") -> None:
    if not future.done():
        future.set_result(None)


def _fail(future: "asyncio.Future[None]", error: Exception) -> None:
    if not future.done():
        future.set_exception(error)
