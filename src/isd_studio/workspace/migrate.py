"""Migrating a project of version 1.0 into a project folder (ADR 0003, section 2).

Migration **copies and never moves**: version 1.0's data directory is only read (see
``legacy.py``), so version 1.0 can still open it. A project is built whole in a temporary
folder beside its target, renamed into place, and registered last, so that an interrupted
migration is simply redone.

What is on disk after each step, for a project ``P`` migrated into the folder ``parent``
(``T`` is ``parent/.isd-migrating-<I>-<P>-<random>``, ``I`` being the first eight letters
or digits of this installation's ID, and ``F`` is the final folder):

====  ===============================================  ======================================
Step  What happened                                    A crash here leaves
====  ===============================================  ======================================
1     the lock ``<data>/migration/<P>.lock`` is held    only the empty lock file
2     leftovers of a crashed run are removed           nothing of the person's, only ``T``
3     ``T/.isd/migrating.json`` is written whole and    an unregistered ``T``
      renamed into place, then ``.isd/.gitignore``
4     ``project.json``, with a new UUID                 an unregistered ``T``
5     datasets, records, experiments (one SQLite       the same, a store with no revision
      transaction on ``T``'s own store) and ``data/``
6     ``results/`` (copied from ``artifacts/<P>/``) and the artifact rows
7     one run per job in ``.isd/runs/``
8     the transaction commits: revision 1               the same, with revision 1
9     the store is checkpointed and closed             the same
10    the tree is fsynced                              the same
11    ``T`` is renamed to ``F``, and read back          ``F`` complete, not registered
12    the registry row is written                       a registered project, with a marker
13    ``F/.isd/migrating.json`` is removed             a registered project
====  ===============================================  ======================================

The next run removes a ``T`` it recognises (its name, which holds this installation, and a
marker that names this installation, this data folder and the project). A complete ``F``
that is not registered is found by its ``project.json`` and its marker, which also keeps a
hash of the version 1.0 data it was built from. It is registered only if version 1.0's data
is still that; otherwise the person has gone on in version 1.0 since, the project is built
again beside it, and ``F`` is left exactly as it is, never deleted, with a notice that says
which folder is which. Two data folders of one account may migrate into one parent, each with a
project of the same number, and neither touches the other's folders. A copy of a data folder
carries the installation ID, so the marker also holds a value made once for a data folder,
in ``migration/folder.json``, when the folder first migrates anything, and made anew by a
copy of it.
Nothing is deleted that migration did not make, and a folder with a name migration might
have chosen that holds something else is left alone: another name is chosen.

**Being killed at any point.** The marker is written whole (a temporary name inside ``T``,
renamed) before anything else is in ``T`` but ``.isd/``, and a ``T`` is removed by taking
everything but the marker first, then the marker, then the folders. So a kill leaves either
a ``T`` with a marker, or one that holds nothing but what migration writes before the marker
(an empty folder, ``.isd/.gitignore``, a marker that is empty or partial): all of which are
recognised.

**What is not read.** A v1 service writes while it runs, so migration refuses to start,
and checks again before the rename, while a record of a running service without the
``workspace`` generation field exists (``service_secret.running_services``: the program on
its port proves that it knows the record's secret). A service that starts and stops during
the build is seen by neither check, so a digest of the project in version 1.0
(``LegacyReader.digest``) is taken before the build and again before the rename, and a
difference means ``T`` is removed and built again, three more times at most. A project with a
job that is queued or running in a service that is running is not migrated
(``JobStillRunning``).

**Callers.** Within one process a second caller waits on a lock of the project and then finds
it registered; across processes the wait on the file lock is limited and ends in
``MigrationInProgress``, which says to try again. Every other error that leaves ``migrate``
is a ``MigrationError`` too, with the original as its cause.

**What stays behind.** Everything in version 1.0's data directory: its tables, its job
queue and the files under ``artifacts/``. The data-directory copies of probes and reports
remain where the stored job results point.
"""

import contextlib
import csv
import errno
import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import sqlite3
import stat
import threading
import uuid as uuidlib
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any, Final

from isd_studio import service_secret
from isd_studio.paths import data_directory
from isd_studio.service_secret import RecordedService
from isd_studio.workspace.datafiles import dataset_file, hash_file
from isd_studio.workspace.hazard import Hazard, detect, uses_network_journal
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.installation import installation_id
from isd_studio.workspace.legacy import (
    LegacyError,
    LegacyJob,
    LegacyProject,
    LegacyReader,
    copy_folder_prefix,
)
from isd_studio.workspace.lock import FileLock, LockUnavailable, OwnerLock
from isd_studio.workspace.projectfile import (
    ISD_FOLDER,
    ProjectFileError,
    create_layout,
    read_info,
    write_info,
)
from isd_studio.workspace.projects import folder_name, ready_projects_folder
from isd_studio.workspace.registry import (
    Entry,
    Registry,
    RegistryBusy,
    RegistryError,
    RegistryReadOnly,
    UnknownProject,
    inside_data_folder,
    is_studio_database,
)
from isd_studio.workspace.store import (
    Aspect,
    ProjectStore,
    StoreError,
    Transaction,
    peek,
)
from isd_studio.workspace.words import Notice, Said

__all__ = [
    "STEPS",
    "JobStillRunning",
    "Migrated",
    "MigrationError",
    "MigrationInProgress",
    "Migrator",
    "ServiceRunning",
]

log = logging.getLogger(__name__)

STEPS: Final = (
    "locked",
    "cleaned",
    "folder_made",
    "identified",
    "data_written",
    "results_copied",
    "runs_written",
    "store_committed",
    "store_closed",
    "synced",
    "renamed",
    "registered",
    "marker_removed",
)
"""The points at which :class:`Migrator` calls its hook, in the order it reaches them."""

LOCK_FOLDER: Final = "migration"
MARKER: Final = "migrating.json"
FOLDER_VALUE: Final = "folder.json"  # in ``LOCK_FOLDER``
_FOLDER_LOCK: Final = "folder.lock"
_SQLITE_FULL: Final = 13
_SQLITE_BUSY: Final = 5
_SQLITE_LOCKED: Final = 6
_TEMPORARY = re.compile(r"\.isd-migrating-([0-9a-z]{8})-(\d+)-[0-9a-f]{12}")
_BEFORE_THE_MARKER = frozenset({".isd/.gitignore", ".isd/migrating.json"})
"""The files a ``T`` may hold when it has no readable marker: what migration writes before
the marker is whole (``.gitignore`` of an older order, a marker that is empty or partial)."""
_MARKER_PART = MARKER + ".part"
_COPY_BLOCK: Final = 1 << 20
_STUDIO: Final = {"kind": "studio"}
_UNKNOWN: Final = {"kind": "unknown"}
"""Version 1.0 did not record who started a job."""
RUNTIME_STOPPED: Final = "Runtime stopped before completion"
"""What version 1.0's own recovery writes for a job whose process is gone."""
_CANDIDATES: Final = 99
_REBUILDS: Final = 3
"""How many times a project is built again when version 1.0's data changes meanwhile."""


def installation_tag(installation: str) -> str:
    """The first eight letters or digits of an installation's ID: what a temporary folder's
    name says about whose it is, so that two installations that migrate into one parent never
    take each other's for their own."""
    letters = re.sub(r"[^0-9a-z]", "", installation.lower())
    return (letters + "0" * 8)[:8]


def temporary_name(installation: str, project_id: int, token: str) -> str:
    return f".isd-migrating-{installation_tag(installation)}-{project_id}-{token}"


class MigrationError(Said, RuntimeError):
    """A project could not be migrated. Version 1.0's data is as it was.

    ``code`` says why, and the text is the sentence for the person (``words.py``);
    ``detail`` is what the system or the data said, for the log.
    """


class MigrationInProgress(MigrationError):
    """Another *process* is migrating this project and had not finished when the wait ran
    out. Nothing is wrong and nothing was changed: the call can be made again, and a route
    answers it with "try again" (``503`` and ``Retry-After``), not with the refusal that a
    permanent :class:`MigrationError` is."""


class JobStillRunning(MigrationError):
    """A job of the project is queued or running in a Studio service that is running. A run
    is the record of a job that has ended, so the project waits for it: use it again when it
    has."""


class ServiceRunning(MigrationError):
    """A service of version 1.0 is running on the data directory, or may be."""


@dataclass(frozen=True, slots=True)
class Migrated:
    """The outcome of :meth:`Migrator.migrate`."""

    entry: Entry
    created: bool
    """False when the project was already migrated and nothing was built now."""
    warnings: list[Notice] = field(default_factory=list)
    """What the person should be told: files that were not copied, artifacts that are
    missing. Nothing in them is lost: the files stay in version 1.0's data directory."""


@dataclass(slots=True)
class _Built:
    uuid: str
    lineage: str


_PROCESS_LOCKS: dict[tuple[str, int], threading.Lock] = {}
_PROCESS_GUARD = threading.Lock()


def _reset_process_locks() -> None:
    """A forked child starts with none: a lock another thread held at the fork would stay
    held in the child for good."""
    global _PROCESS_GUARD
    _PROCESS_GUARD = threading.Lock()
    _PROCESS_LOCKS.clear()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_reset_process_locks)


def _process_lock(data_dir: Path, project_id: int) -> threading.Lock:
    """The lock that makes callers in this process migrate one project one at a time. A
    second caller waits as long as the first takes, then finds the project registered; only
    another process, which the file lock keeps out, is waited for a limited time."""
    with _PROCESS_GUARD:
        return _PROCESS_LOCKS.setdefault(
            (str(data_dir.resolve()), project_id), threading.Lock()
        )


class Migrator:
    """Migrates the projects of one version 1.0 data directory, one at a time."""

    def __init__(
        self,
        data_dir: Path,
        *,
        installation: str | None = None,
        registry: Registry | None = None,
        detector: Callable[[Path], list[Hazard]] = detect,
        hook: Callable[[str], None] | None = None,
        services: Callable[[], list[RecordedService]] | None = None,
        answers: Callable[[int, str | None], bool] | None = None,
        wait: float = 60.0,
    ) -> None:
        self.data_dir = data_dir
        self.reader = LegacyReader(data_dir)
        self.registry = registry or Registry(data_dir)
        self.installation = installation or installation_id(data_dir)
        self._detect = detector
        self._hook = hook
        self._services = services
        self._answers = answers
        self._wait = wait
        self._value = ""  # the data folder's own, read before anything is compared

    # Finding what is left ------------------------------------------------------------

    def pending(self) -> list[int]:
        """The projects version 1.0 has that are not registered yet, by integer."""
        return [
            number
            for number in self.reader.project_ids()
            if self.registry.entry(number) is None
        ]

    # Migrating -----------------------------------------------------------------------

    def migrate(
        self, project_id: int, parent: Path, *, make_parent: bool = False
    ) -> Migrated:
        """Migrate a project into a new folder in ``parent``, or return what was done.

        ``parent`` is there already, unless ``make_parent`` says that it is Studio's default
        folder, which is made. One that was chosen and is missing raises
        :class:`~isd_studio.workspace.projects.ProjectsFolderMissing`.

        Safe to call again, and from several processes: a second caller waits for the
        first and finds the project registered.

        Whatever else goes wrong with the project, the data directory, the registry or the
        disk leaves as a :class:`MigrationError` with its cause (``__cause__``) and a
        sentence that says what to do; an unknown project is :class:`UnknownProject`. An
        error in the program itself is not caught.
        """
        name = ""
        try:
            name = self.registry.v1_project(project_id) or ""
            return self._run(project_id, parent, make_parent)
        except (MigrationError, UnknownProject):
            raise
        except (
            LegacyError,
            OSError,
            ProjectFileError,
            StoreError,
            RegistryBusy,
            RegistryError,
            sqlite3.Error,
            ValueError,
        ) as exc:
            log.warning("Project %s was not migrated", project_id, exc_info=True)
            raise _refusal(
                exc, name or f"project {project_id}", parent, self.data_dir
            ) from exc

    def _run(self, project_id: int, parent: Path, make_parent: bool) -> Migrated:
        existing = self.registry.entry(project_id)
        if existing is not None:
            return Migrated(existing, False)
        name = self.registry.v1_project(project_id)
        if name is None:
            raise UnknownProject(project_id)
        if inside_data_folder(parent, self.data_dir):
            raise MigrationError(
                "parent_inside_data", name=name, folder=parent, data=self.data_dir
            )
        self._refuse_while_v1_runs(name)
        with _process_lock(self.data_dir, project_id):
            return self._migrate_alone(project_id, name, parent, make_parent)

    def _migrate_alone(
        self, project_id: int, name: str, parent: Path, make_parent: bool
    ) -> Migrated:
        existing = self.registry.entry(project_id)
        if existing is not None:  # the caller of this process that held the lock did it
            return Migrated(existing, False)
        lock = FileLock(self.data_dir / LOCK_FOLDER / f"{project_id}.lock")
        try:
            lock.acquire(timeout=self._wait)
        except TimeoutError as exc:
            raise MigrationInProgress(
                "migration_in_progress",
                name=name,
                detail=f"waited {self._wait:g} s for {lock.path}",
            ) from exc
        try:
            existing = self.registry.entry(project_id)
            if existing is not None:  # the one that held the lock did it
                return Migrated(existing, False)
            self._value = _data_folder_value(self.data_dir, self._wait, name)
            self._step("locked")
            warnings: list[Notice] = []
            return self._migrate(
                project_id, name, parent.expanduser(), make_parent, warnings
            )
        finally:
            lock.release()

    def _migrate(
        self,
        project_id: int,
        name: str,
        parent: Path,
        make_parent: bool,
        warnings: list[Notice],
    ) -> Migrated:
        parent = parent.resolve()
        ready_projects_folder(parent, name=name, make=make_parent)
        self._remove_copies(project_id)
        self._remove_stale(parent, project_id, name, warnings)
        self._step("cleaned")
        found, older = self._complete_folder(parent, project_id, name)
        if found is None:
            made, folder = self._build_and_place(project_id, name, parent, warnings)
            found = folder, made.uuid, made.lineage, 1
            built = True
        else:
            built = False
        folder, project_uuid, lineage, rev = found
        try:  # from here the folder is in place, and a refusal has to say so
            if built:
                self._step("renamed")
                _read_back(folder, project_uuid, name)
            entry = self.registry.adopt(project_id, project_uuid, folder, lineage, rev)
        except (OSError, RegistryBusy, RegistryError, sqlite3.Error) as exc:
            if isinstance(exc, RegistryReadOnly):
                raise  # its own sentence says nothing about what was or was not done
            log.warning("Project %s is not registered", project_id, exc_info=True)
            raise _not_registered(exc, name, folder, self.data_dir) from exc
        self._step("registered")
        _drop_marker(folder)  # it has said whose the folder is until the row does
        self._step("marker_removed")
        for path in older:
            notice = Notice("migration_older_copy", name=name, path=path)
            log.warning("%s", notice)  # version 1.0's answers have no place for it
            warnings.append(notice)
        for warning in warnings:  # they are about the project, which now has its folder
            warning.folder = entry.folder
        return Migrated(entry, True, warnings)

    def _build_and_place(
        self, project_id: int, name: str, parent: Path, warnings: list[Notice]
    ) -> tuple[_Built, Path]:
        """Build the project in a temporary folder and rename it into place, building again
        (up to ``_REBUILDS`` times) if version 1.0's data changed while it was built.

        A Studio of version 1.0 that starts and stops during a build is seen by neither
        check of the service records, and the build can take as long as the project is big.
        So a cheap digest of the project (see :meth:`LegacyReader.digest`) is taken before
        the build and again before the rename, and a difference means that what was copied is
        not what version 1.0 has: the folder is removed and made again.
        """
        for _ in range(_REBUILDS + 1):
            # The digest first: a job that appears after the next line's look makes
            # what is copied differ from it, and the project is built again.
            before = self.reader.digest(project_id)
            self._refuse_while_a_job_runs(project_id, name)
            temp = parent / temporary_name(
                self.installation, project_id, secrets.token_hex(6)
            )
            built: list[Notice] = []
            try:
                made = self._build(
                    temp, project_id, name, parent, _hashed(before), built
                )
                self._refuse_while_v1_runs(name)  # one may have started meanwhile
                unchanged = self.reader.digest(project_id) == before
                folder = (
                    self._place(temp, parent, name, project_id) if unchanged else None
                )
            except Exception:
                self._discard(temp, project_id)
                raise
            if folder is not None:
                warnings.extend(built)
                return made, folder
            self._discard(temp, project_id)
        raise ServiceRunning(
            "migration_v1_writing",
            name=name,
            detail=f"the data kept changing while it was copied ({_REBUILDS + 1} times)",
        )

    def _step(self, name: str) -> None:
        if self._hook is not None:
            self._hook(name)

    def _refuse_while_a_job_runs(self, project_id: int, name: str) -> None:
        """A job that is queued or running in a Studio service has no run to be copied into
        yet: it would be frozen as running for good.

        Version 1.0 makes jobs only in its service, so the owner of a job is the process of
        one, and the job is live when that service is (see ``running_services``). Any other
        is what version 1.0's own recovery calls failed, and is copied so: that a process
        has the owner's ID proves nothing, because IDs are reused.
        """
        unfinished = [
            job
            for job in self.reader.jobs(project_id)
            if job.status in ("queued", "running")
        ]
        if not unfinished:
            return
        live = {service.pid for service in self._running(name)}
        for job in unfinished:
            if job.owner in live:
                raise JobStillRunning(
                    "migration_job_running",
                    name=name,
                    detail=f"job {job.id} ({job.operation}) is {job.status}",
                    job=job.id,
                    status=job.status,
                    pid=job.owner,
                )

    # Version 1.0 services ------------------------------------------------------------

    def _running(self, name: str) -> list[RecordedService]:
        """The services that are running on the data folder."""
        if self._services is not None:
            return self._services()
        if data_directory().resolve() != self.data_dir.resolve():
            raise MigrationError(
                "migration_services_unknown",
                name=name,
                detail="service records are read from the data folder of this process",
                data=self.data_dir,
            )
        return service_secret.running_services(
            self._answers or service_secret.studio_answers
        )

    def _refuse_while_v1_runs(self, name: str) -> None:
        for service in self._running(name):
            if service.pid is None:
                # A record that cannot be read, with a Studio answering on its port.
                raise ServiceRunning(
                    "migration_record_unreadable",
                    name=name,
                    path=self.data_dir / "run" / service.name,
                )
            if service.workspace is None:
                raise ServiceRunning(
                    "migration_v1_running",
                    name=name,
                    path=self.data_dir / "run" / service.name,
                )

    # Recognising what an earlier run left --------------------------------------------

    @staticmethod
    def _candidates(name: str, project_id: int) -> Iterator[str]:
        base = folder_name(name)
        yield base
        yield f"{base} ({project_id})"
        for number in range(2, _CANDIDATES):
            yield f"{base} ({project_id}) {number}"

    def _complete_folder(
        self, parent: Path, project_id: int, name: str
    ) -> tuple[tuple[Path, str, str, int] | None, list[Path]]:
        """A finished folder of this project that only lacks its registry row, and was built
        from what version 1.0 has now; and the finished ones built from older data, which
        are left as they are."""
        source = _hashed(self.reader.digest(project_id))
        found: tuple[Path, str, str, int] | None = None
        older: list[Path] = []
        for candidate in self._candidates(name, project_id):
            folder = parent / candidate
            if not os.path.lexists(folder):
                continue
            try:
                info = read_info(folder)
                store = peek(folder)
                marker = _read_marker(folder)
            except (ProjectFileError, StoreError, OSError, ValueError):
                log.info("%s is not a project of this installation: left alone", folder)
                continue
            if (
                info is not None
                and store is not None
                and store.rev >= 1
                and info.legacy_id == project_id
                and info.installation == self.installation
                and self._made_here(marker, project_id)
                and self.registry.by_uuid(info.uuid) is None
                # The list gives this path to another project: it could not be registered.
                and self.registry.by_folder(folder) is None
            ):
                assert isinstance(marker, dict)  # ``_made_here`` says so
                if marker.get("source") != source:
                    older.append(folder)
                elif found is None:
                    found = folder, info.uuid, store.lineage, store.rev
        return found, older

    def _remove_stale(
        self, parent: Path, project_id: int, name: str, warnings: list[Notice]
    ) -> None:
        """Remove temporary folders of this project that a crashed run left."""
        for path in sorted(parent.iterdir()):
            found = _TEMPORARY.fullmatch(path.name)
            if (
                found is None
                or found.group(1) != installation_tag(self.installation)
                or int(found.group(2)) != project_id
            ):
                continue  # not this installation's, or another project's
            if not self._ours(path, project_id):
                warnings.append(Notice("migration_left_alone", name=name, path=path))
                continue
            _remove_temporary(path)

    def _remove_copies(self, project_id: int) -> None:
        """Remove the private copies of this project's rows that a killed run left in the
        data folder (``migration/read-<project>-…``). The project's lock is held."""
        scratch = self.data_dir / LOCK_FOLDER
        prefix = copy_folder_prefix(project_id)
        try:
            leftovers = [p for p in scratch.iterdir() if p.name.startswith(prefix)]
        except OSError:
            return
        for path in leftovers:
            shutil.rmtree(path, ignore_errors=True)

    def _made_here(self, marker: object, project_id: int) -> bool:
        """Whether a marker says that this data folder made the folder for this project.

        The installation ID alone does not: a copy of a data folder carries it, and its
        migrations would take the original's folders for their own.
        """
        return (
            isinstance(marker, dict)
            and marker.get("legacy_id") == project_id
            and marker.get("installation") == self.installation
            and marker.get("data_folder") == self._value
        )

    def _ours(self, path: Path, project_id: int) -> bool:
        """Whether ``path`` is a temporary folder this data folder made for this project:
        its marker says so, or it has no marker that can be read and holds nothing but what
        is written before the marker (a kill at any point leaves one or the other)."""
        try:
            if not stat.S_ISDIR(path.lstat().st_mode):
                return False
            marker = _read_marker(path)
            if isinstance(marker, dict):
                return self._made_here(marker, project_id)
            return _holds_only_what_precedes_the_marker(path)
        except (OSError, ValueError):
            return False

    def _discard(self, temp: Path, project_id: int) -> None:
        """Remove the folder this run made, when it failed and it is still there."""
        try:
            if temp.exists() and self._ours(temp, project_id):
                _remove_temporary(temp)
        except OSError:
            log.warning("Could not remove %s; the next run does", temp, exc_info=True)

    # Building ------------------------------------------------------------------------

    def _build(
        self,
        temp: Path,
        project_id: int,
        name: str,
        parent: Path,
        source: str,
        warnings: list[Notice],
    ) -> _Built:
        temp.mkdir()
        isd = temp / ISD_FOLDER
        isd.mkdir()
        # The marker first, and whole or not there: written under another name and renamed,
        # so that a kill leaves no folder that is ours and cannot be told so.
        part = isd / _MARKER_PART
        with part.open("x", encoding="utf-8") as stream:
            json.dump(
                {
                    "legacy_id": project_id,
                    "installation": self.installation,
                    "data_folder": self._value,
                    "source": source,  # of version 1.0's data, as it was before the build
                    "pid": os.getpid(),
                },
                stream,
            )
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(part, isd / MARKER)
        _sync_folder(isd)
        create_layout(temp)
        self._step("folder_made")
        project_uuid = str(uuidlib.uuid4())
        write_info(
            temp,
            uuid=project_uuid,
            name=name,
            installation=self.installation,
            legacy_id=project_id,
        )
        self._step("identified")
        owner = OwnerLock(temp)
        owner.acquire()
        try:
            store = ProjectStore.open_owner(
                temp, owner, network=uses_network_journal(self._detect(parent))
            )
            try:
                lineage = store.lineage
                with store.transaction(_STUDIO, "projects.migrate") as tx:
                    self._fill(tx, temp, project_id, project_uuid, lineage, warnings)
                self._step("store_committed")
            finally:
                store.close()
        except sqlite3.Error as exc:
            if _database_full(
                exc
            ):  # SQLite's error does not say which disk; this one is
                raise OSError(
                    errno.ENOSPC, os.strerror(errno.ENOSPC), str(temp)
                ) from exc
            raise
        finally:
            owner.release()
        self._step("store_closed")
        _sync_tree(temp)
        self._step("synced")
        return _Built(project_uuid, lineage)

    def _fill(
        self,
        tx: Transaction,
        temp: Path,
        project_id: int,
        project_uuid: str,
        lineage: str,
        warnings: list[Notice],
    ) -> None:
        refs: list[tuple[str, str, tuple[Aspect, ...]]] = []
        base = f"isd://{project_uuid}"
        db = tx.db
        with self.reader.read(project_id, self.data_dir / LOCK_FOLDER) as view:
            # What is read now is a private copy: version 1.0's file is not locked, and a
            # dataset is read one record at a time, whatever its size.
            project = view.project
            _check(project)
            self._require_room(temp, view.copy_bytes, project_id, project.name)
            for dataset in project.datasets:
                version = _fingerprint(view.records_by_id(dataset.id))
                file = dataset_file(dataset.id, dataset.name)
                db.execute(
                    "INSERT INTO datasets(id, name, source, version, file, created) "
                    "VALUES (?, ?, ?, ?, ?, NULL)",
                    (dataset.id, dataset.name, dataset.source, version, file),
                )
                _write_dataset(db, temp / file, dataset.id, view.records(dataset.id))
                refs.append(
                    (
                        f"{base}/dataset/{dataset.id}?v={version}",
                        dataset.name,
                        ("content", "label"),
                    )
                )
            for experiment in project.experiments:
                db.execute(
                    "INSERT INTO experiments(id, dataset_id, name, created) "
                    "VALUES (?, ?, ?, NULL)",
                    (experiment.id, experiment.dataset_id, experiment.name),
                )
                refs.append(
                    (
                        f"{base}/experiment/{experiment.id}?v=r1.{lineage}",
                        experiment.name,
                        ("details", "label"),
                    )
                )
        self._step("data_written")
        copied = _copy_results(
            self.reader.artifact_folder(project_id), temp, project.name, warnings
        )
        for artifact in project.artifacts:
            storage, path, state, digest = _classify(
                artifact.path,
                self.reader.artifact_folder(project_id),
                project_id,
                copied,
                self.data_dir,
            )
            if state == "missing":
                warnings.append(
                    Notice(
                        "migration_artifact_missing",
                        name=project.name,
                        artifact=artifact.name,
                        path=artifact.path,
                    )
                )
            db.execute(
                "INSERT INTO artifacts(id, experiment_id, name, kind, path, storage, "
                "state, hash, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)",
                (
                    artifact.id,
                    artifact.experiment_id,
                    artifact.name,
                    artifact.kind,
                    path,
                    storage,
                    state,
                    digest,
                ),
            )
            pin = "" if digest is None else f"?v={digest}"
            refs.append(
                (
                    f"{base}/artifact/{artifact.id}{pin}",
                    artifact.name,
                    ("content", "details", "label"),
                )
            )
        self._step("results_copied")
        for job in self.reader.jobs(project_id):
            run_id = self._write_run(temp, job)
            # A run never changes, and its own file says who made it: no aspect.
            refs.append((f"{base}/run/{run_id}", f"{job.operation} (job {job.id})", ()))
        self._step("runs_written")
        for uri, label, made in refs:
            tx.changed(uri, label, made=made)

    def _require_room(
        self, temp: Path, copy_bytes: int, project_id: int, name: str
    ) -> None:
        """Refuse before building when the folder cannot hold what is about to be written.

        The new store's log and the store itself, and the CSVs, are each about as large as
        the private copy of the records (measured: a 415 MB file of version 1.0 left a 416 MB
        log, a 415 MB store and the CSVs), and the artifacts are copied whole.
        """
        needed = 3 * copy_bytes + _tree_bytes(self.reader.artifact_folder(project_id))
        try:
            free = shutil.disk_usage(temp).free
        except OSError:
            return  # not asked: the writes say when there is no room
        if free < needed:
            raise MigrationError(
                "migration_needs_room",
                name=name,
                folder=temp.parent,
                needed=_megabytes(needed),
                free=_megabytes(free),
            )

    def _write_run(self, temp: Path, job: LegacyJob) -> str:
        """The run of one version 1.0 job: its parameters and what it produced."""
        status, error = job.status, job.error
        if status in ("queued", "running"):  # no running service holds it (see above)
            status, error = "failed", RUNTIME_STOPPED  # as version 1.0 recovers it
        run_id = new_ulid()
        folder = temp / ISD_FOLDER / "runs" / run_id
        folder.mkdir(parents=True)
        result: str | None
        if job.result is not None:
            result = (
                job.result if _is_json(job.result) else json.dumps({"text": job.result})
            )
        elif error is not None:
            result = json.dumps({"error": error}, ensure_ascii=False)
        else:
            result = None
        document: dict[str, Any] = {
            "id": run_id,
            "kind": "job",
            "replayable": True,
            "actor": _UNKNOWN,
            "job": job.id,
            "operation": job.operation,
            "status": status,
            "progress": job.progress,
            "message": job.message,
            "started": None,
            "finished": None,
            "inputs": [],
            "models": [],
            "config": {
                "parameters": _parse(job.parameters),
                "device": job.device,
            },
            "code": [],
            "result": None if result is None else "result.json",
            "logs": [],
            "events": None,
            "outputs": [],
        }
        if result is not None:
            (folder / "result.json").write_text(result, encoding="utf-8")
        (folder / "run.json").write_text(
            json.dumps(document, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        return run_id

    # Placing -------------------------------------------------------------------------

    def _place(self, temp: Path, parent: Path, name: str, project_id: int) -> Path:
        """Rename the finished folder to the first name that is free, on the disk and in
        the list (see :meth:`Registry.free_folders`)."""
        candidates = self._candidates(name, project_id)
        for folder in self.registry.free_folders(parent, candidates):
            try:
                os.rename(temp, folder)
            except OSError as exc:
                if exc.errno in (errno.EEXIST, errno.ENOTEMPTY, errno.ENOTDIR):
                    continue  # taken in the meantime
                raise
            _sync_folder(parent)
            return folder
        raise MigrationError("no_new_folder", name=name, folder=parent)


# Helpers -----------------------------------------------------------------------------


def _check(project: LegacyProject) -> None:
    """Refuse data that cannot be put into a project whole, naming what is wrong."""
    datasets = {dataset.id for dataset in project.datasets}
    experiments = {experiment.id for experiment in project.experiments}
    for experiment in project.experiments:
        if experiment.dataset_id not in datasets:
            raise MigrationError(
                "migration_dataset_missing",
                name=project.name,
                experiment=experiment.id,
                dataset=experiment.dataset_id,
            )
    for artifact in project.artifacts:
        if artifact.experiment_id not in experiments:
            raise MigrationError(
                "migration_experiment_missing",
                name=project.name,
                artifact=artifact.id,
                experiment=artifact.experiment_id,
            )


def _fingerprint(rows: Iterable[Any]) -> str:
    """The fingerprint of a dataset whose records come in the order of their ``id``: what
    ``isd_studio.bench.dataset_fingerprint`` gives for any order of the same records, taken
    one record at a time (that function sorts a list, which holds the whole dataset; a
    million records took 1.4 GB). A test holds the two to the same answer."""
    digest = hashlib.sha256()
    for row in rows:
        fields = [row["id"], row["sequence"], row["target"], row["group"], row["split"]]
        digest.update(
            json.dumps(fields, ensure_ascii=False, separators=(",", ":")).encode(
                "utf-8"
            )
            + b"\n"
        )
    return "sha256:" + digest.hexdigest()


def _write_dataset(db: Any, path: Path, dataset_id: int, rows: Iterable[Any]) -> None:
    """Write a dataset's CSV and its rows of the store, in one pass over ``rows``."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(["id", "sequence", "target", "group", "split"])

        def inserts() -> Iterator[tuple[Any, ...]]:
            for row in rows:
                writer.writerow(
                    [
                        "" if row[key] is None else row[key]
                        for key in ("id", "sequence", "target", "group", "split")
                    ]
                )
                yield (
                    dataset_id,
                    row["position"],
                    row["id"],
                    row["sequence"],
                    row["target"],
                    row["group"],
                    row["split"],
                )

        db.executemany(
            "INSERT INTO records(dataset_id, position, id, sequence, target, "
            '"group", split) VALUES (?, ?, ?, ?, ?, ?, ?)',
            inserts(),
        )


class _Unreadable(Exception):
    """A file of version 1.0 that cannot be read. It is a warning, not a failure: the file
    stays where it is and the artifact is marked missing. A *target* that cannot be written
    is never this: it stops the migration, because every file after it would fail too and
    a project with files silently left out is not the project."""


def _copy_results(
    source: Path, temp: Path, name: str, warnings: list[Notice]
) -> dict[str, str | None]:
    """Copy ``artifacts/<project>/`` into ``results/``; return what arrived.

    The result maps each copied path, relative to the folder and with ``/``, to the
    SHA-256 of a file, or to None for a folder. Links and special files are not copied
    and are listed in ``warnings``: following a link could leave the folder. So is a file
    or folder of version 1.0 that cannot be read or listed. An error on the target (no
    room, a disk that cannot be written) is raised.
    """
    copied: dict[str, str | None] = {}
    results = temp / "results"
    results.mkdir(exist_ok=True)
    try:
        top = source.lstat()
    except FileNotFoundError:
        return copied
    if not stat.S_ISDIR(top.st_mode):
        warnings.append(Notice("migration_not_a_folder", name=name, path=source))
        return copied

    def not_listed(exc: OSError) -> None:
        warnings.append(
            Notice(
                "migration_not_listed",
                name=name,
                path=exc.filename,
                detail=str(exc),
            )
        )

    for current, folders, files in os.walk(
        source, followlinks=False, onerror=not_listed
    ):
        here = Path(current)
        relative = here.relative_to(source)
        for entry in sorted(folders):
            path = here / entry
            if path.is_symlink():
                warnings.append(
                    Notice("migration_link_not_copied", name=name, path=path)
                )
                folders.remove(entry)
                continue
            (results / relative / entry).mkdir(parents=True, exist_ok=True)
            copied[(relative / entry).as_posix()] = None
        for entry in sorted(files):
            path = here / entry
            target = results / relative / entry
            try:
                try:
                    mode = path.lstat().st_mode
                except OSError as exc:
                    raise _Unreadable(str(exc)) from exc
                if not stat.S_ISREG(mode):
                    warnings.append(
                        Notice(
                            "migration_link_not_copied"
                            if stat.S_ISLNK(mode)
                            else "migration_special_not_copied",
                            name=name,
                            path=path,
                        )
                    )
                    continue
                digest = _copy_hashed(path, target)
            except _Unreadable as exc:
                warnings.append(
                    Notice(
                        "migration_file_unreadable",
                        name=name,
                        path=path,
                        detail=str(exc),
                    )
                )
                target.unlink(missing_ok=True)
                continue
            copied[(relative / entry).as_posix()] = digest
    return copied


def _copy_hashed(source: Path, target: Path) -> str:
    """Copy a file and return its hash. An error reading ``source`` is :class:`_Unreadable`;
    any other (the target cannot be made or written, its times cannot be set) is the
    ``OSError`` itself."""
    digest = hashlib.sha256()
    try:
        reading = source.open("rb")
    except OSError as exc:
        raise _Unreadable(str(exc)) from exc
    with reading:
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as writing:
            while True:
                try:
                    block = reading.read(_COPY_BLOCK)
                except OSError as exc:
                    raise _Unreadable(str(exc)) from exc
                if not block:
                    break
                digest.update(block)
                writing.write(block)
    try:
        info = source.stat()
    except OSError as exc:
        raise _Unreadable(str(exc)) from exc
    os.utime(target, ns=(info.st_atime_ns, info.st_mtime_ns))
    return "sha256:" + digest.hexdigest()


def _tree_bytes(folder: Path) -> int:
    """The sizes of the regular files under ``folder``, without following links."""
    total = 0
    for current, _folders, files in os.walk(folder, followlinks=False):
        for name in files:
            try:
                status = (Path(current) / name).lstat()
            except OSError:
                continue
            if stat.S_ISREG(status.st_mode):
                total += status.st_size
    return total


def _megabytes(size: int) -> str:
    return f"{size / 1e6:,.0f} MB" if size >= 1e6 else f"{size / 1e3:,.0f} kB"


def _database_full(exc: BaseException) -> bool:
    """Whether SQLite says that a database could not grow: a full disk, to it."""
    code = getattr(exc, "sqlite_errorcode", None) or 0
    return isinstance(exc, sqlite3.Error) and code & 0xFF == _SQLITE_FULL


def _database_busy(exc: BaseException | None) -> bool:
    """Whether SQLite says that someone else is using the database."""
    code = getattr(exc, "sqlite_errorcode", None) or 0
    return isinstance(exc, sqlite3.Error) and code & 0xFF in (
        _SQLITE_BUSY,
        _SQLITE_LOCKED,
    )


def _refusal(
    exc: BaseException, name: str, parent: Path, data_dir: Path
) -> MigrationError:
    """The refusal to give for a failure that nothing above has worded: the sentence that
    says what to do, with the failure's own text as its ``detail``."""
    detail = str(exc)
    if isinstance(exc, RegistryBusy):
        return MigrationError(
            "migration_database_busy", name=name, detail=exc.detail or detail
        )
    if isinstance(exc, Said):  # worded already, a lock file of Studio's own for one
        return MigrationError(
            exc.code,
            name=exc.name,
            folder=exc.folder,
            detail=exc.detail or detail,
            **exc.fields,
        )
    if isinstance(exc, LockUnavailable):  # the data folder's file system has no locks
        return MigrationError("migration_no_locks", name=name, detail=detail)
    if isinstance(exc, RegistryReadOnly):
        return MigrationError("registry_newer", name=name, detail=detail)
    if isinstance(exc, sqlite3.OperationalError) and "locked" in detail.lower():
        return MigrationError("migration_database_busy", name=name, detail=detail)
    if _database_full(exc):  # the new project's is not here: the registry's, then
        return MigrationError(
            "migration_data_full", name=name, detail=detail, data=data_dir
        )
    if isinstance(exc, LegacyError):
        # A database that someone else is in is not one that needs a backup.
        return MigrationError(
            "migration_v1_busy"
            if _database_busy(exc.__cause__)
            else "migration_v1_unreadable",
            name=name,
            detail=detail,
        )
    if isinstance(exc, OSError):
        where = Path(exc.filename or parent)
        ours = where.is_relative_to(data_dir)
        if exc.errno in (errno.ENOSPC, errno.EDQUOT):
            if ours:
                return MigrationError(
                    "migration_data_full", name=name, detail=detail, data=data_dir
                )
            return MigrationError(
                "migration_no_space", name=name, folder=parent, detail=detail
            )
        if exc.errno in (errno.EROFS, errno.EACCES, errno.EPERM):
            return MigrationError(
                "migration_data_unwritable" if ours else "migration_unwritable",
                name=name,
                detail=detail,
                path=where,
            )
    if isinstance(exc, FileExistsError | NotADirectoryError):
        for part in (parent, *parent.parents):
            if part.exists() and not part.is_dir():
                return MigrationError(
                    "migration_folder_is_a_file", name=name, detail=detail, path=part
                )
    return MigrationError("migration_failed", name=name, folder=parent, detail=detail)


def _not_registered(
    exc: BaseException, name: str, folder: Path, data_dir: Path
) -> MigrationError:
    """The refusal once the project's folder is in place and the list does not name it."""
    detail = str(exc)
    if isinstance(exc, RegistryBusy) or (
        isinstance(exc, sqlite3.OperationalError) and "locked" in detail.lower()
    ):
        code = "migration_unregistered_busy"
        detail = getattr(exc, "detail", None) or detail
    elif _database_full(exc) or getattr(exc, "errno", None) in (
        errno.ENOSPC,
        errno.EDQUOT,
    ):
        code = "migration_unregistered_full"
    else:
        code = "migration_unregistered"
    return MigrationError(code, name=name, folder=folder, detail=detail, data=data_dir)


def _hashed(digest: tuple[object, ...]) -> str:
    """One string for :meth:`LegacyReader.digest`, as a marker keeps it."""
    text = json.dumps(digest, ensure_ascii=True, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(text.encode()).hexdigest()


def _classify(
    text: str,
    folder: Path,
    project_id: int,
    copied: dict[str, str | None],
    data_dir: Path,
) -> tuple[str, str, str, str | None]:
    """An artifact's storage, path, state and hash."""
    relative = _inside(text, folder, project_id)
    if relative is not None:
        stored = "/".join(relative.parts)
        if stored in copied:
            return "project", f"results/{stored}", "present", copied[stored]
        return "project", f"results/{stored}", "missing", None
    path = Path(text)
    try:
        if path.is_file():
            # Not one of Studio's own databases: reading it would drop SQLite's locks.
            if is_studio_database(path, data_dir):
                return "external", text, "present", None
            return "external", text, "present", hash_file(path)
        if path.is_dir():
            return "external", text, "present", None
    except OSError:
        pass
    return "external", text, "missing", None


def _inside(text: str, folder: Path, project_id: int) -> PurePosixPath | None:
    """The path of an artifact relative to the project's artifact folder, or None.

    Version 1.0 stored absolute paths. If the data directory has moved since, the stored
    path points nowhere but still names ``artifacts/<project>/…``; that is taken for the
    same file when it exists under the folder as it is now.
    """
    path = Path(text)
    try:
        real = Path(os.path.realpath(path))
        relative = real.relative_to(Path(os.path.realpath(folder)))
        if relative.parts:
            return PurePosixPath(*relative.parts)
    except (ValueError, OSError):
        pass
    parts = path.parts
    if path.exists():
        return None
    for index in range(len(parts) - 1):
        if parts[index : index + 2] == ("artifacts", str(project_id)):
            rest = parts[index + 2 :]
            if rest and ".." not in rest and (folder.joinpath(*rest)).exists():
                return PurePosixPath(*rest)
    return None


def _is_json(text: str) -> bool:
    try:
        json.loads(text)
    except ValueError:
        return False
    return True


def _parse(text: str) -> Any:
    try:
        return json.loads(text)
    except ValueError:
        return {"text": text}


def _data_folder_value(data_dir: Path, wait: float, name: str) -> str:
    """A value made once for this data folder, which the markers of its migrations hold.

    A copy of a data folder carries the installation ID, so the ID cannot keep the two
    apart. The value is made when the folder first migrates anything, under a lock of its
    own, because two projects can be migrated at once. It is kept with the number of the
    folder it was made in (the inode), which a copy does not have: a copy made after a
    migration carries the file, has projects left to migrate, and gets a value of its own.
    """
    path = data_dir / LOCK_FOLDER / FOLDER_VALUE
    lock = FileLock(data_dir / LOCK_FOLDER / _FOLDER_LOCK)
    try:
        lock.acquire(timeout=wait)
    except TimeoutError as exc:
        raise MigrationInProgress(
            "migration_in_progress",
            name=name,
            detail=f"waited {wait:g} s for {lock.path}",
        ) from exc
    try:
        here = data_dir.stat().st_ino
        try:
            kept = json.loads(path.read_text(encoding="utf-8"))
            value = kept["value"] if kept["folder"] == here else None
        except (FileNotFoundError, ValueError, KeyError, TypeError):
            # Not made yet, or damaged. With a new one, what a killed run left is only
            # not recognised any more, and is left alone.
            value = None
        if not isinstance(value, str) or not value:
            value = secrets.token_hex(16)
            part = path.with_name(path.name + ".part")
            with part.open("w", encoding="utf-8") as stream:
                json.dump({"format": 1, "value": value, "folder": here}, stream)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(part, path)
            _sync_folder(path.parent)
        return value
    finally:
        lock.release()


def _read_marker(folder: Path) -> object:
    """What a folder's migration marker says; None when it has none that can be read."""
    marker = folder / ISD_FOLDER / MARKER
    if not marker.is_file() or marker.is_symlink():
        return None
    try:
        return json.loads(marker.read_text(encoding="utf-8"))
    except ValueError:
        return None  # empty or partial: written by a kill, or by an older order


def _drop_marker(folder: Path) -> None:
    """Remove the marker of a folder that the registry now names. The project is migrated:
    a marker that cannot be removed is left, and nothing reads it for a registered folder."""
    try:
        (folder / ISD_FOLDER / MARKER).unlink(missing_ok=True)
    except OSError:
        log.warning("Could not remove the marker in %s", folder, exc_info=True)


def _read_back(folder: Path, project_uuid: str, name: str) -> None:
    """Read the folder that was just put in place, before it is registered.

    A registered project is never migrated again, so an empty or half-removed folder that
    was registered would be all that its number ever opens. Whatever removed or changed the
    files (another program, a person, a cleaner of hidden folders), the folder is left as it
    is: it has its final name, so it is no longer migration's to remove.
    """
    cause: Exception | None = None
    try:
        info = read_info(folder)
        store = peek(folder)
    except (ProjectFileError, StoreError, OSError, ValueError) as exc:
        cause = exc
    else:
        if (
            info is not None
            and info.uuid == project_uuid
            and store is not None
            and store.rev == 1
        ):
            return
    raise MigrationError(
        "migration_not_read_back",
        name=name,
        folder=folder,
        detail=None if cause is None else str(cause),
    ) from cause


def _holds_only_what_precedes_the_marker(path: Path) -> bool:
    """Folders, ``.isd/.gitignore``, and a marker or its temporary file that may be empty or
    partial: nothing else, and no link."""
    for current, folders, files in os.walk(path, followlinks=False):
        for name in folders:
            if (Path(current) / name).is_symlink():
                return False
        for name in files:
            relative = (Path(current) / name).relative_to(path).as_posix()
            if (
                relative not in _BEFORE_THE_MARKER
                and relative != f"{ISD_FOLDER}/{_MARKER_PART}"
            ):
                return False
    return True


def _remove_temporary(path: Path) -> None:
    """Remove a temporary folder so that a kill at any point leaves one that is still
    recognised: every file and folder but the marker first, then the marker, then the two
    folders that are left. Links are removed, never followed."""
    marker = path / ISD_FOLDER / MARKER
    for current, folders, files in os.walk(path, topdown=False, followlinks=False):
        here = Path(current)
        for name in files:
            if here / name != marker:
                (here / name).unlink()
        for name in folders:
            child = here / name
            if child.is_symlink():
                child.unlink()
            elif child != marker.parent:
                child.rmdir()
    marker.unlink(missing_ok=True)
    with contextlib.suppress(FileNotFoundError):  # a kill before ``.isd`` was made
        marker.parent.rmdir()
    path.rmdir()


def _sync_tree(root: Path) -> None:
    """Flush the files and folders of a finished tree, so the rename publishes them."""
    for current, _folders, files in os.walk(root, followlinks=False):
        for name in files:
            _sync_file(Path(current) / name)
        _sync_folder(Path(current))


def _sync_file(path: Path) -> None:
    try:
        descriptor = os.open(path, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(descriptor)
    except OSError:
        pass
    finally:
        os.close(descriptor)


def _sync_folder(path: Path) -> None:
    if os.name == "nt":
        return
    _sync_file(path)
