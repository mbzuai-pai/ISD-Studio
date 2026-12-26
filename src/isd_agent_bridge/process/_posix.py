"""macOS and Linux: sessions and groups, signals, and the process table.

A runtime starts in a session of its own, so its process group is its own process ID and
signalling the group reaches what it started. A Codex command is the exception: it runs in
a session and group of its own, which is why the bridge records each one (ADR 0002,
section 3).
"""

import asyncio
import calendar
import ctypes
import os
import signal
import subprocess
import sys
import time
from collections.abc import Callable
from typing import Any, NamedTuple

PR_SET_PDEATHSIG = 1  # linux/prctl.h
PS_TIMEOUT = 10.0  # seconds a ps may take before it counts as failed
# The system's own programs, by full path. Left to the PATH, a service whose PATH lacks
# /usr/sbin would know no boot and so end no runtime that was left over, and a PATH that
# begins with a project's folder could give it the project's ps.
PS = "/bin/ps" if os.path.exists("/bin/ps") else "/usr/bin/ps"
SYSCTL = "/usr/sbin/sysctl"  # read on macOS only


class ProcessRow(NamedTuple):
    pid: int
    ppid: int
    pgid: int
    zombie: bool


def spawn_options() -> dict[str, Any]:
    """The ``Popen`` options of a runtime: a session of its own and, on Linux, a parent-death signal."""
    options: dict[str, Any] = {"start_new_session": True}
    hook = _die_with_the_parent()
    if hook is not None:
        options["preexec_fn"] = hook
    return options


def _die_with_the_parent() -> Callable[[], None] | None:
    """``PR_SET_PDEATHSIG`` with ``SIGTERM``, never ``SIGKILL`` (ADR 0002, section 3).

    A Codex app-server that gets ``SIGTERM`` ends its commands as it does when asked to
    stop. The signal follows the thread that started the child, not the process, which is
    why ``RuntimeProcess`` starts runtimes from one thread that lives as long as the
    service. The libc function is looked up here, in the parent, so that the code that
    runs between fork and exec only calls it.

    It is the only way a runtime that ignores a closed input ends with its service on
    Linux, so a system where it cannot be set is an error, not a runtime that is left
    to outlive the service: the lookup raises ``OSError`` and so does the hook, which
    ``subprocess`` reports as a ``SubprocessError``.
    """
    if sys.platform != "linux":
        return None
    try:
        prctl = ctypes.CDLL(None, use_errno=True).prctl
    except (OSError, AttributeError) as error:
        raise OSError(
            "this system has no prctl to set the runtime's parent-death signal with"
        ) from error
    prctl.argtypes = [
        ctypes.c_int,
        ctypes.c_ulong,
        ctypes.c_ulong,
        ctypes.c_ulong,
        ctypes.c_ulong,
    ]
    prctl.restype = ctypes.c_int
    parent = os.getpid()
    sigterm = int(signal.SIGTERM)

    def hook() -> None:
        if prctl(PR_SET_PDEATHSIG, sigterm, 0, 0, 0) != 0:
            raise OSError(ctypes.get_errno(), "prctl(PR_SET_PDEATHSIG) failed")
        if os.getppid() != parent:  # the parent died before the signal was set
            os._exit(1)

    return hook


def may_signal(number: int) -> bool:
    """False for a number whose signal would reach more than the one process or group recorded.

    That is 0 and the negatives (this process's group, or, for ``killpg``, one other
    process), 1 (init, or the container's), this service's own process and its own group.
    Every function here that signals or probes by number starts with this check, so that no
    caller, and no record read from disk, can make the layer signal them.
    """
    return (
        type(number) is int
        and number > 1
        and number
        not in (
            os.getpid(),
            os.getpgrp(),
        )
    )


def signal_group(pgid: int, sig: signal.Signals) -> bool:
    """Send ``sig`` to a group. False when no such group exists or it is not ours to signal."""
    if not may_signal(pgid):
        return False
    try:
        os.killpg(pgid, sig)
    except (ProcessLookupError, PermissionError):
        return False
    return True


def signal_process(pid: int, sig: signal.Signals) -> bool:
    if not may_signal(pid):
        return False
    try:
        os.kill(pid, sig)
    except (ProcessLookupError, PermissionError):
        return False
    return True


def process_exists(pid: int) -> bool:
    """True while a process, a zombie too, has this ID; also for a number not to be probed.

    It asks without signalling (signal 0), and the guard comes first like everywhere here.
    Where it cannot tell it says True: the one thing a caller does with a False is treat
    the process as gone.
    """
    if not may_signal(pid):
        return True
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True  # it exists and is not ours
    return True


def group_exists(pgid: int) -> bool:
    """True while any process, a zombie too, is in the group."""
    if not may_signal(pgid):
        return False
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True  # it exists and is not ours
    return True


def parse_proc_stat(pid: int, text: str) -> ProcessRow | None:
    """The row for ``/proc/<pid>/stat``, or None if it is not one.

    The name in the second field may hold spaces and brackets, so the rest is read after
    the last ``)``: state, parent, group.
    """
    fields = text[text.rfind(")") + 2 :].split()
    try:
        return ProcessRow(pid, int(fields[1]), int(fields[2]), fields[0] == "Z")
    except (IndexError, ValueError):
        return None


def _proc_table() -> list[ProcessRow]:
    rows: list[ProcessRow] = []
    with os.scandir("/proc") as entries:
        for entry in entries:
            if not entry.name.isdigit():
                continue
            try:
                with open(
                    f"/proc/{entry.name}/stat", encoding="utf-8", errors="replace"
                ) as handle:
                    text = handle.read()
            except OSError:
                continue  # it ended since the listing
            row = parse_proc_stat(int(entry.name), text)
            if row is not None:
                rows.append(row)
    return rows


def process_table() -> list[ProcessRow]:
    """Every process: ID, parent, group, and whether it has exited and waits to be reaped.

    Read from ``/proc`` on Linux, which needs no program and no parsing of its output;
    ``ps`` elsewhere. Raises ``OSError`` or ``subprocess.SubprocessError`` if it cannot be read.
    """
    if sys.platform == "linux":
        try:
            return _proc_table()
        except OSError:
            pass  # no /proc: ps may still do
    out = subprocess.run(
        [PS, "-A", "-o", "pid=,ppid=,pgid=,stat="],
        capture_output=True,
        text=True,
        check=True,
        timeout=PS_TIMEOUT,
        env={**os.environ, "LC_ALL": "C"},
    ).stdout
    rows: list[ProcessRow] = []
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 4 and parts[0].isdigit():
            rows.append(
                ProcessRow(
                    int(parts[0]),
                    int(parts[1]),
                    int(parts[2]),
                    parts[3].startswith("Z"),
                )
            )
    return rows


def group_members(pgid: int, table: list[ProcessRow] | None = None) -> list[int]:
    """The live processes of a group."""
    return [
        r.pid for r in (table or process_table()) if r.pgid == pgid and not r.zombie
    ]


def descendants(root: int, table: list[ProcessRow] | None = None) -> list[ProcessRow]:
    """The live processes below ``root``, however deep, whatever group they are in."""
    rows = table if table is not None else process_table()
    children: dict[int, list[ProcessRow]] = {}
    for row in rows:
        children.setdefault(row.ppid, []).append(row)
    found: list[ProcessRow] = []
    stack = [root]
    seen = {root}
    while stack:
        for row in children.get(stack.pop(), []):
            if row.pid not in seen:
                seen.add(row.pid)
                stack.append(row.pid)
                if not row.zombie:
                    found.append(row)
    return found


def command_groups_below(root: int, table: list[ProcessRow] | None = None) -> set[int]:
    """The groups, other than ``root``'s own, that hold a process below ``root``.

    A Codex command runs in a group of its own, so it is not reached by signalling the
    app-server's group. This is the scan that finds it; the command's ``processId`` is not
    used (ADR 0005, point 1).
    """
    rows = table if table is not None else process_table()
    own = next((r.pgid for r in rows if r.pid == root), None)
    return {r.pgid for r in descendants(root, rows) if r.pgid != own}


def start_token(pid: int) -> str | None:
    """What identifies this process and no later one with the same ID, or None if it is gone.

    The token is meant to be compared with an earlier reading of the same function. On
    Linux it is the boot and the start tick; elsewhere the start time that ``ps`` prints,
    in UTC, so that a change of time zone does not make a process look like another one.
    """
    if sys.platform == "linux":
        ticks = _linux_start_ticks(pid)
        boot = boot_id()
        if ticks is None or boot is None:
            return None
        return f"{boot}:{ticks}"
    return _ps_start_text(pid)


def boot_id() -> str | None:
    """What identifies this boot of the machine, or None if the system does not say.

    A process, a group and an ID of either mean nothing across a reboot, so a record from
    another boot ends nothing.
    """
    if sys.platform == "linux":
        try:
            with open("/proc/sys/kernel/random/boot_id", encoding="ascii") as handle:
                return handle.read().strip() or None
        except OSError:
            return None
    if sys.platform == "darwin":
        try:
            out = subprocess.run(
                [SYSCTL, "-n", "kern.bootsessionuuid"],
                capture_output=True,
                text=True,
                check=False,
                timeout=PS_TIMEOUT,
                env={**os.environ, "LC_ALL": "C"},
            ).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            return None
        return out or None
    return None


def start_time(pid: int) -> float | None:
    """When the process started, in seconds since the epoch and good to a second or two."""
    if sys.platform == "linux":
        ticks = _linux_start_ticks(pid)
        boot = _linux_boot_time()
        if ticks is None or boot is None:
            return None
        return boot + ticks / os.sysconf("SC_CLK_TCK")
    text = _ps_start_text(pid)
    if text is None:
        return None
    try:
        return float(calendar.timegm(time.strptime(text, "%a %b %d %H:%M:%S %Y")))
    except (ValueError, OverflowError):
        return None


def _ps_start_text(pid: int) -> str | None:
    try:
        out = subprocess.run(
            [PS, "-o", "lstart=", "-p", str(pid)],
            check=False,  # ps exits 1 when the process is gone
            capture_output=True,
            text=True,
            timeout=PS_TIMEOUT,
            # ps prints the start in the time zone it is given, and a token that changes
            # with the zone would make a runtime unrecognisable after the zone changed
            env={**os.environ, "LC_ALL": "C", "TZ": "UTC0"},
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None  # as if it were gone: nothing then treats it as the process it was
    return out or None


def _linux_start_ticks(pid: int) -> int | None:
    try:
        with open(f"/proc/{pid}/stat", encoding="utf-8", errors="replace") as handle:
            text = handle.read()
    except OSError:
        return None
    # "pid (comm) state ppid ...": the name may hold spaces and brackets, so split after the last ")"
    fields = text[text.rfind(")") + 2 :].split()
    try:
        return int(fields[19])  # field 22 of proc(5), starttime
    except (IndexError, ValueError):
        return None


def _linux_boot_time() -> float | None:
    try:
        with open("/proc/stat", encoding="ascii") as handle:
            for line in handle:
                if line.startswith("btime "):
                    return float(line.split()[1])
    except (OSError, ValueError):
        return None
    return None


async def end_group(pgid: int, *, grace: float, poll: float = 0.05) -> bool:
    """``SIGTERM`` to a group, then ``SIGKILL`` after ``grace`` seconds. True when it is gone.

    False, and nothing sent, for a number that ``may_signal`` refuses.
    """
    if not may_signal(pgid):
        return False
    if not signal_group(pgid, signal.SIGTERM):
        return not group_exists(pgid)
    deadline = time.monotonic() + grace
    while group_exists(pgid) and time.monotonic() < deadline:
        await asyncio.sleep(poll)
    if group_exists(pgid):
        signal_group(pgid, signal.SIGKILL)
        deadline = time.monotonic() + 2.0
        while group_exists(pgid) and time.monotonic() < deadline:
            await asyncio.sleep(poll)
    return not group_exists(pgid)


def is_session_leader(pid: int) -> bool:
    """True when ``pid`` leads a session, as every runtime the layer started does.

    A process that leads a session leads a group with the same ID, which no process outside
    its session can join; a process that leads only a group may have been put there by anything.
    """
    try:
        return os.getsid(pid) == pid
    except OSError:  # gone, or in a session this one may not ask about
        return False


def own_group() -> int:
    return os.getpgrp()
