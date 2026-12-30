"""Reads files of a project folder, in a process of its own.

The service's process opens no file of a project to read it. Closing any descriptor of a file
drops every POSIX lock that the process holds on it, so a database of the service that has
been moved or linked to a name in the folder would lose its locks by being read. Those locks
belong to the process: a child that reads and closes the same file drops none of them. A drive
that stops answering holds up the child alone, which the service ends
(:mod:`~isd_studio.workspace.reader`).

This module is the child's side. It imports only the standard library, so that it starts fast
and can be run as a file, and it writes nothing but its answers. It is given one request a
line, in JSON, and gives one line back. It ends when its standard input closes, also in the
middle of a read, so it does not outlive the service, however the service ended. While it
reads a long file it says that it goes on (:data:`GOING_ON`), so that the service can tell
that from a drive that has stopped answering.
"""

import errno
import hashlib
import json
import os
import signal
import stat
import sys
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import partial
from queue import SimpleQueue
from typing import IO, Any, Final

__all__ = ["GOING_ON", "answer", "is_link", "main", "serve"]

GOING_ON: Final = b"\n"
"""The line that says, after each part of a file that was read, that the answer is coming."""
_BLOCK: Final = 1 << 20
_REPARSE_POINT: Final = 0x400  # Windows: a file attribute
_NAME_SURROGATE: Final = 0x20000000  # of a reparse tag: another name for something else
_SF_DATALESS: Final = 0x40000000  # macOS: the content is in the cloud
_NOT_ON_DISK: Final = 0x1000 | 0x40000 | 0x400000
"""Windows' attributes OFFLINE, RECALL_ON_OPEN and RECALL_ON_DATA_ACCESS."""
_WALKS: Final = {os.open, os.stat} <= os.supports_dir_fd and hasattr(os, "O_NOFOLLOW")
_FOLDER_FLAGS: Final = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
_FILE_FLAGS: Final = (
    os.O_RDONLY
    | getattr(os, "O_NOFOLLOW", 0)
    | getattr(os, "O_NONBLOCK", 0)
    | getattr(os, "O_NOCTTY", 0)
    | getattr(os, "O_BINARY", 0)
)


def is_link(status: os.stat_result) -> bool:
    """Whether an ``lstat`` result is a link, or on Windows a junction or another name for
    something else: as ``projectfile.is_link_or_junction``, which is not imported here."""
    return stat.S_ISLNK(status.st_mode) or bool(
        getattr(status, "st_file_attributes", 0) & _REPARSE_POINT
        and getattr(status, "st_reparse_tag", 0) & _NAME_SURROGATE
    )


def answer(
    root: str,
    path: str,
    limit: int,
    stamp: tuple[int, int] | None,
    going_on: Callable[[], object] = lambda: None,
) -> dict[str, Any]:
    """Read the file at ``path`` under ``root``, if it is one to read: a regular file with
    one name, no larger than ``limit``, on this disk, reached by no link.

    With ``stamp``, the size and modification time that the file was found with, the answer
    is ``{"sha256": …}``; without, ``{"data": …}``, its bytes as latin-1. Otherwise
    ``{"refused": …}`` for a file that is not read or does not hold still, or
    ``{"errno": …}``. ``going_on`` is called after each part of a file that is hashed.
    """
    try:
        with _opened(root, path, limit) as descriptor:
            if descriptor is None:
                return {"refused": True}
            if stamp is not None:
                return _digest(descriptor, stamp, going_on)
            return {"data": _content(descriptor, limit).decode("latin-1")}
    except OSError as exc:
        return {"errno": exc.errno or errno.EIO}


def _content(descriptor: int, limit: int) -> bytes:
    blocks = []
    while limit and (block := os.read(descriptor, limit)):
        blocks.append(block)
        limit -= len(block)
    return b"".join(blocks)


def _digest(
    descriptor: int, stamp: tuple[int, int], going_on: Callable[[], object]
) -> dict[str, Any]:
    def as_found() -> bool:
        status = os.fstat(descriptor)
        return (status.st_size, status.st_mtime_ns) == stamp

    if not as_found():
        return {"refused": True}
    sha256 = hashlib.sha256()
    left = stamp[0]
    while left:
        block = os.read(descriptor, min(left, _BLOCK))
        if not block:
            return {"refused": True}
        sha256.update(block)
        left -= len(block)
        going_on()
    if not as_found():
        return {"refused": True}
    return {"sha256": "sha256:" + sha256.hexdigest()}


def _readable(status: os.stat_result, limit: int) -> bool:
    return (
        stat.S_ISREG(status.st_mode)
        and status.st_nlink <= 1
        and status.st_size <= limit
        and not getattr(status, "st_flags", 0) & _SF_DATALESS
        and not getattr(status, "st_file_attributes", 0) & _NOT_ON_DISK
    )


@contextmanager
def _place(root: str, path: str) -> Iterator[tuple[int | None, str]]:
    """Where the file at ``path`` is opened from so that no link is followed on the way: a
    descriptor of its folder, and its name. Where the system cannot open from a descriptor
    (Windows), each folder is looked at and the whole path is given."""
    *folders, name = path.split("/")
    if not _WALKS:
        at = root
        for part in folders:
            at = os.path.join(at, part)
            if is_link(os.lstat(at)):
                raise OSError(errno.ELOOP, "A link is not followed", at)
        yield None, os.path.join(at, name)
        return
    descriptor = os.open(root, _FOLDER_FLAGS)  # the folder the person chose, or a link
    try:
        for part in folders:
            inner = os.open(
                part, _FOLDER_FLAGS | getattr(os, "O_NOFOLLOW", 0), dir_fd=descriptor
            )
            os.close(descriptor)
            descriptor = inner
        yield descriptor, name
    finally:
        os.close(descriptor)


@contextmanager
def _opened(root: str, path: str, limit: int) -> Iterator[int | None]:
    """A descriptor of the file, or None for one that is not read. It is looked at before it
    is opened, so that a FIFO or a cloud placeholder is never opened, and again after."""
    descriptor = None
    with _place(root, path) as (folder, name):
        if _readable(os.stat(name, dir_fd=folder, follow_symlinks=False), limit):
            descriptor = os.open(name, _FILE_FLAGS, dir_fd=folder)
    if descriptor is None:
        yield None
        return
    try:
        yield descriptor if _readable(os.fstat(descriptor), limit) else None
    finally:
        os.close(descriptor)


def serve(requests: IO[bytes], answers: IO[bytes]) -> None:
    """Answer each line of ``requests``, and end the process when they end.

    A thread of its own waits for them, so that the end is seen during a long read too.
    """
    waiting: SimpleQueue[bytes] = SimpleQueue()

    def listen() -> None:
        for line in iter(requests.readline, b""):
            waiting.put(line)
        os._exit(0)  # the service has closed its end, or is gone

    def say(line: bytes) -> None:
        answers.write(line)
        answers.flush()

    threading.Thread(target=listen, daemon=True).start()
    while True:
        asked = json.loads(waiting.get())
        # Paths travel as their bytes, whatever either side takes the names to be in.
        root, path = (
            os.fsdecode(asked[key].encode("latin-1")) for key in ("root", "path")
        )
        found = asked["stamp"]
        stamp = None if found is None else (found[0], found[1])
        reply = answer(root, path, asked["limit"], stamp, partial(say, GOING_ON))
        say(json.dumps(reply).encode("ascii") + b"\n")


def main() -> None:
    """The process: of low priority, and left alone by an interrupt at a terminal, which is
    for the service to see to."""
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    if hasattr(os, "nice"):
        os.nice(10)
    # Unbuffered: a thread that waits for a line must not hold a lock of the interpreter's.
    with open(sys.stdin.fileno(), "rb", buffering=0, closefd=False) as requests:
        serve(requests, sys.stdout.buffer)


if __name__ == "__main__":
    main()
