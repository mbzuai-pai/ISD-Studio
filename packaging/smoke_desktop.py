"""Launch an installed Studio binary, probe its service and close the native window.

While the window is open and unconfigured, the installed setup helper is started as
a separate process and left at its confirmation prompt, as when a user runs the
displayed setup command in a terminal. The window and its service must survive it.
The helper is then declined, so nothing is downloaded. The command line and MCP
server bundled in the same executable must reach the open window's service.
"""

import json
import platform
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from installed_app import InstalledApp, isolated_env

HELPER_SECONDS = 15


def run_declined_helper(app: InstalledApp, helper: Path, env: dict[str, str]) -> float:
    started = time.monotonic()
    with subprocess.Popen(
        [str(helper), "--install-riboloop"],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    ) as setup:
        assert setup.stdin is not None and setup.stdout is not None
        while time.monotonic() - started < HELPER_SECONDS:
            if setup.poll() is not None:
                raise RuntimeError(f"Setup helper exited early ({setup.returncode})")
            if not app.alive():
                raise RuntimeError("Window or service exited while setup was running")
            time.sleep(1)
        output, _ = setup.communicate("n\n", timeout=60)
    if setup.returncode != 0 or "PolyForm Noncommercial" not in output:
        raise RuntimeError(f"Setup helper failed ({setup.returncode}): {output}")
    if not app.alive():
        raise RuntimeError("Window or service exited after setup was declined")
    return time.monotonic() - started


def run_packaged_cli(app: InstalledApp, helper: Path, env: dict[str, str]) -> list[str]:
    result = subprocess.run(
        [str(helper), "cli", "--url", f"http://127.0.0.1:{app.port}", "operations"],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"Packaged CLI failed ({result.returncode}): {result.stderr}"
        )
    operations = list(json.loads(result.stdout))
    if not {"models.predict", "atlas.inspect"} <= set(operations):
        raise RuntimeError(f"Unexpected operations from the packaged CLI: {operations}")
    return operations


def run_packaged_mcp(app: InstalledApp, helper: Path, env: dict[str, str]) -> list[str]:
    """Create a project with the bundled CLI and list the bundled MCP server's tools."""
    url = f"http://127.0.0.1:{app.port}"
    created = subprocess.run(
        [str(helper), "cli", "--url", url, "create-project", "Package check"],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=True,
    )
    project = str(json.loads(created.stdout)["id"])
    with tempfile.TemporaryDirectory() as workspace:
        server = subprocess.Popen(
            [str(helper), "mcp", "--url", url, "--project-id", project]
            + ["--workspace", workspace],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        assert server.stdin is not None and server.stdout is not None
        watchdog = threading.Timer(120, server.kill)
        watchdog.start()
        try:
            messages = [
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {},
                        "clientInfo": {"name": "isd-package-check", "version": "1"},
                    },
                },
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            ]
            server.stdin.write(json.dumps(messages[0]) + "\n")
            server.stdin.flush()
            if "result" not in json.loads(server.stdout.readline()):
                raise RuntimeError("The bundled MCP server did not initialize")
            for message in messages[1:]:
                server.stdin.write(json.dumps(message) + "\n")
            server.stdin.flush()
            reply = json.loads(server.stdout.readline())
            server.stdin.close()
            if server.wait(timeout=30) != 0:
                raise RuntimeError(f"The bundled MCP server exited {server.returncode}")
        finally:
            watchdog.cancel()
            if server.poll() is None:
                server.kill()
    tools = [tool["name"] for tool in reply["result"]["tools"]]
    if "capabilities" not in tools:
        raise RuntimeError(f"Unexpected tools from the bundled MCP server: {tools}")
    return tools


def main(binary: Path) -> None:
    binary = binary.resolve(strict=True)
    helper = binary.with_name(
        "isd-runtime" + (".exe" if sys.platform == "win32" else "")
    )
    print(
        f"Host: {platform.platform()} {platform.machine()} | installed app: {binary}",
        flush=True,
    )
    data = tempfile.TemporaryDirectory()
    env = isolated_env({"ISD_STUDIO_DATA_DIR": data.name})
    with data, InstalledApp(binary, env) as app:
        print(
            f"Connected: HTTP 200 | Python {app.health['python']} | startup "
            f"{app.connected:.2f}s | PIDs {sorted(app.pids)}",
            flush=True,
        )
        print(
            "PASS: only the liveness probe answered without the service secret; the "
            "bundled command line's auth-header authenticated the status request",
            flush=True,
        )
        cold = app.check("check-cold", timeout=120)
        print(
            f"Unconfigured window rendered={cold['rendered']} | setup command "
            f"{cold['setup_command']}",
            flush=True,
        )
        operations = run_packaged_cli(app, helper, env)
        print(
            f"PASS: the bundled command line reached the window's service and listed "
            f"{len(operations)} operations",
            flush=True,
        )
        tools = run_packaged_mcp(app, helper, env)
        print(
            f"PASS: the bundled MCP server answered over stdio with tools {tools}",
            flush=True,
        )
        held = run_declined_helper(app, helper, env)
        print(
            f"PASS: window and service stayed up for {held:.0f}s while the installed "
            "setup helper ran in a separate process",
            flush=True,
        )
        app.close()
        print(
            "PASS: native window closed, shell exit 0, runtime PIDs gone and port closed",
            flush=True,
        )


if __name__ == "__main__":
    main(Path(sys.argv[1]))
