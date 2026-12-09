"""Loopback service owned by the desktop process."""

import os
import platform
import socket
import subprocess
import sys
import threading
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from isd_studio import bench_api, jobs_api
from isd_studio.atlas import api as atlas_api
from isd_studio.atlas.acquire import resource_cli as atlas_cli
from isd_studio.core.provider import JsonValue, dispatch
from isd_studio.jobs import JobHandler, Jobs
from isd_studio.paths import data_directory
from isd_studio.providers import models_api, resources, riboloop
from isd_studio.workspace_api import router as workspace_router

JOB_HANDLERS: dict[str, JobHandler] = {
    "runtime.check_device": jobs_api.check_device,
    **bench_api.JOB_HANDLERS,
    **models_api.JOB_HANDLERS,
}


JOB_HANDLERS.update(atlas_api.JOB_HANDLERS)


@asynccontextmanager
async def lifespan(service: FastAPI) -> AsyncIterator[None]:
    jobs = Jobs(data_directory() / "jobs.sqlite3", JOB_HANDLERS)
    service.state.jobs = jobs
    try:
        yield
    finally:
        jobs.close()


app = FastAPI(lifespan=lifespan)
app.include_router(jobs_api.router)
app.include_router(atlas_api.router)
app.include_router(bench_api.router)
app.include_router(models_api.router)
app.include_router(workspace_router)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])


@app.middleware("http")
async def refuse_cross_origin(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    # Browsers label requests from other sites with Origin, including bodyless form
    # posts such as job cancellation. Desktop, SDK, CLI and MCP clients send none.
    origin = request.headers.get("origin")
    if origin is not None and origin != f"http://{request.headers.get('host')}":
        return JSONResponse(
            status_code=403, content={"detail": "Cross-origin requests are refused."}
        )
    return await call_next(request)


@app.get("/operations")
def operations() -> dict[str, list[str]]:
    return {"operations": sorted(JOB_HANDLERS)}


@app.get("/health")
def health() -> dict[str, str | int]:
    return {"status": "ok", "pid": os.getpid(), "python": platform.python_version()}


class PredictionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sequence: str = Field(max_length=16384)


@app.get("/providers/riboloop")
def riboloop_status() -> dict[str, object]:
    root = riboloop.data_root()
    return {
        "ready": riboloop.ready(root),
        "setup_command": riboloop.setup_command(),
        "torch": riboloop.torch_status(root),
        "model": riboloop.MODEL,
        "head": riboloop.HEAD,
        "depth": 12,
        "seed": 44,
    }


@app.post("/predictions", response_model=None)
def predict_rna(body: PredictionInput) -> dict[str, JsonValue]:
    try:
        result = dispatch(
            riboloop.provider,
            "predict",
            {
                "inputs": {"sequence": body.sequence},
                "data_source": "user input",
                "parameters": {},
            },
        )
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except BlockingIOError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(
            status_code=504,
            detail="The local RiboLoop prediction exceeded 180 seconds.",
        ) from exc
    except subprocess.CalledProcessError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"The RiboLoop worker exited with code {exc.returncode}. Re-run provider setup to repair missing dependencies or files.",
        ) from exc
    except (subprocess.SubprocessError, OSError) as exc:
        raise HTTPException(
            status_code=502,
            detail="The local RiboLoop provider failed. Check setup and try again.",
        ) from exc
    return {
        **result["outputs"],
        "model": result["model_id"],
        "model_revision": result["model_revision"],
        "data_source": result["data_source"],
        **result["parameters"],
    }


def main() -> None:
    config = uvicorn.Config(
        app,
        loop="asyncio",
        http="h11",
        ws="none",
        log_config=None,
        timeout_graceful_shutdown=2,
    )
    server = uvicorn.Server(config)

    def stop_when_owner_exits() -> None:
        sys.stdin.buffer.read()
        server.should_exit = True
        riboloop.stop_predictions()
        jobs = getattr(app.state, "jobs", None)
        if jobs is not None:
            jobs.close()

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", int(os.environ.get("ISD_STUDIO_PORT", "0"))))
        listener.listen()
        print(listener.getsockname()[1], flush=True)
        threading.Thread(target=stop_when_owner_exits, daemon=True).start()
        server.run(sockets=[listener])


if __name__ == "__main__":
    if sys.argv[1:2] == ["--install-riboloop"]:
        riboloop.install(sys.argv[2:])
    elif sys.argv[1:2] == ["--riboloop-wheelhouse"]:
        riboloop.prepare_wheelhouse(sys.argv[2:])
    elif sys.argv[1:2] == ["--model-resources"]:
        resources.resource_cli(sys.argv[2:])
    elif sys.argv[1:2] == ["--atlas-resources"]:
        atlas_cli(sys.argv[2:])
    else:
        main()
