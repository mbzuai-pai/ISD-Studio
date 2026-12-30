"""What changed in a folder: looked at by polling, compared, and held until it rests.

Nothing here reads or writes a project store; :mod:`~isd_studio.workspace.watcher` records
what this finds. Polling needs no dependency and works where the system sends no events, as on
cloud-synced and network folders. :func:`scan` lists the files with their size and
modification time, :class:`Tracker` compares one look with the next, and :func:`digest`
reads one file.

**What is not looked at.** A folder named ``.isd``, ``.git``, ``node_modules`` or
``__pycache__``; a folder below the top that holds ``pyvenv.cfg`` (a virtual environment);
``.DS_Store``; the temporary files of editors and of Studio (:data:`TEMPORARY`); the folders
the caller keeps out; and what the top ``.gitignore`` says. Of gitignore's patterns these
are read: a name, with ``*``, ``?`` and ``[…]``; a trailing ``/`` for a folder; a leading
``/`` for the top; and ``!``. Not read: a pattern with a ``/`` inside (``docs/*.log``),
``**``, a ``\\`` escape, a ``.gitignore`` below the top, ``.git/info/exclude`` and the
account's own ignore file. A line that is not read ignores nothing, so more is watched.

Of an ignore file that is there and is not read (see below, and :data:`IGNORE_LIMIT`) the
rules that were last read are kept. A virtual environment stays one while its folder is
there, also with its ``pyvenv.cfg`` gone, as in the middle of its removal.

**What is never opened.** Only regular files are files here. No link is followed, neither to
list a folder nor to read a file, and a FIFO, socket or device is never opened. A file whose
content is not on this disk (a cloud placeholder) is not read, since reading it would
download it.

**Databases.** Closing any descriptor of a file drops every POSIX lock that the process holds
on it, so what SQLite has open in this process must never be opened and closed here, under
any name, since a folder with a database in it can be renamed. So the process is asked which
files it has open (``/proc/self/fd`` or ``/dev/fd``), which opens none of them: one that
another part of it has open is not opened, and that is every database, log and index that it
holds, of any project and of the data directory. A file with a second name is not opened
either, and what is called like a database and lies beside a project's store is not read,
whoever made it. A name can be given to another file between the question and the open: what
was opened is then asked about again, and where it is held, the descriptor is never closed.
"""

import errno
import fnmatch
import hashlib
import os
import re
import stat
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from collections.abc import Set as AbstractSet
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from itertools import groupby
from operator import itemgetter
from pathlib import Path
from typing import Final, NamedTuple

from isd_studio.workspace.projectfile import ISD_FOLDER, is_link_or_junction
from isd_studio.workspace.store import STORE_FILE

__all__ = [
    "COARSE_REST_SECONDS",
    "HASH_LIMIT",
    "HOLD_SECONDS",
    "IGNORE_LIMIT",
    "LONGEST_PAUSE_SECONDS",
    "PAUSE_PER_LOOK_SECOND",
    "PAUSE_SECONDS",
    "REST_SECONDS",
    "RULE_LIMIT",
    "TEMPORARY",
    "Ignored",
    "Listing",
    "Stamp",
    "Stopped",
    "Tracker",
    "back_again",
    "digest",
    "parse_rules",
    "pause_after",
    "scan",
]

PAUSE_SECONDS: Final = 2.0
"""The pause between two looks at a folder that is quick to look at."""
PAUSE_PER_LOOK_SECOND: Final = 20
"""The pause is at least this many times what the last look took, so that looking takes a
twentieth of one processor at most."""
LONGEST_PAUSE_SECONDS: Final = 60.0
REST_SECONDS: Final = 0.5
"""A file that was modified less than this long ago may still be being written."""
COARSE_REST_SECONDS: Final = 2.5
"""The same for a file whose time is in whole seconds, as some disks keep it: it can be
written again without its time changing for as long as one tick lasts, two seconds on the
coarsest (FAT)."""
HOLD_SECONDS: Final = 10.0
"""The longest that a change is held back for its file to rest."""
HASH_LIMIT: Final = 256 * 1024 * 1024
"""No larger file is read."""
IGNORE_LIMIT: Final = 64 * 1024
"""No larger ``.gitignore`` is read."""
RULE_LIMIT: Final = 1000
"""Nor one with more lines that are rules: each file of each look is asked against them."""

TEMPORARY: Final = (
    "*.tmp",  # Studio's own, and many programs'
    "*.part",
    "*~",  # the backup copies of editors
    "*.swp",  # Vim
    "*.swo",
    "*.swx",
    "#*#",  # Emacs
    ".#*",
    ".~lock.*#",  # LibreOffice
    "~$*",  # Microsoft Office
    ".goutputstream-*",  # GNOME's editors
    "*___jb_tmp___",  # JetBrains
    "*___jb_old___",
)
_TEMPORARY: Final = re.compile("|".join(map(fnmatch.translate, TEMPORARY)))
_FOLDERS_LEFT_OUT: Final = frozenset(
    {ISD_FOLDER, ".git", "node_modules", "__pycache__"}
)
_FILES_LEFT_OUT: Final = frozenset({".git", ".ds_store"})  # ``.git``: a worktree's
_WILDCARD: Final = re.compile(r"[*?\[]")
_DATABASE_NAME: Final = re.compile(
    r".*(\.sqlite3|\.db|-wal|-shm|-journal)", re.IGNORECASE
)
_BLOCK: Final = 1 << 20
_DESCRIPTORS: Final = "/proc/self/fd" if os.path.isdir("/proc/self/fd") else "/dev/fd"

_SF_DATALESS: Final = 0x40000000  # macOS: the content is in the cloud
_NOT_ON_DISK: Final = 0x1000 | 0x40000 | 0x400000
"""Windows: ``OFFLINE``, ``RECALL_ON_OPEN`` and ``RECALL_ON_DATA_ACCESS``."""
_WALKS: Final = {os.open, os.stat} <= os.supports_dir_fd and hasattr(os, "O_NOFOLLOW")
_FILE_FLAGS: Final = (
    os.O_RDONLY
    | getattr(os, "O_NOFOLLOW", 0)
    | getattr(os, "O_NONBLOCK", 0)  # a FIFO would hold the open until someone writes
    | getattr(os, "O_NOCTTY", 0)
    | getattr(os, "O_BINARY", 0)
)

_READING: set[int] = set()
"""The descriptors that a watcher has open to read a file, and will close: two watchers, of
a project and of one inside it, do not take each other's for a lock."""
_NEVER_CLOSED: list[int] = []
"""Descriptors that cannot be closed: between the look and the open, their files got a
second name or turned out to be open elsewhere."""


class Stopped(Exception):
    """The caller asked to stop while a folder or a file was being read."""


class Stamp(NamedTuple):
    """What tells one state of a file from another without reading it."""

    size: int
    mtime_ns: int


@dataclass(frozen=True, slots=True)
class _Rules:
    """Lines of an ignore file that follow each other and say the same of the same entries."""

    negated: bool
    folders_only: bool
    top_only: bool
    names: frozenset[str]
    """Those without a wildcard."""
    patterns: re.Pattern[str] | None
    """The others, as one."""

    def match(self, name: str) -> bool:
        if name in self.names:
            return True
        return self.patterns is not None and self.patterns.match(name) is not None


@dataclass(frozen=True, slots=True)
class Ignored:
    """What a look leaves out, which it can also say of a path it did not list."""

    rules: tuple[_Rules, ...] = ()
    environments: frozenset[str] = frozenset()

    def name(self, name: str, *, folder: bool, top: bool) -> bool:
        """Whether an entry is left out for what it is called."""
        if folder:
            if name.casefold() in _FOLDERS_LEFT_OUT:
                return True
        elif name.casefold() in _FILES_LEFT_OUT or _TEMPORARY.match(name):
            return True
        for rules in reversed(self.rules):  # as git reads them: the last match decides
            if (
                (folder or not rules.folders_only)
                and (top or not rules.top_only)
                and rules.match(name)
            ):
                return not rules.negated
        return False

    def path(self, path: str) -> bool:
        """Whether a file is left out, for its own name or for a folder it lies in."""
        parts = path.split("/")
        for depth, name in enumerate(parts, 1):
            folder = depth < len(parts)
            if self.name(name, folder=folder, top=depth == 1):
                return True
            if folder and "/".join(parts[:depth]) in self.environments:
                return True
        return False


@dataclass(frozen=True, slots=True)
class Listing:
    """What one look found. Paths are relative to the folder and written with ``/``."""

    files: dict[str, Stamp]
    unreadable: frozenset[str] = frozenset()
    """Folders and files that are there and could not be looked at."""
    mounts: frozenset[str] = frozenset()
    """Folders that are on another disk than the folder they are in."""
    ignored: Ignored = field(default_factory=Ignored)


def parse_rules(text: str) -> tuple[_Rules, ...]:
    """The rules of a ``.gitignore`` that are read (the module says which)."""
    return tuple(
        _rules_of(says, [name for _, name in lines])
        for says, lines in groupby(_lines(text), key=itemgetter(0))
    )


def _lines(text: str) -> Iterator[tuple[tuple[bool, bool, bool], str]]:
    """Each line that is read: what it says (negated, folders only, top only) and of what."""
    for line in text.splitlines():
        line = line.rstrip()
        if line.startswith("#") or "\\" in line or "**" in line:
            continue
        negated = line.startswith("!")
        line = line.removeprefix("!")
        top_only = line.startswith("/")
        line = line.removeprefix("/")
        folders_only = line.endswith("/")
        line = line.removesuffix("/")
        if line and "/" not in line:
            yield (negated, folders_only, top_only), line


def _rules_of(says: tuple[bool, bool, bool], lines: Sequence[str]) -> _Rules:
    wild = [line for line in lines if _WILDCARD.search(line)]
    patterns = re.compile("|".join(map(fnmatch.translate, wild))) if wild else None
    return _Rules(*says, frozenset(lines).difference(wild), patterns)


def scan(
    root: Path,
    before: Ignored | None = None,
    *,
    keep_out: Sequence[Path] = (),
    stop: Callable[[], bool] = lambda: False,
) -> Listing | None:
    """The files under the project folder ``root``, or None where the look counts for
    nothing: the folder or its ``.isd/`` is not there, the folder cannot be listed, or it or
    a disk inside it went away while it was listed, as with a disk that is unplugged.

    ``before`` is what the last look left out, which holds where the folder no longer says
    it. ``keep_out`` are folders that are not looked into wherever they are met. Raises
    :class:`Stopped` once ``stop`` says so.
    """
    there = _there(root)
    if there is None:
        return None
    before = before or Ignored()
    kept_out = set()
    for one in keep_out:
        with suppress(OSError):
            kept_out.add(_identity(os.stat(one)))
    rules = _rules(root)
    ignored = Ignored(before.rules if rules is None else rules)
    databases: set[tuple[int, int]] | None = None
    files: dict[str, Stamp] = {}
    unreadable: set[str] = set()
    mounts: dict[str, tuple[int, int]] = {}
    environments: set[str] = set()
    pending = [("", there[0][0])]  # each folder, and the disk it is on
    while pending:
        if stop():
            raise Stopped
        folder, device = pending.pop()
        if folder in before.environments:  # still one, also without its pyvenv.cfg
            environments.add(folder)
            continue
        try:
            with _listed(root, folder) as (entries, status_of):
                if folder and any(entry.name == "pyvenv.cfg" for entry in entries):
                    environments.add(folder)
                    continue
                for entry in entries:
                    if stop():  # here too: one folder can hold very many
                        raise Stopped
                    path = f"{folder}/{entry.name}" if folder else entry.name
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            if ignored.name(entry.name, folder=True, top=not folder):
                                continue
                            status = status_of(entry.name)
                            if (
                                is_link_or_junction(status)
                                or _identity(status) in kept_out
                            ):
                                continue
                            if status.st_dev != device:
                                mounts[path] = _identity(status)
                            pending.append((path, status.st_dev))
                        elif entry.is_file(follow_symlinks=False):
                            if ignored.name(entry.name, folder=False, top=not folder):
                                continue
                            status = entry.stat(follow_symlinks=False)
                            if status.st_nlink > 1:
                                # A database by another name would change with every
                                # revision that says it changed, without an end.
                                if databases is None:
                                    databases = _files_of(
                                        (root / ISD_FOLDER, *keep_out)
                                    )
                                if _identity(status) in databases:
                                    continue
                            files[path] = _stamp(status)
                    except FileNotFoundError:
                        continue
                    except OSError:
                        unreadable.add(path)
        except FileNotFoundError:
            continue  # it went away since its folder was listed
        except OSError:
            if not folder:
                return None
            unreadable.add(folder)
    if _there(root) != there or not _still_there(root, mounts):
        return None
    return Listing(
        files,
        frozenset(unreadable),
        frozenset(mounts),
        Ignored(ignored.rules, frozenset(environments)),
    )


def back_again(root: Path, paths: Iterable[str]) -> set[str]:
    """Which of ``paths``, files that a look found gone, are files again under those very
    names. No link is followed."""
    names: dict[str, set[str]] = {}
    back = set()
    for path in paths:
        folder, _, name = path.rpartition("/")
        if folder not in names:
            try:
                with _listed(root, folder) as (entries, _):
                    names[folder] = {
                        e.name for e in entries if e.is_file(follow_symlinks=False)
                    }
            except OSError:
                names[folder] = set()
        if name in names[folder]:
            back.add(path)
    return back


def digest(
    root: Path, path: str, stamp: Stamp, *, stop: Callable[[], bool] = lambda: False
) -> str | None:
    """``sha256:`` of the file at ``path`` as the look found it, or None for one that is not
    read (see the module; also one larger than :data:`HASH_LIMIT`) or does not hold still.
    Raises :class:`OSError`, ``FileNotFoundError`` where it is gone, and :class:`Stopped`.
    """
    with _opened(root, path, HASH_LIMIT) as found:
        if found is None:
            return None
        descriptor, status = found
        if _stamp(status) != stamp:
            return None
        sha256 = hashlib.sha256()
        left = stamp.size
        while left:
            if stop():
                raise Stopped
            block = os.read(descriptor, min(left, _BLOCK))
            if not block:
                return None
            sha256.update(block)
            left -= len(block)
        if _stamp(os.fstat(descriptor)) != stamp:
            return None
        return "sha256:" + sha256.hexdigest()


def pause_after(took: float) -> float:
    """The pause after a look that took ``took`` seconds."""
    return min(max(PAUSE_SECONDS, PAUSE_PER_LOOK_SECOND * took), LONGEST_PAUSE_SECONDS)


class Tracker:
    """Compares each look at a folder with what is known of it, and says which changes are
    due.

    The first look that counts is the baseline. A change is held while its file is still
    being written, :data:`HOLD_SECONDS` at most, and what changes together comes out
    together: nothing is due until all that is held rests, or something has been held that
    long. A file is gone only when two looks in a row say so, since a save may move the old
    file aside before it writes the new one. ``look`` is given what the last look left out.
    ``clock`` measures the holding and ``wall`` is the time that a file's modification time
    is measured in. It is not for two threads at once.
    """

    def __init__(
        self,
        look: Callable[[Ignored], Listing | None],
        *,
        clock: Callable[[], float],
        wall: Callable[[], float],
    ) -> None:
        self._look = look
        self._clock = clock
        self._wall = wall
        self._known: dict[str, Stamp] | None = None
        self._held: dict[str, tuple[Stamp | None, float]] = {}  # and since when
        self._settled: set[str] = set()  # what came out of the last look
        self._ignored = Ignored()
        self._unseen: frozenset[str] = frozenset()  # never listed yet
        self._mounts: frozenset[str] = frozenset()
        self._away: frozenset[str] = frozenset()  # disks that went away
        self._unsure: set[str] = set()  # due before their times could tell

    @property
    def held(self) -> AbstractSet[str]:
        """The paths whose changes have been seen and are not settled."""
        return set(self._held)

    def look(self) -> dict[str, Stamp | None]:
        """Look, and return the changes that are due: each path with what its file is now,
        None where it is gone. They stay due until :meth:`settle` is told of them."""
        listing = self._look(self._ignored)
        if listing is None:
            return {}
        if self._known is None:
            self._known = dict(listing.files)
            self._ignored = listing.ignored
            self._unseen = listing.unreadable
            self._mounts = listing.mounts
            return {}
        known, files = self._known, listing.files
        self._take_in(listing, known)
        kept = listing.unreadable | self._away
        differs = {path for path, stamp in files.items() if known.get(path) != stamp}
        differs |= {
            path for path in known.keys() - files.keys() if not _within(path, kept)
        }
        now, wall = self._clock(), self._wall()
        held: dict[str, tuple[Stamp | None, float]] = {}
        resting = set()
        for path in differs:
            stamp = files.get(path)
            before = self._held.get(path)
            held[path] = (stamp, now if before is None else before[1])
            if stamp is None:
                # Gone at the last look too.
                if before is not None and before[0] is None:
                    resting.add(path)
                continue
            # Written again since the last look, whether it was held then or came out.
            changing = path in self._settled if before is None else before[0] != stamp
            rest = COARSE_REST_SECONDS if _coarse(stamp) else REST_SECONDS
            if not (changing or wall - stamp.mtime_ns / 1e9 < rest):
                resting.add(path)
        self._held = held
        self._settled = set()
        overdue = {
            path
            for path, (stamp, since) in held.items()
            if stamp is not None and now - since >= HOLD_SECONDS
        }
        if len(resting) < len(held) and not overdue:
            return {}
        self._unsure = {path for path in overdue - resting if _coarse(files.get(path))}
        return {path: held[path][0] for path in resting | overdue}

    def settle(self, changes: dict[str, Stamp | None]) -> None:
        """What :meth:`look` returned has been dealt with and is what is known now."""
        assert self._known is not None
        for path, stamp in changes.items():
            if stamp is None:
                self._known.pop(path, None)
            elif path in self._unsure:
                # It may be written again within the second that its time says: it is
                # looked at once more, and read again when it rests.
                self._known[path] = stamp._replace(mtime_ns=-1)
            else:
                self._known[path] = stamp
            self._held.pop(path, None)
            self._settled.add(path)

    def _take_in(self, listing: Listing, known: dict[str, Stamp]) -> None:
        """What differs between two looks for another reason than a change of a file."""
        if listing.ignored != self._ignored:
            # What is left out has changed: that makes and removes no file.
            for path in [path for path in known if listing.ignored.path(path)]:
                del known[path]
            for path, stamp in listing.files.items():
                if path not in known and self._ignored.path(path):
                    known[path] = stamp
            self._ignored = listing.ignored
        if self._unseen:  # in a folder that could not be listed, all was there already
            for path, stamp in listing.files.items():
                if path not in known and _within(path, self._unseen):
                    known[path] = stamp
            self._unseen &= listing.unreadable
        # A disk that was in the folder and is not: its files are not taken for deleted.
        self._away = (self._away | (self._mounts - listing.mounts)) - listing.mounts
        self._mounts = listing.mounts


def _within(path: str, places: AbstractSet[str]) -> bool:
    """Whether ``path`` is one of ``places`` or lies in one."""
    return any(path == place or path.startswith(place + "/") for place in places)


def _identity(status: os.stat_result) -> tuple[int, int]:
    return status.st_dev, status.st_ino


def _stamp(status: os.stat_result) -> Stamp:
    return Stamp(status.st_size, status.st_mtime_ns)


def _coarse(stamp: Stamp | None) -> bool:
    """Whether the time may be all the disk keeps of when: whole seconds."""
    return stamp is not None and stamp.mtime_ns % 1_000_000_000 == 0


def _there(root: Path) -> tuple[tuple[int, int], tuple[int, int]] | None:
    """The identities of the project folder and of its ``.isd/``, or None."""
    try:
        folder, isd = os.stat(root), os.lstat(root / ISD_FOLDER)
    except OSError:
        return None
    if not (stat.S_ISDIR(folder.st_mode) and stat.S_ISDIR(isd.st_mode)):
        return None
    return _identity(folder), _identity(isd)


def _still_there(root: Path, folders: Mapping[str, tuple[int, int]]) -> bool:
    """Whether each of ``folders`` is still what it was when its folder was listed."""
    try:
        return all(
            _identity(os.lstat(root / path)) == was for path, was in folders.items()
        )
    except OSError:
        return False


def _files_of(folders: Sequence[Path]) -> set[tuple[int, int]]:
    """The identities of the files that lie directly in ``folders``."""
    found = set()
    for folder in folders:
        with suppress(OSError), os.scandir(folder) as entries:
            for entry in entries:
                found.add(_identity(os.lstat(entry.path)))
    return found


def _rules(root: Path) -> tuple[_Rules, ...] | None:
    """The rules of the top ``.gitignore``: none where there is no such file, and None where
    there is one that is not read."""
    try:
        with _opened(root, ".gitignore", IGNORE_LIMIT) as found:
            if found is None:
                return None
            with open(found[0], "rb", closefd=False) as stream:
                data = stream.read(IGNORE_LIMIT)
    except FileNotFoundError:
        return ()
    except OSError:
        return None
    text = data.decode("utf-8-sig", errors="replace")
    said = [line for line in text.splitlines() if line.strip()[:1] not in ("", "#")]
    if len(said) > RULE_LIMIT:
        return None
    return parse_rules(text)


def _readable(status: os.stat_result, limit: int) -> bool:
    """Whether a file may be opened and read (the module says why not)."""
    return (
        stat.S_ISREG(status.st_mode)
        and status.st_nlink <= 1
        and status.st_size <= limit
        and not getattr(status, "st_flags", 0) & _SF_DATALESS
        and not getattr(status, "st_file_attributes", 0) & _NOT_ON_DISK
    )


@contextmanager
def _place(root: Path, path: str) -> Iterator[tuple[int | None, str]]:
    """Where the file at ``path`` is opened from so that no link is followed on the way: a
    descriptor of its folder, and its name. Where the system cannot open from a descriptor
    (Windows), each folder is looked at and the whole path is given."""
    *folders, name = path.split("/")
    if not _WALKS:
        at = root
        for part in folders:
            at = at / part
            if is_link_or_junction(os.lstat(at)):
                raise OSError(errno.ELOOP, "A link is not followed", str(at))
        yield None, str(at / name)
        return
    step = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
    descriptor = os.open(root, step)  # the folder the person chose, a link or not
    try:
        for part in folders:
            inner = os.open(part, step | os.O_NOFOLLOW, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = inner
        yield descriptor, name
    finally:
        os.close(descriptor)


_Status = Callable[[str], os.stat_result]


@contextmanager
def _listed(
    root: Path, folder: str
) -> Iterator[tuple[list[os.DirEntry[str]], _Status]]:
    """The entries of the folder at ``folder``, reached and listed with no link followed,
    and what ``lstat`` says of a name in it, for as long as the block lasts."""
    with _place(root, f"{folder}/." if folder else ".") as (descriptor, here):
        with os.scandir(here if descriptor is None else descriptor) as listing:
            entries = list(listing)

        def status_of(name: str) -> os.stat_result:
            at = name if descriptor is not None else os.path.join(here, name)
            return os.stat(at, dir_fd=descriptor, follow_symlinks=False)

        yield entries, status_of


def _beside_a_store(folder: int | None, name: str) -> bool:
    """Whether ``name``, as :func:`_place` gives it, is what a database is called and lies
    beside a project's store."""
    if not _DATABASE_NAME.fullmatch(os.path.basename(name)):
        return False
    here = "." if folder is not None else os.path.dirname(name)
    try:
        os.stat(os.path.join(here, STORE_FILE), dir_fd=folder, follow_symlinks=False)
    except FileNotFoundError:
        return False
    return True


def _open_elsewhere(status: os.stat_result) -> bool:
    """Whether the process has the file open other than to read it here: it may then hold
    locks on it. Asking opens nothing. Where it cannot be asked, every file counts as held.
    Windows has no such locks."""
    if os.name == "nt":
        return False
    wanted = _identity(status)
    try:
        descriptors = os.listdir(_DESCRIPTORS)
    except OSError:
        return True
    for name in descriptors:
        if int(name) not in _READING:
            with suppress(OSError):  # closed since it was listed
                if _identity(os.fstat(int(name))) == wanted:
                    return True
    return False


@contextmanager
def _opened(
    root: Path, path: str, limit: int
) -> Iterator[tuple[int, os.stat_result] | None]:
    """A descriptor of the file at ``path`` and what ``fstat`` says of it, or None for a
    file that is not read. It is looked at before it is opened and again after."""
    descriptor = None
    with _place(root, path) as (folder, name):
        status = os.stat(name, dir_fd=folder, follow_symlinks=False)
        if (
            _readable(status, limit)
            and not _open_elsewhere(status)
            and not _beside_a_store(folder, name)
        ):
            descriptor = os.open(name, _FILE_FLAGS, dir_fd=folder)
    if descriptor is None:
        yield None
        return
    _READING.add(descriptor)
    try:
        status = os.fstat(descriptor)
        readable = _readable(status, limit) and not _open_elsewhere(status)
        yield (descriptor, status) if readable else None
    finally:
        _close(descriptor)


def _close(descriptor: int) -> None:
    """Close a descriptor that was opened to read, unless that could drop a lock: the name
    may have been given to a database between the look at it and the open."""
    status = os.fstat(descriptor)
    second_name = stat.S_ISREG(status.st_mode) and status.st_nlink > 1
    keep = second_name or _open_elsewhere(status)
    _READING.discard(descriptor)
    if keep:
        _NEVER_CLOSED.append(descriptor)
    else:
        os.close(descriptor)
