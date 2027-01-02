"""What the project's folder holds, for the window's list of files (ADR 0003, section 6).

**No file is opened.** Folders are opened to be listed, each from the one above it with no
link followed (:class:`~isd_studio.workspace.scanning.Walk`), and what is in them is only
asked about with ``lstat``. A folder that is asked for is gone to name by name: each name
has to be one that the folder above lists, in that very spelling, and one that the watcher
would look into. So no other spelling of a name (letter case, a decomposed letter, a short
name of Windows) reaches what the list would not show.

**Left out** is what the watcher does not look at, by the same code
(:mod:`~isd_studio.workspace.scanning`), except that links and what is no file are listed.
The rules of the top ``.gitignore`` are read as the watcher reads them, by a process of
their own; nothing is taken from the watcher, so a folder with none is listed the same.

Everything is read from the disk for each answer, but for the order of a large folder's
names, which is kept while the folder, its stamp and the project's revision stay the same
(:class:`Orders`).
"""

import base64
import errno
import heapq
import itertools
import os
import re
import stat
import threading
import time
import unicodedata
from bisect import bisect_right
from collections import deque
from collections.abc import Callable, Hashable, Iterator, Sequence
from contextlib import closing, contextmanager, suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final, NamedTuple

from isd_studio.workspace.projectfile import is_link_or_junction
from isd_studio.workspace.reader import Reader, Stopped
from isd_studio.workspace.scanning import (
    COARSE_REST_SECONDS,
    Ignored,
    Walk,
    database_files,
    is_apart,
    may_be_apart,
    rules_of,
)

__all__ = [
    "FIND_ENTRIES",
    "FIND_SECONDS",
    "FOLDERS_KEPT_FROM",
    "KEPT_FROM",
    "BadAfter",
    "Entry",
    "Going",
    "Match",
    "Matches",
    "NotThere",
    "Orders",
    "Page",
    "Unreadable",
    "folder_parts",
    "ignored_in",
    "list_folder",
    "search",
    "sort_key",
]

FIND_SECONDS: Final = 2.0
"""The longest that a search looks through the folder."""
FIND_ENTRIES: Final = 200_000
"""The most entries that a search looks at."""
KEPT_FROM: Final = 5_000
"""Entries from which the order of a folder's names is kept for its next page."""
FOLDERS_KEPT_FROM: Final = 500
"""And folders in it: each of them is opened once, to see whether it is left out."""
_BATCH: Final = 256
_DIGITS: Final = re.compile(r"[0-9]+")
_ACCENTS: Final = re.compile("[\u0300-\u036f]+")
_RULES_KEPT: Final = 16
_KINDS: Final = ("file", "link", "other")


class NotThere(Exception):
    """The folder that was asked for is not one that the list has."""


class Unreadable(Exception):
    """The folder cannot be listed, or did not stay what it was while it was."""


class BadAfter(Exception):
    """``after`` is not what a page gave."""


@dataclass
class Going:
    """Whether an answer is still wanted, and when it last came further.

    What it asks of the disk is not noted as a call in the project folder
    (:mod:`~isd_studio.workspace.answering`), as the watcher's look is not: a drive within
    the folder that hangs would have every read and command of the project refused, for
    having been looked at. What may hang here is bounded by who asks."""

    stop: threading.Event = field(default_factory=threading.Event)
    beat: float = field(default_factory=time.monotonic)

    def step(self) -> None:
        if self.stop.is_set():
            raise Stopped
        self.beat = time.monotonic()


class Entry(NamedTuple):
    name: str
    kind: str
    """``folder``, ``file``, ``link`` or ``other``."""
    size: int | None = None
    mtime_ns: int | None = None


@dataclass(frozen=True)
class Page:
    entries: list[Entry]
    total: int
    left_out: int
    next: str | None


class Match(NamedTuple):
    folder: str
    entry: Entry


@dataclass(frozen=True)
class Matches:
    matches: list[Match]
    total: int
    whole: bool


def sort_key(name: str) -> str:
    """Names as a person sorts them, the same on every system: numbers by their value;
    letter case, accents and the two ways to write an accented letter not telling apart but
    for a tie."""
    if name.isascii():  # nearly all, and many times as quick
        folded = name.lower()
    else:
        decomposed = unicodedata.normalize("NFD", name).casefold()
        folded = _ACCENTS.sub("", unicodedata.normalize("NFD", decomposed))
    # a number is "0", the count of its digits and the digits: among other characters it
    # still stands where digits do. U+0000 is in no name, so a tie goes by the name.
    return f"{_DIGITS.sub(_number, folded)}\0{name}"


def _number(found: re.Match[str]) -> str:
    digits = found[0].lstrip("0")
    return f"0{len(digits):06d}{digits}"


def folder_parts(folder: str) -> list[str] | None:
    """The names down to ``folder``, a path of the project, or None where it is none: by
    the rules of a file's path in a reference, on every system the same."""
    if not folder:
        return []
    parts = folder.split("/")
    if (
        "\\" in folder
        or "\0" in folder
        or re.match(r"[A-Za-z]:", folder)
        or any(part in ("", ".", "..") for part in parts)
    ):
        return None
    return parts


_rules: dict[str, Ignored] = {}
_rules_lock = threading.Lock()


def ignored_in(root: Path, going: Going) -> Ignored:
    """What the top ``.gitignore`` says now. It is read again only where it changed, by a
    process of its own, as the watcher reads it."""
    key = str(root)
    with _rules_lock:
        before = _rules.get(key, Ignored())

    def read(name: str, limit: int) -> bytes | None:
        reader = Reader(root)
        try:
            return reader.content(name, limit)
        finally:
            reader.close()

    going.step()
    now = rules_of(root, before, read)
    with _rules_lock:
        _rules.pop(key, None)
        _rules[key] = now
        while len(_rules) > _RULES_KEPT:
            del _rules[next(iter(_rules))]
    return now


def _identity(status: os.stat_result) -> tuple[int, int]:
    return status.st_dev, status.st_ino


def _each(
    entries: Iterator[os.DirEntry[str]], going: Going
) -> Iterator[os.DirEntry[str]]:
    while True:
        going.step()
        batch = list(itertools.islice(entries, _BATCH))
        if not batch:
            return
        yield from batch


def _kind(entry: os.DirEntry[str], status_of: Callable[[str], os.stat_result]) -> str:
    if entry.is_symlink():
        return "link"
    if entry.is_dir(follow_symlinks=False):
        # a junction of Windows says that it is a folder
        return "link" if is_link_or_junction(status_of(entry.name)) else "folder"
    return "file" if entry.is_file(follow_symlinks=False) else "other"


@contextmanager
def _entries(
    walk: Walk, folder: str, going: Going
) -> Iterator[tuple[Iterator[os.DirEntry[str]], Callable[[str], os.stat_result]]]:
    """``walk.entries``, unless the answer is no longer wanted."""
    going.step()
    with walk.entries(folder) as found:
        yield found


def _there(status_of: Callable[[str], os.stat_result], name: str) -> bool:
    try:
        status_of(name)
    except (FileNotFoundError, NotADirectoryError):
        return False
    return True


class _Looker:
    """One answer's look at the folder: what is left out, and how."""

    def __init__(
        self, root: Path, ignored: Ignored, keep_out: Sequence[Path], going: Going
    ) -> None:
        self.root = root
        self.ignored = ignored
        self.going = going
        self.keep_out = tuple(keep_out)
        self.kept = set()
        for one in keep_out:
            with suppress(OSError):
                self.kept.add(_identity(os.stat(one)))
        self._databases: set[tuple[int, int]] | None = None

    def database(
        self, entry: os.DirEntry[str], status_of: Callable[[str], os.stat_result]
    ) -> bool:
        """Whether a file is a database of Studio's under another name. Only a file with
        the number of one is asked about. Windows gives neither, and the watcher there
        leaves such a file in."""
        if os.name == "nt":
            return False
        if self._databases is None:
            self._databases = database_files(self.root, self.keep_out)
        number = entry.inode()
        if all(number != ino for _, ino in self._databases):
            return False
        status = status_of(entry.name)
        return status.st_nlink > 1 and _identity(status) in self._databases

    def sorts_out(
        self,
        entry: os.DirEntry[str],
        status_of: Callable[[str], os.stat_result],
        *,
        top: bool,
    ) -> str | None:
        """The kind of an entry that is listed, or None for one that is left out. A folder
        is not yet asked whether it is set apart (:meth:`set_apart`)."""
        self.going.step()
        kind = _kind(entry, status_of)
        if self.ignored.name(entry.name, folder=kind == "folder", top=top):
            return None
        if (
            kind == "folder"
            and self.kept
            and _identity(status_of(entry.name)) in (self.kept)
        ):
            return None
        if kind == "file" and self.database(entry, status_of):
            return None
        return kind

    def set_apart(self, walk: Walk, folder: str) -> bool:
        """Whether a folder below the top is a virtual environment or a moved ``.isd/``
        (:func:`~isd_studio.workspace.scanning.is_apart`). One that cannot be opened is not
        taken for either. Raises :class:`FileNotFoundError` for one that went away."""
        self.going.step()
        try:
            with walk.entries(folder) as (found, status_of):
                if not may_be_apart(lambda name: _there(status_of, name)):
                    return False
                return is_apart(list(found))
        except (FileNotFoundError, NotADirectoryError) as exc:
            raise FileNotFoundError(folder) from exc
        except OSError:
            return False

    def reach(self, walk: Walk, parts: Sequence[str]) -> str:
        """The folder of ``parts``, gone to name by name."""
        path = ""
        for depth, name in enumerate(parts):
            try:
                with _entries(walk, path, self.going) as (found, status_of):
                    entry = next(
                        (e for e in _each(found, self.going) if e.name == name), None
                    )
                    if entry is None or (
                        self.sorts_out(entry, status_of, top=not depth) != "folder"
                    ):
                        raise NotThere
                path = f"{path}/{name}" if path else name
                if self.set_apart(walk, path):
                    raise NotThere
            except (FileNotFoundError, NotADirectoryError) as exc:
                raise NotThere from exc
        return path


@dataclass(frozen=True, slots=True)
class _Order:
    """The names of what one folder lists, in order."""

    folders: list[str]
    names: list[str]
    kinds: bytes
    """Of each of :attr:`names`, its place in ``_KINDS``."""
    left_out: int


class Orders:
    """The order of the last large folder that was listed. It is asked for by all that
    could change it: the folder and its stamp, the revision and the ignore rules. A folder
    that was written lately is not kept: a disk that keeps times coarsely could be written
    again without its stamp changing."""

    def __init__(self) -> None:
        self._kept: tuple[Hashable, _Order] | None = None
        self._lock = threading.Lock()

    def get(self, key: Hashable) -> _Order | None:
        with self._lock:
            kept = self._kept
        return kept[1] if kept is not None and kept[0] == key else None

    def keep(self, key: Hashable, order: _Order) -> None:
        with self._lock:
            self._kept = (key, order)


def _stamp(status: os.stat_result) -> tuple[int, ...]:
    return status.st_dev, status.st_ino, status.st_mtime_ns, status.st_ctime_ns


def _settled(status: os.stat_result) -> bool:
    newest = max(status.st_mtime_ns, status.st_ctime_ns)
    return time.time() - newest / 1e9 > COARSE_REST_SECONDS


def _order(
    look: _Looker,
    walk: Walk,
    folder: str,
    found: Iterator[os.DirEntry[str]],
    status_of: Callable[[str], os.stat_result],
) -> _Order:
    top = not folder
    folders: list[str] = []
    rest: list[tuple[str, int]] = []
    left_out = 0
    for entry in _each(found, look.going):
        try:
            kind = look.sorts_out(entry, status_of, top=top)
        except FileNotFoundError:
            continue
        except OSError:  # there, and not to be looked at: the watcher leaves it out too
            kind = None
        if kind is None:
            left_out += 1
        elif kind == "folder":
            folders.append(entry.name)
        else:
            rest.append((entry.name, _KINDS.index(kind)))
    listed = []
    for name in folders:
        try:
            if look.set_apart(walk, _below(folder, name)):
                left_out += 1
            else:
                listed.append(name)
        except FileNotFoundError:
            continue
    folders = listed
    look.going.step()
    folders.sort(key=sort_key)
    rest.sort(key=lambda one: sort_key(one[0]))
    names = [name for name, _ in rest]
    return _Order(folders, names, bytes(kind for _, kind in rest), left_out)


def _below(folder: str, name: str) -> str:
    return f"{folder}/{name}" if folder else name


def _cursor(folder: bool, name: str) -> str:
    data = bytes([not folder]) + name.encode("utf-8", "surrogatepass")
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _read_cursor(after: str) -> tuple[bool, str]:
    """Whether the page ended at a folder, and at which name."""
    try:
        padded = after + "=" * (-len(after) % 4)
        data = base64.b64decode(padded, altchars=b"-_", validate=True)
        rank, name = data[0], data[1:].decode("utf-8", "surrogatepass")
    except (ValueError, IndexError) as exc:
        raise BadAfter from exc
    if rank > 1 or not name:
        raise BadAfter
    return rank == 0, name


def list_folder(
    root: Path,
    parts: Sequence[str],
    *,
    after: str | None,
    limit: int,
    ignored: Ignored,
    keep_out: Sequence[Path],
    going: Going,
    orders: Orders,
    revision: Hashable,
) -> Page:
    """``limit`` entries of the folder of ``parts`` that follow ``after``."""
    last = None if after is None else _read_cursor(after)
    look = _Looker(root, ignored, keep_out, going)
    with closing(Walk(root, strict=True)) as walk:
        try:
            top = _opened(root, walk, going)
            folder = look.reach(walk, parts)
            with _entries(walk, folder, going) as (found, status_of):
                before = status_of(".")
                key = (str(root), folder, _stamp(before), revision, ignored.rules)
                order = orders.get(key)
                kept = order is not None
                if order is None:
                    order = _order(look, walk, folder, found, status_of)
                    unchanged = _stamp(status_of(".")) == _stamp(before)
                    folders = len(order.folders)
                    large = (
                        folders >= FOLDERS_KEPT_FROM
                        or folders + len(order.names) >= KEPT_FROM
                    )
                    if large and unchanged and _settled(before):
                        orders.keep(key, order)
            entries, following, apart = _page(
                look, walk, folder, order, last, limit, ask_again=kept
            )
            if _root_identity(root, going) != top:
                raise Unreadable
        except (FileNotFoundError, NotADirectoryError) as exc:
            raise NotThere from exc
        except OSError as exc:
            if exc.errno == errno.ELOOP:  # it became a link as it was gone to
                raise NotThere from exc
            raise Unreadable from exc
    total = len(order.folders) + len(order.names) - apart
    return Page(entries, total, order.left_out + apart, following)


def _root_identity(root: Path, going: Going) -> tuple[int, int]:
    """Which folder the project's is. It is the one that is not opened from another, so an
    answer asks before and after that it stayed the same."""
    going.step()
    return _identity(os.stat(root))


def _opened(root: Path, walk: Walk, going: Going) -> tuple[int, int]:
    """:func:`_root_identity`, once ``walk`` has opened that very folder: another may have
    had its place for just the moment of the opening, and given it back."""
    top = _root_identity(root, going)
    opened = walk.top()
    if opened is not None and _identity(opened) != top:
        raise Unreadable
    return top


def _page(
    look: _Looker,
    walk: Walk,
    folder: str,
    order: _Order,
    last: tuple[bool, str] | None,
    limit: int,
    *,
    ask_again: bool,
) -> tuple[list[Entry], str | None, int]:
    """The page after ``last``, in the order that both are in, where it ends, and how many
    of its folders are set apart by now. A folder becomes that, or ceases to be, with no
    change to the folder that it is in: ``ask_again`` asks each folder of the page once
    more, where the order was kept."""
    folders = order.folders
    first_folder, first_name = 0, 0
    if last is not None:
        was_folder, name = last
        if was_folder:
            first_folder = bisect_right(folders, sort_key(name), key=sort_key)
        else:
            first_folder = len(folders)
            first_name = bisect_right(order.names, sort_key(name), key=sort_key)
    taken = [(name, "folder") for name in folders[first_folder : first_folder + limit]]
    for at in range(first_name, len(order.names)):
        if len(taken) >= limit:
            break
        taken.append((order.names[at], _KINDS[order.kinds[at]]))
        first_name = at + 1
    following = None
    left = first_folder + len(taken) < len(folders) or first_name < len(order.names)
    if taken and left:
        following = _cursor(taken[-1][1] == "folder", taken[-1][0])
    apart = set()
    if ask_again:
        for name, kind in taken:
            if kind == "folder":
                with suppress(FileNotFoundError):
                    if look.set_apart(walk, _below(folder, name)):
                        apart.add(name)
    entries = []
    with _entries(walk, folder, look.going) as (_, status_of):
        for name, kind in taken:
            if kind == "folder" and name in apart:
                continue
            entry = _asked(status_of, name, kind, look.going)
            if entry is not None:
                entries.append(entry)
    return entries, following, len(apart)


def _asked(
    status_of: Callable[[str], os.stat_result], name: str, kind: str, going: Going
) -> Entry | None:
    """The entry as it is now, or None where it went away."""
    if kind == "folder":
        return Entry(name, kind)
    going.step()
    try:
        status = status_of(name)
    except FileNotFoundError:
        return None
    except OSError:
        return Entry(name, kind)
    if is_link_or_junction(status):
        return Entry(name, "link")
    if stat.S_ISREG(status.st_mode):
        return Entry(name, "file", status.st_size, status.st_mtime_ns)
    return Entry(name, "folder" if stat.S_ISDIR(status.st_mode) else "other")


def _folded(text: str) -> str:
    folded = unicodedata.normalize("NFC", text).casefold()
    return unicodedata.normalize("NFC", folded)


def search(
    root: Path,
    words: str,
    *,
    limit: int,
    ignored: Ignored,
    keep_out: Sequence[Path],
    going: Going,
) -> Matches:
    """The files of the whole folder whose path has every one of ``words``, best first:
    those whose name has them all, then those whose name begins with one, then the shorter
    paths. Folders are looked through from the top down, so that what is left out of a
    folder that is too large is what lies deepest."""
    wanted = _folded(words).split()
    look = _Looker(root, ignored, keep_out, going)
    until = time.monotonic() + FIND_SECONDS
    seen, total = 0, 0
    full = unread = False
    best: list[tuple[tuple[bool, bool, int, str], str, str]] = []
    waiting = deque([""])
    with closing(Walk(root, strict=True)) as walk:
        try:
            top = _opened(root, walk, going)
        except OSError as exc:
            raise Unreadable from exc
        while waiting and not full:
            folder = waiting.popleft()
            if time.monotonic() >= until:  # also where the folders are empty
                full = True
                break
            try:
                if folder and look.set_apart(walk, folder):
                    continue
                with _entries(walk, folder, going) as (found, status_of):
                    for entry in _each(found, going):
                        if seen >= FIND_ENTRIES or time.monotonic() >= until:
                            full = True
                            break
                        seen += 1
                        path = f"{folder}/{entry.name}" if folder else entry.name
                        try:
                            kind = look.sorts_out(entry, status_of, top=not folder)
                        except FileNotFoundError:
                            continue
                        except OSError:  # a folder too, which is then not looked into
                            unread = True
                            continue
                        if kind == "folder":
                            waiting.append(path)
                        if kind != "file":
                            continue
                        folded = _folded(path)
                        if not all(word in folded for word in wanted):
                            continue
                        total += 1
                        name = _folded(entry.name)
                        rank = (
                            not all(word in name for word in wanted),
                            not any(name.startswith(word) for word in wanted),
                            len(folded),
                            sort_key(path),
                        )
                        best.append((rank, folder, entry.name))
                        if len(best) > 2 * limit + _BATCH:
                            best = heapq.nsmallest(limit, best)
            except FileNotFoundError:
                continue
            except OSError as exc:
                if not folder:
                    raise Unreadable from exc
                unread = True  # the rest is still looked through
        best = heapq.nsmallest(limit, best)
        matches = []
        for _, folder, name in best:
            try:
                with _entries(walk, folder, going) as (_, status_of):
                    asked = _asked(status_of, name, "file", going)
            except OSError:
                continue
            if asked is not None and asked.kind == "file":
                matches.append(Match(folder, asked))
    try:
        same = _root_identity(root, going) == top
    except OSError as exc:
        raise Unreadable from exc
    if not same:
        raise Unreadable
    return Matches(matches, total, not (full or unread))
