"""Record which files and folders a piece of code makes durable, and in what order.

No test can lose power. What it can check is that the code asks for the file and for its
folder after the file is in place, which is what an fsync is for.
"""

import os
import stat
from collections.abc import Iterator
from contextlib import contextmanager

import pytest


@contextmanager
def recorded(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[tuple[str, int, int]]]:
    """Yield the calls so far as ``(kind, device, inode)``, with kind ``file``,
    ``folder``, or ``link`` or ``replace`` for the step that puts a file in place."""
    events: list[tuple[str, int, int]] = []
    real_fsync, real_link, real_replace = os.fsync, os.link, os.replace

    def fsync(descriptor: int) -> None:
        status = os.fstat(descriptor)
        kind = "folder" if stat.S_ISDIR(status.st_mode) else "file"
        events.append((kind, status.st_dev, status.st_ino))
        real_fsync(descriptor)

    def link(source: str | os.PathLike[str], target: str | os.PathLike[str]) -> None:
        real_link(source, target)
        status = os.stat(target)
        events.append(("link", status.st_dev, status.st_ino))

    def replace(source: str | os.PathLike[str], target: str | os.PathLike[str]) -> None:
        real_replace(source, target)
        status = os.stat(target)
        events.append(("replace", status.st_dev, status.st_ino))

    monkeypatch.setattr(os, "fsync", fsync)
    monkeypatch.setattr(os, "link", link)
    monkeypatch.setattr(os, "replace", replace)
    yield events
