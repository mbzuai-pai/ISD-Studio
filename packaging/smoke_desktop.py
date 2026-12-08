"""Launch an installed Studio binary, probe its service and close the native window."""

import csv
import json
import os
import platform
import queue
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path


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


def main(binary: Path) -> None:
    binary = binary.resolve(strict=True)
    env = os.environ.copy()
    # Only the harness needs a host Python. The installed app must find its own runtime.
    for key in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV"):
        env.pop(key, None)
    env["PATH"] = (
        os.defpath
        if os.name != "nt"
        else os.path.join(os.environ["SystemRoot"], "System32")
    )
    print(
        f"Host: {platform.platform()} {platform.machine()} | installed app: {binary}",
        flush=True,
    )
    with tempfile.TemporaryDirectory() as workdir:
        started = time.monotonic()
        app = subprocess.Popen(
            [str(binary), "--smoke-test"],
            cwd=workdir,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        assert app.stdout is not None and app.stdin is not None
        ready: queue.Queue[str] = queue.Queue()

        def read_ready() -> None:
            assert app.stdout is not None
            for line in app.stdout:
                if line.startswith("ISD_READY "):
                    ready.put(line)
                    return
            ready.put("")

        threading.Thread(target=read_ready, daemon=True).start()
        try:
            try:
                line = ready.get(timeout=180)
            except queue.Empty as exc:
                raise TimeoutError(
                    "The installed webview did not connect within 180s"
                ) from exc
            if not line:
                raise RuntimeError(
                    f"Shell exited before the webview connected (code {app.poll()})"
                )
            _, port_text, child_text = line.split()
            port = int(port_text)
            url = f"http://127.0.0.1:{port}/health"
            client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with client.open(url, timeout=5) as response:
                if response.status != 200:
                    raise RuntimeError(f"Unexpected health status: {response.status}")
                health = json.load(response)
            if health["status"] != "ok" or not health["python"].startswith("3.11."):
                raise RuntimeError(f"Unexpected packaged service: {health}")
            pids = {int(child_text), int(health["pid"])}
            print(
                f"Connected: HTTP 200 | Python {health['python']} | startup {time.monotonic() - started:.2f}s | PIDs {sorted(pids)}",
                flush=True,
            )
            app.stdin.write("close\n")
            app.stdin.flush()
            if app.wait(timeout=30) != 0:
                raise RuntimeError(f"Shell exited with code {app.returncode}")
            for pid in pids:
                if process_exists(pid):
                    raise RuntimeError(f"Runtime process {pid} survived window close")
            with socket.socket() as probe:
                probe.settimeout(2)
                if probe.connect_ex(("127.0.0.1", port)) == 0:
                    raise RuntimeError("Runtime port still accepts connections")
            print(
                "PASS: native window closed, shell exit 0, runtime PIDs gone and port closed",
                flush=True,
            )
        finally:
            app.stdin.close()
            try:
                app.wait(timeout=15)
            except subprocess.TimeoutExpired:
                app.kill()
                app.wait()
            app.stdout.close()


if __name__ == "__main__":
    main(Path(sys.argv[1]))
