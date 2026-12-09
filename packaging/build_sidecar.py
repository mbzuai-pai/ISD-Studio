"""Freeze the Python runtime under the filename Tauri expects for this host."""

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
            "--onefile",
            "--name",
            "isd-runtime",
            "--add-data",
            f"{ROOT / 'src/isd_studio/providers/models_worker.py'}:isd_studio/providers",
            "--add-data",
            f"{ROOT / 'src/isd_studio/providers/riboloop_worker.py'}:isd_studio/providers",
            "--add-data",
            f"{ROOT / 'src/isd_studio/providers/strict_float32.py'}:isd_studio/providers",
            "--add-data",
            f"{ROOT / 'src/isd_studio/probe_worker.py'}:isd_studio",
            "--add-data",
            f"{ROOT / 'src/isd_studio/atlas/worker.py'}:isd_studio/atlas",
            "--collect-submodules",
            "uvicorn",
            "--workpath",
            str(build / "work"),
            "--specpath",
            str(build),
            "--distpath",
            str(build / "dist"),
            str(ROOT / "src/isd_studio/runtime.py"),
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


if __name__ == "__main__":
    main()
