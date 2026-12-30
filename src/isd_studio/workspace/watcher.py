"""Records what changed in an owned project's folder outside Studio's own commands, as
``files.changed`` revisions (ADR 0003, section 3; ``docs/development/file-watcher.md``).

One :class:`Watcher` for one open store, with a thread of its own that looks at the folder
(:mod:`~isd_studio.workspace.scanning`), has the files that changed read by a process of its
own (:mod:`~isd_studio.workspace.reader`) and then, holding the store's writer only for the
insert, appends one revision for all of them.

A revision lists a file by its path, pinned at the content it has now, ``sha256:…``, or
``absent`` for one that is gone. A file that is not read, such as one that is too large, has
no pin. Past :data:`~isd_studio.workspace.store.REVISION_REF_CAP` files are counted and not
read. A content that the log already has for a path, from an earlier look or from an artifact
registered there, is not recorded again. A look reads for :data:`READ_SECONDS`, so what changed
together can be several revisions.

Where the folder does not answer at all (:attr:`~isd_studio.workspace.reader.Reader.silent`),
what changed is listed at once without a pin, and listed again with one, in a later revision,
once it answers. The first :data:`~isd_studio.workspace.store.REVISION_REF_CAP` such files are
remembered for that, while the watcher runs.

The watcher stops by itself, and says nothing, once its store is closed or may no longer be
written.

It also tells what changed over a stretch of time, such as an agent's turn
(:meth:`Watcher.begin`; ADR 0021).
"""

import logging
import sqlite3
import threading
import time
from collections.abc import Callable, Collection
from collections.abc import Set as AbstractSet
from concurrent.futures import Future
from functools import partial
from pathlib import Path
from typing import Final

from isd_studio.workspace.answering import Unanswered, folder_of
from isd_studio.workspace.periods import Changes, Period, Times, times_of
from isd_studio.workspace.reader import NoAnswer, Reader, Stopped
from isd_studio.workspace.scanning import (
    HOLD_SECONDS,
    LONGEST_PAUSE_SECONDS,
    REST_SECONDS,
    Stamp,
    Tracker,
    back_again,
    pause_after,
    scan,
)
from isd_studio.workspace.store import REVISION_REF_CAP, ProjectStore, StoreReadOnly
from isd_workspace_protocol.refs import ParsedRef, RefError, Segment, format_ref

__all__ = ["Watcher"]

log = logging.getLogger(__name__)

READ_SECONDS: Final = 3.0
"""A look reads files for this long, finishes the one that it is at, and reads the one that
has waited longest if it had not come to it. The others are left for the next look, so that
what has been read is soon in the log."""
_OPERATION: Final = "files.changed"
_GONE: Final = "absent"


class _NothingNew(Exception):
    """All of it was recorded while the files were read: no revision is made."""


class Watcher:
    """The watcher of one project that this process owns.

    What the folder holds at the first look is the baseline and records nothing. The
    baseline is in memory: what changes while no watcher runs is not recorded.
    """

    def __init__(
        self,
        store: ProjectStore,
        project: str,
        *,
        keep_out: Collection[Path] = (),
        clock: Callable[[], float] = time.monotonic,
        wall: Callable[[], float] = time.time,
    ) -> None:
        """``project`` is the project's UUID. ``keep_out`` are folders that are not watched
        wherever they are, such as the Studio data directory."""
        self._store = store
        self._project = project
        self._clock = clock
        self._wall = wall
        self._stopping = threading.Event()
        self._turn = threading.Lock()  # one look at a time, whoever asks for it
        # Of what follows, which an event loop reads and writes while a look runs.
        self._lock = threading.Lock()
        self._periods: set[Period] = set()
        self._listed_once = False  # there is a baseline
        self._left_out: frozenset[str] = frozenset()  # by the last listing
        # The periods that wait to be looked at (``finish_later``), and who looks.
        self._due: list[tuple[Period, Future[Changes]]] = []
        self._finisher: threading.Thread | None = None
        self._reader = Reader(store.folder, clock=clock)
        # Listed without a pin for want of an answer, to be pinned once one comes.
        self._owed: dict[str, Stamp] = {}
        self._tracker = Tracker(
            partial(
                scan,
                store.folder,
                read=self._reader.content,
                keep_out=tuple(keep_out),
                stop=self._stopping.is_set,
            ),
            clock=clock,
            wall=wall,
        )
        self._thread = threading.Thread(target=self._run, name="isd-watch", daemon=True)
        self._failing = False

    def start(self) -> None:
        """Look now for the baseline, and go on looking until :meth:`stop`."""
        self._thread.start()

    def stop(self) -> None:
        """Stop, and return once no look is under way: the store can then be closed."""
        self._stopping.set()
        self._reader.close()  # nothing waits for a file that is being read
        if self._thread.ident is not None:
            self._thread.join()
        with self._turn:  # a caller's :meth:`look` that is under way ends
            pass

    @property
    def stopped(self) -> bool:
        return self._stopping.is_set()

    def look(self) -> tuple[bool, AbstractSet[str]]:
        """Look now, and return once what had changed by now is recorded. What is still
        being written is waited for :data:`~isd_studio.workspace.scanning.HOLD_SECONDS`,
        to which the time of the looks and of reading what is recorded is added: large
        files take seconds each. It is not for an event loop.

        Returns whether the whole folder was listed now, and the paths whose changes
        were seen and could not be recorded in this time."""

        def waited() -> float:  # for what is being written: reading is not counted
            return self._clock() - self._reader.spent

        until = waited() + HOLD_SECONDS
        wanted, whole = self._look_once()
        while wanted and not self._stopping.wait(REST_SECONDS):
            late = waited() >= until
            held, listed = self._look_once()
            wanted &= held
            whole = whole and listed  # it may have been stopped, or see less, since
            if late:
                break
        return whole, wanted

    # What changed over a stretch of time ----------------------------------------------
    # All but ``finish`` return at once, for an event loop to call.

    def begin(self) -> Period:
        """Note what changes from now on, until :meth:`end`. Nothing is looked at: what
        was changed before is told from what is changed now by the files' own times."""
        with self._lock:
            period = Period(
                self._wall(),
                missed=not self._listed_once,
                looks=self._tracker.looks,
                left_out=self._left_out,
            )
            self._periods.add(period)
        return period

    def end(self, period: Period) -> None:
        period.end = self._wall()

    def finish(self, period: Period) -> Changes:
        """Look, and say what changed in a period that has ended. It takes as long as
        :meth:`look`."""
        return self._finished(period, *self.look())

    def finish_later(self, period: Period) -> "Future[Changes]":
        """:meth:`finish`, on a thread that the watcher starts for it, for one who may
        not wait. A folder that does not answer then holds that one thread, and none that
        the rest of the service needs; and periods that end while a look runs share the
        next."""
        found: Future[Changes] = Future()
        with self._lock:
            self._due.append((period, found))
            if self._finisher is None:
                self._finisher = threading.Thread(
                    target=self._finish_due, name="isd-turn-look", daemon=True
                )
                self._finisher.start()
        return found

    def _finish_due(self) -> None:
        while True:
            with self._lock:
                due, self._due = self._due, []
                if not due:
                    self._finisher = None
                    return
            try:
                seen = self.look()
            except Exception:  # a look catches its own; none may hang
                log.warning("%s: the look failed", self._store.folder, exc_info=True)
                seen = (False, set[str]())
            for period, found in due:
                if found.set_running_or_notify_cancel():  # else nobody waits any more
                    found.set_result(self._finished(period, *seen))

    def _finished(
        self, period: Period, whole: bool, unsettled: AbstractSet[str]
    ) -> Changes:
        self.drop(period)  # from now on nothing is noted in it
        # Without the lock: where the files are very many, both of these take long.
        # A name that no reference can hold is in no revision.
        unnamed = any(self._uri(path, None) is None for path in period.paths)
        missed = not whole or not period.paths.isdisjoint(unsettled) or unnamed
        return period.changes(missed=missed)

    def so_far(self, period: Period) -> Changes:
        """What is recorded of a period by now, without a look: part of it at most."""
        self.drop(period)
        return period.changes(missed=True)

    def drop(self, period: Period) -> None:
        """Forget a period that nobody will ask about."""
        with self._lock:
            self._periods.discard(period)

    def _note_seen(self) -> None:
        """Note what the last listing saw first in the periods that it belongs to."""
        with self._lock:
            self._listed_once = True
            self._left_out = self._tracker.left_out
            periods = list(self._periods)
            for period in periods:
                period.listed_again(
                    self._left_out,
                    self._tracker.went,
                    self._tracker.observed.keys(),
                    self._tracker.gone_untold,
                )
                if self._tracker.began >= period.start:
                    period.looked = True
        if not periods:
            return
        look = self._tracker.previous_look
        for path, stamp in self._tracker.observed.items():
            file = self._store.folder / path
            times = times_of(file) if stamp is not None else self._removed_times(file)
            low, high = self._tracker.seen_between(path)
            had = self._tracker.had_before[path]
            with self._lock:
                for period in periods:
                    if period not in self._periods:
                        continue  # asked about or dropped: nothing is noted in it now
                    period.first_sight(path, had, look, gone=stamp is None)
                    held = period.holds(low, high, times, gone=stamp is None)
                    period.note(path, held)

    def _removed_times(self, file: Path) -> Times | None:
        """What the nearest folder that is still there says of when ``file`` was
        removed: it changed then, or later."""
        for folder in file.parents:
            times = times_of(folder)
            if times is not None or folder == self._store.folder:
                return times
        return None

    def _run(self) -> None:
        pause = 0.0
        while not self._stopping.wait(pause):
            pause = self._look_and_pace()

    def _look_and_pace(self) -> float:
        """One look, and the pause to make after it. It goes by what the look took without
        the reading, which is no work of this process. And it is as long as the answered
        reading, so that files which are written all the time do not keep a drive busy
        for more than half of the time."""
        began, spent, lost = self._clock(), self._reader.spent, self._reader.lost
        self._look_once()
        spent = self._reader.spent - spent
        answered = spent - (self._reader.lost - lost)
        return max(
            pause_after(self._clock() - began - spent),
            min(answered, LONGEST_PAUSE_SECONDS),
        )

    def _look_once(self) -> tuple[AbstractSet[str], bool]:
        """One look, and one revision for what is due. Returns the paths still held,
        and whether the whole folder was listed."""
        with self._turn:
            if self._stopping.is_set():
                return set(), False
            whole = False
            try:
                if self._store.closed or self._store.read_only_reason is not None:
                    self._stopping.set()
                    self._reader.close()
                    return set(), False
                # Refused where the folder does not answer. The look itself is not noted
                # as a call there: a long one would count as a folder that does not.
                folder_of(self._store.folder).refuse()
                due = self._tracker.look()
                if self._tracker.listed:
                    self._note_seen()
                    whole = not self._tracker.blind
                self._owed = {  # less what is ignored since it was listed
                    path: stamp
                    for path, stamp in self._owed.items()
                    if not self._tracker.ignores(path)
                }
                again = dict(self._owed) if self._reader.ready else {}
                # What the ignore file names cannot be told before it has been read:
                # changes wait for that, until the folder counts as not answering.
                told = self._tracker.knows_the_ignore_file or self._reader.silent
                if told and (due or again):
                    self._record(due, again)
                    self._tracker.settle(due)
                self._failing = False
            except StoreReadOnly:
                self._stopping.set()
                self._reader.close()
            except (Stopped, Unanswered):
                pass  # what is due stays due
            except Exception:
                # Said once, and not every two seconds while it lasts.
                level = logging.DEBUG if self._failing else logging.WARNING
                self._failing = True
                log.log(level, "%s: the look failed", self._store.folder, exc_info=True)
            self._reader.tidy()
            return self._tracker.held, whole

    def _record(self, due: dict[str, Stamp | None], again: dict[str, Stamp]) -> None:
        """Append one revision for the changes that are ``due``, and for those listed before
        without a pin (``again``) that can be pinned now. A file that went away since the
        look, came back, got no answer or was not reached in the time for reading is taken
        out of ``due``, for a later look; once the folder does not answer at all, what
        changed is listed without a pin instead."""
        owed = dict(self._owed)  # kept only once the revision is in
        changes = self._changes(due, again, owed)
        if changes:
            self._append(changes)
        self._owed = owed

    def _changes(
        self,
        due: dict[str, Stamp | None],
        again: dict[str, Stamp],
        owed: dict[str, Stamp],
    ) -> list[tuple[str, str | None, str]]:
        """What the revision is to list: path, pin and reference. ``owed`` is brought up
        to date."""
        batch = {**again, **due}
        with self._store.read() as db:
            recorded = self._recorded(db, batch)
        changes: list[tuple[str, str | None, str]] = []

        def size(path: str) -> tuple[int, str]:
            stamp = due[path]
            return 0 if stamp is None else stamp.size, path

        # What has just changed, by name; then what is only to be pinned, the newest
        # first, as the likeliest to be the person's and to be answered. Of those that
        # the revision will name, the smallest is read first: a note does not wait
        # behind large files.
        named = sorted(due)
        order = sorted(named[:REVISION_REF_CAP], key=size)
        order += named[REVISION_REF_CAP:]
        # Read even when the time for reading is up: or smaller files that keep changing
        # could leave a larger one unread for ever.
        longest = min(
            named[:REVISION_REF_CAP],
            key=lambda one: (self._tracker.since(one), size(one)),
            default=None,
        )
        order += sorted(again.keys() - due.keys(), key=lambda one: -again[one].mtime_ns)
        spent = self._reader.spent
        left = 0  # for a later look, since this one has read for long enough
        # And last what got no answer before, so that it holds up nothing else.
        for path in sorted(order, key=self._reader.unheard):
            stamp = batch[path]
            version = None if stamp is not None else _GONE
            listed = stamp is not None and owed.get(path) == stamp  # without a pin
            if stamp is None:
                owed.pop(path, None)
                # Nothing says that it was there, so nothing says that it is gone.
                if not self._tracker.had(path) and path not in recorded:
                    continue
            # Only what the revision lists is read, or what a later one will.
            elif len(changes) + left < REVISION_REF_CAP:
                # Where nothing answers, all is listed at once, so no time is up.
                if (
                    self._reader.spent - spent >= READ_SECONDS
                    and path != longest
                    and not self._reader.silent
                ):
                    left += 1
                    due.pop(path, None)
                    continue
                try:
                    version = self._reader.digest(path, stamp)
                    owed.pop(path, None)
                except Stopped:
                    break  # what has been read is still recorded
                except NoAnswer:
                    if not self._reader.silent:
                        due.pop(path, None)
                        continue
                    if path in owed or len(owed) < REVISION_REF_CAP:
                        owed[path] = stamp
                except (FileNotFoundError, NotADirectoryError):
                    owed.pop(path, None)
                    due.pop(path, None)
                    continue
                except OSError:
                    owed.pop(path, None)  # it cannot be read: that it changed is known
            uri = self._uri(path, version)
            if uri is None or (version is None and listed):
                continue
            if version is not None and recorded.get(path) == version:
                continue
            changes.append((path, version, uri))
        # Reading takes time, and a file that was gone may have been written since.
        back = back_again(
            self._store.folder, [path for path, pin, _ in changes if pin == _GONE]
        )
        for path in back:
            del due[path]
        kept = [change for change in changes if change[0] not in back]
        # Listed by name; past the cap stay those that were not read.
        return sorted(kept[:REVISION_REF_CAP]) + kept[REVISION_REF_CAP:]

    def _append(self, changes: list[tuple[str, str | None, str]]) -> None:
        try:
            with self._store.transaction({"kind": "studio"}, _OPERATION) as tx:
                # A command may have recorded some of it while the files were read.
                recorded = self._recorded(tx.db, [path for path, _, _ in changes])
                new = [
                    (path, version, uri)
                    for path, version, uri in changes
                    if version is None or recorded.get(path) != version
                ]
                if not new:
                    raise _NothingNew
                for path, version, uri in new:
                    # Without a pin nothing is said to be made: who made the content that
                    # the log has stays. But a file that was gone is there again.
                    made = version is not None or recorded.get(path) == _GONE
                    tx.changed(uri, path, made=("content",) if made else ())
        except _NothingNew:
            return
        with self._lock:
            for period in self._periods:
                for path, _, uri in new:
                    period.record(path, uri)

    def _recorded(
        self, db: sqlite3.Connection, paths: Collection[str]
    ) -> dict[str, str | None]:
        """The content of each path as the log last has it: what a watcher said of the
        path, or the hash of an artifact registered there, whichever is later."""
        latest: dict[str, tuple[int, str | None]] = {}
        wanted = set(paths)
        for path in wanted:
            uri = self._uri(path, None)
            if uri is None:
                continue
            row = db.execute(
                "SELECT rev, version FROM made "
                "WHERE resource = ? AND aspect = 'content'",
                (uri.removeprefix(f"isd://{self._project}/"),),
            ).fetchone()
            if row is not None:
                latest[path] = (row[0], row[1])
        artifacts = db.execute(
            "SELECT a.path, a.hash, COALESCE(c.rev, d.rev, 0) FROM artifacts a "
            "LEFT JOIN made c ON c.resource = 'artifact/' || a.id "
            "AND c.aspect = 'content' "
            "LEFT JOIN made d ON d.resource = 'artifact/' || a.id "
            "AND d.aspect = 'details' "
            "WHERE a.storage = 'project' AND a.hash IS NOT NULL ORDER BY a.id"
        )
        for path, content, rev in artifacts:
            if path in wanted and (path not in latest or rev >= latest[path][0]):
                latest[path] = (rev, content)
        return {path: content for path, (_, content) in latest.items()}

    def _uri(self, path: str, version: str | None) -> str | None:
        """A reference to a file of the project, or None for a name that no reference can
        hold: one with a backslash, with a drive letter, or that is not Unicode."""
        try:
            return format_ref(
                ParsedRef(self._project, (Segment("file", path),), version)
            )
        except RefError:
            return None
