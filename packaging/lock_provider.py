"""Write the RiboLoop provider's locks: one hashed requirements file per system and build.

Usage: python packaging/lock_provider.py

For every target in ``torch_build.TARGETS`` this resolves the provider's pinned
requirements with uv for that platform and PyTorch backend (``uv pip compile
--format pylock.toml``), picks one wheel per package (the most specific one the
platform accepts), and writes ``src/isd_studio/providers/locks/<target>.txt``:

    name @ https://…/file.whl --hash=sha256:…

The RiboLoop runtime is its pinned source archive, hash-checked like the wheels, and
``hatchling``, which builds it, is locked with its dependencies, so setup builds it
without an isolated build environment and without consulting any index. Setup installs
these files with ``uv pip install --no-index --no-deps --require-hashes``; it never
resolves anything. Rerun this, and then packaging/measure_torch_downloads.py, whenever
a pin, the CUDA build or the RiboLoop revision changes, and commit the result.
"""

import datetime
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
import urllib.parse
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from isd_studio.providers import riboloop, torch_build

WHEEL = re.compile(
    r"^(?P<name>.+?)-(?P<version>[^-]+)(-\d[^-]*)?-(?P<py>[^-]+)-(?P<abi>[^-]+)-(?P<platform>[^-]+)\.whl$"
)


def preference(filename: str) -> tuple[int, str]:
    """Most specific first: CPython 3.11 wheels, then the stable ABI, then pure Python."""
    match = WHEEL.match(filename)
    if match is None:
        raise SystemExit(f"Not a wheel file name: {filename}")
    python, abi = match["py"], match["abi"]
    rank = 0 if "cp311" in python.split(".") else 1 if abi == "abi3" else 2
    return rank, filename


def entry(package: dict[str, Any], target: tuple[str, str, str]) -> str:
    name = package["name"]
    if "archive" in package:
        if name != "riboloop":
            raise SystemExit(f"{name} for {target} is a source archive, not a wheel")
        url, hashes = package["archive"]["url"], package["archive"].get("hashes", {})
    else:
        wheels = package.get("wheels", [])
        if not wheels:
            raise SystemExit(f"No wheel of {name} for {target}")
        chosen = min(
            wheels,
            key=lambda w: preference(urllib.parse.unquote(w["url"].rsplit("/", 1)[-1])),
        )
        url, hashes = chosen["url"], chosen.get("hashes", {})
    sha256 = hashes.get("sha256")
    if not sha256 or not url.startswith("https://"):
        raise SystemExit(f"{name} for {target} has no SHA-256 or no https URL: {url}")
    return f"{name} @ {url.split('#')[0]} --hash=sha256:{sha256}"


def lock(uv: str, target: tuple[str, str, torch_build.Build], work: Path) -> Path:
    system, machine, build = target
    requirements = work / "requirements.in"
    requirements.write_text(
        "\n".join([*torch_build.requirements(riboloop.RUNTIME_REVISION), "hatchling"])
        + "\n"
    )
    pylock = work / "pylock.toml"
    subprocess.run(
        [
            uv,
            "pip",
            "compile",
            "--no-config",
            str(requirements),
            "--python-version",
            torch_build.PYTHON,
            "--python-platform",
            torch_build.UV_PLATFORMS[(system, machine)],
            "--torch-backend",
            torch_build.backend(build),
            "--format",
            "pylock.toml",
            "-o",
            str(pylock),
            "-q",
        ],
        check=True,
        env=torch_build.uv_environment(),
    )
    packages = tomllib.loads(pylock.read_text())["packages"]
    lines = sorted(entry(p, target) for p in packages)
    version = subprocess.run(
        [uv, "--version"], capture_output=True, text=True, check=True
    ).stdout.split()[1]
    header = [
        f"# RiboLoop provider lock: {system} {machine}, {build} build.",
        (
            f"# Written by packaging/lock_provider.py with uv {version} on "
            f"{datetime.date.today().isoformat()}; do not edit."
        ),
        f"# From: {', '.join(torch_build.requirements(riboloop.RUNTIME_REVISION))}, hatchling",
    ]
    path = torch_build.lock_path(system, machine, build)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(header + lines) + "\n")
    torch_build.read_lock(path)  # the same checks setup makes
    return path


def main() -> None:
    uv = shutil.which("uv")
    if uv is None:
        raise SystemExit("uv is required")
    with tempfile.TemporaryDirectory() as work:
        for target in torch_build.TARGETS:
            path = lock(uv, target, Path(work))
            entries = torch_build.read_lock(path)
            print(f"{path.name}: {len(entries)} files", flush=True)


if __name__ == "__main__":
    main()
