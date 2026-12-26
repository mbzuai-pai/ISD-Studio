"""Version 1's routes under the policy (ADR 0006, section 4).

One dependency of the whole application: it finds the matched route's operation and asks
``decide``. A route with no row here is refused, so an API route cannot be added without
one. A mounted application or a plain Starlette route has no dependencies and passes
unasked; the application has none but its schema.
Who asks is what the request's credential says: the service secret is ``local`` and the
desktop's is ``person``. Both may do everything version 1 did: every route answers as before.
"""

from typing import Annotated

from fastapi import Depends, HTTPException, Request

from isd_studio.policy.decide import decide
from isd_studio.policy.model import Allow, Call, Snapshot
from isd_workspace_protocol import Actor

OUTSIDE = {("GET", "/health")}
"""Liveness, which needs no credential and so has no actor."""

ROUTES: dict[tuple[str, str], str] = {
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
    path = _whole_path(request)
    if (request.method, path) in OUTSIDE:
        return
    if actor is None:  # nothing checked a credential: refuse rather than guess
        raise HTTPException(401, detail="This request carries no credential.")
    call = Call(
        actor=actor,
        operation=ROUTES.get((request.method, path), ""),
        # a project that is not there gets the route's own answer, as before
        project=request.path_params.get("project_id"),
    )
    if not isinstance(decide(call, Snapshot()), Allow):
        raise HTTPException(403, detail="Studio's policy does not allow this.")


GATE = Depends(authorize)
"""Give this to the application, which then asks about every request."""
