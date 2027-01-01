"""Loopback service owned by the desktop process or by `isd-studio serve`."""

import hmac
import os
import platform
import socket
import subprocess
import sys
import threading
from collections.abc import AsyncIterator, Callable
from contextlib import (
    AbstractContextManager,
    asynccontextmanager,
    nullcontext,
    suppress,
)
from typing import Any, NoReturn

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send

from isd_studio import (
    bench_api,
    caller,
    credentials_api,
    job_inputs,
    jobs_api,
    permissions_api,
    preview,
    project_routes,
    safeguards,
    service_secret,
    workspace,
)
from isd_studio.atlas import api as atlas_api
from isd_studio.atlas.acquire import resource_cli as atlas_cli
from isd_studio.core.provider import JsonValue, dispatch
from isd_studio.credentials import store as credential_store
from isd_studio.credentials.calls import Calls
from isd_studio.jobs import JobHandler, Jobs
from isd_studio.paths import data_directory
from isd_studio.policy import v1 as policy_v1
from isd_studio.providers import models_api, resources, riboloop
from isd_studio.service_end import Ending
from isd_studio.workspace.answering import Unanswered
from isd_studio.workspace.database_files import JOBS_FILE
from isd_studio.workspace.feed import ChangeFeed
from isd_studio.workspace.registry import RegistryBusy, RegistryError
from isd_studio.workspace.words import say
from isd_studio.workspace_api import router as workspace_router
from isd_workspace_protocol import Actor

JOB_HANDLERS: dict[str, JobHandler] = {
    "runtime.check_device": jobs_api.check_device,
    **bench_api.JOB_HANDLERS,
    **models_api.JOB_HANDLERS,
}


JOB_HANDLERS.update(atlas_api.JOB_HANDLERS)
# Checks made when a job is submitted. A test that replaces a handler with a stand-in
# that takes other parameters removes its check too.
JOB_CHECKS = dict(job_inputs.CHECKS)


@asynccontextmanager
async def lifespan(service: FastAPI) -> AsyncIterator[None]:
    workspace.start()
    service.state.preview = False
    routes: AbstractContextManager[None] = nullcontext()
    if preview.wanted():  # first: what it refuses, nothing has written to
        port = getattr(service.state, "port", None)
        projects = preview.open_projects(port)
        workspace.use_projects(projects)
        service.state.preview = True
        address = "http://127.0.0.1" if port is None else f"http://127.0.0.1:{port}"
        routes = project_routes.mounted(service, projects, address)
    jobs = Jobs(data_directory() / JOBS_FILE, JOB_HANDLERS, JOB_CHECKS)
    service.state.jobs = jobs
    sessions: caller.Sessions | None = service.state.sessions
    if sessions is not None:
        sessions.tokens.sweep()  # the files of launches that have ended
    try:
        with routes:  # a preview's project routes, which see to their own tokens
            yield
    finally:
        if service.state.preview:
            preview.stop(jobs)
        else:
            jobs.close()
        if sessions is not None:
            sessions.tokens.close()


# The only route served without the service secret. It says that a Studio service is
# listening and, when asked, proves that this service knows the secret in a client's
# record, so that the client checks the service before sending the secret itself.
OPEN_ROUTES = frozenset({"/health"})
# One fixed sentence for every refusal: it depends on nothing in the request.
CANNOT_CHECK = caller.CANNOT_CHECK
REFUSED = (
    "This ISD Studio service needs its per-launch secret, which Studio clients from "
    "this version on send for you (for other programs, see `isd-studio auth-header`)."
)


class RequireSecret:
    """Refuse every request except OPEN_ROUTES unless it carries a secret of this service
    or a session's token that opens the route, and note who that says the request is from.

    The check wraps the whole application, so a route added later is protected without
    further code, and closed to tokens until ``caller.TOKEN_ROUTES`` lists it. A missing,
    malformed or wrong credential gets one identical refusal, and so does a token anywhere
    but on its own project's routes, and an unknown path: a refused caller learns nothing
    about the service.
    """

    def __init__(self, inner: ASGIApp) -> None:
        self.inner = inner

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        if scope["type"] == "http" and scope["path"] not in OPEN_ROUTES:
            try:
                asked = await _asked_by(scope)
            except Unanswered as exc:
                await _not_now(exc)(scope, receive, send)
                return
            except _SettingsUnreadable:
                # to the holder of a good token alone, and with no path in it
                told = say("denied_settings_unreadable")
                unable = JSONResponse(status_code=403, content={"detail": told})
                await unable(scope, receive, send)
                return
            except (
                RegistryBusy,
                RegistryError,
                OSError,
                service_secret.UnsafeLocation,
            ):
                unable = JSONResponse(status_code=503, content={"detail": CANNOT_CHECK})
                await unable(scope, receive, send)
                return
            if asked is None:
                refusal = JSONResponse(
                    status_code=401,
                    content={"detail": REFUSED},
                    headers={"WWW-Authenticate": "Bearer"},
                )
                await refusal(scope, receive, send)
                return
            scope.setdefault("state", {}).update(asked)
        await self.inner(scope, receive, send)


# What the application holds of each secret, and who a request that carries it is from
CREDENTIALS = (("desktop_secret", "person"), ("service_secret", "local"))


async def _asked_by(scope: Scope) -> dict[str, Any] | None:
    """Who the request's one credential names, as ``actor``, and for a session's token
    its ``holder``; None without a valid one, or with two."""
    values = [v for k, v in scope["headers"] if k == b"authorization"]
    if len(values) != 1:
        return None
    scheme, _, token = values[0].partition(b" ")
    if scheme.lower() != b"bearer":
        return None
    token = token.strip()
    for held, kind in CREDENTIALS:
        expected = getattr(scope["app"].state, held, None)
        # Compare in constant time; the length of a valid secret is public.
        if isinstance(expected, str) and hmac.compare_digest(
            token, expected.encode("ascii")
        ):
            return {"actor": Actor(kind=kind), "holder": None}
    sessions: caller.Sessions | None = getattr(scope["app"].state, "sessions", None)
    if sessions is None or not token.startswith(caller.TOKEN_PREFIX):
        return None
    asked = scope["method"], scope["path"], token.decode("ascii", "replace")
    holder = await run_in_threadpool(sessions.admit, *asked)
    if holder is None and await run_in_threadpool(sessions.unread, *asked):
        raise _SettingsUnreadable
    return None if holder is None else {"actor": holder.actor, "holder": holder}


class _SettingsUnreadable(Exception):
    pass


class RefuseCrossOrigin:
    """Refuse a request that a browser labels as another site's.

    Browsers label requests from other sites with Origin, including bodyless form posts
    such as job cancellation. Desktop, SDK, CLI and MCP clients send none. Plain ASGI, so
    that an answer that is streamed goes straight to the server.
    """

    def __init__(self, inner: ASGIApp) -> None:
        self.inner = inner

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            headers = Headers(scope=scope)
            origin = headers.get("origin")
            if origin is not None and origin != f"http://{headers.get('host')}":
                refusal = JSONResponse(
                    status_code=403,
                    content={"detail": "Cross-origin requests are refused."},
                )
                await refusal(scope, receive, send)
                return
        await self.inner(scope, receive, send)


# A browser cannot attach the secret to a page it opens, and the interactive pages load
# their scripts from a CDN, so they are not served. /openapi.json needs the secret.
app = FastAPI(
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    dependencies=[policy_v1.GATE],
)
app.state.credentials = Calls(credential_store.NoStore())  # until serve() opens one
app.state.changes = ChangeFeed()  # server() makes one for each run
# Set where the routes of version 2's projects are included, which alone open to a token
app.state.sessions = None
app.state.project_jobs = None  # with them: the jobs of those projects
# Set with the sessions, whose snapshot comes from it
app.state.permissions = None
app.state.sessions_changed = None  # with them: what a session's end calls for
app.state.preview = False  # whether this run previews the workspace: the lifespan says
app.include_router(credentials_api.router)
app.include_router(permissions_api.router)
app.include_router(jobs_api.router)
app.include_router(atlas_api.router)
app.include_router(bench_api.router)
app.include_router(models_api.router)
app.include_router(workspace_router)
app.add_middleware(RequireSecret)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
app.add_middleware(RefuseCrossOrigin)  # the last added is the first a request meets


def _not_now(exc: Unanswered) -> JSONResponse:
    """503 for a call that was not made because a project's folder does not answer, or
    too many wait for the project: with when to ask again."""
    return JSONResponse(
        status_code=503,
        content={"detail": str(exc)},
        headers={"Retry-After": str(exc.retry_after)},
    )


@app.exception_handler(Unanswered)
async def refuse_unanswered(request: Request, exc: Unanswered) -> JSONResponse:
    return _not_now(exc)


@app.exception_handler(RequestValidationError)
async def refuse_invalid_request(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    """422 without the value that was rejected, which FastAPI's own answer repeats: a
    body that holds a key must not come back, nor be printed by a client that shows the
    answer."""
    text = safeguards.SECRETS.text
    detail = [
        {
            "type": error["type"],
            "loc": [text(p) if isinstance(p, str) else p for p in error["loc"]],
            "msg": text(error["msg"]),
        }
        for error in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": detail})


@app.get("/operations")
def operations() -> dict[str, list[str]]:
    return {"operations": sorted(JOB_HANDLERS)}


@app.get("/health")
def health(request: Request) -> dict[str, str]:
    """Liveness without the secret: only that a Studio service is listening here."""
    reply = {"status": "ok", "service": "isd-studio"}
    if request.app.state.preview:
        reply["preview"] = "workspace"
    challenge = request.headers.get(service_secret.CHALLENGE_HEADER, "")
    secret = getattr(request.app.state, "service_secret", None)
    token_id = request.headers.get(caller.TOKEN_ID_HEADER)
    if not service_secret.is_challenge(challenge):
        return reply
    if token_id is None:
        if isinstance(secret, str):
            reply["proof"] = service_secret.proof(secret, challenge)
        return reply
    # A token's holder never reads the record: what proves the service to it is that it
    # knows the token. An id that is not live gets no proof.
    sessions: caller.Sessions | None = request.app.state.sessions
    if sessions is not None:
        with suppress(
            RegistryBusy, RegistryError, OSError, service_secret.UnsafeLocation
        ):
            proof = sessions.tokens.proof(token_id, challenge)
            if proof is not None:
                reply["proof"] = proof
    return reply


@app.get("/status")
def status(request: Request) -> dict[str, str | int | list[str]]:
    return {
        "status": "ok",
        "pid": os.getpid(),
        "python": platform.python_version(),
        # Concerns about where the service keeps its record, such as a data folder
        # that a group can change. Also written to the service log at start.
        "warnings": list(getattr(request.app.state, "location_warnings", [])),
    }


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


class _Server(uvicorn.Server):
    """uvicorn waits for the requests under way before it ends the application, so a
    client that waits for a change is answered first."""

    async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
        app.state.changes.close()
        await super().shutdown(sockets)


def server(**options: Any) -> uvicorn.Server:
    app.state.changes = ChangeFeed()  # the one of an earlier run has ended its waits
    config = uvicorn.Config(app, loop="asyncio", http="h11", ws="none", **options)
    return _Server(config)


class StartError(RuntimeError):
    """The service could not start; the message says why and what to do."""


def ending(service: uvicorn.Server) -> Ending:
    """How this service ends, and with it the work it is running."""

    def stop() -> None:
        app.state.credentials.close()  # a dialog must not keep the service up
        riboloop.stop_predictions()
        jobs = getattr(app.state, "jobs", None)
        if jobs is not None:
            jobs.close()

    def kill() -> None:
        riboloop.kill_predictions()
        jobs = getattr(app.state, "jobs", None)
        if jobs is not None:
            jobs.kill_processes()

    return Ending(service, stop, kill)


def serve(
    service: uvicorn.Server,
    port: int,
    secret: str,
    ready: Callable[[int], None],
    desktop_secret: str | None = None,
    end: Ending | None = None,
    ends_process: bool = False,
) -> None:
    """Bind the loopback port, record the service for its user's clients, then serve.

    The record is written only once the port is bound, so a service that cannot bind
    never replaces the record of the one already listening, and it is removed on stop.
    ``desktop_secret`` is the desktop shell's own; a service without a desktop has none.
    A signal ends the service through ``end``, after the clean-up below. A caller that
    ends its process with the service says so, and the end then has a limit.
    """
    secrets = [secret] if desktop_secret is None else [secret, desktop_secret]
    if not all(service_secret.is_secret(value) for value in secrets):
        raise ValueError("A service secret has 64 lowercase hexadecimal characters.")
    if desktop_secret == secret:
        raise ValueError("The desktop's secret is not the service secret.")
    previews = preview.wanted()
    if previews:
        try:
            preview.check()  # before the record, which is written in the data folder
        except preview.Refused as exc:
            raise StartError(str(exc)) from exc
    try:
        store = credential_store.open_store()
    except ValueError as exc:
        raise StartError(str(exc)) from exc
    app.state.credentials = Calls(store)
    app.state.service_secret = secret
    app.state.desktop_secret = desktop_secret
    safeguards.protect_logs(*secrets)  # after the server's configuration set up logging
    with socket.socket() as listener:
        if sys.platform == "win32":
            # No other socket, of any account, may bind this port beside the service.
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind(("127.0.0.1", port))
        except OSError as exc:
            raise StartError(
                f"The local Studio service could not listen on 127.0.0.1:{port} "
                f"({exc.strerror or exc}). Another program may be using that port."
            ) from exc
        listener.listen()
        bound = int(listener.getsockname()[1])
        app.state.location_warnings = []
        app.state.port = bound  # which the lock of each project names
        end = end or ending(service)
        with (
            end.signals(ends_process),
            service_secret.service_record(
                bound,
                secret,
                app.state.location_warnings,
                run=preview.RUN if previews else None,
            ),
        ):
            try:
                ready(bound)
                service.run(sockets=[listener])
            finally:
                end.ask()  # however the run ended, what is left of it has a limit
                riboloop.stop_predictions()


def refuse_to_start(reason: str) -> NoReturn:
    """Explain on the line where the port would be, which the desktop shell reads and
    shows, then exit. The reason never contains the secret."""
    print("ISD_RUNTIME_ERROR " + " ".join(reason.split()), flush=True)
    raise SystemExit(reason)


# The desktop shell starts its service with this argument: its own secret follows the
# service's on stdin. The service does not wait for a second line that nothing announced.
DESKTOP_ARGUMENT = "--desktop"


def main(desktop: bool = False) -> None:
    """The desktop's service: the secrets arrive on stdin, and EOF stops it."""
    safeguards.harden_process()  # before the secrets are in this process
    try:
        secret = service_secret.read_launch_secret(sys.stdin.buffer)
        own = (
            service_secret.read_desktop_secret(sys.stdin.buffer, secret)
            if desktop
            else None
        )
    except ValueError as exc:
        refuse_to_start(str(exc))
    service = server(log_config=None, timeout_graceful_shutdown=2)

    end = ending(service)

    def stop_when_owner_exits() -> None:
        # Not sys.stdin.buffer.read(): that holds the buffer's lock while it waits, and
        # the interpreter aborts when a signal ends the service meanwhile.
        while os.read(sys.stdin.fileno(), 4096):
            pass
        end.ask()

    def ready(port: int) -> None:
        print(port, flush=True)
        threading.Thread(target=stop_when_owner_exits, daemon=True).start()

    try:
        port = int(os.environ.get("ISD_STUDIO_PORT", "0"))
        serve(
            service,
            port,
            secret,
            ready,
            desktop_secret=own,
            end=end,
            ends_process=True,
        )
    except (service_secret.UnsafeLocation, StartError) as exc:
        refuse_to_start(str(exc))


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
        main(desktop=sys.argv[1:] == [DESKTOP_ARGUMENT])
