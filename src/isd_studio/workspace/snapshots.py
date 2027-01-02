"""The copies of earlier versions in ``.isd/snapshots/`` (ADR 0003, section 6; ADR 0024).

A copy is a file named by the SHA-256 of its bytes, ``snapshots/<2 digits>/<62 digits>``.
The table ``versions`` says which contents a file has had, and why one was not kept; the
table ``kept`` says which contents have a copy. A row of ``kept`` is written only once the
copy is in its place, flushed, and a copy is hashed again before it is first served.

A project's files are read by the process that reads them all (:mod:`~.reading`), never by
the service's own, which would drop SQLite's locks by closing one of them. Here the service
writes, reads and removes in ``.isd/snapshots/`` alone, reached through no link.
"""

import contextlib
import errno
import hashlib
import os
import re
import secrets
import shutil
import sqlite3
import stat
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Collection, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Final

from isd_studio.workspace import durable, remembered
from isd_studio.workspace.projectfile import ISD_FOLDER, is_link_or_junction
from isd_studio.workspace.reader import HASH_LIMIT, NoAnswer, NotNow, Reader, Stopped
from isd_studio.workspace.reading import on_disk
from isd_studio.workspace.versions import file_contents
from isd_workspace_protocol.reads import WhyNotKept

__all__ = [
    "FILE_CAP",
    "FOLDER",
    "FREE_FLOOR",
    "LISTED",
    "ORPHAN_SECONDS",
    "STORE_LIMIT",
    "Copy",
    "Kept",
    "Lost",
    "Snapshots",
    "has_version",
    "job_outputs",
    "kept_size",
    "last_content",
    "make_room",
    "named",
    "opened",
    "owed",
    "present",
    "record",
    "settle",
    "version_rows",
]

# The numbers of ADR 0024.
FILE_CAP: Final = HASH_LIMIT
"""No larger file is copied: the watcher reads none, so has no hash of one."""
STORE_LIMIT: Final = 4 * 1024**3
"""Bytes of copies that may be dropped, in one project, over which some are."""
FREE_FLOOR: Final = 2 * 1024**3
"""No copy is made that would leave less free on the disk."""
ORPHAN_SECONDS: Final = 7 * 24 * 3600
"""A copy that no row names is removed once it is this old."""
LISTED: Final = 500
"""The most versions that one answer lists."""

FOLDER: Final = "snapshots"
_CONTENT: Final = re.compile(r"sha256:[0-9a-f]{64}")
_SHARD: Final = re.compile(r"[0-9a-f]{2}")
_REST: Final = re.compile(r"[0-9a-f]{62}")
_UNFINISHED: Final = re.compile(r"[0-9a-f]{24}\.part")
_BLOCK: Final = 1 << 20
_FULL: Final = {errno.ENOSPC, getattr(errno, "EDQUOT", errno.ENOSPC)}
_DIR_FD: Final = {os.open, os.stat, os.mkdir, os.unlink, os.rename} <= (
    os.supports_dir_fd
) and hasattr(os, "O_NOFOLLOW")
_FOLDER_FLAGS: Final = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
_FILE_FLAGS: Final = (
    os.O_RDONLY
    | getattr(os, "O_NOFOLLOW", 0)
    | getattr(os, "O_NONBLOCK", 0)
    | getattr(os, "O_BINARY", 0)
)
_REMEMBERED: Final = 256

# Copies that were read and found to be what their names say, and ones that were not,
# by what was opened. Of this process only: nothing is written for a damaged one.
_SOUND: "OrderedDict[tuple[int, ...], str]" = OrderedDict()
_DAMAGED: set[tuple[int, ...]] = set()
_CHECKED = threading.Lock()


def job_outputs(data_dir: Path, project_id: int) -> Path:
    """Where Studio's jobs write what a project's jobs make, outside the project."""
    return data_dir / "artifacts" / str(project_id)


@dataclass(frozen=True)
class Kept:
    """A version of which there is a copy."""

    content: str
    size: int


class Lost(Exception):
    """There is no copy to serve: it is gone, or is not what its name says."""


@dataclass(frozen=True)
class Copy:
    """What came of copying one version of a file."""

    content: str | None
    """``sha256:`` of the bytes that were read; None where they were not."""
    size: int | None
    staged: str | None = None
    """The name in ``snapshots/`` of a copy that is written and not yet in its place."""
    why_not: WhyNotKept | None = None
    """None where there is a copy."""
    flushed: bool = False
    """Whether the staged bytes are durable, as they must be to be put in place."""


def _object(content: str) -> tuple[str, str]:
    """Where the copy of ``content`` lies. The text is a row's, which the folder holds, so
    anything but a hash names nothing."""
    if not _CONTENT.fullmatch(content):
        raise Lost
    return content[7:9], content[9:]


@dataclass(frozen=True)
class _Folder:
    """A folder of ``.isd/snapshots/``, by a descriptor where the system has them."""

    descriptor: int | None
    path: Path

    def at(self, name: str) -> "str | Path":
        return name if self.descriptor is not None else self.path / name


@contextmanager
def _folder(project: Path, *parts: str, make: bool = False) -> Iterator[_Folder]:
    """``.isd/snapshots/`` of the project, or the folder ``parts`` in it, reached through
    no link; made where ``make`` says so, but for ``.isd/``. Raises :class:`OSError`."""
    at = project
    descriptor = os.open(project, _FOLDER_FLAGS) if _DIR_FD else None
    try:
        for name in (ISD_FOLDER, FOLDER, *parts):
            at = at / name
            if make and name != ISD_FOLDER:
                with contextlib.suppress(FileExistsError):
                    os.mkdir(name if descriptor is not None else at, dir_fd=descriptor)
                    if descriptor is not None:
                        _sync(descriptor)  # the new name
            if descriptor is None:
                status = os.lstat(at)
                if is_link_or_junction(status) or not stat.S_ISDIR(status.st_mode):
                    raise NotADirectoryError(errno.ENOTDIR, "Not a folder", str(at))
            else:
                inner = os.open(name, _FOLDER_FLAGS | os.O_NOFOLLOW, dir_fd=descriptor)
                os.close(descriptor)
                descriptor = inner
        yield _Folder(descriptor, at)
    finally:
        if descriptor is not None:
            os.close(descriptor)


def _sync(descriptor: int) -> None:
    with contextlib.suppress(OSError):  # as ``durable.sync_folder`` does
        durable.sync_file(descriptor)


def _names(folder: _Folder) -> list[str]:
    return os.listdir(folder.path if folder.descriptor is None else folder.descriptor)


def _status(folder: _Folder, name: str) -> os.stat_result:
    return os.stat(folder.at(name), dir_fd=folder.descriptor, follow_symlinks=False)


def _unlink(folder: _Folder, name: str) -> None:
    with contextlib.suppress(FileNotFoundError):
        os.unlink(folder.at(name), dir_fd=folder.descriptor)


def _fits(status: os.stat_result, size: int) -> bool:
    """Whether what was looked at can be a copy of ``size`` bytes: a file with one name,
    so that it is no link to another file, such as a database of Studio's."""
    return (
        stat.S_ISREG(status.st_mode)
        and status.st_nlink <= 1
        and status.st_size == size
        and on_disk(status)  # reading one that is in the cloud would fetch it
    )


def present(project: Path, content: str, size: int) -> bool:
    """Whether a copy of ``content`` is there to be served, as far as can be told without
    reading it."""
    try:
        shard, rest = _object(content)
        with _folder(project, shard) as folder:
            status = _status(folder, rest)
    except (Lost, OSError):
        return False
    with _CHECKED:
        damaged = remembered.identity(status) in _DAMAGED
    return _fits(status, size) and not damaged


@contextmanager
def opened(
    project: Path, content: str, size: int
) -> Iterator[tuple[int, os.stat_result]]:
    """A descriptor of the copy of ``content``, at its beginning, and what was opened.
    Raises :class:`Lost` for one that is gone or is not what its name says."""
    shard, rest = _object(content)
    with _checked(project, (shard,), rest, content, size) as found:
        yield found


@contextmanager
def _checked(
    project: Path, parts: tuple[str, ...], name: str, content: str, size: int
) -> Iterator[tuple[int, os.stat_result]]:
    """:func:`opened` for the file ``name`` in the folder ``parts``."""
    try:
        with _folder(project, *parts) as folder:
            if not _fits(_status(folder, name), size):  # before a pipe is opened
                raise Lost
            descriptor = os.open(folder.at(name), _FILE_FLAGS, dir_fd=folder.descriptor)
    except OSError as exc:
        raise Lost from exc
    try:
        try:
            status = os.fstat(descriptor)
            if not _fits(status, size):
                raise Lost
            _check(descriptor, status, content)
        except OSError as exc:
            raise Lost from exc
        yield descriptor, status
    finally:
        os.close(descriptor)


def _check(descriptor: int, status: os.stat_result, content: str) -> None:
    """Read a copy once, and take it for what it was until the file changes."""
    key = remembered.identity(status)
    with _CHECKED:
        if _SOUND.get(key) == content:
            return
        if key in _DAMAGED:
            raise Lost
    sha256 = hashlib.sha256()
    while block := os.read(descriptor, _BLOCK):
        sha256.update(block)
    os.lseek(descriptor, 0, os.SEEK_SET)
    sound = "sha256:" + sha256.hexdigest() == content
    with _CHECKED:
        if sound:
            _SOUND[key] = content
            while len(_SOUND) > _REMEMBERED:
                _SOUND.popitem(last=False)
        else:
            _DAMAGED.add(key)
    if not sound:
        raise Lost


class Snapshots:
    """What one open project writes in ``.isd/snapshots/``."""

    def __init__(self, project: Path) -> None:
        self.project = project
        self.lock = threading.RLock()
        """Held from when a copy is put in its place until the row that names it is
        committed, and while copies are removed, so that none is removed in between."""
        self._writing: set[str] = set()  # names of copies that are not in place yet

    # Making a copy ------------------------------------------------------------------------

    def why_not(self, size: int) -> WhyNotKept | None:
        """Why a file of ``size`` bytes is not to be copied, or None."""
        if size > FILE_CAP:
            return "too_large"
        try:
            free = shutil.disk_usage(self.project).free
        except OSError:
            return None  # not told: the writing says when there is no room
        return "no_room" if free - size < FREE_FLOOR else None

    def copy(self, reader: Reader, path: str, stamp: tuple[int, int]) -> Copy:
        """Have ``reader`` hash the file at ``path`` under its root, as it was found with
        ``stamp``, and write the bytes that it hashes to a copy, where one is to be made.
        The copy waits to be flushed (:meth:`flush`) and put in place (:meth:`put`), so
        that the hash is had before a slow drive has taken the copy. Raises as
        :meth:`~isd_studio.workspace.reader.Reader.digest`; no failure to write a copy
        does."""
        size = stamp[0]
        why = self.why_not(size)
        name = None if why else self._name()
        if name is None:
            content = reader.digest(path, stamp)
            if content is None and why is None:
                return Copy(None, size, why_not="not_read")
            return Copy(content, size, why_not=why or "failed")
        try:
            content, failed = reader.copy(path, stamp, self.project, name)
        except BaseException:
            self._remove_unfinished(name)
            raise
        if content is None or failed is not None:
            self._remove_unfinished(name)
            if content is None:
                return Copy(None, size, why_not="not_read")
            return Copy(
                content, size, why_not="no_room" if failed in _FULL else "failed"
            )
        return Copy(content, size, name)

    def copy_of(
        self, reader: Reader, root: Path, path: str, expected: str | None
    ) -> Copy:
        """A copy of the file at ``path`` under ``root``, which is to hold ``expected``
        where that is given, read by ``reader``, the process of ``root``. Raises
        :class:`~isd_studio.workspace.reader.NoAnswer` and
        :class:`~isd_studio.workspace.reader.Stopped`."""
        within = Path(path)  # a row's, which the folder holds: it stays under ``root``
        if within.anchor or ".." in within.parts:
            return Copy(expected, None, why_not="outside")
        try:
            status = os.lstat(root / path)
        except FileNotFoundError:
            return Copy(expected, None, why_not="changed")
        except OSError:
            return Copy(expected, None, why_not="not_read")
        why = self.why_not(status.st_size)
        if why is not None:
            return Copy(expected, status.st_size, why_not=why)
        try:
            copy = self.copy(reader, path, (status.st_size, status.st_mtime_ns))
        except OSError:
            return Copy(expected, status.st_size, why_not="not_read")
        if expected is not None and copy.content != expected:
            self.discard(copy)
            why = "not_read" if copy.content is None else "changed"
            return Copy(expected, status.st_size, why_not=why)
        return copy

    def flush(self, reader: Reader, copy: Copy) -> Copy:
        """Make a written copy durable, as it must be to be put in place. Of content that
        has a copy already it is dropped instead, so that nothing is flushed again. What
        fails is the copy's, and is never told as the file's. Raises
        :class:`~isd_studio.workspace.reader.NotNow` and
        :class:`~isd_studio.workspace.reader.Stopped`, with ``copy`` as it was."""
        if copy.staged is None or copy.content is None or copy.size is None:
            return copy
        if present(self.project, copy.content, copy.size):
            self.discard(copy)
            return replace(copy, staged=None)
        try:
            reader.flush(self.project, copy.staged, copy.size)
        except NotNow:
            raise
        except (NoAnswer, OSError) as exc:
            self.discard(copy)
            full = getattr(exc, "errno", None) in _FULL
            return replace(copy, staged=None, why_not="no_room" if full else "failed")
        return replace(copy, flushed=True)

    @contextmanager
    def readers(self) -> Iterator[Callable[[Path, str, str | None], Copy]]:
        """:meth:`copy_of` and :meth:`flush` for files that are read once, with one
        process for each root: starting one takes longer than copying most files. A file
        that gets no answer is not copied."""
        found: dict[Path, Reader] = {}

        def copy(root: Path, path: str, expected: str | None) -> Copy:
            reader = found.get(root)
            if reader is None:
                reader = found[root] = Reader(root)
            made = None
            try:
                made = self.copy_of(reader, root, path, expected)
                return self.flush(reader, made)
            except (NoAnswer, Stopped):
                if made is None:
                    return Copy(expected, None, why_not="not_read")
                self.discard(made)
                return replace(made, staged=None, why_not="failed")

        try:
            yield copy
        finally:
            for reader in found.values():
                reader.close()

    def copy_once(self, root: Path, path: str, expected: str | None) -> Copy:
        """:meth:`readers` for one file."""
        with self.readers() as copy:
            return copy(root, path, expected)

    @contextmanager
    def reading(self, copy: Copy) -> Iterator[int | None]:
        """A descriptor of the bytes that ``copy`` is of, checked as :func:`opened`
        checks them, so that what is made of them is made of what was hashed; None where
        there is no copy. Raises :class:`Lost`."""
        if copy.why_not is not None or copy.content is None or copy.size is None:
            yield None
        elif copy.staged is None:
            with opened(self.project, copy.content, copy.size) as (descriptor, _):
                yield descriptor
        else:
            with _checked(self.project, (), copy.staged, copy.content, copy.size) as (
                descriptor,
                _,
            ):
                yield descriptor

    def _name(self) -> str | None:
        """A name to write a copy under, or None where ``.isd/snapshots/`` cannot be
        used."""
        try:
            with _folder(self.project, make=True):
                pass
        except OSError:
            return None
        name = f"{secrets.token_hex(12)}.part"
        self._writing.add(name)
        return name

    # Putting it in place, and taking it away -------------------------------------------

    def put(self, copy: Copy) -> Copy:
        """Rename a flushed copy into its place and make that durable. ``why_not`` is
        None in what comes back only if a copy of the content is in its place now. Call it
        with :attr:`lock` held, and write the row that names it before letting go."""
        if copy.why_not is not None or copy.content is None or copy.size is None:
            self.discard(copy)
            return replace(copy, staged=None)
        if copy.staged is not None and copy.flushed:
            # Windows does not replace a file that is being read: the one there serves.
            with contextlib.suppress(Lost, OSError):
                shard, rest = _object(copy.content)
                with (
                    _folder(self.project) as top,
                    _folder(self.project, shard, make=True) as folder,
                ):
                    os.replace(
                        top.at(copy.staged),
                        folder.at(rest),
                        src_dir_fd=top.descriptor,
                        dst_dir_fd=folder.descriptor,
                    )
                    if folder.descriptor is not None:
                        _sync(folder.descriptor)
        self.discard(copy)  # nothing where it was renamed
        if present(self.project, copy.content, copy.size):
            return replace(copy, staged=None)
        return replace(copy, staged=None, why_not="failed")

    def discard(self, copy: Copy) -> None:
        """Remove a copy that will not be put in place."""
        if copy.staged is not None:
            self._remove_unfinished(copy.staged)

    def _remove_unfinished(self, name: str) -> None:
        with contextlib.suppress(OSError), _folder(self.project) as folder:
            _unlink(folder, name)
        self._writing.discard(name)

    def remove(self, content: str) -> None:
        """Remove the copy of ``content``, which no row names any more."""
        with self.lock, contextlib.suppress(Lost, OSError):
            shard, rest = _object(content)
            with _folder(self.project, shard) as folder:
                _unlink(folder, rest)

    def remove_all(self, contents: Collection[str]) -> None:
        for content in contents:
            self.remove(content)

    def sweep(self, named: Collection[str]) -> None:
        """Remove unfinished copies, and copies that are not ``named`` by a row and are
        old. Only what has the name of one: anything else in the folder is left."""
        with self.lock, contextlib.suppress(OSError), _folder(self.project) as top:
            for name in _names(top):
                if _UNFINISHED.fullmatch(name) and name not in self._writing:
                    with contextlib.suppress(OSError):
                        _unlink(top, name)
                elif _SHARD.fullmatch(name):
                    with contextlib.suppress(OSError):
                        self._sweep_shard(name, named)

    def _sweep_shard(self, shard: str, named: Collection[str]) -> None:
        with _folder(self.project, shard) as folder:
            for rest in _names(folder):
                if not _REST.fullmatch(rest) or f"sha256:{shard}{rest}" in named:
                    continue
                status = _status(folder, rest)
                old = time.time() - status.st_mtime > ORPHAN_SECONDS
                if old and stat.S_ISREG(status.st_mode):
                    _unlink(folder, rest)


# The rows -----------------------------------------------------------------------------
# ``storage`` and ``path`` are an artifact's; for the original of an import they are
# ``import`` and ``dataset/<id>``.


def record(
    db: sqlite3.Connection, storage: str, path: str, copy: Copy, rev: int
) -> None:
    """That the file at ``path`` had the version of ``copy``, which the revision ``rev``
    recorded, and what came of copying it. A copy that is there must be in its place
    (:meth:`Snapshots.put`). A version that is the last of the file already is not listed
    twice."""
    if copy.content is not None:
        if copy.why_not is None:
            _name(db, copy)
        last = db.execute(
            "SELECT id, content FROM versions WHERE storage = ? AND path = ? "
            "ORDER BY rev DESC, id DESC LIMIT 1",
            (storage, path),
        ).fetchone()
        if last is not None and last[1] == copy.content:
            db.execute(
                "UPDATE versions SET why_not = ? WHERE id = ?", (copy.why_not, last[0])
            )
            return
    db.execute(
        "INSERT INTO versions(storage, path, content, size, rev, why_not) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (storage, path, copy.content, copy.size, rev, copy.why_not),
    )


def settle(
    db: sqlite3.Connection, storage: str, path: str, copy: Copy, rev: int
) -> None:
    """:func:`record`, for a version that may be listed already, such as one that is
    copied later than it was recorded."""
    if copy.content is None or not has_version(db, storage, path, copy.content):
        record(db, storage, path, copy, rev)
        return
    if copy.why_not is None:
        _name(db, copy)
    db.execute(
        "UPDATE versions SET why_not = ? "
        "WHERE storage = ? AND path = ? AND content = ?",
        (copy.why_not, storage, path, copy.content),
    )


def _name(db: sqlite3.Connection, copy: Copy) -> None:
    db.execute(
        "INSERT OR IGNORE INTO kept(content, size) VALUES (?, ?)",
        (copy.content, copy.size),
    )


# Reasons for which a copy that is not there is tried again.
_TRIED_AGAIN: Final = (None, "copying", "no_room", "failed", "not_read")


def owed(
    db: sqlite3.Connection, project: Path, uuid: str
) -> list[tuple[str, str, str, int]]:
    """The versions of registered files that the log has and that are not listed, or have
    no copy though one may be made now: storage, path, content and revision, oldest first.
    So for a project from before copies were kept, for one whose ``.isd/snapshots/`` was
    deleted, and for a disk that was full."""
    found: dict[tuple[str, str, str], int] = {}
    for storage, path, content, rev in db.execute(
        "SELECT a.storage, a.path, a.hash, COALESCE(d.rev, 1) FROM artifacts a "
        "LEFT JOIN made d ON d.resource = 'artifact/' || a.id AND d.aspect = 'details' "
        "WHERE a.hash IS NOT NULL ORDER BY a.id"
    ):
        found.setdefault((storage, path, content), rev)
    paths = {path for storage, path, _ in found if storage == "project"}
    now = set()  # what the log says that the files hold
    for path, last in file_contents(db, uuid, paths).items():
        if last.content not in (None, "absent"):
            found.setdefault(("project", path, last.content), last.rev)
            now.add(("project", path, last.content))
    wanted = []
    for (storage, path, content), rev in sorted(found.items(), key=lambda one: one[1]):
        row = db.execute(
            "SELECT why_not FROM versions WHERE storage = ? AND path = ? "
            "AND content = ? ORDER BY rev DESC LIMIT 1",
            (storage, path, content),
        ).fetchone()
        if row is not None:
            # A file that "changed" while it was to be copied holds it, by the log.
            again = row[0] == "changed" and (storage, path, content) in now
            if row[0] not in _TRIED_AGAIN and not again:
                continue
            size = kept_size(db, storage, path, content)
            if size is not None and _seems_there(project, content, size):
                continue
        wanted.append((storage, path, content, rev))
    return wanted


_MAY_GO_BY_ROWS: Final = """
SELECT COALESCE(SUM(size), 0) FROM kept
WHERE content NOT IN (SELECT hash FROM artifacts WHERE hash IS NOT NULL)
  AND content NOT IN (
    SELECT content FROM (
        SELECT v.content, ROW_NUMBER() OVER (
            PARTITION BY v.storage, v.path ORDER BY v.rev DESC, v.id DESC) AS place
        FROM versions v JOIN kept USING (content))
    WHERE place = 1)
"""


def make_room(db: sqlite3.Connection, project: Path) -> list[str]:
    """Take the rows of copies that may go while those are more than :data:`STORE_LIMIT`,
    and say which: their files are to be removed once this is committed
    (:meth:`Snapshots.remove`). Call it once all that is being recorded is named.

    Never taken are the version that an artifact was added with and the newest kept
    version of any file, which for an import is its original; nor do they count toward the
    limit. The oldest copy goes first of the file whose copies that may go take the most
    room together, so that one large array written again and again loses its own history
    and not that of small files. A copy that is not on the disk counts for nothing, and
    its row stays."""
    total = db.execute("SELECT COALESCE(SUM(size), 0) FROM kept").fetchone()[0]
    if total <= STORE_LIMIT:
        return []
    # By the rows alone first: what may go on the disk is no more than this, and asking
    # the disk of every copy is slow.
    if db.execute(_MAY_GO_BY_ROWS).fetchone()[0] <= STORE_LIMIT:
        return []
    there: dict[str, bool] = {}
    size: dict[str, int] = {}
    # By file, when each content that has a copy was last recorded.
    files: dict[tuple[str, str], dict[str, tuple[int, int]]] = {}
    for storage, path, content, length, rev, number in db.execute(
        "SELECT v.storage, v.path, v.content, k.size, v.rev, v.id "
        "FROM versions v JOIN kept k USING (content) ORDER BY v.rev, v.id"
    ):
        if content not in there:
            there[content] = _there(project, content)
        if there[content]:
            size[content] = length
            files.setdefault((storage, path), {})[content] = (rev, number)
    never = {
        row[0]
        for row in db.execute("SELECT hash FROM artifacts WHERE hash IS NOT NULL")
    }
    never.update(max(of, key=of.__getitem__) for of in files.values())
    waiting: dict[tuple[str, str], list[str]] = {}  # what may go, the oldest last
    room: dict[tuple[str, str], int] = {}
    holders: dict[str, list[tuple[str, str]]] = {}
    for file, of in files.items():
        may_go = sorted(of.keys() - never, key=of.__getitem__, reverse=True)
        if may_go:
            waiting[file] = may_go
            room[file] = sum(size[content] for content in may_go)
            for content in may_go:
                holders.setdefault(content, []).append(file)
    total = sum(size[content] for content in holders)
    gone = []
    while total > STORE_LIMIT:
        # Of two files alike, the one whose oldest copy was recorded longest ago.
        file = max(
            waiting,
            key=lambda one: (room[one], [-n for n in files[one][waiting[one][-1]]]),
        )
        content = waiting[file][-1]
        for one in holders[content]:
            waiting[one].remove(content)
            room[one] -= size[content]
            if not waiting[one]:
                del waiting[one]
        total -= size[content]
        db.execute("DELETE FROM kept WHERE content = ?", (content,))
        db.execute(
            "UPDATE versions SET why_not = 'dropped' WHERE content = ?", (content,)
        )
        gone.append(content)
    return gone


def _seems_there(project: Path, content: str, size: int) -> bool:
    """Whether a copy is there by one ``lstat``, for deciding only whether to copy again:
    what is served is checked by :func:`opened`."""
    try:
        shard, rest = _object(content)
        status = os.lstat(project / ISD_FOLDER / FOLDER / shard / rest)
    except (Lost, OSError):
        return False
    with _CHECKED:
        damaged = remembered.identity(status) in _DAMAGED
    return _fits(status, size) and not damaged


def _there(project: Path, content: str) -> bool:
    """False where ``lstat`` says that the copy of ``content`` is not there."""
    try:
        shard, rest = _object(content)
        os.lstat(project / ISD_FOLDER / FOLDER / shard / rest)
    except (Lost, FileNotFoundError, NotADirectoryError):
        return False
    except OSError:
        return True
    return True


def has_version(db: sqlite3.Connection, storage: str, path: str, content: str) -> bool:
    return (
        db.execute(
            "SELECT 1 FROM versions WHERE storage = ? AND path = ? AND content = ? "
            "LIMIT 1",
            (storage, path, content),
        ).fetchone()
        is not None
    )


def kept_size(
    db: sqlite3.Connection, storage: str, path: str, content: str
) -> int | None:
    """The size of the copy of ``content``, where it is a version that this file has had
    and a row says that there is one. Of no other file: a version comes from its own
    history (ADR 0003, section 6)."""
    row = db.execute(
        "SELECT k.size FROM versions v JOIN kept k USING (content) "
        "WHERE v.storage = ? AND v.path = ? AND v.content = ? LIMIT 1",
        (storage, path, content),
    ).fetchone()
    return None if row is None else int(row[0])


def last_content(db: sqlite3.Connection, storage: str, path: str) -> str | None:
    """The content of the file's newest version that has one."""
    row = db.execute(
        "SELECT content FROM versions WHERE storage = ? AND path = ? "
        "AND content IS NOT NULL ORDER BY rev DESC, id DESC LIMIT 1",
        (storage, path),
    ).fetchone()
    return None if row is None else str(row[0])


def version_rows(
    db: sqlite3.Connection, storage: str, path: str
) -> tuple[list[sqlite3.Row], int]:
    """The file's newest :data:`LISTED` versions, newest first, and how many older ones
    are not among them. ``kept`` is the size of the copy that a row names, or NULL."""
    rows = db.execute(
        "SELECT v.content, v.size, v.rev, v.why_not, k.size AS kept FROM versions v "
        "LEFT JOIN kept k USING (content) WHERE v.storage = ? AND v.path = ? "
        "ORDER BY v.rev DESC, v.id DESC LIMIT ?",
        (storage, path, LISTED),
    ).fetchall()
    count = db.execute(
        "SELECT COUNT(*) FROM versions WHERE storage = ? AND path = ?", (storage, path)
    ).fetchone()[0]
    return rows, int(count) - len(rows)


def named(db: sqlite3.Connection) -> set[str]:
    """Every content that a row of ``kept`` names."""
    return {str(row[0]) for row in db.execute("SELECT content FROM kept")}
