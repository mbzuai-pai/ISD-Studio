"""A throwaway measurement: what the machine and the test process hold on Linux. Not for main."""

import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import pytest

ON = sys.platform == "linux"
KEPT: list[subprocess.Popen[bytes]] = []
FOLDER = Path(tempfile.gettempdir()) / f"memory-watch-{os.getpid()}"
SAMPLER = """
import os, sys, time
out, owner = sys.argv[1], int(sys.argv[2])
def table(path):
    return {k: int(v.split()[0]) for k, v in (l.split(':', 1) for l in open(path)) if v.split()[0].isdigit()}
start = time.time()
while os.path.exists(f'/proc/{owner}'):
    m = table('/proc/meminfo')
    rows = []
    for pid in filter(str.isdigit, os.listdir('/proc')):
        try:
            s = dict(l.split(':', 1) for l in open(f'/proc/{pid}/status') if ':' in l)
            rows.append((int(s.get('VmRSS', '0').split()[0]), int(s.get('VmSize', '0').split()[0]), s['Name'].strip(), int(pid), int(s['PPid'])))
        except (OSError, ValueError, IndexError, KeyError):
            pass
    rows.sort(reverse=True)
    top = ' '.join(f'{n}/{p}<{q}:{r // 1024}/{v // 1024}' for r, v, n, p, q in rows[:4])
    with open(out, 'a') as f:
        f.write(f"{time.strftime('%H:%M:%S')} avail={m['MemAvailable'] // 1024} commit={m['Committed_AS'] // 1024}/{m['CommitLimit'] // 1024} tables={m['PageTables'] // 1024} kstack={m['KernelStack'] // 1024} slab={m['Slab'] // 1024} shmem={m['Shmem'] // 1024} procs={len(rows)} | {top}\\n")
    time.sleep(1)
"""


def own() -> str:
    wanted = ("VmPeak", "VmSize", "VmRSS", "VmData", "VmPTE", "Threads")
    rows = dict(
        line.split(":", 1)
        for line in Path("/proc/self/status").read_text().splitlines()
        if ":" in line
    )
    return " ".join(f"{name}={rows[name].split()[0]}" for name in wanted)


def biggest() -> list[str]:
    rows = []
    for line in Path("/proc/self/maps").read_text().splitlines():
        span, mode, _offset, _device, _inode, *name = line.split(None, 5)
        low, high = (int(part, 16) for part in span.split("-"))
        rows.append(((high - low) >> 20, mode, name[0] if name else "anonymous"))
    rows.sort(reverse=True)
    return [f"{len(rows)} mappings", *(f"{s} MiB {m} {n}" for s, m, n in rows[:12])]


def note(name: str, text: str) -> None:
    with (FOLDER / name).open("a") as handle:
        handle.write(text + "\n")


def size() -> int:
    return int(Path("/proc/self/statm").read_text().split()[0]) * 4 // 1024


def what_an_ended_thread_holds() -> None:
    for way in ("kept", "joined", "forgotten"):
        before = size()
        threads = [threading.Thread(target=time.sleep, args=(0.2,)) for _ in range(50)]
        for thread in threads:
            thread.start()
        running = size()
        time.sleep(1)
        alive = sum(thread.is_alive() for thread in threads)
        if way == "joined":
            for thread in threads:
                thread.join()
        if way == "forgotten":
            del thread
            threads.clear()
        note(
            "start",
            f"50 threads {way}: before {before} running {running} ended {size()} MiB, "
            f"alive {alive}",
        )


def begin() -> None:
    if not ON:
        return
    FOLDER.mkdir(exist_ok=True)
    what_an_ended_thread_holds()
    for path in ("overcommit_memory", "overcommit_ratio", "max_map_count"):
        note("start", f"vm.{path}={Path('/proc/sys/vm', path).read_text().strip()}")
    note("start", Path("/proc/self/cgroup").read_text().strip())
    sampler = subprocess.Popen(
        [sys.executable, "-c", SAMPLER, str(FOLDER / "machine"), str(os.getpid())],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    KEPT.append(sampler)


def test_ended(nodeid: str) -> None:
    if ON and "agent_bridge" in nodeid:
        note("tests", f"{own()} {nodeid.removeprefix('tests/test_agent_bridge_')}")


def failed(nodeid: str) -> None:
    if ON:
        note("failed", f"== {nodeid}\n{own()}\n" + "\n".join(biggest()))
        note("failed", Path("/proc/meminfo").read_text())


def summary(reporter: pytest.TerminalReporter) -> None:
    if not ON:
        return
    for name in ("start", "failed", "tests", "machine"):
        path = FOLDER / name
        reporter.write_line(f"#### memory watch: {name}")
        if path.exists():
            for line in path.read_text().splitlines():
                reporter.write_line(f"MW {name} {line}")
