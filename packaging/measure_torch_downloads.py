"""Measure what the RiboLoop provider setup downloads for each PyTorch build.

Usage: python packaging/measure_torch_downloads.py [OUTPUT.json]

For every platform and build in ``torch_build.TARGETS``, this resolves the provider's
pinned requirements with uv for that platform, exactly as setup installs them, and adds
up the sizes of the files that would be downloaded and, from each wheel's zip index
(read with HTTP range requests), the space they take once installed. Sizes come from the package index
where it records them (PyPI) and otherwise from the ``Content-Length`` of the file
(download.pytorch.org, the RiboLoop source archive). Nothing is downloaded but metadata.

The results go into ``torch_build.DOWNLOAD_BYTES`` and ``INSTALLED_BYTES``, which setup shows before it fetches
anything. Rerun this whenever a pin, the CUDA build or the RiboLoop revision changes.
"""

import http.client
import io
import json
import shutil
import subprocess
import sys
import tempfile
import time
import tomllib
import urllib.request
import zipfile
from functools import cache
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from isd_studio.providers import riboloop, torch_build


@cache
def content_length(url: str) -> int:
    """A file's size in bytes, asked once per URL, with retries for slow archives."""
    for attempt in range(3):
        try:
            request = urllib.request.Request(url, method="HEAD")
            with urllib.request.urlopen(request, timeout=60) as response:
                length = response.headers["Content-Length"]
            if length is not None:
                return int(length)
            # GitHub builds source archives on request and sends no length: count them.
            total = 0
            with urllib.request.urlopen(url, timeout=600) as response:
                while block := response.read(1 << 20):
                    total += len(block)
            return total
        except (OSError, http.client.HTTPException):
            if attempt == 2:
                raise
    raise AssertionError("unreachable")


class RemoteFile(io.RawIOBase):
    """A file on a web server, read with HTTP range requests (enough for zipfile)."""

    def __init__(self, url: str) -> None:
        self.url, self.size, self.position = url, content_length(url), 0

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.position

    def seek(self, offset: int, whence: int = 0) -> int:
        base = {0: 0, 1: self.position, 2: self.size}[whence]
        self.position = base + offset
        return self.position

    def readinto(self, buffer: Any) -> int:
        end = min(self.position + len(buffer), self.size) - 1
        if end < self.position:
            return 0
        request = urllib.request.Request(
            self.url, headers={"Range": f"bytes={self.position}-{end}"}
        )
        for attempt in range(5):
            try:
                with urllib.request.urlopen(request, timeout=120) as response:
                    data = response.read()
                break
            except (OSError, http.client.HTTPException):
                if attempt == 4:
                    raise
                time.sleep(2**attempt)
        buffer[: len(data)] = data
        self.position += len(data)
        return len(data)


@cache
def unpacked_size(url: str) -> int:
    """The bytes a wheel occupies once installed: its members' uncompressed sizes."""
    reader = io.BufferedReader(RemoteFile(url), buffer_size=1 << 20)
    with zipfile.ZipFile(reader) as wheel:
        return sum(member.file_size for member in wheel.infolist())


def measure(
    uv: str, target: tuple[str, str, torch_build.Build], work: Path
) -> dict[str, Any]:
    system, machine, build = target
    platform = torch_build.UV_PLATFORMS[(system, machine)]
    requirements = work / "requirements.in"
    requirements.write_text(
        "\n".join(torch_build.requirements(riboloop.RUNTIME_REVISION)) + "\n"
    )
    lock = work / f"pylock.{system}-{machine}-{build}.toml".lower()
    subprocess.run(
        [
            uv,
            "pip",
            "compile",
            str(requirements),
            "--python-version",
            torch_build.PYTHON,
            "--python-platform",
            platform,
            "--torch-backend",
            torch_build.backend(build),
            "--format",
            "pylock.toml",
            "-o",
            str(lock),
            "-q",
        ],
        check=True,
    )
    packages = tomllib.loads(lock.read_text())["packages"]
    files: list[dict[str, Any]] = []
    for package in packages:
        if "archive" in package:
            # The RiboLoop source: its installed wheel is about as large as the archive.
            url = package["archive"]["url"]
            size = unpacked = package["archive"].get("size") or content_length(url)
        else:
            # Where several wheels fit the platform, count the largest.
            wheels = package.get("wheels", [])
            if not wheels:
                raise SystemExit(f"No wheel of {package['name']} for {target}")
            biggest = max(
                wheels, key=lambda w: w.get("size") or content_length(w["url"])
            )
            size = biggest.get("size") or content_length(biggest["url"])
            unpacked = unpacked_size(biggest["url"])
        files.append(
            {
                "name": package["name"],
                "version": package["version"],
                "bytes": size,
                "installed_bytes": unpacked,
            }
        )
    total = sum(f["bytes"] for f in files)
    installed = sum(f["installed_bytes"] for f in files)
    torch = next(f for f in files if f["name"] == "torch")
    return {
        "system": system,
        "machine": machine,
        "build": build,
        "uv_platform": platform,
        "torch": torch["version"],
        "packages": len(files),
        "download_bytes": total,
        "installed_bytes": installed,
        "files": sorted(files, key=lambda f: -f["bytes"]),
    }


def main() -> None:
    uv = shutil.which("uv")
    if uv is None:
        raise SystemExit("uv is required")
    results = []
    with tempfile.TemporaryDirectory() as work:
        for target in torch_build.TARGETS:
            result = measure(uv, target, Path(work))
            results.append(result)
            print(
                f"{result['system']:8} {result['machine']:8} {result['build']:5} "
                f"torch {result['torch']:14} {result['packages']:3} files "
                f"{result['download_bytes'] / 1e9:6.2f} GB download, "
                f"{result['installed_bytes'] / 1e9:6.2f} GB installed",
                flush=True,
            )
    for table in ("download_bytes", "installed_bytes"):
        print(f"{table.upper()} = {{")
        for r in results:
            key = (r["system"], r["machine"], r["build"])
            print(f"    {key!r}: {r[table]},")
        print("}")
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(results, indent=1) + "\n")


if __name__ == "__main__":
    main()
