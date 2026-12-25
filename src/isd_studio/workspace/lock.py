"""The owner lock of a project: one service owns it at a time (ADR 0003, section 2).

A service owns a project while it holds an operating-system advisory lock on
``.isd/lock``. The system releases the lock when the process dies, so a crashed service
never leaves a project owned. The file's text (``pid``, ``port``, ``started``) only
describes the owner for those who are refused, and a file that no one has locked
describes nobody, however much it says. SQLite's exclusive locking mode is not used,
because it would stop others from reading.

On POSIX the lock is ``flock``, which belongs to the open file and so conflicts between
two handles in one process too. A forked child shares that open file, so it would keep the
lock after its parent died: a child closes its copies of the descriptors held here as it
is forked (``os.register_at_fork``), and the lock then ends with the process that took it,
whether that child execs or not. On Windows it is a byte-range lock on one byte past any
text the file will hold, so that readers can still read the text. The Windows branch is
written to the documentation of ``msvcrt.locking`` and has not been run by the tests,
which run on Ubuntu. Two things a run on Windows has to show: a region that another handle
holds raises ``PermissionError`` from ``msvcrt.locking`` (it is read as "someone else owns
it"), and a junction in place of ``.isd`` is refused (:func:`is_link_or_junction`, whose
branch the tests give a stand-in for the ``lstat`` result).
"""

import errno
import json
import logging
import os
import socket
import stat
import sys
import time
import weakref
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from types import TracebackType
from typing import Final, Self

from isd_studio.workspace.projectfile import ISD_FOLDER, is_link_or_junction
from isd_studio.workspace.words import Said, who

log = logging.getLogger(__name__)

__all__ = [
    "LOCK_FILE",
    "FileLock",
    "FileLockRefused",
    "IdentityLock",
    "LockFileRefused",
    "LockUnavailable",
    "NotOwner",
    "Owner",
    "OwnerLock",
    "read_owner",
]

LOCK_FILE: Final = "lock"
_REGION: Final = 1 << 30  # where the Windows lock sits: past any text the file holds
_RETRIES: Final = 4  # a probe by read_owner holds the lock for an instant
_PAUSE: Final = 0.02
_HELD: set[int] = set()  # the descriptors this process holds a lock on
_LOCKS: "weakref.WeakSet[OwnerLock | FileLock]" = weakref.WeakSet()  # those holding one
_TEXT: Final = 4096  # the owner's text is a few dozen bytes; read no more than this


@dataclass(frozen=True, slots=True)
class Owner:
    """What the lock file says about the process that holds the lock."""

    pid: int | None = None
    port: int | None = None
    started: str | None = None
    host: str | None = None

    def __str__(self) -> str:
        parts = [f"process {self.pid}" if self.pid else "another process"]
        if self.port:
            parts.append(f"port {self.port}")
        return ", ".join(parts)


class NotOwner(Said, RuntimeError):
    """Another service owns the project.

    ``code`` says what the person was doing: ``open_elsewhere`` (they can look at it),
    ``add_open_elsewhere`` (it could not be added) or ``locate_open_elsewhere``.
    """

    def __init__(
        self,
        folder: Path,
        owner: Owner,
        *,
        name: str = "",
        code: str = "open_elsewhere",
    ) -> None:
        super().__init__(
            code,
            name=name,
            folder=folder,
            detail=f"owned by {owner}",
            who=who(owner.pid, owner.host),
        )
        self.owner = owner


class LockUnavailable(OSError):
    """The folder's file system has no advisory locks, so no one can own the project here.

    It is not :class:`NotOwner`: nobody holds anything. Which fallback to take (open the
    project read-only and say why) is the caller's.
    """


class LockFileRefused(Said, OSError):
    """``.isd/lock`` is not a file Studio may lock: a link, a pipe, a device, or a file with
    other names. Nothing was written to it or through it. The message says what to do.

    ``shared`` says it was refused for its other names, and ``holder`` who holds the lock on
    it when someone does: the caller that knows what else the folder shares can say more.
    """

    def __init__(
        self,
        code: str,
        *,
        folder: Path,
        detail: str | None = None,
        shared: bool = False,
        holder: "Owner | None" = None,
    ) -> None:
        held_by = {} if holder is None else {"who": who(holder.pid, holder.host)}
        super().__init__(code, folder=folder, detail=detail, **held_by)
        self.shared = shared
        self.holder = holder


class FileLockRefused(LockFileRefused):
    """A lock file of the data folder that Studio may not use: a link, a pipe, a device, a
    folder, or a folder it may not write. Nothing was written to it or through it, and
    nothing outside the data folder was made."""

    def __init__(self, code: str, path: Path, detail: str | None = None) -> None:
        Said.__init__(
            self, code, folder=path.parent, detail=detail, path=path, file=path.name
        )
        self.shared = False
        self.holder = None


def _close_in_child() -> None:
    """A forked child is not an owner: let go of the copies of the locks' descriptors.

    The child forgets the locks as well as the descriptors: it may open a file that gets the
    same number, and a ``release()`` that it then reaches would truncate that file.
    """
    for lock in list(_LOCKS):
        lock._descriptor = None
    _LOCKS.clear()
    for descriptor in list(_HELD):
        try:
            os.close(descriptor)
        except OSError:
            pass
    _HELD.clear()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_close_in_child)


def _path(folder: Path) -> Path:
    return folder / ISD_FOLDER / LOCK_FILE


def _open(path: Path, flags: int) -> int:
    """Open the lock file itself: never through a link, never a pipe or a device.

    Until the agent bridge sandboxes an agent, an agent can write ``.isd/``, so a link or
    a pipe where the lock file belongs must be refused here, as ``projectfile`` refuses
    them for ``project.json``, and not be truncated or waited on.
    """
    parent = path.parent.lstat()
    if not stat.S_ISDIR(parent.st_mode) or is_link_or_junction(parent):
        raise NotADirectoryError(f"{path.parent} is a link or a file, not a folder")
    folder = path.parent.parent
    if sys.platform == "win32" and path.is_symlink():
        raise LockFileRefused("lock_is_a_link", folder=folder, detail=str(path))
    flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    try:
        descriptor = os.open(path, flags, 0o600)
    except OSError as exc:
        if exc.errno == errno.ELOOP:  # O_NOFOLLOW met a link
            raise LockFileRefused(
                "lock_is_a_link", folder=folder, detail=str(exc)
            ) from exc
        raise
    status = os.fstat(descriptor)
    if not stat.S_ISREG(status.st_mode):
        os.close(descriptor)
        raise LockFileRefused("lock_not_a_file", folder=folder, detail=str(path))
    if status.st_nlink > 1:
        # O_NOFOLLOW does not see a hard link: it is the file. Opening it created and
        # truncated nothing, and writing the owner's text into it would write into a file
        # elsewhere. Not unlinked and made again: two services racing to do that could each
        # end up holding a different file.
        try:
            holder = _who_holds(descriptor)  # through the descriptor already opened
        except LockUnavailable:
            holder = None
        finally:
            os.close(descriptor)
        raise LockFileRefused(
            "lock_shared" if holder is None else "lock_shared_held",
            folder=folder,
            detail=f"{path} has other names on this disk (hard links)",
            shared=True,
            holder=holder,
        )
    return descriptor


def _try_lock(descriptor: int, *, shared: bool = False) -> bool:
    if sys.platform == "win32":
        import msvcrt

        os.lseek(descriptor, _REGION, os.SEEK_SET)
        try:
            msvcrt.locking(descriptor, msvcrt.LK_NBLCK, 1)
        except PermissionError:
            return False  # the C runtime sets EACCES for a region another handle holds
        except OSError as exc:
            raise LockUnavailable(_unavailable(exc)) from exc
        return True
    import fcntl

    try:
        fcntl.flock(
            descriptor, (fcntl.LOCK_SH if shared else fcntl.LOCK_EX) | fcntl.LOCK_NB
        )
    except BlockingIOError:
        return False  # another open file holds it
    except OSError as exc:  # ENOTSUP on some network and FUSE mounts, ENOLCK on NFS
        raise LockUnavailable(_unavailable(exc)) from exc
    return True


def _unavailable(exc: OSError) -> str:
    return (
        f"This folder's file system cannot hold Studio's lock ({exc.strerror or exc})"
    )


def _unlock(descriptor: int) -> None:
    if sys.platform == "win32":
        import msvcrt

        os.lseek(descriptor, _REGION, os.SEEK_SET)
        msvcrt.locking(descriptor, msvcrt.LK_UNLCK, 1)
        return
    import fcntl

    fcntl.flock(descriptor, fcntl.LOCK_UN)


def _owner(text: bytes) -> Owner:
    try:
        document = json.loads(text)
    except ValueError:
        return Owner()
    if not isinstance(document, dict):
        return Owner()

    def number(key: str) -> int | None:
        value = document.get(key)
        return value if isinstance(value, int) and not isinstance(value, bool) else None

    def text_of(key: str) -> str | None:
        value = document.get(key)
        return value if isinstance(value, str) else None

    return Owner(number("pid"), number("port"), text_of("started"), text_of("host"))


def read_owner(folder: Path) -> Owner | None:
    """Who holds the lock of ``folder``, or None when no one does.

    It changes nothing: a folder without a lock file has no owner, and one is not made.
    """
    return _read_owner_of(_path(folder))


def _read_owner_of(path: Path) -> Owner | None:
    try:
        descriptor = _open(path, os.O_RDWR if sys.platform == "win32" else os.O_RDONLY)
    except FileNotFoundError:
        return None
    try:
        return _who_holds(descriptor)
    finally:
        os.close(descriptor)


def _who_holds(descriptor: int) -> Owner | None:
    """Who holds the lock of the file open at ``descriptor``, or None when no one does.

    A probe takes the lock shared for an instant, and reads the text only when it could not.
    """
    for _ in range(_RETRIES):
        if _try_lock(descriptor, shared=True):
            _unlock(descriptor)
            return None
        text = _read_text(descriptor)
        if text is not None:
            return _owner(text)
        time.sleep(_PAUSE)
    return Owner()


def _read_text(descriptor: int) -> bytes | None:
    """The text, read from the file already opened and checked, not through its path."""
    try:
        os.lseek(descriptor, 0, os.SEEK_SET)
        return os.read(descriptor, _TEXT)
    except OSError:
        return None


class OwnerLock:
    """The lock on one project folder. Acquire it to own the project; release it, or die."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.path = _path(folder)
        """The file that is locked."""
        self._descriptor: int | None = None

    @property
    def held(self) -> bool:
        return self._descriptor is not None

    def acquire(self, *, port: int | None = None) -> None:
        """Take the lock, or raise :class:`NotOwner` naming the process that holds it.

        ``.isd/`` must exist. ``port`` is the port of the service that owns the project.
        """
        if self._descriptor is not None:
            raise RuntimeError(f"This process already holds the lock of {self.folder}")
        descriptor = _open(self.path, os.O_RDWR | os.O_CREAT)
        try:
            for attempt in range(_RETRIES):
                if _try_lock(descriptor):
                    break
                if attempt + 1 < _RETRIES:
                    time.sleep(
                        _PAUSE
                    )  # a reader's probe may have held it for an instant
            else:
                raise NotOwner(self.folder, _read_owner_of(self.path) or Owner())
            self._descriptor = descriptor
            _HELD.add(descriptor)
            _LOCKS.add(self)
            self._write(port)
        except BaseException:
            _HELD.discard(descriptor)
            os.close(descriptor)
            self._descriptor = None
            raise

    def in_place(self) -> bool:
        """Whether the file this lock holds is still the one at its path. A folder that was
        renamed, removed or replaced took it along."""
        if self._descriptor is None:
            return False
        try:
            return os.path.samestat(os.fstat(self._descriptor), os.stat(self.path))
        except OSError:
            return False

    def set_port(self, port: int) -> None:
        """Say which port the owning service listens on, once it is known."""
        self._write(port)

    def _write(self, port: int | None) -> None:
        assert self._descriptor is not None
        started = datetime.now(UTC).isoformat(timespec="seconds")
        text = json.dumps(
            {
                "pid": os.getpid(),
                "port": port,
                "started": started,
                "host": socket.gethostname(),  # for who is told it: here, or elsewhere
            }
        ).encode()
        os.lseek(self._descriptor, 0, os.SEEK_SET)
        os.write(self._descriptor, text)
        os.ftruncate(self._descriptor, len(text))
        os.fsync(self._descriptor)

    def _resting_text(self) -> bytes:
        """What the file says while no one holds it."""
        return b""

    def release(self) -> None:
        """Give the project up. The file stays: a deleted lock file invites races."""
        if self._descriptor is None:
            return
        descriptor, self._descriptor = self._descriptor, None
        _HELD.discard(descriptor)
        _LOCKS.discard(self)
        try:
            try:
                text = self._resting_text()
                if text:
                    os.lseek(descriptor, 0, os.SEEK_SET)
                    os.write(descriptor, text)
                os.ftruncate(descriptor, len(text))
            except OSError:
                # A full disk. The text is a note: the lock is what refuses, not its file.
                log.warning(
                    "%s could not be emptied; the lock is given up all the same",
                    self.path,
                    exc_info=True,
                )
            _unlock(descriptor)
        finally:
            os.close(descriptor)

    def __enter__(self) -> Self:
        self.acquire()
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self.release()


class IdentityLock(OwnerLock):
    """The lock on one project of a data directory: ``locks/<uuid>.lock``.

    The folder's lock keeps two services from owning one folder. It does not keep two folders
    from being one project: a copy whose original has moved, or a registration that another
    service forgot. Two services could then each own one, and both wrote revisions under the
    same lineage. The owner of a project therefore holds this lock as well, for as long as it
    holds the folder's.

    Data directories do not see each other's: an installation is what a data directory is.
    """

    def __init__(self, data_dir: Path, uuid: str, folder: Path) -> None:
        super().__init__(folder)
        self.uuid = uuid
        self.path = data_dir / "locks" / f"{uuid}.lock"

    def acquire(self, *, port: int | None = None) -> None:
        """Take the lock, or raise :class:`NotOwner`. It never waits for it. Any ``OSError``
        means that it cannot be told whether someone else holds it."""
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        super().acquire(port=port)

    def _resting_text(self) -> bytes:
        # Not empty, and no two alike: a tool that links identical files would otherwise make
        # one file of all of them, and a lock file with other names is refused.
        return json.dumps({"project": self.uuid}).encode()


class FileLock:
    """An advisory lock on a file of its own, for work that one process at a time may do.

    It is the same operating-system lock as the owner's: released by the system when the
    process dies, and in conflict between two handles of one process. The file stays where
    it is, empty. Unlike ``OwnerLock`` it can wait. A file system that has no locks raises
    :class:`LockUnavailable`, which is not a timeout. A child that this process forks does
    not keep the lock alive: it closes its copy of the descriptor.
    """

    def __init__(self, path: Path) -> None:
        self.path = path
        self._descriptor: int | None = None

    @staticmethod
    def _open_file(path: Path) -> int:
        """Open the lock file itself, as ``_open`` opens the owner's: never through a link
        (a dangling one would make a file at its target), never waiting for a pipe, never a
        device or a folder. A hard link is harmless here, because nothing is written to the
        file, so unlike the owner's lock it is not refused."""
        flags = os.O_RDWR | os.O_CREAT
        flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            descriptor = os.open(path, flags, 0o600)
        except IsADirectoryError as exc:
            raise FileLockRefused("data_lock_is_a_folder", path, str(exc)) from exc
        except PermissionError as exc:
            raise FileLockRefused("data_folder_not_writable", path, str(exc)) from exc
        except (NotADirectoryError, FileExistsError) as exc:  # a file is the folder
            raise FileLockRefused("data_folder_not_a_folder", path, str(exc)) from exc
        except OSError as exc:
            if exc.errno == errno.ELOOP:  # O_NOFOLLOW met a link, dangling or not
                raise FileLockRefused("data_lock_is_a_link", path, str(exc)) from exc
            raise
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            os.close(descriptor)
            raise FileLockRefused("data_lock_not_a_file", path)
        return descriptor

    @property
    def held(self) -> bool:
        return self._descriptor is not None

    def acquire(self, timeout: float = 0.0) -> None:
        """Take the lock, waiting up to ``timeout`` seconds; raise ``TimeoutError``."""
        if self._descriptor is not None:
            raise RuntimeError(f"This handle already holds {self.path}")
        descriptor = self._open_file(self.path)
        deadline = time.monotonic() + timeout
        try:
            while not _try_lock(descriptor):
                if time.monotonic() >= deadline:
                    raise TimeoutError(f"{self.path} is locked by another process")
                time.sleep(_PAUSE)
        except BaseException:
            os.close(descriptor)
            raise
        _HELD.add(descriptor)
        _LOCKS.add(self)
        self._descriptor = descriptor

    def release(self) -> None:
        if self._descriptor is None:
            return
        descriptor, self._descriptor = self._descriptor, None
        _HELD.discard(descriptor)
        _LOCKS.discard(self)
        try:
            _unlock(descriptor)
        finally:
            os.close(descriptor)

    def __enter__(self) -> Self:
        self.acquire()
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self.release()
