"""The list of a project's sessions: the table ``agent_sessions`` in its
``.isd/studio.sqlite3`` (ADR 0002, section 11).

It is a list for showing sessions. By ADR 0014 it never says which session a resumed
conversation is, or what it may do: the data directory says both, and nothing here is
read as permission. An agent can write the project folder, so a row may say anything;
what it says is shown, and a row that cannot be read is left out.

A session is shown by the name that the person gave it, else the runtime's, else the
first words said in it. The three are kept apart, so that taking a name back shows what
stood there before, and a runtime's later name does not hide the person's.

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
from isd_agent_bridge.names import MAX_NAME, shown
from isd_workspace_protocol import ResourceRef

__all__ = ["ListedSession", "SessionIndex"]

_log = logging.getLogger(__name__)

OVER: Final[frozenset[str]] = frozenset({"closed", "failed"})
"""The states of a session that nothing holds open."""

_READ_AT: Final = 64 * MAX_NAME
"""The most characters of a stored name that are looked at. Studio writes none longer
than ``MAX_NAME``: a longer one is another's, and must not make the list slow to read."""


class ListedSession(BridgeModel):
    """One session as the list shows it: what it was, as it was last applied. Its model
    may be one chosen since, which no turn has had yet, and a resume after a restart
    gives it to the runtime where the runtime lists it."""

    session_id: str
    native_id: str
    run_id: str
    provider: str
    runtime_version: str | None = None
    # what a person knows it by: the name they gave it, else the runtime's, else the
    # first words said in it
    title: str | None = None
    named: bool = False  # ``title`` is the name that the person gave it
    # what ``title`` is once that name is taken back: None unless ``named``, and None too
    # where no title is left then
    title_without_name: str | None = None
    unused: bool = False  # nothing was ever said in it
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
# the time a session was made stays, and so does a runtime's name that is not given this
# time; the first words said stay, and a later message gives them only where none are
_UPDATED: Final = ", ".join(
    [
        f"{name} = COALESCE(excluded.{name}, {name})"
        if name in ("title", "runtime_version")
        else f"{name} = excluded.{name}"
        for name in _WRITTEN
        if name not in ("session_id", "created_at")
    ]
    + ["opening = COALESCE(NULLIF(opening, ''), excluded.opening, opening)"]
)
_PUT: Final = (
    f"INSERT INTO agent_sessions ({', '.join(_WRITTEN)}, opening) "
    f"VALUES ({', '.join('?' for _ in _WRITTEN)}, ?) "
    f"ON CONFLICT(session_id) DO UPDATE SET {_UPDATED}"
)


class SessionIndex:
    """The lists of the projects, through the service's run records."""

    def __init__(self, runs: RunRecords) -> None:
        self.runs = runs

    async def put(
        self, project: ResourceRef, row: ListedSession, opening: str | None = None
    ) -> None:
        """Write a session's line. ``row.title`` is the runtime's name for it, and
        ``opening`` the first words said in it: None while nothing was, and empty where
        what was said has none. What the person named it is not written here."""
        await asyncio.to_thread(self._put, project, row, opening)

    async def rename(
        self, project: ResourceRef, session_id: str, name: str
    ) -> ListedSession | None:
        """Give a listed session the person's name, or with an empty one take it back.
        Returns its line, or None where the list has no such session."""
        await asyncio.to_thread(self._rename, project, session_id, name)
        rows = await self.sessions(project)
        return next((row for row in rows if row.session_id == session_id), None)

    async def said(self, project: ResourceRef, session_id: str) -> bool:
        """Whether the list's line of a session says that something was said in it."""
        rows = await self.sessions(project)
        return any(r.session_id == session_id and not r.unused for r in rows)

    async def remove(self, project: ResourceRef, session_id: str) -> None:
        """Take out of the list a session in which nothing was said; the line of one
        that was said something stays."""
        await asyncio.to_thread(self._remove, project, session_id)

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

    def _put(
        self, project: ResourceRef, row: ListedSession, opening: str | None
    ) -> None:
        data = row.model_dump(mode="json")
        values = [
            json.dumps(data[name]) if name in _JSON else data[name] for name in _WRITTEN
        ]
        with self.runs.database(project) as db:
            db.execute(_PUT, (*values, opening))

    def _remove(self, project: ResourceRef, session_id: str) -> None:
        with self.runs.database(project) as db:
            db.execute(
                "DELETE FROM agent_sessions WHERE session_id = ? "
                "AND opening IS NULL AND title IS NULL",
                (session_id,),
            )

    def _rename(self, project: ResourceRef, session_id: str, name: str) -> None:
        with self.runs.database(project) as db:
            db.execute(
                "UPDATE agent_sessions SET given_name = ? WHERE session_id = ?",
                (shown(name) or None, session_id),
            )

    def _closed(self, project: ResourceRef, session_id: str) -> None:
        with self.runs.database(project) as db:
            db.execute(
                "UPDATE agent_sessions SET state = 'closed' WHERE session_id = ?",
                (session_id,),
            )

    def _read(self, project: ResourceRef) -> list[ListedSession]:
        names = (*_WRITTEN, "grants", "given_name", "opening")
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
                _name(data)
                rows.append(ListedSession.model_validate(data))
            except (TypeError, ValueError) as error:
                _log.warning("a session's row cannot be read: %s", type(error).__name__)
        return rows


def _name(data: dict[str, object]) -> None:
    """Of a row as it was read, what it is shown by. It may have been edited by hand, so
    each name is made fit to show, and one that is not text is passed over."""
    given, opening = data.pop("given_name"), data.pop("opening")
    names = [
        shown(name[:_READ_AT]) if isinstance(name, str) else ""
        for name in (given, data["title"], opening)
    ]
    data["unused"] = opening is None and data["title"] is None
    data["named"] = bool(names[0])
    without = next((name for name in names[1:] if name), None)
    data["title"] = names[0] or without
    data["title_without_name"] = without if names[0] else None
