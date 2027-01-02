"""The service's routes under the policy (ADR 0006, section 4).

One dependency of the whole application: it finds the matched route's operation and asks
``decide``. A route with no row here is refused, so an API route cannot be added without
one. A mounted application or a plain Starlette route has no dependencies and passes
unasked; the application has none but its schema.
Who asks is what the request's credential says: the service secret is ``local``, the
desktop's is ``person`` and a session's token is that agent session, which authentication
lets through to its own project's routes alone (``isd_studio/caller.py``). The two secrets
may do everything version 1 did: its routes answer as before.
The routes of the person's API key and of the permission settings are the person's alone.
"""

from typing import Annotated

from fastapi import Depends, HTTPException, Request

from isd_studio.policy.decide import decide
from isd_studio.policy.model import Allow, Call, Deny, Snapshot
from isd_workspace_protocol import Actor

OUTSIDE = {("GET", "/health")}
"""Liveness, which needs no credential and so has no actor."""

WINDOW_ONLY = (
    "Only the ISD Studio window can see, save or remove a saved key. Without the window, "
    "start Studio with ANTHROPIC_API_KEY in its environment, as you would for claude in "
    "a terminal."
)
PERMISSIONS_IN_THE_WINDOW = (
    "Only the person can see or change permission settings, in the ISD Studio window."
)

ROUTES: dict[tuple[str, str], str] = {
    ("GET", "/credentials"): "credentials.status",
    ("PUT", "/credentials/anthropic-api-key"): "credentials.save",
    ("DELETE", "/credentials/anthropic-api-key"): "credentials.remove",
    ("GET", "/atlas"): "atlas.list",
    ("GET", "/atlas/features"): "atlas.features",
    ("POST", "/bench/metrics"): "bench.metrics",
    ("GET", "/bench/projects/{project_id}/probes/{artifact_id}"): "bench.probe",
    ("GET", "/bench/projects/{project_id}/reports/{artifact_id}"): "bench.report",
    ("POST", "/bench/splits"): "bench.split",
    ("GET", "/devices"): "service.devices",
    ("GET", "/jobs"): "jobs.list",
    ("POST", "/jobs"): "jobs.submit",
    ("GET", "/jobs/{job_id}"): "jobs.status",
    ("POST", "/jobs/{job_id}/cancel"): "jobs.cancel",
    ("GET", "/models"): "models.list",
    ("GET", "/models/heads"): "models.heads",
    ("GET", "/models/workflows"): "models.workflows",
    ("GET", "/operations"): "jobs.operations",
    ("GET", "/permissions/projects/{project}"): "permissions.read",
    ("PATCH", "/permissions/projects/{project}"): "permissions.change",
    (
        "PATCH",
        "/permissions/projects/{project}/sessions/{session_id}",
    ): "permissions.change",
    (
        "DELETE",
        "/permissions/projects/{project}/sessions/{session_id}",
    ): "permissions.change",
    ("PUT", "/permissions/projects/{project}/trust"): "permissions.change",
    ("DELETE", "/permissions/projects/{project}/trust"): "permissions.change",
    (
        "POST",
        "/permissions/projects/{project}/external-sessions",
    ): "permissions.change",
    ("POST", "/permissions/projects/{project}/start-again"): "permissions.change",
    ("POST", "/predictions"): "predictions.compute",
    ("GET", "/providers/riboloop"): "providers.riboloop",
    ("GET", "/status"): "service.status",
    ("GET", "/workspace/projects"): "projects.list",
    ("POST", "/workspace/projects"): "projects.create",
    ("GET", "/workspace/projects/{project_id}"): "projects.get",
    ("POST", "/workspace/projects/{project_id}/datasets"): "datasets.import",
    (
        "GET",
        "/workspace/projects/{project_id}/datasets/{dataset_id}/records",
    ): "datasets.records",
    ("POST", "/workspace/projects/{project_id}/experiments"): "experiments.create",
}

# The routes of version 2's projects, which the released application includes only in a preview
PROJECT_ROUTES: dict[tuple[str, str], str] = {
    ("GET", "/session"): "workspace.get",
    ("GET", "/workspace/projects/{project}/commands/{command_id}"): "workspace.get",
    (
        "POST",
        "/workspace/projects/{project}/commands/{command_id}/decision",
    ): "approvals.decide",
    ("GET", "/workspace/projects/{project}/changes"): "workspace.changes",
    ("GET", "/workspace/projects/{project}/state"): "workspace.state",
    ("GET", "/workspace/projects/{project}/events"): "workspace.changes",
    ("GET", "/workspace/projects/{project}/resolve"): "workspace.resolve",
    ("GET", "/workspace/projects/{project}/resource"): "workspace.get",
    ("GET", "/workspace/projects/{project}/resources"): "workspace.list",
    ("GET", "/workspace/projects/{project}/versions"): "workspace.get",
    ("GET", "/workspace/projects/{project}/structure"): "workspace.get",
    ("GET", "/workspace/projects/{project}/figure"): "workspace.get",
    ("GET", "/workspace/projects/{project}/picture"): "workspace.get",
    ("GET", "/workspace/projects/{project}/table"): "workspace.get",
    ("GET", "/workspace/projects/{project}/text"): "workspace.get",
    ("GET", "/workspace/projects/{project}/files"): "workspace.list",
    ("GET", "/workspace/projects/{project}/arrays"): "workspace.get",
    ("GET", "/workspace/projects/{project}/array"): "workspace.get",
    ("GET", "/workspace/projects/{project}/sequences"): "workspace.get",
    ("GET", "/workspace/projects/{project}/sequences/find"): "workspace.get",
    # the agent sessions, which no application includes yet (``agent_api``)
    ("GET", "/agent/projects/{project}/sessions"): "agent.read",
    ("POST", "/agent/projects/{project}/sessions"): "agent.control",
    ("POST", "/agent/projects/{project}/sessions/withdraw"): "agent.control",
    ("POST", "/agent/projects/{project}/sessions/{session_id}/name"): "agent.control",
    (
        "POST",
        "/agent/projects/{project}/sessions/{session_id}/resume",
    ): "agent.control",
    ("POST", "/agent/projects/{project}/sessions/{session_id}/open"): "agent.control",
    ("GET", "/agent/sessions/{session_id}"): "agent.read",
    ("GET", "/agent/sessions/{session_id}/events"): "agent.read",
    ("GET", "/agent/sessions/{session_id}/session-approvals"): "agent.read",
    ("POST", "/agent/sessions/{session_id}/messages"): "agent.control",
    ("DELETE", "/agent/sessions/{session_id}/held/{message_id}"): "agent.control",
    ("POST", "/agent/sessions/{session_id}/interrupt"): "agent.control",
    ("POST", "/agent/sessions/{session_id}/approvals/{approval_id}"): "agent.control",
    (
        "DELETE",
        "/agent/sessions/{session_id}/session-approvals/{session_approval_id}",
    ): "agent.control",
    ("POST", "/agent/sessions/{session_id}/configure"): "agent.control",
    ("POST", "/agent/sessions/{session_id}/fork"): "agent.control",
    ("POST", "/agent/sessions/{session_id}/close"): "agent.control",
    ("GET", "/agent/providers"): "agent.read",
}
BY_THE_COMMAND = {("POST", "/workspace/projects/{project}/commands")}
"""A command names its operation in its body, so the command core asks the policy about
it. Here it needs only a credential."""


def caller(request: Request) -> Actor | None:
    """Who a request is from, as the middleware read it from the credential. A route that
    records who asked depends on this; nothing takes it from a request's body."""
    return getattr(request.state, "actor", None)


def _whole_path(request: Request) -> str:
    """The matched route's path with every prefix it was included under. FastAPI keeps
    that beside the route, whose own path lacks a prefix given to ``include_router``."""
    included = request.scope.get("fastapi", {}).get("effective_route_context")
    return str(getattr(included or request.scope.get("route"), "path", ""))


async def authorize(
    request: Request, actor: Annotated[Actor | None, Depends(caller)]
) -> None:
    route = request.method, _whole_path(request)
    if route in OUTSIDE:
        return
    if actor is None:  # nothing checked a credential: refuse rather than guess
        raise HTTPException(401, detail="This request carries no credential.")
    if route in BY_THE_COMMAND:
        return
    holder = getattr(request.state, "holder", None)  # a session's token's
    named = request.path_params
    call = Call(
        actor=actor,
        operation=ROUTES.get(route) or PROJECT_ROUTES.get(route, ""),
        # A token's project is its credential's, which authentication has held against
        # the route's; anyone else's is what the route names.
        project=holder.project
        if holder
        else named.get("project_id", named.get("project")),
        # a project that is not there gets the route's own answer, as before
        project_known=True,
    )
    snapshot = request.app.state.sessions.snapshot() if holder else Snapshot()
    answer = decide(call, snapshot)
    if not isinstance(answer, Allow):
        detail = "Studio's policy does not allow this."
        if answer == Deny("person_only"):
            # a script, or a service without a window, is told how a key does reach
            # Studio, and where permissions are changed
            if call.operation.startswith("credentials."):
                detail = WINDOW_ONLY
            elif call.operation.startswith("permissions."):
                detail = PERMISSIONS_IN_THE_WINDOW
        raise HTTPException(403, detail=detail)


GATE = Depends(authorize)
"""Give this to the application, which then asks about every request."""
