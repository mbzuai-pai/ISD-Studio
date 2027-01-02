"""What changed in a folder: looked at by polling, compared, and held until it rests.

Nothing here reads or writes a project store; :mod:`~isd_studio.workspace.watcher` records
what this finds. Polling needs no dependency and works where the system sends no events, as on
cloud-synced and network folders. :func:`scan` lists the files with their size and
modification time, and :class:`Tracker` compares one look with the next.

**No file is opened here.** Folders are opened to be listed, each from the one above it with
no link followed, and files are only asked about with ``lstat``. What has to be read is read
by another process (:mod:`~isd_studio.workspace.reader`).

**What is not looked at.** A folder named ``.isd``, ``.git``, ``node_modules`` or
``__pycache__``; a folder below the top that is a project's ``.isd`` under another name or a
Python virtual environment (:func:`is_apart` says how they are told); ``.DS_Store``; the files
of a project's database, wherever they lie, since recording their change would change them;
the temporary files of editors and of Studio (:data:`TEMPORARY`); the folders the caller
keeps out; and what the top ``.gitignore`` says. Of gitignore's
patterns these are read: a name, with ``*``, ``?`` and ``[…]``; a trailing ``/`` for a
folder; a leading ``/`` for the top; and ``!``. Not read: a pattern with a ``/`` inside
(``docs/*.log``), ``**``, a ``\\`` escape, a ``.gitignore`` below the top,
``.git/info/exclude`` and the account's own ignore file. A line that is not read ignores
nothing, so more is watched.

Of an ignore file that is there and is not read (see :data:`IGNORE_LIMIT`, and
:func:`~isd_studio.workspace.reading.answer`) the rules that were last read are kept.
"""

import errno
import fnmatch
import math
import os
import re
import stat
import time
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from collections.abc import Set as AbstractSet
from contextlib import closing, contextmanager, suppress
from dataclasses import dataclass, field
from functools import partial
from itertools import groupby
from operator import itemgetter
from pathlib import Path
from typing import Final, NamedTuple

from isd_studio.workspace.lock import LOCK_FILE
from isd_studio.workspace.projectfile import ISD_FOLDER, is_link_or_junction
from isd_studio.workspace.reader import NoAnswer, Stopped
from isd_studio.workspace.store import STORE_FILE

__all__ = [
    "COARSE_REST_SECONDS",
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
    "Walk",
    "back_again",
    "database_files",
    "is_apart",
    "may_be_apart",
    "parse_rules",
    "pause_after",
    "rules_of",
    "scan",
    "within",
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
_FILES_LEFT_OUT: Final = frozenset(
    {".git", ".ds_store"}  # ``.git``: a worktree's
    | {STORE_FILE + end for end in ("", "-wal", "-shm", "-journal")}
)
_WILDCARD: Final = re.compile(r"[*?\[]")
_STUDIO_PUTS: Final = frozenset({STORE_FILE, "project.json", LOCK_FILE})
"""What an ``.isd/`` that Studio made holds, all of it."""
_PROGRAMS: Final = frozenset({"bin", "Scripts"})
"""The folder of a virtual environment's programs, on POSIX and on Windows."""
_WALKS: Final = {os.open, os.stat} <= os.supports_dir_fd and hasattr(os, "O_NOFOLLOW")
_FOLDER_FLAGS: Final = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
_OPEN_FOLDERS: Final = 32
"""The most descriptors of folders that a walk keeps at a time."""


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
    folders: frozenset[str] = frozenset()
    """Those left out for what they hold."""
    seen: tuple[int, ...] | None = field(default=None, compare=False)
    """What ``lstat`` said of the ignore file when the rules were taken from it: it is read
    again once that differs."""
    known: bool = field(default=False, compare=False)
    """Whether the ignore file has been read, or there is none, or it is one that is not
    to be read: not so while no answer about it has ever come."""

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
            if folder and "/".join(parts[:depth]) in self.folders:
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
    left_out: frozenset[str] = frozenset()
    """What is there and was not looked at: links, what is ignored, the folders that are
    not looked into, and what could not be looked at."""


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


_Status = Callable[[str], os.stat_result]
Read = Callable[[str, int], bytes | None]
"""The bytes of a file under the folder, no larger than a limit, or None for one that is not
read: :meth:`~isd_studio.workspace.reader.Reader.content`."""


def scan(
    root: Path,
    before: Ignored | None = None,
    *,
    read: Read,
    keep_out: Sequence[Path] = (),
    stop: Callable[[], bool] = lambda: False,
) -> Listing | None:
    """The files under the project folder ``root``, or None where the look counts for
    nothing: the folder or its ``.isd/`` is not there, the folder cannot be listed, or it or
    a disk inside it went away while it was listed, as with a disk that is unplugged.

    ``before`` is what the last look left out: its rules hold where the ignore file is
    there and is not read. ``read`` reads the ignore file. ``keep_out`` are folders that
    are not looked into wherever they are met. Raises :class:`Stopped` once ``stop`` says
    so.
    """
    there = _there(root)
    if there is None:
        return None
    before = before or Ignored()
    kept_out = set()
    for one in keep_out:
        with suppress(OSError):
            kept_out.add(_identity(os.stat(one)))
    rules, seen, known = _ignore_file(root, before, read)
    ignored = Ignored(rules)
    databases: set[tuple[int, int]] | None = None
    files: dict[str, Stamp] = {}
    unreadable: set[str] = set()
    left_out: set[str] = set()
    mounts: dict[str, tuple[int, int]] = {}
    apart: set[str] = set()
    pending = [("", there[0][0])]  # each folder, and the disk it is on
    with closing(Walk(root)) as walk:
        while pending:
            if stop():
                raise Stopped
            folder, device = pending.pop()
            try:
                entries, status_of = walk.listing(folder)
                if folder and is_apart(entries):
                    apart.add(folder)
                    continue
                for entry in entries:
                    if stop():  # here too: one folder can hold very many
                        raise Stopped
                    path = f"{folder}/{entry.name}" if folder else entry.name
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            if ignored.name(entry.name, folder=True, top=not folder):
                                left_out.add(path)
                                continue
                            status = status_of(entry.name)
                            if (
                                is_link_or_junction(status)
                                or _identity(status) in kept_out
                            ):
                                left_out.add(path)
                                continue
                            if status.st_dev != device:
                                mounts[path] = _identity(status)
                            pending.append((path, status.st_dev))
                        elif entry.is_file(follow_symlinks=False):
                            if ignored.name(entry.name, folder=False, top=not folder):
                                left_out.add(path)
                                continue
                            status = entry.stat(follow_symlinks=False)
                            if status.st_nlink > 1:
                                # A database by another name would change with every
                                # revision that says it changed, without an end.
                                if databases is None:
                                    databases = database_files(root, keep_out)
                                if _identity(status) in databases:
                                    left_out.add(path)
                                    continue
                            files[path] = _stamp(status)
                        else:
                            left_out.add(path)  # a link, or what is no file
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
        Ignored(ignored.rules, frozenset(apart), seen, known),
        frozenset(left_out | apart | unreadable),
    )


def may_be_apart(has: Callable[[str], bool]) -> bool:
    """Whether :func:`is_apart` could say so of a folder, from asking only whether ``has`` the
    few names that it goes by: for one that is not listed, which may hold very many."""
    return all(map(has, _STUDIO_PUTS)) or (
        has("pyvenv.cfg") and any(map(has, _PROGRAMS))
    )


def is_apart(entries: Sequence[os.DirEntry[str]]) -> bool:
    """Whether a folder with these entries is not looked into: an ``.isd/`` that was moved
    or copied, or a virtual environment of Python. One file of either is not enough, since
    anyone may copy one into a folder that they work in. It is asked at each look, so that
    a folder that stops being one is watched again."""
    names = {entry.name for entry in entries}
    if _STUDIO_PUTS <= names:
        return True
    return "pyvenv.cfg" in names and any(
        entry.name in _PROGRAMS and entry.is_dir(follow_symlinks=False)
        for entry in entries
    )


def back_again(root: Path, paths: Iterable[str]) -> set[str]:
    """Which of ``paths``, files that a look found gone, are files again under those very
    names. No link is followed."""
    names: dict[str, set[str]] = {}
    back = set()
    with closing(Walk(root)) as walk:
        for path in sorted(paths):
            folder, _, name = path.rpartition("/")
            if folder not in names:
                try:
                    entries, _status = walk.listing(folder)
                    names[folder] = {
                        e.name for e in entries if e.is_file(follow_symlinks=False)
                    }
                except OSError:
                    names[folder] = set()
            if name in names[folder]:
                back.add(path)
    return back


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
        self._had: set[str] = set()  # see had()
        self._unseen: frozenset[str] = frozenset()  # never listed yet
        self._mounts: frozenset[str] = frozenset()
        self._away: frozenset[str] = frozenset()  # disks that went away
        self._unsure: set[str] = set()  # due before their times could tell
        self._when: dict[str, tuple[float, float]] = {}  # see seen_between()
        self.listed = False
        """Whether the last :meth:`look` got a listing of the folder."""
        self.blind = False
        """Whether it could not see everywhere: a folder or a file that could not be
        looked at, or a disk that went away from the folder."""
        self.began = -math.inf
        """The wall time at which the last listing that was got began."""
        self.observed: dict[str, Stamp | None] = {}
        """The held paths whose state the last :meth:`look` saw first, with what their
        files are now."""
        self.had_before: dict[str, bool] = {}
        """Of each path in :attr:`observed`, whether the listing before had it."""
        self.went: set[str] = set()
        """The paths that the listing before had and the last one did not."""
        self.gone_untold: set[str] = set()
        """Paths whose files the last listing found gone and no revision will say so
        of: never recorded, or recorded and just named by the ignore file."""
        self.left_out: frozenset[str] = frozenset()
        """What the last listing that was got did not look at, or has stopped looking
        at, with the disks that are away from the folder or have just come to it."""
        self.looks = 0
        """How many looks have begun, which is the number of the latest."""
        self.previous_look = 0
        """The number of the look that got the listing before the last one."""
        self._counted = 0  # the number of the look that got the last listing

    @property
    def held(self) -> AbstractSet[str]:
        """The paths whose changes have been seen and are not settled."""
        return set(self._held)

    def ignores(self, path: str) -> bool:
        """Whether the last look that counted leaves the file at ``path`` out."""
        return self._ignored.path(path)

    def had(self, path: str) -> bool:
        """Whether the file at ``path`` counts as one that the folder had, so that its
        removal is one. Not so where it is known only since a folder that it lies in
        stopped being a left-out one, such as an environment, and was not listed since."""
        return path in self._had

    def since(self, path: str) -> float:
        """When the held change of ``path`` was first seen, on the tracker's clock."""
        return self._held[path][1]

    def seen_between(self, path: str) -> tuple[float, float]:
        """The wall times that the held state of ``path`` came about between: when the
        listing before the first one that had it began, and when that one ended."""
        return self._when[path]

    @property
    def knows_the_ignore_file(self) -> bool:
        """Whether the last look that counted had the rules of the ignore file."""
        return self._ignored.known

    def look(self) -> dict[str, Stamp | None]:
        """Look, and return the changes that are due: each path with what its file is now,
        None where it is gone. They stay due until :meth:`settle` is told of them."""
        self.looks += 1
        number, began = self.looks, self._wall()
        self.listed, self.observed, self.had_before = False, {}, {}
        self.went, self.gone_untold = set(), set()
        listing = self._look(self._ignored)
        if listing is None:
            return {}
        self.listed = True
        before_that, self.began = self.began, began
        self.previous_look, self._counted = self._counted, number
        self.blind = bool(listing.unreadable)
        if self._known is None:
            self._known = dict(listing.files)
            self._had = set(listing.files)
            self._ignored = listing.ignored
            self._unseen = listing.unreadable
            self.left_out = listing.left_out
            self._mounts = listing.mounts
            return {}
        known, files = self._known, listing.files
        # On a disk that the last listing did not have, what is there came with it.
        attached = listing.mounts - self._mounts
        forgotten = self._take_in(listing, known)
        self.blind = self.blind or bool(self._away)
        kept = listing.unreadable | self._away
        unlisted = listing.left_out | self._away
        self.left_out = unlisted | attached | forgotten
        differs = {path for path, stamp in files.items() if known.get(path) != stamp}
        differs |= {
            path for path in known.keys() - files.keys() if not within(path, kept)
        }
        now, wall = self._clock(), self._wall()
        held: dict[str, tuple[Stamp | None, float]] = {}
        resting = set()
        for path in differs:
            stamp = files.get(path)
            before = self._held.get(path)
            held[path] = (stamp, now if before is None else before[1])
            if before is None or before[0] != stamp:
                self._when[path] = (before_that, wall)
                # One that is only looked at once more, to be sure of it (see
                # ``settle``), is as it was: nothing is observed.
                same = stamp is not None and known.get(path) == stamp._replace(
                    mtime_ns=-1
                )
                if not same:
                    self.observed[path] = stamp
            if stamp is None:
                # Gone at the last look too.
                if before is not None and before[0] is None:
                    resting.add(path)
                continue
            # Written again since the last look, whether it was held then or came out.
            changing = path in self._settled if before is None else before[0] != stamp
            if not (changing or _fresh(stamp, wall)):
                resting.add(path)

        def was_there(path: str) -> bool:
            # As it was held at the look before, or else as it was known.
            stamp = self._held[path][0] if path in self._held else known.get(path)
            return stamp is not None

        self.had_before = {path: was_there(path) for path in self.observed}
        self.went = {
            path
            for path in differs | self._held.keys()
            if path not in files and was_there(path)
        }
        # Where nothing that was not looked into can hold it, such a file is gone.
        self.gone_untold = {
            path
            for path in forgotten | (self.went - known.keys())
            if not within(path, unlisted)
        }
        self._held = held
        self._when = {path: self._when[path] for path in held}
        self._settled = set()
        overdue = {
            path
            for path, (stamp, since) in held.items()
            if stamp is not None and now - since >= HOLD_SECONDS
        }
        if len(resting) < len(held) and not overdue:
            return {}
        self._unsure = {
            path
            for path in overdue - resting
            if _coarse(files.get(path)) and _fresh(files[path], wall)
        }
        return {path: held[path][0] for path in resting | overdue}

    def settle(self, changes: dict[str, Stamp | None]) -> None:
        """What :meth:`look` returned has been dealt with and is what is known now."""
        assert self._known is not None
        for path, stamp in changes.items():
            if stamp is None:
                self._known.pop(path, None)
                self._had.discard(path)
            else:
                self._had.add(path)
                # Where it may be written again within the second that its time says, it
                # is looked at once more, and read again when it rests.
                unsure = path in self._unsure
                self._known[path] = stamp._replace(mtime_ns=-1) if unsure else stamp
            self._held.pop(path, None)
            self._settled.add(path)

    def _take_in(self, listing: Listing, known: dict[str, Stamp]) -> set[str]:
        """What differs between two looks for another reason than a change of a file.
        Returns the known paths that are forgotten because they are ignored now."""
        forgotten: set[str] = set()
        if listing.ignored != self._ignored:
            # What is left out has changed: that makes and removes no file.
            forgotten = {path for path in known if listing.ignored.path(path)}
            for path in forgotten:
                del known[path]
            for path, stamp in listing.files.items():
                if path not in known and self._ignored.path(path):
                    known[path] = stamp
                    # What the ignore file named was a file of the folder all along.
                    if not within(path, self._ignored.folders):
                        self._had.add(path)
        # Also where it says the same: it carries what it was taken from.
        self._ignored = listing.ignored
        if self._unseen:  # in a folder that could not be listed, all was there already
            for path, stamp in listing.files.items():
                if path not in known and within(path, self._unseen):
                    known[path] = stamp
                    self._had.add(path)
            self._unseen &= listing.unreadable
        # A disk that was in the folder and is not: its files are not taken for deleted.
        self._away = (self._away | (self._mounts - listing.mounts)) - listing.mounts
        self._mounts = listing.mounts
        return forgotten


def within(path: str, places: AbstractSet[str]) -> bool:
    """Whether ``path`` is one of ``places`` or lies in one."""
    parts = path.split("/")
    return any("/".join(parts[:depth]) in places for depth in range(1, len(parts) + 1))


def _identity(status: os.stat_result) -> tuple[int, int]:
    return status.st_dev, status.st_ino


def _stamp(status: os.stat_result) -> Stamp:
    return Stamp(status.st_size, status.st_mtime_ns)


def _coarse(stamp: Stamp | None) -> bool:
    """Whether the time may be all the disk keeps of when: whole seconds."""
    return stamp is not None and stamp.mtime_ns % 1_000_000_000 == 0


def _fresh(stamp: Stamp, wall: float) -> bool:
    """Whether the file was modified so lately that it may still be being written. A time
    well ahead of the clock, as a camera or another time zone gives, says nothing."""
    rest = COARSE_REST_SECONDS if _coarse(stamp) else REST_SECONDS
    return abs(wall - stamp.mtime_ns / 1e9) < rest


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


def database_files(root: Path, keep_out: Sequence[Path]) -> set[tuple[int, int]]:
    """The identities of the files that lie directly in the project's ``.isd/`` and in the
    folders kept out: a database by another name is none of the project's files."""
    found = set()
    for folder in (root / ISD_FOLDER, *keep_out):
        with suppress(OSError), os.scandir(folder) as entries:
            for entry in entries:
                found.add(_identity(os.lstat(entry.path)))
    return found


def rules_of(root: Path, before: Ignored, read: Read) -> Ignored:
    """What :func:`scan` would leave out for the top ``.gitignore`` as it is now."""
    rules, seen, known = _ignore_file(root, before, read)
    return Ignored(rules, seen=seen, known=known)


def _ignore_file(
    root: Path, before: Ignored, read: Read
) -> tuple[tuple[_Rules, ...], tuple[int, ...] | None, bool]:
    """The rules of the top ``.gitignore``; what ``lstat`` said of the file that they are
    from, or None where it is to be read again at the next look; and whether they are
    :attr:`Ignored.known`. No rules where there is no such file, and those of ``before``
    where there is one that is not read."""
    try:
        status = os.lstat(root / ".gitignore")
    except FileNotFoundError:
        return (), None, True
    except OSError:
        return before.rules, None, before.known
    seen: tuple[int, ...] | None = (
        status.st_dev,
        status.st_ino,
        status.st_size,
        status.st_mtime_ns,
        status.st_ctime_ns,
    )
    if seen == before.seen:  # nothing else changes what it says
        return before.rules, seen, True
    if _coarse(_stamp(status)) and _fresh(_stamp(status), time.time()):
        seen = None  # written again within the same second, it would look the same
    try:
        data = read(".gitignore", IGNORE_LIMIT)
    except FileNotFoundError:
        return (), None, True
    except OSError:
        return before.rules, None, True  # answered: it cannot be read
    except NoAnswer:
        return before.rules, None, before.known
    if data is None:
        return before.rules, seen, True
    text = data.decode("utf-8-sig", errors="replace")
    said = [line for line in text.splitlines() if line.strip()[:1] not in ("", "#")]
    rules = before.rules if len(said) > RULE_LIMIT else parse_rules(text)
    return rules, seen, True


class Walk:
    """The folders of one look. Each is opened from the one above it, so that no link is
    followed and none is walked to from the root again.

    Windows goes by path. ``strict`` there looks at every folder above for a link, before
    and after each listing, and not at the listed one alone, before it: a look that is
    made again and again is spared that."""

    def __init__(self, root: Path, *, strict: bool = False) -> None:
        self._root = root
        self._strict = strict
        self._names: list[str] = []  # down to the folder that was last asked for
        self._open: dict[int, int] = {}  # depth to descriptor

    def listing(self, folder: str) -> tuple[list[os.DirEntry[str]], _Status]:
        """The entries of ``folder``, and what ``lstat`` says of a name in it. Both hold
        until the next one is asked for."""
        with self.entries(folder) as (found, status_of):
            return list(found), status_of

    @contextmanager
    def entries(
        self, folder: str
    ) -> Iterator[tuple[Iterator[os.DirEntry[str]], _Status]]:
        """:meth:`listing` one entry at a time, for who need not have them all. ``.`` is
        the folder itself."""
        if not _WALKS:  # Windows: what is above was looked at when it was listed
            here = self._root / folder
            self._no_link(folder)
            with os.scandir(here) as entries:
                yield entries, lambda name: os.lstat(here / name)
            if self._strict:
                self._no_link(folder)  # swapped for a link while it was listed
            return
        descriptor = self._reach(folder.split("/") if folder else [])
        with os.scandir(descriptor) as entries:
            yield entries, partial(os.stat, dir_fd=descriptor, follow_symlinks=False)

    def top(self) -> os.stat_result | None:
        """What the folder is that every other is opened from; None on Windows, where
        none is."""
        return os.fstat(self._reach([])) if _WALKS else None

    def _no_link(self, folder: str) -> None:
        names = folder.split("/") if folder else []
        for depth in range(1 if self._strict else len(names), len(names) + 1):
            here = self._root.joinpath(*names[:depth])
            if names and is_link_or_junction(os.lstat(here)):
                raise OSError(errno.ELOOP, "A link is not followed", str(here))

    def close(self) -> None:
        for descriptor in self._open.values():
            os.close(descriptor)
        self._open.clear()

    def _reach(self, names: list[str]) -> int:
        same = 0
        for kept, wanted in zip(self._names, names, strict=False):
            if kept != wanted:
                break
            same += 1
        for depth in [depth for depth in self._open if depth > same]:
            os.close(self._open.pop(depth))
        self._names = names[:same]
        if not self._open:
            self._open[0] = os.open(self._root, _FOLDER_FLAGS)  # a link or not
        for depth in range(max(self._open) + 1, len(names) + 1):
            self._open[depth] = os.open(
                names[depth - 1],
                _FOLDER_FLAGS | getattr(os, "O_NOFOLLOW", 0),
                dir_fd=self._open[depth - 1],
            )
            if len(self._open) > _OPEN_FOLDERS:  # the one highest up goes
                os.close(self._open.pop(min(d for d in self._open if d)))
        self._names = names
        return self._open[len(names)]
