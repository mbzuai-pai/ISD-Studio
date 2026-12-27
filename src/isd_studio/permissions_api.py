"""The routes of a project's permission settings (ADR 0006, sections 5 and 8). Only the
person may call them (the policy's R2), and every answer says in words what is allowed, what
of it is in use and why not, so that a page words nothing itself. A change is answered with
the settings as they then are.

A project is named by its UUID or its integer.
"""

import logging
import os
import secrets
from collections.abc import Callable
from typing import Any, cast

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StrictBool

from isd_studio import service_secret
from isd_studio.caller import Sessions
from isd_studio.commands_api import project_number
from isd_studio.paths import data_directory
from isd_studio.policy.model import PRESETS, Grant
from isd_studio.policy.state import (
    VIEW,
    Draft,
    SettingsRead,
    SettingsRefused,
    SettingsStore,
    expiry,
)
from isd_studio.session_tokens import external_file
from isd_studio.workspace.feed import ChangeFeed
from isd_studio.workspace.registry import Registry, RegistryBusy
from isd_studio.workspace.words import LIMIT_LABELS, say

router = APIRouter(prefix="/permissions")
_LOG = logging.getLogger(__name__)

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


class TrustGiven(BaseModel):
    model_config = ConfigDict(extra="forbid")

    files: dict[str, str | None]
    """What the person was shown: of each file that trust covers, its SHA-256, or None
    where there is none."""


class ExternalAsked(BaseModel):
    model_config = ConfigDict(extra="forbid")

    preset: str | None = None
    """What new sessions of the project start with, where left out."""


def _store(request: Request) -> SettingsStore:
    """The application's store, which also gives its tokens their snapshot; one of this
    request's own where it has none."""
    store = request.app.state.permissions
    if store is None:
        return SettingsStore(Registry(data_directory()))
    return cast(SettingsStore, store)


def _wake(request: Request) -> None:
    """Have every waiting read look again, so that what was just ended or withdrawn is
    taken up at once and not at the next heartbeat (ADR 0006, section 8). A service that
    did not make the change takes it up at that. Where the project routes are served, what
    a session's end calls for is done first."""
    changed = getattr(request.app.state, "sessions_changed", None)
    if changed is not None:
        changed()
    feed: ChangeFeed | None = getattr(request.app.state, "changes", None)
    if feed is not None:
        feed.wake_all()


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


def _session(
    store: SettingsStore, read: SettingsRead, session_id: str
) -> dict[str, Any]:
    held = read.held.sessions[session_id]
    over = expiry(held, store.now())
    in_force = read.held.preset_of(session_id)
    grants = []
    for grant in sorted(held.grants, key=_order):
        why = None
        if held.revoked:
            why = say("unused_revoked")
        elif in_force == "read-only" and grant != VIEW:
            why = say("unused_read_only")
        grants.append({**_told(grant), "in_force": why is None, "why_not": why})
    # apart, so that sending ``grants`` back allows none of them again
    lapsed = [
        {**_told(one.grant), "why": _lapsed(read, one.was)}
        for one in sorted(held.lapsed, key=lambda one: _order(one.grant))
    ]
    notes = []
    if held.revoked:
        notes.append(say("session_ended_by_you"))
    elif over is not None:
        notes.append(say(f"external_ended_{over}"))
    if held.full_was is not None:
        notes.append(_lapsed(read, held.full_was))
    elif held.preset == "full" and in_force != "full":
        notes.append(say("full_not_in_force", label=LIMIT_LABELS[in_force]))
    if held.origin != "internal":
        notes.append(say("session_outside"))
    return {
        "session": session_id,
        "origin": held.origin,
        "ended": held.revoked or over is not None,
        "made": held.made and held.made.isoformat(),
        "last_used": held.last_used and held.last_used.isoformat(),
        "token_file": (
            None if held.origin == "internal" else str(external_file(session_id))
        ),
        "preset": held.preset,
        "preset_in_force": in_force,
        "grants": grants,
        "lapsed": lapsed,
        "notes": notes,
    }


def _order(grant: Grant) -> tuple[str, str]:
    return grant.operation, grant.scope or ""


def _told(grant: Grant) -> dict[str, Any]:
    return {
        "operation": grant.operation,
        "scope": grant.scope,
        "words": _grant_words(grant),
    }


def _lapsed(read: SettingsRead, was: str | None) -> str:
    """Why something that was allowed no longer is: the folder's old place, or a
    forget."""
    if was is None:
        return say("unused_forgotten")
    return say("unused_moved", old=was, folder=read.entry.folder)


def _settings(
    store: SettingsStore, uuid: str, notes: tuple[str, ...] = ()
) -> dict[str, Any]:
    read = store.read(uuid)
    start = read.held.new_session_preset
    return {
        "project": uuid,
        "name": read.entry.name,
        "new_sessions": {"preset": start},
        "full": {
            "allowed": read.held.full_allowed,
            "warning": say("full_warning"),
            "lapsed": read.held.full_was and _lapsed(read, read.held.full_was),
        },
        "trust": _trust(store, read),
        "sessions": [_session(store, read, one) for one in sorted(read.held.sessions)],
        "notes": list(notes),
    }


def _trust(store: SettingsStore, read: SettingsRead) -> dict[str, Any]:
    trust = store.trust(read.entry.uuid)
    if trust.files is None:
        words = say("trust_file_unreadable", path=trust.unreadable)
    elif trust.trusted:
        words = say("trust_given")
    elif trust.given is not None:
        words = say("trust_lapsed", files=", ".join(trust.changed))
    elif read.held.trust_was is not None:
        words = say("trust_moved", old=read.held.trust_was, folder=read.entry.folder)
    else:
        words = say("trust_none")
    return {
        "trusted": trust.trusted,
        "words": words,
        "files": [
            {"name": name, "sha256": said, "changed": name in trust.changed}
            for name, said in (trust.files or {}).items()
        ],
        "note": say("trust_not_loaded_yet"),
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


@router.post("/projects/{project}/start-again", response_model=None)
def start_again(project: str, request: Request) -> dict[str, Any] | JSONResponse:
    """Start a project's settings again with the defaults, where they cannot be read."""
    store = _store(request)

    def act() -> dict[str, Any]:
        uuid = _uuid(store, project)
        aside = store.start_again(uuid)
        sessions: Sessions | None = request.app.state.sessions
        if sessions is not None:
            try:
                # no token from before may come to life with a record of the same name
                sessions.tokens.close_project(uuid)
            except (OSError, service_secret.UnsafeLocation):
                _LOG.warning("A token file of an ended session was left.")
        _wake(request)
        return _settings(store, uuid, (say("began_again", path=aside),))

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
        _wake(request)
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

        outside = False

        def apply(draft: Draft) -> None:
            nonlocal outside
            session = draft.settings.sessions.get(session_id)
            if session is None:
                raise SettingsRefused("session_unknown")
            outside = session.origin != "internal"
            if outside:
                draft.remove_session(session_id)
            else:
                draft.revoke(session_id)

        store.change(uuid, apply)
        sessions: Sessions | None = request.app.state.sessions
        if sessions is not None:  # here at once; elsewhere at its next request
            try:
                # The token file of an outside program is its owner's to remove. A revoke
                # opens no project: one that is this service's and is not open keeps
                # the file, and the token in it is dead.
                if outside and sessions.holds(uuid):
                    sessions.tokens.discard_external(session_id)
                else:
                    sessions.tokens.end(session_id)
            except (OSError, service_secret.UnsafeLocation):
                # the record has the change already, so no token of it is taken
                _LOG.warning("A token file of an ended session was left.")
        _wake(request)
        return _settings(store, uuid, (say("applies_next_request"),))

    return _answer(act)


@router.put("/projects/{project}/trust", response_model=None)
def give_trust(
    project: str, body: TrustGiven, request: Request
) -> dict[str, Any] | JSONResponse:
    """Trust the folder, for the files as the person was shown them."""
    store = _store(request)

    def act() -> dict[str, Any]:
        uuid = _uuid(store, project)
        now = store.trust(uuid)
        if now.files is None:
            raise SettingsRefused("trust_refused_unreadable", path=now.unreadable)
        if body.files != now.files:
            raise SettingsRefused("trust_files_changed")
        store.change(uuid, lambda draft: draft.set_trust(now.files))
        return _settings(store, uuid)

    return _answer(act)


@router.delete("/projects/{project}/trust", response_model=None)
def withdraw_trust(project: str, request: Request) -> dict[str, Any] | JSONResponse:
    store = _store(request)

    def act() -> dict[str, Any]:
        uuid = _uuid(store, project)
        store.change(uuid, lambda draft: draft.set_trust(None))
        return _settings(store, uuid)

    return _answer(act)


@router.post("/projects/{project}/external-sessions", response_model=None)
def make_external(
    project: str, body: ExternalAsked, request: Request
) -> dict[str, Any] | JSONResponse:
    """Make a session for a program outside Studio and write the file it reads its token
    from. Only the service that owns the project does this."""
    store = _store(request)

    def act() -> dict[str, Any]:
        uuid = _uuid(store, project)
        name = store.read(uuid).entry.name
        sessions: Sessions | None = request.app.state.sessions
        if sessions is None:
            raise SettingsRefused("external_not_served")
        if not sessions.owns(uuid):
            raise SettingsRefused("external_not_owner", name=name)
        session_id = f"ext-{secrets.token_hex(16)}"  # never given out again

        def apply(draft: Draft) -> None:
            settings = draft.settings
            preset = body.preset
            if preset is None:
                preset = settings.new_session_preset
            if preset not in PRESETS:
                raise SettingsRefused("preset_unknown")
            if preset == "full" and not settings.full_allowed:
                raise SettingsRefused("full_not_allowed", name=draft.entry.name)
            draft.add_session(
                session_id,
                origin="external",
                preset=preset,
                grants=frozenset(),
                made=store.now(),
            )

        store.change(uuid, apply)
        try:
            sessions.tokens.serve_external(session_id, uuid)
        except (
            LookupError,
            RuntimeError,
            OSError,
            service_secret.UnsafeLocation,
        ) as exc:
            store.change(uuid, lambda draft: draft.remove_session(session_id))
            raise SettingsRefused("external_not_made") from exc
        answer = _settings(store, uuid, (say("external_token_file"),))
        return {**answer, "made": session_id}

    return _answer(act)
