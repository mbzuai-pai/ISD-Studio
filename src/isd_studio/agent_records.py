"""The service's side of the bridge's run records (``BridgeHost.runs``, ADR 0002,
sections 1 and 11): each agent session is a run of its project, and its event log is that
run's ``events.jsonl``.

Nothing mounts this yet.
"""

import asyncio
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from typing import cast

from isd_agent_bridge.host import LogStamp, RunLog
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.runs import RunError, Runs
from isd_workspace_protocol import Actor, ResourceRef
from isd_workspace_protocol.refs import parse_ref

__all__ = ["AgentRunRecords"]


class AgentRunRecords:
    def __init__(self, projects: Projects) -> None:
        self.projects = projects

    async def start(self, project: ResourceRef, session_id: str) -> str:
        actor = Actor(kind="agent", session=session_id)
        record = await asyncio.to_thread(
            lambda: self._runs(project).create_session(actor=actor)
        )
        return record.id

    async def finish(self, project: ResourceRef, run_id: str) -> None:
        await asyncio.to_thread(
            lambda: self._runs(project).open_session(run_id, held=False)
        )

    async def reopen(self, project: ResourceRef, run_id: str) -> None:
        await asyncio.to_thread(
            lambda: self._runs(project).open_session(run_id, held=True)
        )

    def events(self, project: ResourceRef, run_id: str) -> RunLog:
        return _Log(self, project, run_id)

    @contextmanager
    def database(self, project: ResourceRef) -> Iterator[sqlite3.Connection]:
        """One write to the project's session index, on the store's own connection: a
        write of another would read as the file being changed behind the owner."""
        with self._project(project).store.writing_sessions() as db:
            yield db

    def _project(self, project: ResourceRef) -> Project:
        uuid = cast(str, parse_ref(project.uri).project)
        entry = self.projects.registry.by_uuid(uuid)
        if entry is None or entry.forgotten:
            raise RunError("unknown_project", project_id=uuid)
        return self.projects.get(entry.project_id)

    def _runs(self, project: ResourceRef) -> Runs:
        return Runs(self._project(project))


class _Log:
    """A run's log, its project looked up at each use: it may have been closed and
    opened again since."""

    def __init__(
        self, records: AgentRunRecords, project: ResourceRef, run_id: str
    ) -> None:
        self.records = records
        self.project = project
        self.run_id = run_id

    def _log(self) -> RunLog:
        return self.records._runs(self.project).session_log(self.run_id)

    def read(self) -> bytes | None:
        return self._log().read()

    def stamp(self) -> LogStamp | None:
        return self._log().stamp()

    def append(self, data: bytes) -> LogStamp:
        return self._log().append(data)

    def mark_altered(self) -> None:
        self._log().mark_altered()
