"""The list of a project's sessions: the table ``agent_sessions`` in its
``.isd/studio.sqlite3`` (ADR 0002, section 11).

It is a list for showing sessions. By ADR 0014 it never says which session a resumed
conversation is, or what it may do: the data directory says both, and nothing here is
read as permission. An agent can write the project folder, so a row may say anything;
what it says is shown, and a row that cannot be read is left out.

It holds no secret: of an MCP server its name and kind, never its arguments,
environment or address. ``session_approvals`` shows what the session was given while it
was last held open, and grants nothing (ADR 0017). ``grants`` are written by who gives
them, which is not the core, and a write of the core leaves them as they are.
"""

import asyncio
import json
import logging
from collections.abc import Collection
from datetime import datetime
from typing import Final

from pydantic import Field

from isd_agent_bridge.host import RunRecords
from isd_agent_bridge.interface import BridgeModel, Json
from isd_workspace_protocol import ResourceRef

__all__ = ["ListedSession", "SessionIndex"]

_log = logging.getLogger(__name__)

OVER: Final[frozenset[str]] = frozenset({"closed", "failed"})
"""The states of a session that nothing holds open."""


class ListedSession(BridgeModel):
    """One session as the list shows it: what it was, as it was last applied."""

    session_id: str
    native_id: str
    run_id: str
    provider: str
    runtime_version: str | None = None
    title: str | None = None
    created_at: datetime
    updated_at: datetime
    state: str
    model: str | None = None
    policy: Json
    mcp_servers: list[Json] = Field(default_factory=list)
    use_runtime_config: bool = True
    grants: list[str] = Field(default_factory=list)
    session_approvals: list[Json] = Field(default_factory=list)


# what the core writes, in the order of the table; the other columns it leaves alone
_WRITTEN: Final = (
    "session_id",
    "native_id",
    "run_id",
    "provider",
    "runtime_version",
    "title",
    "created_at",
    "updated_at",
    "state",
    "model",
    "policy",
    "mcp_servers",
    "use_runtime_config",
    "session_approvals",
)
_JSON: Final = ("policy", "mcp_servers", "grants", "session_approvals")
# the time a session was made stays, and so does a name that is not given this time
_UPDATED: Final = ", ".join(
    f"{name} = COALESCE(excluded.{name}, {name})"
    if name in ("title", "runtime_version")
    else f"{name} = excluded.{name}"
    for name in _WRITTEN
    if name not in ("session_id", "created_at")
)
_PUT: Final = (
    f"INSERT INTO agent_sessions ({', '.join(_WRITTEN)}) "
    f"VALUES ({', '.join('?' for _ in _WRITTEN)}) "
    f"ON CONFLICT(session_id) DO UPDATE SET {_UPDATED}"
)


class SessionIndex:
    """The lists of the projects, through the service's run records."""

    def __init__(self, runs: RunRecords) -> None:
        self.runs = runs

    async def put(self, project: ResourceRef, row: ListedSession) -> None:
        await asyncio.to_thread(self._put, project, row)

    async def hold(self, project: ResourceRef, run_id: str, held: bool) -> None:
        """Say in the session's run whether Studio holds it open (ADR 0016, point 2)."""
        if held:
            await self.runs.reopen(project, run_id)
        else:
            await self.runs.finish(project, run_id)

    async def sessions(self, project: ResourceRef) -> list[ListedSession]:
        """The sessions of a project, the one that changed last first."""
        return await asyncio.to_thread(self._read, project)

    async def settle(
        self, project: ResourceRef, held: Collection[str]
    ) -> list[ListedSession]:
        """Set right what a service that stopped left as running: every listed session
        that is not ``held`` is closed, and its run has ended (ADR 0016, point 2). It
        reads the list and no other run's folder. Returns those it set right."""
        left = [
            row
            for row in await self.sessions(project)
            if row.state not in OVER and row.session_id not in held
        ]
        for row in left:
            try:
                await self.runs.finish(project, row.run_id)
            except Exception as error:  # noqa: BLE001 - a row may name any run
                _log.warning("a run could not be ended: %s", type(error).__name__)
            await asyncio.to_thread(self._closed, project, row.session_id)
        return left

    # ---- what blocks ------------------------------------------------------------

    def _put(self, project: ResourceRef, row: ListedSession) -> None:
        data = row.model_dump(mode="json")
        values = [
            json.dumps(data[name]) if name in _JSON else data[name] for name in _WRITTEN
        ]
        with self.runs.database(project) as db:
            db.execute(_PUT, values)

    def _closed(self, project: ResourceRef, session_id: str) -> None:
        with self.runs.database(project) as db:
            db.execute(
                "UPDATE agent_sessions SET state = 'closed' WHERE session_id = ?",
                (session_id,),
            )

    def _read(self, project: ResourceRef) -> list[ListedSession]:
        names = (*_WRITTEN, "grants")
        with self.runs.database(project) as db:
            found = db.execute(
                f"SELECT {', '.join(names)} FROM agent_sessions "
                "ORDER BY updated_at DESC, session_id"
            ).fetchall()
        rows: list[ListedSession] = []
        for record in found:
            try:
                data = dict(zip(names, tuple(record), strict=True))
                for name in _JSON:
                    data[name] = json.loads(data[name])
                rows.append(ListedSession.model_validate(data))
            except (TypeError, ValueError) as error:
                _log.warning("a session's row cannot be read: %s", type(error).__name__)
        return rows
