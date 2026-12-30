"""What changed in a project's folder over a stretch of time, such as an agent's turn
(ADR 0021; ``docs/development/file-watcher.md``).

A change is seen later than it is made, so that the time of a look says little about it.
What says when is the file itself, and the two looks that it came about between. Whether a
file is new is told by the looks alone.
:mod:`~isd_studio.workspace.watcher` keeps these up to date; nothing here looks at the
folder but :func:`times_of`.
"""

import os
import unicodedata
from collections.abc import Mapping
from collections.abc import Set as AbstractSet
from pathlib import Path
from types import MappingProxyType
from typing import Final, Literal, NamedTuple

from isd_studio.workspace.scanning import COARSE_REST_SECONDS, within

__all__ = [
    "SLACK_SECONDS",
    "Changes",
    "Period",
    "Times",
    "times_of",
]

SLACK_SECONDS: Final = 0.1
"""How far a file's time may lie on the other side of a moment that it came after: a
system stamps files by a clock that lags a little behind the one that programs read."""


class Changes(NamedTuple):
    """What a :class:`Period` came to."""

    looked: Literal["all", "part", "none"]
    """``all``: the folder was looked at after the period ended, and every change that
    was seen in it is here. ``part``: it was looked at, and changes may be missing.
    ``none``: it was not looked at, which says nothing of what changed."""
    files: list[tuple[str, str]]
    """Each file that changed, by its path, with the reference that the log has of it,
    in the order of the paths."""
    new: Mapping[str, bool] = MappingProxyType({})
    """Of those of :attr:`files` for which it can be told, whether the folder lacked the
    path when the period began. None of a removed file."""


class Times(NamedTuple):
    """What a file or a folder says of when it was changed."""

    changed: float
    """The later of its modification time and its change time."""
    written: float
    """Its modification time alone: when its content was last written."""


class Period:
    """One stretch of time, from ``start`` until ``end``, both on the wall clock."""

    def __init__(
        self, start: float, *, missed: bool, looks: int, left_out: AbstractSet[str]
    ) -> None:
        """``looks`` had begun when it did, and ``left_out`` is what the last listing
        before it did not look at."""
        self.start = start
        self.looks = looks
        self.left_out = set(left_out)  # not looked at, then or in a listing since
        self.went: set[str] = set()  # the paths that have left the folder since
        self.gone_untold: set[str] = set()  # of those, what no revision will tell of
        self.end: float | None = None
        self.paths: set[str] = set()  # what changed within it
        self.later: set[str] = set()  # of those, what has changed again since its end
        self.listed: dict[str, str] = {}  # of those, what the log has, by path
        self.looked = False  # a listing was got that began after it did
        self.missed = missed  # something of it may be missing
        self.unlooked = missed  # no listing came before it: nothing can be told new
        self.new: dict[str, bool | None] = {}  # see first_sight()

    def holds(
        self, low: float, high: float, times: Times | None, *, gone: bool = False
    ) -> bool | None:
        """Whether a change belongs to it that was seen to have come about between the
        wall times ``low`` and ``high``. ``times`` are what :func:`times_of` says of the
        file, or, where the file is ``gone``, of the nearest folder that it was in and
        that is still there. None where that cannot be told: the file was written after
        the period ended, and may have been written within it too.

        Where the two looks do not decide it, those times do, as far as they lie between
        the two: a file that was moved or unpacked there brings times that say nothing of
        when it came. Where nothing says when, the change is taken to belong: a file that
        is listed for nothing is less wrong than one that is left out unsaid.
        """
        end = float("inf") if self.end is None else self.end
        if high < self.start or low > end:
            return False
        if (low >= self.start and high <= end) or times is None:
            return True
        changed, written = times
        if not low - _slack(changed) <= changed <= high + _slack(changed):
            return True
        if changed < self.start - _slack(changed):
            return False
        # A folder changes with each file that comes or goes in it, so of a removal it
        # can say only that it was not before the start. A change of a file's
        # permissions sets its change time and leaves the other.
        if gone or written <= end + _slack(written):
            return True
        return None

    def listed_again(
        self,
        left_out: AbstractSet[str],
        went: AbstractSet[str],
        seen: AbstractSet[str],
        gone_untold: AbstractSet[str],
    ) -> None:
        """Take in what a listing did not look at, what has left the folder, and of that
        what no revision will tell of. ``seen`` are the paths whose state it is the
        first to show."""
        self.left_out |= left_out
        self.went |= went
        self.gone_untold |= gone_untold
        # Gone, and nothing is shown of it: it was there, and may be made again.
        for path in went - seen:
            self.new.setdefault(path, None)

    def first_sight(self, path: str, had: bool, look: int, *, gone: bool) -> None:
        """Take in, the first time that it is told of ``path``, whether the folder lacked
        it when the period began. ``had`` says whether the listing before had it, which
        the ``look``-th look got; ``gone`` whether the file is not there now.

        A listing of a look that began after the period did, with nothing seen of the
        path until then, had it as it was at the start. Looks are counted for that, since
        a clock may be set back. An earlier listing says that the folder had the file
        where it is still there; else it came or went between two listings around the
        start, and on which side of it is not known.
        """
        told = look > self.looks or (had and not gone)
        self.new.setdefault(path, not had if told else None)

    def note(self, path: str, held: bool | None) -> None:
        """Take in a change of ``path`` that was seen, with what :meth:`holds` says of
        it."""
        if held:
            self.paths.add(path)
            self.later.discard(path)
        elif path in self.paths:
            self.later.add(path)
        elif held is None:
            self.missed = True

    def record(self, path: str, ref: str) -> None:
        """Take in what a revision says of ``path``. What was written after the period
        ended does not take the place of what was written within it."""
        if path in self.paths and (path not in self.later or path not in self.listed):
            self.listed[path] = ref

    def changes(self, *, missed: bool) -> Changes:
        if not self.looked:
            return Changes("none", [])
        # What went with no revision to say so, and is not listed for a change since,
        # is missing from the list; unless it came within the period itself.
        untold = any(
            self.new.get(path) is not True and path not in self.listed
            for path in self.gone_untold
        )
        looked: Literal["all", "part"] = (
            "part" if missed or self.missed or untold else "all"
        )
        files = sorted(self.listed.items())
        return Changes(looked, files, self._new(files))

    def _new(self, files: list[tuple[str, str]]) -> dict[str, bool]:
        """Which of ``files`` are new, of those that it can be told of. A wrong "new"
        would hide that something was written over, so nothing is said where in doubt:
        of a path that is, or lies in, what was not looked at, where the file may have
        been all along; and no path is called new where one that some disks take for the
        same has left the folder."""
        if self.unlooked:
            return {}
        unseen = {_folded(path) for path in self.left_out}
        others = {_folded(p) for p in self.went if self.new.get(p) is not True}
        new = {}
        for path, ref in files:
            lacked, folded = self.new.get(path), _folded(path)
            if lacked is None or ref.endswith("?v=absent") or within(folded, unseen):
                continue
            if not (lacked and folded in others):
                new[path] = lacked
        return new


def _folded(path: str) -> str:
    """One spelling for paths that a disk which ignores case, and how letters are
    composed, would take for the same."""
    return unicodedata.normalize("NFC", path).casefold()


def times_of(path: Path) -> Times | None:
    """What the file or folder at ``path`` says of when it was changed. A copy or an
    unpacked archive can bring an old modification time, but no program can set the
    change time (on Windows it is when the file was made). None where there is nothing
    to ask."""
    try:
        status = os.lstat(path)
    except OSError:
        return None
    return Times(max(status.st_mtime, status.st_ctime), status.st_mtime)


def _slack(time: float) -> float:
    """What a file time may be off by. A disk that keeps whole seconds keeps two of them
    at the coarsest (FAT)."""
    return COARSE_REST_SECONDS if time % 1 == 0 else SLACK_SECONDS
