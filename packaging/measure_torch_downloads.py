"""Measure what the RiboLoop provider setup downloads and installs for each build.

Usage: python packaging/measure_torch_downloads.py [OUTPUT.json]

For every target in ``torch_build.TARGETS`` this reads the committed lock (written by
packaging/lock_provider.py), which lists exactly the files setup installs, and adds up
their sizes: the download from each file's ``Content-Length`` (GitHub's generated
source archive is counted by downloading it), and the space once installed from each
wheel's zip index, read with HTTP range requests. Nothing large is downloaded.

The results go into ``torch_build.DOWNLOAD_BYTES`` and ``INSTALLED_BYTES``, which setup
shows before it installs anything. Rerun this after packaging/lock_provider.py.
"""

import http.client
import io
import json
import sys
import time
import urllib.request
import zipfile
from functools import cache
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from isd_studio.providers import torch_build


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


def measure(target: tuple[str, str, torch_build.Build]) -> dict[str, Any]:
    system, machine, build = target
    entries = torch_build.read_lock(
        torch_build.lock_path(system, machine, build), build
    )
    files: list[dict[str, Any]] = []
    for entry in entries:
        size = content_length(entry.url)
        # The RiboLoop source: its installed wheel is about as large as the archive.
        unpacked = size if entry.is_source else unpacked_size(entry.url)
        files.append(
            {"name": entry.filename, "bytes": size, "installed_bytes": unpacked}
        )
    torch = next(e for e in entries if e.name == "torch")
    return {
        "system": system,
        "machine": machine,
        "build": build,
        "torch": torch.filename,
        "packages": len(files),
        "download_bytes": sum(f["bytes"] for f in files),
        "installed_bytes": sum(f["installed_bytes"] for f in files),
        "files": sorted(files, key=lambda f: -f["bytes"]),
    }


def main() -> None:
    results = []
    for target in torch_build.TARGETS:
        result = measure(target)
        results.append(result)
        print(
            f"{result['system']:8} {result['machine']:8} {result['build']:5} "
            f"{result['packages']:3} files "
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
