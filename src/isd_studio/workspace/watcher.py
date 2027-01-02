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

A new content of a registered file is copied to ``.isd/snapshots/`` as it is hashed
(:mod:`~isd_studio.workspace.snapshots`, ADR 0024). The revision does not wait for the
copy: it is flushed and named after it (:meth:`Watcher.name_copies`). Between looks, the
thread also copies what has a recorded version and no copy, a little at a time
(:meth:`Watcher.catch_up`).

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
from contextlib import suppress
from dataclasses import replace
from functools import partial
from pathlib import Path
from typing import Final

from isd_studio.workspace.answering import Unanswered, folder_of
from isd_studio.workspace.periods import Changes, Period, Times, times_of
from isd_studio.workspace.reader import NoAnswer, NotNow, Reader, Stopped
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
from isd_studio.workspace.snapshots import (
    Copy,
    Snapshots,
    has_version,
    kept_size,
    make_room,
    named,
    owed,
    present,
    record,
    settle,
)
from isd_studio.workspace.store import REVISION_REF_CAP, ProjectStore, StoreReadOnly
from isd_studio.workspace.versions import file_contents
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
        kept: Snapshots | None = None,
        jobs: Path | None = None,
    ) -> None:
        """``project`` is the project's UUID. ``keep_out`` are folders that are not watched
        wherever they are, such as the Studio data directory. ``kept`` writes the copies of
        earlier versions, and ``jobs`` is where this project's jobs write their outputs."""
        self._store = store
        self._project = project
        self._kept = Snapshots(store.folder) if kept is None else kept
        self._jobs = None if jobs is None else jobs.resolve()
        self._backlog: list[tuple[str, str, str, int]] | None = None  # what to copy
        self._readers: dict[Path, Reader] = {}  # of the backlog, under ``_lock``
        # Copies of versions that a look recorded, not yet flushed: path, copy, revision.
        self._unnamed: list[tuple[str, Copy, int]] = []  # under ``_lock``
        self._naming = threading.Lock()  # one thread at a time flushes and names them
        self._flusher = Reader(store.folder, clock=clock)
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
        self._flusher.close()  # or for a copy that is being flushed
        self._close_readers()  # or copied
        if self._thread.ident is not None:
            self._thread.join()
        with self._turn:  # a caller's :meth:`look` that is under way ends
            pass
        with self._naming:  # what is not named by now is copied when it next can be
            with self._lock:
                unnamed, self._unnamed = self._unnamed, []
            for _, copy, _ in unnamed:
                self._kept.discard(copy)

    @property
    def stopped(self) -> bool:
        return self._stopping.is_set()

    def look(self) -> tuple[bool, AbstractSet[str]]:
        """Look now, and return once what had changed by now is recorded. What is still
        being written is waited for :data:`~isd_studio.workspace.scanning.HOLD_SECONDS`,
        to which the time of the looks and of reading what is recorded is added: large
        files take seconds each. It is not for an event loop. The copies of what it
        records are named afterwards (:meth:`name_copies`).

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
                    break
            try:
                seen = self.look()
            except Exception:  # a look catches its own; none may hang
                log.warning("%s: the look failed", self._store.folder, exc_info=True)
                seen = (False, set[str]())
            for period, found in due:
                if found.set_running_or_notify_cancel():  # else nobody waits any more
                    found.set_result(self._finished(period, *seen))
        self.name_copies()  # after every turn has its answer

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
            if self._listed_once:
                self.catch_up()

    # Copies that are owed -----------------------------------------------------------------

    def catch_up(self) -> None:
        """Name the copies that looks made (:meth:`name_copies`), then copy versions that
        the log has and that have no copy (:func:`~.snapshots.owed`), for about
        :data:`READ_SECONDS`; the rest at the next call. The first call removes what no
        row names. It reads with processes of its own, so that no look and no turn waits
        for it."""
        self.name_copies()
        self._flusher.tidy()
        try:
            if self._stopping.is_set() or self._store.read_only_reason is not None:
                return
            if self._backlog is None:
                # Held so that nothing is named between the asking and the removing.
                with self._kept.lock:
                    with self._store.read() as db:
                        names = named(db)
                    self._kept.sweep(names)
                with self._store.read() as db:
                    self._backlog = owed(db, self._store.folder, self._project)
                # Last: it writes, and a store that cannot be written is no reason
                # to leave unfinished copies. ``owed`` takes ``copying`` anyway.
                self._give_up_copying()
            began = self._clock()
            while self._backlog and not self._stopping.is_set():
                one = self._backlog.pop(0)
                try:
                    self._copy_owed(*one)
                except NotNow:  # no process is asked for a while: at a later call
                    self._backlog.insert(0, one)
                    break
                if self._clock() - began >= READ_SECONDS:
                    break
        except (Stopped, StoreReadOnly):
            pass
        except Exception:
            log.warning(
                "%s: copying earlier versions failed", self._store.folder, exc_info=True
            )
        if not self._backlog:
            self._close_readers()

    def _copy_owed(self, storage: str, path: str, content: str, rev: int) -> None:
        root, within = self._store.folder, path
        if storage != "project":
            file = Path(path)
            if self._jobs is None or not file.is_relative_to(self._jobs):
                outside = Copy(content, None, why_not="outside")
                with self._store.writing_versions() as db:
                    settle(db, storage, path, outside, rev)
                return
            root, within = self._jobs, file.relative_to(self._jobs).as_posix()
        with self._lock:
            if self._stopping.is_set():
                raise Stopped
            reader = self._readers.get(root)
            if reader is None:
                reader = self._readers[root] = Reader(root, clock=self._clock)
        copy = None
        try:
            copy = self._kept.copy_of(reader, root, within, content)
            copy = self._kept.flush(reader, copy)
            with self._kept.lock:
                copy = self._kept.put(copy)
                with self._store.writing_versions() as db:
                    settle(db, storage, path, copy, rev)
                    gone = make_room(db, self._store.folder)
                self._kept.remove_all(gone)
        except NotNow:
            raise
        except NoAnswer:
            return  # when the project is next opened
        finally:
            if copy is not None:
                self._kept.discard(copy)

    def _close_readers(self) -> None:
        with self._lock:
            readers, self._readers = list(self._readers.values()), {}
        for reader in readers:
            reader.close()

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
        copies: dict[str, Copy] = {}  # of registered files, by path
        try:
            changes = self._changes(due, again, owed, copies)
            revs = self._append(changes, copies) if changes else {}
            self._queue(copies, revs)
        finally:
            for copy in copies.values():
                self._kept.discard(copy)
        self._owed = owed

    def _changes(
        self,
        due: dict[str, Stamp | None],
        again: dict[str, Stamp],
        owed: dict[str, Stamp],
        copies: dict[str, Copy],
    ) -> list[tuple[str, str | None, str]]:
        """What the revision is to list: path, pin and reference. ``owed`` is brought up
        to date, and ``copies`` is given what came of copying each registered file."""
        batch = {**again, **due}
        with self._store.read() as db:
            recorded = self._recorded(db, batch)
            registered = {
                row[0]
                for row in db.execute(
                    "SELECT path FROM artifacts WHERE storage = 'project'"
                )
            }
        changes: list[tuple[str, str | None, str]] = []

        def size(path: str) -> tuple[int, str]:
            stamp = due[path]
            return 0 if stamp is None else stamp.size, path

        # What has just changed, registered files first and then by name, so that a
        # burst of other files does not leave them unread; then what is only to be
        # pinned, the newest first, as the likeliest to be the person's and to be
        # answered. Of those that the revision will name, the smallest is read first: a
        # note does not wait behind large files.
        first = sorted(due, key=lambda one: (one not in registered, one))
        order = sorted(first[:REVISION_REF_CAP], key=size)
        order += first[REVISION_REF_CAP:]
        # Read even when the time for reading is up: or smaller files that keep changing
        # could leave a larger one unread for ever.
        longest = min(
            first[:REVISION_REF_CAP],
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
                    if path in registered:  # hashed and copied in one read
                        copies[path] = self._kept.copy(self._reader, path, stamp)
                        version = copies[path].content
                    else:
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
                    if path in registered:
                        copies[path] = Copy(None, stamp.size, why_not="not_read")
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

    def _append(
        self, changes: list[tuple[str, str | None, str]], copies: dict[str, Copy]
    ) -> dict[str, int]:
        """Record what changed, and of each copied file what came of it; one whose copy
        is still to be flushed is listed as ``copying``. Returns the revision of each
        path that was recorded."""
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
                rev = tx.pending_rev()
                for path, version, uri in new:
                    # Without a pin nothing is said to be made: who made the content that
                    # the log has stays. But a file that was gone is there again.
                    made = version is not None or recorded.get(path) == _GONE
                    tx.changed(uri, path, made=("content",) if made else ())
                    if path in copies and version != _GONE:
                        copy = copies[path]
                        if copy.why_not is None:
                            copy = replace(copy, why_not="copying")
                        record(tx.db, "project", path, copy, rev)
        except _NothingNew:
            return {}
        with self._lock:
            for period in self._periods:
                for path, _, uri in new:
                    period.record(path, uri)
        return {path: rev for path, _, _ in new}

    def _queue(self, copies: dict[str, Copy], revs: dict[str, int]) -> None:
        """Take from ``copies`` those that are to be named: of what was just recorded, at
        ``revs``, and of content that the log had already, such as of a file that was
        touched, or that a command recorded while it was read."""
        made = [path for path, copy in copies.items() if copy.why_not is None]
        before = [path for path in made if path not in revs]
        if before:
            with self._store.read() as db:
                recorded = file_contents(db, self._project, before)
                for path in before:
                    last, content = recorded.get(path), copies[path].content
                    if last is None or content is None or last.content != content:
                        continue
                    size = kept_size(db, "project", path, content)
                    if (
                        size is None
                        or not present(self._store.folder, content, size)
                        or not has_version(db, "project", path, content)
                    ):
                        revs[path] = last.rev
        with self._lock:
            for path in made:
                if path in revs:
                    self._unnamed.append((path, copies.pop(path), revs[path]))

    def name_copies(self) -> None:
        """Flush the copies that looks wrote, put them in place and name them. No look and
        no turn waits for it, but for one who asks: a drive can be slow to flush."""
        with self._naming:
            with self._lock:
                waiting, self._unnamed = self._unnamed, []
            flushed: list[tuple[str, Copy, int]] = []
            try:
                # NotNow: no process is asked for a while, so the rest at a later call.
                with suppress(NotNow, Stopped):
                    while waiting and not self._stopping.is_set():
                        path, copy, rev = waiting[0]
                        copy = self._kept.flush(self._flusher, copy)
                        flushed.append((path, copy, rev))
                        del waiting[0]
                if flushed:
                    self._name(flushed)
            except StoreReadOnly:
                pass
            except Exception:
                log.warning(
                    "%s: naming the copies failed", self._store.folder, exc_info=True
                )
                with suppress(Exception):  # else at the next opening
                    self._not_copying(
                        [(path, copy.content) for path, copy, _ in flushed]
                    )
            finally:
                for _, copy, _ in flushed:
                    self._kept.discard(copy)
                with self._lock:
                    self._unnamed[:0] = waiting

    def _give_up_copying(self) -> None:
        """What an earlier watcher left ``copying``, closed or killed before it had named
        it, is not being copied: say so, and :func:`~.snapshots.owed` tries it again."""
        with self._naming:
            with self._lock:
                queued = {(path, copy.content) for path, copy, _ in self._unnamed}
            with self._store.read() as db:
                left = db.execute(
                    "SELECT path, content FROM versions WHERE why_not = 'copying'"
                ).fetchall()
            self._not_copying([(p, c) for p, c in left if (p, c) not in queued])

    def _not_copying(self, versions: list[tuple[str, str | None]]) -> None:
        if not versions:
            return
        with self._store.writing_versions() as db:
            db.executemany(
                "UPDATE versions SET why_not = 'failed' "
                "WHERE path = ? AND content = ? AND why_not = 'copying'",
                versions,
            )

    def _name(self, flushed: list[tuple[str, Copy, int]]) -> None:
        """Put copies in place and write the rows that name them, then make room."""
        with self._kept.lock:
            placed = [(path, self._kept.put(copy), rev) for path, copy, rev in flushed]
            with self._store.writing_versions() as db:
                for path, copy, rev in placed:
                    settle(db, "project", path, copy, rev)
                # Last, once all are named: room is not made from what is about to be.
                gone = make_room(db, self._store.folder)
            self._kept.remove_all(gone)

    def _recorded(
        self, db: sqlite3.Connection, paths: Collection[str]
    ) -> dict[str, str | None]:
        """The content of each path as the log last has it: what a watcher said of the
        path, or the hash of an artifact registered there, whichever is later."""
        found = file_contents(db, self._project, paths)
        return {path: last.content for path, last in found.items()}

    def _uri(self, path: str, version: str | None) -> str | None:
        """A reference to a file of the project, or None for a name that no reference can
        hold: one with a backslash, with a drive letter, or that is not Unicode."""
        try:
            return format_ref(
                ParsedRef(self._project, (Segment("file", path),), version)
            )
        except RefError:
            return None
