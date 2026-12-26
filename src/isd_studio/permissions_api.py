"""The routes of a project's permission settings (ADR 0006, sections 5 and 8). Only the
person may call them (the policy's R2), and every answer says in words what is allowed, what
of it is in use and why not, so that a page words nothing itself. A change is answered with
the settings as they then are.

A project is named by its UUID or its integer.
"""

import os
from collections.abc import Callable
from typing import Any, cast

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StrictBool

from isd_studio.commands_api import project_number
from isd_studio.paths import data_directory
from isd_studio.policy.model import PRESETS, Grant
from isd_studio.policy.state import (
    VIEW,
    Draft,
    SettingsRead,
    SettingsRefused,
    SettingsStore,
)
from isd_studio.workspace.registry import Registry, RegistryBusy
from isd_studio.workspace.words import say

router = APIRouter(prefix="/permissions")

_SCOPE_LIMIT = 4096  # characters of an operation's name or a folder's path


class ProjectChange(BaseModel):
    """What to change; what is left out stays."""

    model_config = ConfigDict(extra="forbid")

    default_preset: str | None = None
    """``read-only`` or ``ask``; ``project`` or None for no tighter one."""
    full_allowed: StrictBool | None = None


class GrantAsked(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation: str
    scope: str | None = None


class SessionChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    preset: str | None = None
    grants: list[GrantAsked] | None = None
    """All of the session's grants: one that is left out is taken away."""


def _store(request: Request) -> SettingsStore:
    """The application's store, which also gives its tokens their snapshot; one of this
    request's own where it has none."""
    store = request.app.state.permissions
    if store is None:
        return SettingsStore(Registry(data_directory()))
    return cast(SettingsStore, store)


def _answer(act: Callable[[], dict[str, Any]]) -> dict[str, Any] | JSONResponse:
    try:
        return act()
    except SettingsRefused as refusal:
        status = {"project_unknown": 404, "session_unknown": 404}.get(refusal.code, 409)
        return JSONResponse(
            status_code=status, content={"detail": str(refusal), "code": refusal.code}
        )
    except RegistryBusy as busy:
        return JSONResponse(
            status_code=503, content={"detail": str(busy), "code": busy.code}
        )


def _uuid(store: SettingsStore, project: str) -> str:
    number = project_number(project)
    if number is None:
        return project
    entry = store.registry.entry(number)
    if entry is None:
        raise SettingsRefused("project_unknown")
    return entry.uuid


def _grant_words(grant: Grant) -> str:
    if grant == VIEW:
        return say("grant_view")
    if grant.operation == "jobs.submit":
        return say("grant_jobs", operation=grant.scope)
    if grant.operation == "artifacts.export":
        return say("grant_export", path=grant.scope)
    return grant.operation  # written by something newer: it allows nothing here


def _session(read: SettingsRead, session_id: str) -> dict[str, Any]:
    kept, held = read.kept.sessions[session_id], read.held.sessions[session_id]
    in_force = read.held.preset_of(session_id)
    moved = read.kept.folder != str(read.entry.folder)
    lapsed = (
        say("unused_moved", old=read.kept.folder, folder=read.entry.folder)
        if moved
        else say("unused_forgotten")
    )
    grants = []
    for grant in sorted(
        kept.grants | held.grants, key=lambda g: (g.operation, g.scope or "")
    ):
        why = None
        if grant not in held.grants:
            why = lapsed
        elif held.revoked:
            why = say("unused_revoked")
        elif in_force == "read-only" and grant != VIEW:
            why = say("unused_read_only")
        grants.append(
            {
                "operation": grant.operation,
                "scope": grant.scope,
                "words": _grant_words(grant),
                "in_force": why is None,
                "why_not": why,
            }
        )
    notes = []
    if held.revoked:
        notes.append(say("session_ended_by_you"))
    if kept.preset == "full" and held.preset != "full":
        notes.append(lapsed)
    if held.preset == "full" and in_force != "full":
        notes.append(say("full_not_in_force"))
    if held.origin != "internal":
        notes.append(say("session_outside"))
    return {
        "session": session_id,
        "origin": held.origin,
        "ended": held.revoked,
        "preset": kept.preset,
        "preset_in_force": in_force,
        "preset_words": _preset_words(in_force),
        "grants": grants,
        "notes": notes,
    }


def _preset_words(preset: str) -> str:
    if preset not in PRESETS:
        return say("preset_unknown")
    return say(f"preset_{preset.replace('-', '_')}")


def _settings(
    store: SettingsStore, uuid: str, notes: tuple[str, ...] = ()
) -> dict[str, Any]:
    read = store.read(uuid)
    start = read.held.new_session_preset
    return {
        "project": uuid,
        "name": read.entry.name,
        "new_sessions": {"preset": start, "words": _preset_words(start)},
        "full": {"allowed": read.held.full_allowed, "warning": say("full_warning")},
        "sessions": [_session(read, one) for one in sorted(read.held.sessions)],
        "notes": list(notes),
    }


@router.get("/projects/{project}", response_model=None)
def look(project: str, request: Request) -> dict[str, Any] | JSONResponse:
    store = _store(request)
    return _answer(lambda: _settings(store, _uuid(store, project)))


@router.patch("/projects/{project}", response_model=None)
def change_project(
    project: str, body: ProjectChange, request: Request
) -> dict[str, Any] | JSONResponse:
    store = _store(request)

    def act() -> dict[str, Any]:
        uuid = _uuid(store, project)

        def apply(draft: Draft) -> None:
            if "default_preset" in body.model_fields_set:
                preset = body.default_preset
                if preset not in (None, "project", "ask", "read-only"):
                    raise SettingsRefused("default_preset_not_tighter")
                draft.set_default_preset(None if preset == "project" else preset)
            if body.full_allowed is not None:
                draft.set_full_allowed(body.full_allowed)

        store.change(uuid, apply)
        return _settings(store, uuid, (say("applies_next_request"),))

    return _answer(act)


@router.patch("/projects/{project}/sessions/{session_id}", response_model=None)
def change_session(
    project: str, session_id: str, body: SessionChange, request: Request
) -> dict[str, Any] | JSONResponse:
    store = _store(request)

    def act() -> dict[str, Any]:
        uuid = _uuid(store, project)

        def apply(draft: Draft) -> None:
            session = draft.settings.sessions.get(session_id)
            if session is None:
                raise SettingsRefused("session_unknown")
            if session.revoked:
                raise SettingsRefused("session_revoked")
            if body.preset is not None:
                if body.preset not in PRESETS:
                    raise SettingsRefused("preset_unknown")
                if body.preset == "full" and not draft.settings.full_allowed:
                    raise SettingsRefused("full_not_allowed", name=draft.entry.name)
                draft.set_preset(session_id, body.preset)
            if body.grants is not None:
                draft.set_grants(session_id, frozenset(map(_granted, body.grants)))

        store.change(uuid, apply)
        return _settings(store, uuid, (say("applies_next_request"),))

    return _answer(act)


def _granted(asked: GrantAsked) -> Grant:
    """One of the three grants, or a refusal."""
    operation, scope = asked.operation, asked.scope
    if operation == VIEW.operation and scope is None:
        return VIEW
    if scope and len(scope) <= _SCOPE_LIMIT and scope.isprintable():
        if operation == "jobs.submit":
            return Grant(operation, scope)
        if operation == "artifacts.export":
            if not os.path.isabs(scope):
                raise SettingsRefused("grant_folder_not_absolute")
            return Grant(operation, os.path.realpath(scope))
    raise SettingsRefused("grant_unknown")


@router.delete("/projects/{project}/sessions/{session_id}", response_model=None)
def revoke(
    project: str, session_id: str, request: Request
) -> dict[str, Any] | JSONResponse:
    """End a session's use of Studio. An external session leaves the project's file; one
    that runs inside Studio stays listed as ended."""
    store = _store(request)

    def act() -> dict[str, Any]:
        uuid = _uuid(store, project)

        def apply(draft: Draft) -> None:
            session = draft.settings.sessions.get(session_id)
            if session is None:
                raise SettingsRefused("session_unknown")
            if session.origin == "internal":
                draft.revoke(session_id)
            else:
                draft.remove_session(session_id)

        store.change(uuid, apply)
        sessions = request.app.state.sessions
        if sessions is not None:  # here at once; elsewhere at its next request
            sessions.tokens.end(session_id)
        return _settings(store, uuid, (say("applies_next_request"),))

    return _answer(act)
