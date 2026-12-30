"""What changed in a project's folder while an agent's turn ran (ADR 0021): the bridge's
``Folders``, over the watchers of the projects that this service holds.

A change is tied to a turn by time alone, so that with two sessions at work in one
project it can be either's, which is said. Where no watcher runs, nothing was looked at,
which is said too and never that nothing changed.

Nothing mounts this yet.
"""

import asyncio
from collections.abc import Mapping
from pathlib import Path
from typing import Final, cast

from isd_agent_bridge.interface import Json, SessionInfo
from isd_studio.workspace.periods import Changes, Period
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.store import REVISION_REF_CAP
from isd_studio.workspace.watcher import Watcher
from isd_workspace_protocol.refs import parse_ref

__all__ = ["LOOK_LIMIT", "AgentFolders"]

LOOK_LIMIT: Final = 120.0
"""Seconds that the look at a turn's end is waited for. A folder that does not answer
would else leave the turn without a word for ever."""


class AgentFolders:
    """Its methods, and those of the turns it gives, run on the service's event loop and
    return at once."""

    def __init__(self, projects: Projects, *, limit: float = LOOK_LIMIT) -> None:
        self.projects = projects
        self.limit = limit
        self.running: set[_Turn] = set()

    def turn(self, session: SessionInfo, folder: Path) -> "_Turn":
        uuid = _uuid(session)
        project = self._project(uuid)
        watcher = None if project is None else project.watcher
        if watcher is not None and watcher.stopped:
            watcher = None
        # An agent that works elsewhere changes files that nothing here looks at.
        outside = project is not None and not folder.is_relative_to(project.folder)
        turn = _Turn(self, uuid, session.session_id, watcher, outside=outside)
        for other in self.running:
            if other.project == uuid and other.session != turn.session:
                other.met.add(turn.mark)
                turn.met.add(other.mark)
        self.running.add(turn)
        return turn

    def _project(self, uuid: str) -> Project | None:
        """The project where the service holds it open, and so owns it. Only those held
        are asked, and nothing is opened: the list of projects is a database, which an
        event loop does not wait for."""
        return next((p for p in self.projects.held() if p.uuid == uuid), None)


class _Mark:
    """What the turns that ran beside one know of it: whether a turn came of it, or its
    message was not taken."""

    dropped = False


class _Turn:
    def __init__(
        self,
        folders: AgentFolders,
        project: str,
        session: str,
        watcher: Watcher | None,
        *,
        outside: bool,
    ) -> None:
        self.folders = folders
        self.project = project
        self.session = session
        self.mark = _Mark()
        self.met: set[_Mark] = set()  # other sessions' turns that ran meanwhile
        self.outside = outside
        self.watched: tuple[Watcher, Period] | None = (
            None if watcher is None else (watcher, watcher.begin())
        )

    def ended(self) -> Json | asyncio.Task[Json]:
        self.folders.running.discard(self)
        if self.watched is None:
            return {"looked": "none"}
        watcher, period = self.watched
        watcher.end(period)  # now, not when the task first runs
        return asyncio.create_task(self._look(watcher, period))

    async def _look(self, watcher: Watcher, period: Period) -> Json:
        try:
            async with asyncio.timeout(self.folders.limit):
                changes = await asyncio.wrap_future(watcher.finish_later(period))
        except TimeoutError:
            return self.so_far()
        return self._data(changes)

    def so_far(self) -> Json:
        self.folders.running.discard(self)
        if self.watched is None:
            return {"looked": "none"}
        watcher, period = self.watched
        return self._data(watcher.so_far(period))

    def drop(self) -> None:
        self.mark.dropped = True
        self.folders.running.discard(self)
        if self.watched is not None:
            watcher, period = self.watched
            watcher.drop(period)

    def _data(self, changes: Changes) -> Json:
        if changes.looked == "none":
            return {"looked": "none"}
        # ``changes.files`` are by path, which the sort keeps within each rank.
        ranked = sorted(changes.files, key=lambda file: _rank(file, changes.new))
        listed = ranked[:REVISION_REF_CAP]
        return {
            "looked": "part" if self.outside else changes.looked,
            "files": [_file(path, ref, changes.new) for path, ref in listed],
            "more_files": len(changes.files) - len(listed),
            "other_sessions": not all(other.dropped for other in self.met),
        }


def _rank(file: tuple[str, str], new: Mapping[str, bool]) -> int:
    """Where a file stands among the notice's, of which only so many are named: first
    what was deleted, of which nobody else would hear, then what may have been written
    over, then what is new."""
    path, ref = file
    if ref.endswith("?v=absent"):
        return 0
    return 2 if new.get(path) else 1


def _file(path: str, ref: str, new: Mapping[str, bool]) -> Json:
    """One of the notice's files. ``new`` is left out where it cannot be told."""
    known = {"new": new[path]} if path in new else {}
    return {"path": path, "ref": ref, **known}


def _uuid(session: SessionInfo) -> str:
    return cast(str, parse_ref(session.project.uri).project)
