"""Reads files of a project folder, in a process of its own.

The service's process opens no file of a project to read it. Closing any descriptor of a file
drops every POSIX lock that the process holds on it, so a database of the service that has
been moved or linked to a name in the folder would lose its locks by being read. Those locks
belong to the process: a child that reads and closes the same file drops none of them. A drive
that stops answering holds up the child alone, which the service ends
(:mod:`~isd_studio.workspace.reader`).

This module is the child's side. It imports only the standard library, so that it starts fast
and can be run as a file. Beside its answers it writes only the copy that a request names,
of the bytes that it hashes, in ``.isd/snapshots/`` of a project (ADR 0024), which it
flushes when a second request asks. It is given one request a line, in JSON, and gives one
line back. It ends when its standard input closes, also in the middle of a read, so it does
not outlive the service, however the service ended. While it reads a long file it says that
it goes on (:data:`GOING_ON`), so that the service can tell that from a drive that has
stopped answering.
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
from contextlib import ExitStack, contextmanager, suppress
from functools import partial
from queue import SimpleQueue
from typing import IO, Any, Final

__all__ = ["GOING_ON", "answer", "flush", "is_link", "main", "on_disk", "serve"]

GOING_ON: Final = b"\n"
"""The line that says, after each part of a file that was read, that the answer is coming."""
_BLOCK: Final = 1 << 20
_FLUSH_STEP: Final = 5.0
"""How often it is said during a copy's close or flush that the answer is coming."""
_FLUSH_SECONDS: Final = 60.0
"""The longest that either is waited for, and one second more for each MiB."""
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
    into: tuple[str, str] | None = None,
) -> dict[str, Any]:
    """Read the file at ``path`` under ``root``, if it is one to read: a regular file with
    one name, no larger than ``limit``, on this disk, reached by no link.

    With ``stamp``, the size and modification time that the file was found with, the answer
    is ``{"sha256": …}``; without, ``{"data": …}``, its bytes as latin-1. Otherwise
    ``{"refused": …}`` for a file that is not read or does not hold still, or
    ``{"errno": …}``. ``going_on`` is called after each part of a file that is hashed.

    With ``into``, a project folder and a name, the bytes that are hashed are also written
    to a new file of that name in ``.isd/snapshots/``, which is not flushed here (see
    :func:`flush`). Where the writing or the close fails, or the close takes too long, the
    answer has the hash all the same and ``"unkept"``, the error's number. The file is
    then removed, if the system lets it be.
    """
    try:
        with _opened(root, path, limit) as descriptor:
            if descriptor is None:
                return {"refused": True}
            if stamp is not None and into is not None:
                return _copy(descriptor, stamp, going_on, *into)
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
    descriptor: int,
    stamp: tuple[int, int],
    going_on: Callable[[], object],
    take: Callable[[bytes], object] = lambda _: None,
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
        take(block)
        left -= len(block)
        going_on()
    if not as_found():
        return {"refused": True}
    return {"sha256": "sha256:" + sha256.hexdigest()}


def _copy(
    descriptor: int,
    stamp: tuple[int, int],
    going_on: Callable[[], object],
    into: str,
    name: str,
) -> dict[str, Any]:
    """:func:`_digest`, writing what is hashed to ``.isd/snapshots/<name>`` of the project
    at ``into``, which no link leads to. What goes wrong there ends the writing and not the
    hash, and is never told as the source's error."""
    failed: list[int] = []
    mode = os.fstat(descriptor).st_mode & 0o666 | 0o600  # no wider than the file's
    with ExitStack() as held:
        try:
            folder, leaf = held.enter_context(_place(into, f".isd/snapshots/{name}"))
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
            flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
            out = os.open(leaf, flags, mode, dir_fd=folder)
        except OSError as exc:
            unkept = exc.errno or errno.EIO
            return {**_digest(descriptor, stamp, going_on), "unkept": unkept}

        def take(block: bytes) -> None:
            view = memoryview(block)
            while view and not failed:
                try:
                    view = view[os.write(out, view) :]
                except OSError as exc:
                    failed.append(exc.errno or errno.EIO)

        whole = False
        try:
            reply = _digest(descriptor, stamp, going_on, take)
            whole = "sha256" in reply
        finally:
            # A network drive writes at the close, which can take long, and says there
            # that it could not.
            try:
                _in_time(partial(os.close, out), going_on, _longest(stamp[0]))
            except OSError as exc:
                failed.append(exc.errno or errno.EIO)
            # Where the close still runs, Windows keeps the file: it goes with the other
            # unfinished ones when the project is next opened.
            if failed or not whole:
                with suppress(OSError):
                    os.unlink(leaf, dir_fd=folder)
    return {**reply, "unkept": failed[0]} if failed else reply


def flush(
    root: str, name: str, size: int, going_on: Callable[[], object] = lambda: None
) -> dict[str, Any]:
    """Make the copy ``name`` of ``size`` bytes in ``.isd/snapshots/`` of the project at
    ``root`` durable. A request of its own, so that the hash of the file, which the answer
    that wrote the copy gave, is not lost with a drive that is slow to flush.
    ``{"flushed": true}``, or ``{"errno": …}``."""
    try:
        with _place(root, f".isd/snapshots/{name}") as (folder, leaf):
            status = os.stat(leaf, dir_fd=folder, follow_symlinks=False)
            if not _readable(status, size) or status.st_size != size:
                return {"errno": errno.EIO}
            flags = os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0)
            flags |= getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
            descriptor = os.open(leaf, flags, dir_fd=folder)
        _flush(descriptor, going_on, _longest(size))
    except OSError as exc:
        return {"errno": exc.errno or errno.EIO}
    return {"flushed": True}


def _longest(size: int) -> float:
    return _FLUSH_SECONDS + size / (1 << 20)


def _flush(descriptor: int, going_on: Callable[[], object], seconds: float) -> None:
    """:func:`_sync` and close, as :func:`_in_time` does them."""

    def work() -> None:
        try:
            _sync(descriptor)
        finally:
            os.close(descriptor)

    _in_time(work, going_on, seconds)


def _in_time(
    work: Callable[[], object], going_on: Callable[[], object], seconds: float
) -> None:
    """``work``, which waits for a drive, in a thread of its own, while it is said that the
    answer is coming: a process that said nothing would be taken to hang. Raises what
    ``work`` raises of :class:`OSError`, and one of its own after ``seconds``, with the
    thread still at it."""
    done = threading.Event()
    failed: list[OSError] = []

    def run() -> None:
        try:
            work()
        except OSError as exc:
            failed.append(exc)
        finally:
            done.set()

    threading.Thread(target=run, daemon=True).start()
    for _ in range(max(1, int(seconds / _FLUSH_STEP))):
        if done.wait(_FLUSH_STEP):
            break
        going_on()
    else:
        raise OSError(errno.ETIMEDOUT, "The drive did not finish the copy in time")
    if failed:
        raise failed[0]


def _sync(descriptor: int) -> None:
    """As ``durable.sync_file``, which is not imported here."""
    os.fsync(descriptor)
    if sys.platform == "darwin":
        import fcntl

        with suppress(OSError):
            fcntl.fcntl(descriptor, getattr(fcntl, "F_FULLFSYNC"))  # noqa: B009


def on_disk(status: os.stat_result) -> bool:
    """Whether the content is here: reading a file that is only in the cloud fetches it."""
    return not (
        getattr(status, "st_flags", 0) & _SF_DATALESS
        or getattr(status, "st_file_attributes", 0) & _NOT_ON_DISK
    )


def _readable(status: os.stat_result, limit: int) -> bool:
    return (
        stat.S_ISREG(status.st_mode)
        and status.st_nlink <= 1
        and status.st_size <= limit
        and on_disk(status)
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
        if "flush" in asked:
            project = os.fsdecode(asked["into"].encode("latin-1"))
            name, size = str(asked["flush"]), asked["size"]
            reply = flush(project, name, size, partial(say, GOING_ON))
            say(json.dumps(reply).encode("ascii") + b"\n")
            continue
        # Paths travel as their bytes, whatever either side takes the names to be in.
        root, path = (
            os.fsdecode(asked[key].encode("latin-1")) for key in ("root", "path")
        )
        found = asked["stamp"]
        stamp = None if found is None else (found[0], found[1])
        target = asked.get("into")
        into = None
        if target is not None:
            into = os.fsdecode(target[0].encode("latin-1")), str(target[1])
        reply = answer(root, path, asked["limit"], stamp, partial(say, GOING_ON), into)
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
