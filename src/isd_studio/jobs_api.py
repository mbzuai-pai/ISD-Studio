"""HTTP entry points for the local job queue and compute devices."""

import json
from typing import TYPE_CHECKING, Annotated, Literal, cast

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from pydantic import JsonValue as InputValue

from isd_studio.core.provider import JsonValue
from isd_studio.jobs import JobContext, Jobs
from isd_studio.messages import setup_message
from isd_studio.policy.v1 import caller
from isd_studio.providers import riboloop, torch_build
from isd_studio.providers.riboloop import device_options
from isd_workspace_protocol import Actor

if TYPE_CHECKING:
    from isd_studio.job_commands import ProjectJobs

router = APIRouter()


def select_device(requested: str) -> str:
    if requested == "cpu":
        return requested
    devices = device_options()
    if requested == "auto":
        return next((key for key in ("cuda", "mps") if key in devices), "cpu")
    if requested not in devices:
        raise ValueError(
            f"Device {requested} is unavailable. Choose from {', '.join(devices)}."
        )
    return requested


def check_device(params: dict[str, JsonValue], context: JobContext) -> JsonValue:
    """Exercise the selected PyTorch device with a small known matrix product."""
    python = riboloop.python_path(riboloop.data_root())
    if not python.is_file():
        raise FileNotFoundError(
            setup_message(
                "The PyTorch device check needs the optional RiboLoop environment, "
                "which is not set up.",
                "the setup command on the Single sequence page",
                [riboloop.setup_command()],
            )
        )
    dtype = params.get("dtype", "float32")
    if dtype not in ("float32", "float64"):
        raise ValueError("Choose float32 or float64 for the device check")
    context.progress(0.1, "Starting the local compute runtime")
    script = (
        "import json,sys,torch\n"
        "a=torch.tensor([[1.,2.],[3.,4.]],device=sys.argv[1],dtype=getattr(torch,sys.argv[2])); b=a@a.T\n"
        "print(json.dumps({'device':b.device.type,'values':b.cpu().tolist(),'torch':str(torch.__version__)}))"
    )
    out = context.run_process(
        [str(python), "-I", "-c", script, context.device, str(dtype)], timeout=90
    )
    context.progress(0.95, "Device calculation completed")
    return cast(JsonValue, json.loads(out))


class JobInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: str
    parameters: dict[str, InputValue] = Field(default_factory=dict)
    device: Literal["auto", "cpu", "cuda", "mps"] = "auto"
    project_id: int | None = Field(default=None, gt=0)


@router.get("/devices")
def devices() -> dict[str, object]:
    options = device_options()
    preferred = next((key for key in ("cuda", "mps") if key in options), "cpu")
    root = riboloop.data_root()
    version = torch_build.installed_version(root / riboloop.RUNTIME_REVISION)
    return {
        "devices": [{"id": k, "name": v} for k, v in options.items()],
        "default": preferred,
        # The PyTorch build these devices come from (null until setup has run).
        "torch": version,
    }


@router.post("/jobs", status_code=202, response_model=None)
def submit(
    body: JobInput,
    request: Request,
    actor: Annotated[Actor | None, Depends(caller)],
) -> dict[str, JsonValue]:
    jobs: Jobs = request.app.state.jobs
    projects: ProjectJobs | None = request.app.state.project_jobs
    try:
        # In a preview, a job of a project in a folder is asked for as a command is.
        if projects is not None and actor is not None and body.project_id is not None:
            record = projects.submit_v1(
                actor, body.project_id, body.operation, body.parameters, body.device
            )
            if record is not None:
                return record
        return jobs.submit(
            body.operation,
            body.parameters,
            select_device(body.device),
            body.project_id,
            submitter=actor,
        )
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(503, detail=str(exc)) from exc


@router.get("/jobs", response_model=None)
def history(
    request: Request, project_id: int | None = None
) -> list[dict[str, JsonValue]]:
    jobs: Jobs = request.app.state.jobs
    return jobs.list(project_id)


@router.get("/jobs/{job_id}", response_model=None)
def get(job_id: int, request: Request) -> dict[str, JsonValue]:
    jobs: Jobs = request.app.state.jobs
    try:
        return jobs.get(job_id)
    except KeyError as exc:
        raise HTTPException(404, detail="Job not found") from exc


@router.post("/jobs/{job_id}/cancel", response_model=None)
def cancel(
    job_id: int,
    request: Request,
    actor: Annotated[Actor | None, Depends(caller)],
) -> dict[str, JsonValue]:
    jobs: Jobs = request.app.state.jobs
    projects: ProjectJobs | None = request.app.state.project_jobs
    try:
        if projects is not None and actor is not None:
            record = projects.cancel_v1(actor, job_id)
            if record is not None:
                return record
        return jobs.cancel(job_id)
    except KeyError as exc:
        raise HTTPException(404, detail="Job not found") from exc
    except RuntimeError as exc:
        raise HTTPException(409, detail=str(exc)) from exc
