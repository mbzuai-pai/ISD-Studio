"""What a session's token opens (ADR 0006, sections 4 and 7).

Authentication asks :meth:`Sessions.admit` about every request that carries a token. A
token opens the routes of :data:`TOKEN_ROUTES` and no other, and of those only the ones of
its own project: a route that is added stays closed to tokens until it is listed here, and
the project that it names is read here, before anything opens that project.
"""

from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from typing import Final

from fastapi import APIRouter, HTTPException, Request
from starlette.routing import compile_path

from isd_studio.commands_api import project_number
from isd_studio.policy.model import Snapshot
from isd_studio.session_tokens import Holder, TokenService
from isd_studio.workspace.registry import Registry

__all__ = [
    "TOKEN_ID_HEADER",
    "TOKEN_PREFIX",
    "TOKEN_ROUTES",
    "Sessions",
    "session_router",
]

TOKEN_PREFIX: Final = b"ist1."
TOKEN_ID_HEADER: Final = "X-ISD-Studio-Token-Id"
"""On ``/health`` beside a challenge: the id of the token whose holder wants the proof."""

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

    @classmethod
    def of(
        cls,
        url: str,
        registry: Registry,
        snapshot: Callable[[], Snapshot],
        *,
        owns: Callable[[str], bool] = _nobody,
        used: Callable[[str, str], None] = _unnoted,
    ) -> "Sessions":
        """For the service at ``url``, with a token service of its own."""
        tokens = TokenService(url, snapshot, partial(_forgets, registry))
        return cls(tokens, registry, snapshot, owns, used)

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
