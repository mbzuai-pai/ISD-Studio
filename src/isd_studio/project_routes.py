"""The routes of version 2's projects, in the application for one run (ADR 0003; ADR 0006,
sections 4, 7 and 8).

:func:`mounted` includes the reads, the changes with their stream, the commands and
``/session``, gives the application its session tokens and permission settings, and takes
all of it out again, so that a run without them has nothing of them. While it lasts, what no
request does is done on a thread of its own, and after every change of the settings: once a
session has ended, Follow of it goes off and what it asked can no longer be approved, and a
project that this service owns has a token file for each external session that stands. What
is done in a project is done on a thread per project, so that a folder that does not answer
holds up its own.
"""

import logging
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from functools import partial
from typing import Final

from fastapi import FastAPI

from isd_studio import caller
from isd_studio.arrays_api import arrays_router
from isd_studio.changes_api import changes_router
from isd_studio.commands_api import command_router
from isd_studio.figures_api import figures_router
from isd_studio.files_api import files_router
from isd_studio.job_commands import ProjectJobs
from isd_studio.job_reads import JobReads
from isd_studio.policy.state import VIEW, SettingsStore
from isd_studio.reads_api import reads_router
from isd_studio.sequences_api import sequences_router
from isd_studio.structures_api import structures_router
from isd_studio.tables_api import tables_router
from isd_studio.text_api import text_router
from isd_studio.workspace.commands import Commands
from isd_studio.workspace.gate import policy_gate
from isd_studio.workspace.operations import OPERATIONS
from isd_studio.workspace.projects import Project, ProjectError, Projects
from isd_studio.workspace.registry import UnknownProject
from isd_studio.workspace.view import end_follow, view_operations

__all__ = ["LOOK_SECONDS", "mounted"]

_WAIT: Final = 1.0  # what a look waits for the projects' threads, all together

LOOK_SECONDS: Final = 2.0
"""How often ended sessions are looked for: one can end with nothing calling this service,
by its limits of time or in another service."""

log = logging.getLogger(__name__)


@contextmanager
def mounted(app: FastAPI, projects: Projects, url: str) -> Iterator[None]:
    """Serve ``projects`` on ``app``, which is reached at ``url``. Leave only when the
    requests have ended. Where two are under way on one ``app``, the later one ends
    first: each puts the app's start-up back as it found it."""
    settings = SettingsStore(projects.registry)
    sessions = caller.Sessions.of(
        url,
        projects.registry,
        settings.snapshot,
        owns=partial(_owns, projects),
        used=settings.used,
        holds=partial(_holds, projects),
    )
    jobs = ProjectJobs(app.state.jobs, projects)
    # the gate, the view grant and the ended sessions are all read from ``settings``
    commands = Commands(
        policy_gate(settings.snapshot),
        {**OPERATIONS, **jobs.operations},
        view_operations(partial(_sees_view, settings), sessions.ended),
        carried=jobs.carried,
    )
    jobs.commands = commands
    upkeep = _Upkeep(projects, settings, sessions, commands, jobs)
    routes = len(app.router.routes)
    lifespan = app.router.lifespan_context  # which each router added wraps once more
    was = {
        name: getattr(app.state, name, None)
        for name in ("sessions", "permissions", "sessions_changed", "project_jobs")
    }
    sessions.tokens.sweep()  # the files of launches that have ended
    try:
        app.include_router(command_router(commands, projects, caller.sender))
        app.include_router(changes_router(projects, caller.reader))
        app.include_router(
            reads_router(projects, caller.reader, partial(JobReads, app.state.jobs))
        )
        app.include_router(structures_router(projects, caller.reader))
        app.include_router(arrays_router(projects, caller.reader))
        app.include_router(sequences_router(projects, caller.reader))
        app.include_router(figures_router(projects, caller.reader))
        app.include_router(tables_router(projects, caller.reader))
        app.include_router(text_router(projects, caller.reader))
        app.include_router(files_router(projects, caller.reader))
        app.include_router(caller.session_router())
        app.state.sessions, app.state.permissions = sessions, settings
        app.state.sessions_changed = upkeep.look
        app.state.project_jobs = jobs
        with upkeep:
            yield
    finally:
        try:
            sessions.tokens.close()  # an external session's file says that it is closed
        finally:
            for name, value in was.items():
                setattr(app.state, name, value)
            del app.router.routes[routes:]
            app.router.lifespan_context = lifespan
            app.openapi_schema = None  # which an older FastAPI would keep


def _owns(projects: Projects, uuid: str) -> bool:
    """Whether this service owns the project of ``uuid``, which it opens to see: an
    external session is served by its project's owner (ADR 0006, section 7)."""
    entry = projects.registry.by_uuid(uuid)
    if entry is None or entry.forgotten:
        return False
    try:
        return projects.get(entry.project_id).owner
    except (ProjectError, UnknownProject):
        return False


def _holds(projects: Projects, uuid: str) -> bool:
    """Whether this service owns the project of ``uuid`` and holds it open: nothing is
    opened, and no project's folder is looked at."""
    entry = projects.registry.by_uuid(uuid)
    if entry is None or entry.forgotten:
        return False
    live = projects.live(entry.project_id)
    return live is not None and live.owner


def _sees_view(settings: SettingsStore, session_id: str) -> bool:
    """Whether the session holds ``workspace.view`` now."""
    session = settings.snapshot().sessions.get(session_id)
    return session is not None and not session.closed and VIEW in session.grants


class _Upkeep:
    """What follows from a session's end, and from this service holding a project."""

    def __init__(
        self,
        projects: Projects,
        settings: SettingsStore,
        sessions: caller.Sessions,
        commands: Commands,
        jobs: ProjectJobs,
    ) -> None:
        self._projects = projects
        self._settings = settings
        self._sessions = sessions
        self._commands = commands
        self._jobs = jobs
        self._lock = threading.Lock()
        self._over = threading.Event()
        self._thread = threading.Thread(
            target=self._repeat, name="isd-projects", daemon=True
        )
        self._held: set[str] = set()  # the projects held at the last look
        self._failed: set[str] = set()  # those whose failure the log has
        self._failing = False  # and whether it has that of the look itself
        self._out: dict[
            str, threading.Thread
        ] = {}  # by project: who is looking after it

    def __enter__(self) -> None:
        self._thread.start()

    def __exit__(self, *exc: object) -> None:
        self._over.set()
        # a project on a drive that has stopped answering is not waited for
        self._thread.join(1.0)

    def _repeat(self) -> None:
        while not self._over.wait(LOOK_SECONDS):
            self.look()

    def look(self) -> None:
        """Do what is due. It never raises: what fails is tried again at the next look. It
        waits a moment for what it gave the projects' threads to do, and no longer."""
        try:
            with self._lock:  # nothing under it looks into a project's folder
                self._end_sessions()
                out = self._keep_projects()
            until = time.monotonic() + _WAIT
            for keeping in out:
                keeping.join(max(0.0, until - time.monotonic()))
        except Exception:
            if not self._failing:
                log.warning("The sessions could not be looked at", exc_info=True)
            self._failing = True
        else:
            self._failing = False

    def _end_sessions(self) -> None:
        for project, session_id in self._commands.askers():
            if self._sessions.ended(project, session_id):
                self._commands.void_waiting(session_id)

    def _keep_projects(self) -> list[threading.Thread]:
        held = {project.uuid: project for project in self._projects.held()}
        opening = set()  # not held just now, and not let go either
        for uuid in self._held - held.keys():
            if self._projects.let_go(uuid):
                self._sessions.tokens.close_project(uuid)
            else:
                opening.add(uuid)
        self._held = set(held) | opening
        out = []
        for uuid, project in held.items():
            keeping = self._out.get(uuid)
            if keeping is None or not keeping.is_alive():
                keeping = threading.Thread(
                    target=self._look_after,
                    args=(project,),
                    name="isd-project",
                    daemon=True,
                )
                self._out[uuid] = keeping
                keeping.start()
            out.append(keeping)
        return out

    def _look_after(self, project: Project) -> None:
        try:
            self._keep(project)
        except Exception:
            if project.uuid not in self._failed:
                log.warning(
                    "Project %s could not be looked after",
                    project.project_id,
                    exc_info=True,
                )
                self._failed.add(project.uuid)
        else:
            self._failed.discard(project.uuid)

    def _keep(self, project: Project) -> None:
        """Every step, whatever became of the ones before it."""
        try:
            self._end_follow(project)
        finally:
            try:
                self._serve_externals(project)
            finally:
                self._jobs.keep(project)  # last: its folder and its queue can be slow

    def _end_follow(self, project: Project) -> None:
        followed = project.store.snapshot().state.get("follow_agent")
        if followed and self._sessions.ended(project.uuid, followed):
            end_follow(project, followed)

    def _serve_externals(self, project: Project) -> None:
        for session_id in self._settings.standing_externals(project.uuid):
            if not self._sessions.tokens.serves(session_id):
                # under the lock of what ends the tokens of a project that was let go
                with self._lock:
                    if self._projects.live(project.project_id) is project:
                        self._sessions.tokens.serve_external(session_id, project.uuid)
