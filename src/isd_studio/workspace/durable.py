"""Making a write durable: the file, then the folder that names it.

``os.fsync`` on macOS does not ask the drive to flush its own cache; ``F_FULLFSYNC`` does,
and is also asked for there. A folder is synced after a file is created, linked or
renamed in it, or the new name can be lost to a power cut while the file's content is safe.
Where the platform or the file system cannot do it the call is quietly skipped: a
network folder is not made unusable by the lack of it. Nothing here can be tested by
losing power; the tests check that the calls are made, and in what order.
"""

import os
import sys
from pathlib import Path
from typing import Final

__all__ = ["sync_file", "sync_folder"]

_MACOS: Final = sys.platform == "darwin"  # a name of its own, so a test can say it is
_FULL_FLUSH: Final = "F_FULLFSYNC"
"""The command, by name: Python gives ``fcntl`` this one on macOS only, and the type checker
reads the branch that uses it for every platform, since a test can switch it on."""


def sync_file(descriptor: int) -> None:
    """Flush an open file to the disk, and the drive's cache too where macOS has one."""
    os.fsync(descriptor)
    if _MACOS and sys.platform != "win32":  # the second half is for the type checker
        import fcntl

        try:
            fcntl.fcntl(descriptor, getattr(fcntl, _FULL_FLUSH))
        except OSError:
            pass  # a file system that does not support it (a network volume, say)


def sync_folder(folder: Path) -> None:
    """Make the names in ``folder`` durable. Windows has no way to ask, so it does not."""
    if os.name == "nt":
        return
    try:
        descriptor = os.open(folder, os.O_RDONLY)
    except OSError:
        return
    try:
        sync_file(descriptor)
    except OSError:
        pass
    finally:
        os.close(descriptor)
