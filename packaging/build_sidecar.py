"""Freeze the Python service for this host and generate the package notices.

PyInstaller writes the executable under the filename Tauri expects for the host
target. collect_notices.py then inspects that executable and writes the licence
texts and notices that ``tauri build`` bundles with it.
"""

import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    rust_info = subprocess.check_output(["rustc", "-vV"], text=True)
    host = next(
        line.removeprefix("host: ")
        for line in rust_info.splitlines()
        if line.startswith("host: ")
    )
    build = ROOT / "build" / "sidecar"
    build.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            sys.executable,
            "-m",
            "PyInstaller",
            "--noconfirm",
            "--workpath",
            str(build / "work"),
            "--distpath",
            str(build / "dist"),
            str(ROOT / "packaging/isd-runtime.spec"),
        ],
        check=True,
    )
    suffix = ".exe" if sys.platform == "win32" else ""
    binaries = ROOT / "apps/desktop/src-tauri/binaries"
    binaries.mkdir(exist_ok=True)
    shutil.copy2(
        build / "dist" / f"isd-runtime{suffix}",
        binaries / f"isd-runtime-{host}{suffix}",
    )
    subprocess.run(
        [sys.executable, str(ROOT / "packaging/collect_notices.py")], check=True
    )


if __name__ == "__main__":
    main()
