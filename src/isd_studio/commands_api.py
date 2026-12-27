"""The two command routes (ADR 0003, section 3): send a command, and read what came of one.

The released app includes them only in a preview (``project_routes.py``); #173 makes them
the app's own. Who sends a command is read from the credential by F02's dependency, which
:func:`command_router` is given.
"""

import logging
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import StrictBool

from isd_studio import service_secret
from isd_studio.workspace.answering import Unanswered
from isd_studio.workspace.commands import Commands, Refused, Reply, rejection
from isd_studio.workspace.migrate import MigrationError
from isd_studio.workspace.projects import Project, ProjectError, Projects
from isd_studio.workspace.registry import RegistryBusy, RegistryError, UnknownProject
from isd_studio.workspace.store import StoreReadOnly
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import RequestModel
from isd_workspace_protocol.commands import ERROR_HTTP_STATUS, Command
from isd_workspace_protocol.state import Actor

__all__ = ["Caller", "command_router", "find_project"]

log = logging.getLogger(__name__)
# what the permission settings raise where they cannot be read, as the gate asks them
_UNCHECKED = (RegistryBusy, RegistryError, OSError, service_secret.UnsafeLocation)


@dataclass(frozen=True)
class Caller:
    """Who sends a command, as the credential says, and whether they can wait for the
    person: an external session and a headless service cannot (ADR 0006, section 4)."""

    actor: Actor
    can_wait: bool


class Answer(RequestModel):
    """The person's answer to a command that waits for it."""

    allow: StrictBool


def command_router(
    commands: Commands, projects: Projects, caller: Callable[..., Caller]
) -> APIRouter:
    router = APIRouter(prefix="/workspace/projects/{project}/commands")
    Sender = Annotated[Caller, Depends(caller)]

    @router.post("")
    def send(project: str, command: Command, sender: Sender) -> JSONResponse:
        try:
            # A write: a project of version 1.0 is migrated by its first one.
            found = find_project(projects, project, projects.use)
            reply = commands.execute(
                found, command, sender.actor, can_wait=sender.can_wait
            )
        except Refused as refused:
            return _answer(rejection(command.id, refused))
        except Unanswered as exc:
            # The same ID sent again is answered with what came of it, or applied once.
            unavailable = Refused("unavailable", str(exc))
            answer = _answer(rejection(command.id, unavailable))
            answer.headers["Retry-After"] = str(exc.retry_after)
            return answer
        except _UNCHECKED:
            log.warning("A command's permission could not be checked", exc_info=True)
            unchecked = Refused("unavailable", say("policy_unavailable"))
            return _answer(rejection(command.id, unchecked))
        return _answer(reply)

    @router.post("/{command_id}/decision")
    def decide(
        project: str, command_id: str, answer: Answer, sender: Sender
    ) -> JSONResponse:
        """The person's answer to a command that waits. 200 whatever came of the
        command: the body says it. Anyone but the person gets 403."""
        try:
            found = find_project(projects, project, projects.get)
            reply = commands.answer(found, command_id, sender.actor, allow=answer.allow)
        except Refused as refused:
            status = ERROR_HTTP_STATUS[refused.code]
            raise HTTPException(status or 503, refused.message) from refused
        except _UNCHECKED as exc:
            log.warning("A command's permission could not be checked", exc_info=True)
            raise HTTPException(503, say("policy_unavailable")) from exc
        if reply is None:
            raise HTTPException(404, say("command_unknown"))
        return JSONResponse(reply.result.model_dump(mode="json"))

    @router.get("/{command_id}")
    def read(project: str, command_id: str, sender: Sender) -> JSONResponse:
        """200 whatever came of the command: the body says it."""
        try:
            found = find_project(projects, project, projects.get)
        except Refused as refused:
            status = ERROR_HTTP_STATUS[refused.code]
            raise HTTPException(status or 503, refused.message) from refused
        try:
            reply = commands.status(found, command_id, sender.actor)
        except StoreReadOnly as exc:  # closed under this request
            raise HTTPException(503, str(exc)) from exc
        if reply is None:
            raise HTTPException(404, say("command_unknown"))
        body = reply.result.model_dump(mode="json")
        if reply.request is not None:  # what the person needs to decide
            body["request"] = reply.request
        return JSONResponse(body)

    return router


def project_number(name: str) -> int | None:
    """The integer that a path's ``{project}`` is, or None where it is not one."""
    if name.isascii() and name.isdecimal() and len(name) <= 18:  # SQLite's
        return int(name)
    return None


def find_project(
    projects: Projects, name: str, open_: Callable[[int], Project]
) -> Project:
    """The project that the path names by its integer or its UUID, or :class:`Refused`."""
    try:
        number = project_number(name)
        if number is None:
            entry = projects.registry.by_uuid(name)
            if entry is None:
                raise Refused("not_found", say("project_unknown"))
            number = entry.project_id
        return open_(number)
    except UnknownProject as exc:
        raise Refused("not_found", _unknown(projects, name, exc)) from exc
    except ProjectError as exc:
        code = "not_found" if exc.code == "project_missing" else "unavailable"
        raise Refused(code, str(exc)) from exc
    except (MigrationError, RegistryBusy, RegistryError) as exc:
        raise Refused("unavailable", str(exc)) from exc


def _unknown(projects: Projects, name: str, unknown: UnknownProject) -> str:
    """What to say of an integer that no project folder has. A project of version 1.0 that
    nothing has used yet is in the list and has no folder, which a read does not make."""
    number = project_number(name)
    with suppress(RegistryBusy, RegistryError):
        if number is not None and projects.registry.entry(number) is None:
            held = projects.registry.v1_project(number)
            if held is not None:
                return say("project_not_copied", name=held)
    return str(unknown)


def _answer(reply: Reply) -> JSONResponse:
    return JSONResponse(reply.result.model_dump(mode="json"), status_code=reply.status)
