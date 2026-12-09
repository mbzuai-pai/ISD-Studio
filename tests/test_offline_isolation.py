"""The isolation wrappers in packaging/offline stop their observers and remove their
temporary files on every exit, an interrupt included, and fail when the evidence they
depend on is missing.

The privileged tools (sudo, tcpdump, log, sandbox-exec, ip, mount, setpriv) are
replaced by stand-ins on PATH. A stand-in observer ignores SIGINT, as a background job
does, so only the wrapper's own clean-up can stop it."""

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

OFFLINE = Path(__file__).resolve().parents[1] / "packaging" / "offline"

pytestmark = pytest.mark.skipif(os.name == "nt", reason="POSIX shell wrappers")

OBSERVER = """#!/bin/sh
case " $* " in *" -r "*|*" show "*) {readback}; exit 0 ;; esac
{start}
echo $$ >>"{pids}"
trap '' INT
echo "tcpdump: listening on stand-in" >&2
exec sleep 300
"""

PASS_THROUGH = """#!/bin/sh
[ "$1" = -n ] && shift
exec "$@"
"""


def stand_ins(tmp_path: Path, readback: str = ":", start: str = ":") -> Path:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    pids = tmp_path / "observer.pids"
    scripts = {
        "sudo": PASS_THROUGH,
        "tcpdump": OBSERVER.format(readback=readback, start=start, pids=pids),
        "log": OBSERVER.format(readback=":", start=":", pids=pids),
        "sandbox-exec": '#!/bin/sh\nshift 2\nexec "$@"\n',
        "setpriv": '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n',
        "ip": "#!/bin/sh\nexit 0\n",
        "sysctl": "#!/bin/sh\nexit 0\n",
        "mount": "#!/bin/sh\nexit 0\n",
        "umount": "#!/bin/sh\nexit 0\n",
    }
    for name, text in scripts.items():
        path = bin_dir / name
        path.write_text(text)
        path.chmod(0o755)
    return bin_dir


def environment(tmp_path: Path, bin_dir: Path, ci: bool = False) -> dict[str, str]:
    scratch = tmp_path / "tmp"
    scratch.mkdir(exist_ok=True)
    env = {k: v for k, v in os.environ.items() if k != "GITHUB_ACTIONS"}
    env.update(
        PATH=f"{bin_dir}{os.pathsep}{env['PATH']}",
        TMPDIR=str(scratch),
        ISD_SANDBOX_STATE=str(tmp_path / "state"),
        ISD_NETNS="1",
        SUDO_UID=str(os.getuid()),
        SUDO_GID=str(os.getgid()),
    )
    if ci:
        env["GITHUB_ACTIONS"] = "true"
    return env


def running(tmp_path: Path) -> list[int]:
    pids_file = tmp_path / "observer.pids"
    pids = [int(p) for p in pids_file.read_text().split()] if pids_file.exists() else []
    alive = []
    for pid in pids:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            continue
        alive.append(pid)
    return alive


def wrapper(script: str, mode: str, *command: str) -> list[str]:
    if script == "linux-netns.sh":
        return ["bash", str(OFFLINE / script), mode, "capture.pcap", *command]
    return ["bash", str(OFFLINE / script), mode, *command]


def run(
    command: list[str], tmp_path: Path, env: dict[str, str]
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


CASES = [
    ("macos-sandbox.sh", "expect-none"),
    ("macos-sandbox.sh", "observe-none"),
    ("linux-netns.sh", "expect-none"),
]


@pytest.mark.parametrize(("script", "mode"), CASES)
def test_interrupt_stops_observers_and_removes_files(
    tmp_path: Path, script: str, mode: str
) -> None:
    env = environment(tmp_path, stand_ins(tmp_path))
    (tmp_path / "state-capture").write_text("available\n")
    started = tmp_path / "started"
    sleeper = f"open({str(started)!r}, 'w').close(); import time; time.sleep(300)"
    process = subprocess.Popen(
        wrapper(script, mode, sys.executable, "-c", sleeper),
        cwd=tmp_path,
        env=env,
        start_new_session=True,
    )
    try:
        deadline = time.monotonic() + 30
        while not started.exists():
            assert process.poll() is None, (
                "the wrapper exited before the command started"
            )
            assert time.monotonic() < deadline, "the command did not start"
            time.sleep(0.1)
        assert running(tmp_path), "no observer was started"
        os.killpg(process.pid, signal.SIGINT)  # Ctrl-C reaches the whole group
        assert process.wait(timeout=30) != 0
    finally:
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGKILL)
    assert running(tmp_path) == []
    assert list((tmp_path / "tmp").iterdir()) == []


@pytest.mark.parametrize(("script", "mode"), CASES)
def test_normal_exit_stops_observers_and_removes_files(
    tmp_path: Path, script: str, mode: str
) -> None:
    env = environment(tmp_path, stand_ins(tmp_path))
    (tmp_path / "state-capture").write_text("available\n")
    result = run(wrapper(script, mode, sys.executable, "-c", "pass"), tmp_path, env)
    assert result.returncode == 0, result.stderr
    assert "RESULT" in result.stdout
    assert running(tmp_path) == []
    assert list((tmp_path / "tmp").iterdir()) == []


def test_linux_capture_that_does_not_start_fails_before_the_command(
    tmp_path: Path,
) -> None:
    bin_dir = stand_ins(tmp_path, start='echo "tcpdump: permission denied" >&2; exit 1')
    marker = tmp_path / "ran"
    create_marker = f"open({str(marker)!r}, 'w').close()"
    result = run(
        wrapper("linux-netns.sh", "expect-none", sys.executable, "-c", create_marker),
        tmp_path,
        environment(tmp_path, bin_dir),
    )
    assert result.returncode != 0
    assert "did not start" in result.stderr
    assert not marker.exists()
    assert list((tmp_path / "tmp").iterdir()) == []


@pytest.mark.parametrize("ci", [False, True])
def test_macos_capture_must_work_in_ci(tmp_path: Path, ci: bool) -> None:
    # The stand-in capture attributes nothing to the probe.
    env = environment(tmp_path, stand_ins(tmp_path), ci=ci)
    attempt = run(
        wrapper("macos-sandbox.sh", "observe-attempt", sys.executable, "-c", "pass"),
        tmp_path,
        env,
    )
    none = run(
        wrapper("macos-sandbox.sh", "observe-none", sys.executable, "-c", "pass"),
        tmp_path,
        env,
    )
    if ci:
        assert attempt.returncode != 0
        assert "attributed nothing" in attempt.stderr
        assert none.returncode != 0
        assert "no working packet capture" in none.stderr
    else:
        assert attempt.returncode == 0
        assert "NOTE (positive control)" in attempt.stdout
        assert none.returncode == 0
        assert "NOTE: the packet capture is not known to work" in none.stdout
    assert running(tmp_path) == []


def test_macos_capture_attributes_the_probe(tmp_path: Path) -> None:
    packet = "12:00:00 (proc Python:4242) IP 10.0.0.1.50000 > 192.0.2.1.443: Flags [S]"
    env = environment(
        tmp_path, stand_ins(tmp_path, readback=f"echo '{packet}'"), ci=True
    )
    attempt = run(
        wrapper("macos-sandbox.sh", "observe-attempt", sys.executable, "-c", "pass"),
        tmp_path,
        env,
    )
    assert attempt.returncode == 0, attempt.stderr
    assert "RESULT (positive control)" in attempt.stdout
    assert (tmp_path / "state-capture").read_text().strip() == "available"
