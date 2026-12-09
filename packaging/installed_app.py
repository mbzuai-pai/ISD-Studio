"""Drive an installed Studio executable through its --smoke-test stdin protocol.

Shared by smoke_desktop.py and verify_offline.py. Uses only the standard library so
that it runs with the target's system Python after installation.
"""

import csv
import json
import os
import queue
import signal
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request
from pathlib import Path
from types import TracebackType
from typing import Any, Self


def process_exists(pid: int) -> bool:
    if os.name == "nt":
        rows = subprocess.check_output(
            ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"], text=True
        )
        return any(
            len(row) > 1 and row[1] == str(pid) for row in csv.reader(rows.splitlines())
        )
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def read_health(port: int) -> dict[str, Any]:
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with client.open(f"http://127.0.0.1:{port}/health", timeout=5) as response:
        if response.status != 200:
            raise RuntimeError(f"Unexpected health status: {response.status}")
        return dict(json.load(response))


def isolated_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    """The installed app must find its own runtime, not the harness's Python."""
    env = os.environ.copy()
    for key in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV"):
        env.pop(key, None)
    env["PATH"] = (
        os.defpath
        if os.name != "nt"
        else os.path.join(os.environ["SystemRoot"], "System32")
    )
    env.update(extra or {})
    return env


class InstalledApp:
    """One launch of the installed shell, from an empty working directory.

    The shell runs in a process group of its own (POSIX), so a failed run can stop it
    together with the service processes it started.
    """

    def __init__(self, binary: Path, env: dict[str, str], ready_timeout: int = 180):
        self.binary = binary.resolve(strict=True)
        self._workdir = tempfile.TemporaryDirectory()
        self.started = time.monotonic()
        self.pids: set[int] = set()
        self._exited: set[int] = set()  # service PIDs seen gone; not signalled again
        self._reader_error: Exception | None = None
        self.process = subprocess.Popen(
            [str(self.binary), "--smoke-test"],
            cwd=self._workdir.name,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            # The shell prints UTF-8 JSON on every platform.
            encoding="utf-8",
            errors="replace",
            process_group=None if os.name == "nt" else 0,
        )
        self._lines: queue.Queue[str] = queue.Queue()
        threading.Thread(target=self._consume, daemon=True).start()
        try:
            port, child = self.marker("ISD_READY ", ready_timeout).split()
            self.pids.add(int(child))
            self.connected = time.monotonic() - self.started
            self.port = int(port)
            self.health = read_health(self.port)
            self.pids.add(int(self.health["pid"]))
            if self.health["status"] != "ok" or not str(
                self.health["python"]
            ).startswith("3.11."):
                raise RuntimeError(f"Unexpected packaged service: {self.health}")
        except BaseException:
            self.kill()
            self._release()
            raise

    def _consume(self) -> None:
        assert self.process.stdout is not None
        try:
            for line in self.process.stdout:
                self._lines.put(line)
        except (OSError, ValueError) as exc:
            self._reader_error = exc
        finally:  # a dead reader must not look like a slow shell
            self._lines.put("")

    def marker(self, prefix: str, timeout: float) -> str:
        """The next stdout line that starts with prefix, without the prefix."""
        end = time.monotonic() + timeout
        while True:
            try:
                line = self._lines.get(timeout=max(0.0, end - time.monotonic()))
            except queue.Empty as exc:
                raise TimeoutError(
                    f"No {prefix.strip()} within {timeout:.0f}s"
                ) from exc
            if not line:
                self._lines.put("")  # later calls fail at once too
                reason = (
                    f"reading its output failed: {self._reader_error!r}"
                    if self._reader_error
                    else f"exit code {self.process.poll()}"
                )
                raise RuntimeError(
                    f"Shell output ended before {prefix.strip()} ({reason})"
                )
            if line.startswith(prefix):
                return line[len(prefix) :].strip()

    def check(self, phase: str, timeout: float = 900) -> dict[str, Any]:
        """Run a fixed in-webview packaging check and return its report."""
        assert self.process.stdin is not None
        self.process.stdin.write(phase + "\n")
        self.process.stdin.flush()
        report = dict(json.loads(self.marker("ISD_CHECK ", timeout)))
        if "error" in report:
            raise RuntimeError(f"{phase}: {report['error']}")
        return report

    def alive(self) -> bool:
        """The original shell and the original service are both still running."""
        if self.process.poll() is not None:
            return False
        try:
            return int(read_health(self.port)["pid"]) in self.pids
        except OSError:
            return False

    def close(self) -> None:
        """Request a native window close; require a clean exit of every process."""
        assert self.process.stdin is not None
        self.process.stdin.write("close\n")
        self.process.stdin.flush()
        if self.process.wait(timeout=30) != 0:
            raise RuntimeError(f"Shell exited with code {self.process.returncode}")
        for pid in self.pids:
            if process_exists(pid):
                raise RuntimeError(f"Runtime process {pid} survived window close")
            self._exited.add(pid)
        with socket.socket() as probe:
            probe.settimeout(2)
            if probe.connect_ex(("127.0.0.1", self.port)) == 0:
                raise RuntimeError("Runtime port still accepts connections")

    def kill(self) -> None:
        """Stop the shell and every service process it started.

        Processes known to have exited (the reaped shell, services seen gone) are not
        signalled, so a reused process id is not reached."""
        shell_running = self.process.poll() is None
        services = sorted(self.pids - self._exited)
        if os.name == "nt":
            for pid in ([self.process.pid] if shell_running else []) + services:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(pid)],
                    capture_output=True,
                    check=False,
                )
        else:
            if shell_running or services:  # the group outlives the shell while in use
                try:
                    os.killpg(self.process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            for pid in services:  # in case a service process left the group
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait()

    def _release(self) -> None:
        for stream in (self.process.stdin, self.process.stdout):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass
        self._workdir.cleanup()

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self,
        kind: type[BaseException] | None,
        error: BaseException | None,
        trace: TracebackType | None,
    ) -> None:
        if self.process.stdin is not None:
            try:
                self.process.stdin.close()
            except OSError:
                pass
        try:
            self.process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            pass
        # After a failure, or if the shell did not close, nothing it started may outlive
        # the test. A clean run has already shown that close() stops every process.
        if error is not None or self.process.poll() is None:
            self.kill()
        self._release()
