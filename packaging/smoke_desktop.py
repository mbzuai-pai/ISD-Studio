"""Launch an installed Studio binary, probe its service and close the native window.

While the window is open and unconfigured, the installed setup helper is started as
a separate process and left at its confirmation prompt, as when a user runs the
displayed setup command in a terminal. The window and its service must survive it.
The helper is then declined, so nothing is downloaded. The command line bundled in
the same executable must reach the open window's service.
"""

import json
import platform
import subprocess
import sys
import tempfile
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
