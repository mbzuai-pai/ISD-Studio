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
registered there, is not recorded again.

Where the folder does not answer at all (:attr:`~isd_studio.workspace.reader.Reader.silent`),
what changed is listed at once without a pin, and listed again with one, in a later revision,
once it answers. The first :data:`~isd_studio.workspace.store.REVISION_REF_CAP` such files are
remembered for that, while the watcher runs.

The watcher stops by itself, and says nothing, once its store is closed or may no longer be
written.
"""

import logging
import sqlite3
import threading
import time
from collections.abc import Callable, Collection
from collections.abc import Set as AbstractSet
from functools import partial
from pathlib import Path
from typing import Final

from isd_studio.workspace.answering import Unanswered, folder_of
from isd_studio.workspace.reader import NoAnswer, Reader, Stopped
from isd_studio.workspace.scanning import (
    HOLD_SECONDS,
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
        self._stopping = threading.Event()
        self._turn = threading.Lock()  # one look at a time, whoever asks for it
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

    def look(self) -> None:
        """Look now, and return once what had changed by now is recorded. What is still
        being written is waited for :data:`~isd_studio.workspace.scanning.HOLD_SECONDS`,
        to which the time of the looks and of reading what is recorded is added: large
        files take seconds each. It is not for an event loop."""
        until = self._clock() + HOLD_SECONDS
        wanted = self._look_once()
        while wanted and not self._stopping.wait(REST_SECONDS):
            late = self._clock() >= until
            wanted &= self._look_once()
            if late:
                break

    def _run(self) -> None:
        pause = 0.0
        while not self._stopping.wait(pause):
            pause = self._look_and_pace()

    def _look_and_pace(self) -> float:
        """One look, and the pause to make after it. It goes by what the look took, less
        what was spent waiting for answers that never came, which is no work to spread."""
        began, lost = self._clock(), self._reader.lost
        self._look_once()
        return pause_after(self._clock() - began - (self._reader.lost - lost))

    def _look_once(self) -> AbstractSet[str]:
        """One look, and one revision for what is due. Returns the paths still held."""
        with self._turn:
            if self._stopping.is_set():
                return set()
            try:
                if self._store.closed or self._store.read_only_reason is not None:
                    self._stopping.set()
                    self._reader.close()
                    return set()
                # Refused where the folder does not answer. The look itself is not noted
                # as a call there: a long one would count as a folder that does not.
                folder_of(self._store.folder).refuse()
                due = self._tracker.look()
                self._owed = {  # less what is ignored since it was listed
                    path: stamp
                    for path, stamp in self._owed.items()
                    if not self._tracker.ignores(path)
                }
                again = dict(self._owed) if self._reader.ready else {}
                if due or again:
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
            return self._tracker.held

    def _record(self, due: dict[str, Stamp | None], again: dict[str, Stamp]) -> None:
        """Append one revision for the changes that are ``due``, and for those listed before
        without a pin (``again``) that can be pinned now. A file that went away since the
        look, came back or got no answer is taken out of ``due``, for a later look; once
        the folder does not answer at all, what changed is listed without a pin instead."""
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
        # What has just changed, by name; then what is only to be pinned, the newest
        # first, as the likeliest to be the person's and to be answered.
        order = sorted(due) + sorted(
            again.keys() - due.keys(), key=lambda one: -again[one].mtime_ns
        )
        # And last what got no answer before, so that it holds up nothing else.
        for path in sorted(order, key=self._reader.unheard):
            stamp = batch[path]
            version = None if stamp is not None else _GONE
            listed = stamp is not None and owed.get(path) == stamp  # without a pin
            if stamp is None:
                owed.pop(path, None)
            # Only what the revision lists is read.
            elif len(changes) < REVISION_REF_CAP:
                try:
                    version = self._reader.digest(path, stamp)
                    owed.pop(path, None)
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
        return [change for change in changes if change[0] not in back]

    def _append(self, changes: list[tuple[str, str | None, str]]) -> None:
        try:
            with self._store.transaction({"kind": "studio"}, _OPERATION) as tx:
                # A command may have recorded some of it while the files were read.
                pinned = [path for path, version, _ in changes if version is not None]
                recorded = self._recorded(tx.db, pinned)
                new = [
                    (path, uri)
                    for path, version, uri in changes
                    if version is None or recorded.get(path) != version
                ]
                if not new:
                    raise _NothingNew
                for path, uri in new:
                    tx.changed(uri, path, made=("content",))
        except _NothingNew:
            pass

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
