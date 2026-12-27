"""What a session's token opens (ADR 0006, sections 4 and 7).

Authentication asks :meth:`Sessions.admit` about every request that carries a token. A
token opens the routes of :data:`TOKEN_ROUTES` and no other, and of those only the ones of
its own project: a route that is added stays closed to tokens until it is listed here, and
the project that it names is read here, before anything opens that project.
"""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from functools import partial
from typing import Final

from fastapi import APIRouter, HTTPException, Request
from starlette.routing import compile_path

from isd_studio import service_secret
from isd_studio.changes_api import Reader
from isd_studio.commands_api import Caller, project_number
from isd_studio.policy.model import Snapshot
from isd_studio.policy.state import VIEW
from isd_studio.session_tokens import Holder, TokenService
from isd_studio.workspace.registry import Registry, RegistryBusy, RegistryError
from isd_studio.workspace.words import say

__all__ = [
    "CANNOT_CHECK",
    "TOKEN_ID_HEADER",
    "TOKEN_PREFIX",
    "TOKEN_ROUTES",
    "Sessions",
    "reader",
    "sender",
    "session_router",
]

TOKEN_PREFIX: Final = b"ist1."
TOKEN_ID_HEADER: Final = "X-ISD-Studio-Token-Id"
"""On ``/health`` beside a challenge: the id of the token whose holder wants the proof."""
CANNOT_CHECK: Final = "Studio cannot check this session's token just now."

# Each as its route is declared. ``{project}`` is the project's UUID or its integer.
TOKEN_ROUTES: Final = (
    ("POST", "/workspace/projects/{project}/commands"),
    ("GET", "/workspace/projects/{project}/commands/{command_id}"),
    ("GET", "/workspace/projects/{project}/changes"),
    ("GET", "/workspace/projects/{project}/state"),
    ("GET", "/workspace/projects/{project}/events"),
    ("GET", "/workspace/projects/{project}/resolve"),
    ("GET", "/workspace/projects/{project}/resource"),
    ("GET", "/workspace/projects/{project}/resources"),
    ("GET", "/session"),
)
WHOSE: Final = "/session"
"""Whose token this is: the one route without a project that a token may call."""
# matched as the router matches
_PATTERNS = tuple((method, compile_path(path)[0]) for method, path in TOKEN_ROUTES)


def _nobody(project: str) -> bool:
    return False


def _unnoted(project: str, session_id: str) -> None:
    pass


@dataclass(frozen=True)
class Sessions:
    """What a service needs to take session tokens: where they are kept, the list of
    projects and the settings in which a session is looked up."""

    tokens: TokenService
    registry: Registry
    snapshot: Callable[[], Snapshot]
    owns: Callable[[str], bool] = _nobody
    """Whether this service owns the project of a UUID, and so serves programs from
    outside for it. A service that has not said does not."""
    used: Callable[[str, str], None] = _unnoted
    """Told the project and the session when an external session's token is taken."""
    holds: Callable[[str], bool] = _nobody
    """Whether this service owns the project of a UUID and holds it open now. Nothing is
    opened to tell: what a way out asks, which must not wait for a project's folder. Left
    out of :meth:`of`, it is ``owns``, which is right where asking that opens nothing."""

    @classmethod
    def of(
        cls,
        url: str,
        registry: Registry,
        snapshot: Callable[[], Snapshot],
        *,
        owns: Callable[[str], bool] = _nobody,
        used: Callable[[str, str], None] = _unnoted,
        holds: Callable[[str], bool] | None = None,
    ) -> "Sessions":
        """For the service at ``url``, with a token service of its own."""
        tokens = TokenService(url, snapshot, partial(_forgets, registry))
        return cls(tokens, registry, snapshot, owns, used, holds or owns)

    def sees_view(self, holder: Holder) -> bool:
        """Whether the session of ``holder`` holds ``workspace.view`` now."""
        with _checking():
            session = self.snapshot().sessions.get(holder.session)
        return (
            session is not None
            and not session.closed
            and session.project == holder.project
            and VIEW in session.grants
        )

    def ended(self, project: str, session_id: str) -> bool:
        """Whether ``session_id`` is no session of the project with the UUID ``project``
        any more, as the view operations ask: it has no record there, which is how a
        copy sees its original's sessions, or it was ended, or it ran out. Not said where
        the project's settings cannot be read, since what follows removes its tabs."""
        snapshot = self.snapshot()
        if project in snapshot.unreadable:
            return False
        session = snapshot.sessions.get(session_id)
        return session is None or session.closed or session.project != project

    def stands(self, holder: Holder) -> bool:
        """Whether the token of ``holder`` is still live, for a read that has been
        waiting. Where the settings cannot be read, it raises what the door would say."""
        with _checking():
            if self.tokens.stands(holder):
                return True
            waits = self.tokens.waits(holder)
        if waits:
            raise HTTPException(403, say("denied_settings_unreadable"))
        return False

    def admit(self, method: str, path: str, token: str) -> Holder | None:
        """Who sends ``token`` to ``path``, or None where it does not open that route. It
        reads the list of projects and opens none."""
        holder = self._admitted(method, path, token)
        if holder is not None and holder.external:
            self.used(holder.project, holder.session)
        return holder

    def unread(self, method: str, path: str, token: str) -> bool:
        """Whether ``token`` would open the route but for the settings of its project,
        which cannot be read."""
        return self._admitted(method, path, token, self.tokens.unread) is not None

    def _admitted(
        self,
        method: str,
        path: str,
        token: str,
        check: Callable[[str], Holder | None] | None = None,
    ) -> Holder | None:
        for allowed, pattern in _PATTERNS:
            if method == allowed and (found := pattern.match(path)):
                break
        else:
            return None
        holder = (check or self.tokens.check)(token)
        name = found.groupdict().get("project")
        if holder is None or name is None:
            # a route that names no ``{project}`` is nobody's, whatever it is listed for
            return holder if path == WHOSE else None
        number = project_number(name)
        entry = (
            self.registry.by_uuid(name)
            if number is None
            else self.registry.entry(number)
        )
        if entry is None or entry.forgotten or entry.uuid != holder.project:
            return None
        return holder


@contextmanager
def _checking() -> Iterator[None]:
    """Answer 503 where a token cannot be checked just now, as the door does."""
    try:
        yield
    except (RegistryBusy, RegistryError, OSError, service_secret.UnsafeLocation) as exc:
        raise HTTPException(503, CANNOT_CHECK) from exc


def reader(request: Request) -> Reader:
    """The dependency of ``changes_router`` and ``reads_router``: who reads, by the
    credential that ``runtime.RequireSecret`` noted. A session is asked about its view
    grant and its token at every read; the person and ``local`` are not."""
    holder: Holder | None = request.state.holder
    if holder is None:
        return Reader(request.state.actor)
    sessions: Sessions = request.app.state.sessions
    return Reader(
        holder.actor,
        partial(sessions.sees_view, holder),
        partial(sessions.stands, holder),
    )


def sender(request: Request) -> Caller:
    """The dependency of ``command_router``: who sends, by the credential, and whether they
    can wait for the person's answer. An external session cannot, and nobody can where there
    is no window to answer in (ADR 0006, section 4)."""
    holder: Holder | None = request.state.holder
    window = getattr(request.app.state, "desktop_secret", None) is not None
    external = holder is not None and holder.external
    return Caller(request.state.actor, window and not external)


def _forgets(registry: Registry, uuid: str) -> int | None:
    entry = registry.by_uuid(uuid)
    return None if entry is None or entry.forgotten else entry.forgets


def session_router() -> APIRouter:
    """``GET /session``, for an application whose ``state.sessions`` is a
    :class:`Sessions`. Studio's MCP server checks with it what it was told about the
    session and the project (ADR 0006, section 7)."""
    router = APIRouter()

    @router.get("/session")
    def session(request: Request) -> dict[str, str | int]:
        holder: Holder | None = getattr(request.state, "holder", None)
        if holder is None:
            raise HTTPException(403, "Only a session's token can ask whose it is.")
        entry = request.app.state.sessions.registry.by_uuid(holder.project)
        if entry is None:  # forgotten since the door let the token through
            raise HTTPException(404, "Studio no longer lists this project.")
        return {
            "session": holder.session,
            "project": holder.project,
            "project_id": entry.project_id,
        }

    return router
