"""The tools of an agent session that holds a token (ADR 0003, sections 3 and 9).

The token's file is named by ``ISD_STUDIO_SESSION_TOKEN_FILE``. It gives the service's
address and the token, and the service proves that it knows the token before the token is
sent (ADR 0006, section 7). The service record is never read. What the session may do is
the service's to decide, at every call. Where Studio is away, the server stays up and
answers each call with one fixed text.
"""

import argparse
import contextlib
import json
import os
from collections.abc import Callable, Iterator
from functools import partial
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import urlencode

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import Field

from isd_studio.atlas.release import DICTIONARIES
from isd_studio.client import StudioClient, StudioError
from isd_studio.providers.predictions import WORKFLOWS
from isd_studio.providers.resources import MODELS
from isd_studio.session_tokens import TOKEN_ID_HEADER, holder_proof
from isd_studio.workspace.ids import new_ulid
from isd_workspace_protocol.base import PROTOCOL_VERSION, Ulid
from isd_workspace_protocol.jobs import JOB_PARAMETERS
from isd_workspace_protocol.reads import ListedKind

from .server import service_errors

VARIABLE = "ISD_STUDIO_SESSION_TOKEN_FILE"
PAGE = 20_000
"""Characters of a job's parameters or result that one answer carries."""
AWAY = (
    "Studio is not running, or does not serve this session; open the project in Studio."
)
"""ADR 0006, section 7: for a token file that gives no token, a connection that fails, a
program that cannot prove that it is Studio, and a token that Studio refuses."""
UNRECORDED = (
    "The job has ended and the project has not recorded the end yet, so its outputs are "
    "not listed. Ask again later: this does not mean that it made nothing."
)

ASKED = (
    "The person is being asked and nothing runs until they say yes: workspace_command "
    "with this command's ID tells what came of it, so do not send it again. The "
    "question waits for them, so you may go on with other work or end your turn; there "
    "is no need to look again and again."
)


class SessionClient(StudioClient):
    """The service as the holder of a session's token reaches it.

    The file is read again for every request: the file of an outside session is rewritten
    by whichever service serves its project.
    """

    def __init__(self, token_file: Path) -> None:
        self._file = token_file
        super().__init__()  # where the service is, the file says at each request

    def _written(self) -> str:
        """The token file as it is now; empty where it cannot be read."""
        try:
            return self._file.read_text("utf-8")
        except (OSError, ValueError):
            return ""

    def _credential(self) -> tuple[str, dict[str, str], Callable[[str], str]]:
        try:
            version, _, body = self._written().partition("\n")
            said = json.loads(body)
            if version != "1" or said.get("closed"):
                raise ValueError("no token in this file")
            token = str(said["token"])
            url, token_id = str(said["url"]), token.split(".")[1]
            # the port may be new
            StudioClient.__init__(self, url, timeout=self.timeout)
        except (ValueError, KeyError, IndexError, AttributeError) as exc:
            raise StudioError(AWAY) from exc
        return token, {TOKEN_ID_HEADER: token_id}, partial(holder_proof, token)

    def _exchange(
        self, method: str, path: str, payload: object | None = None
    ) -> tuple[int, str, bytes]:
        """A request that Studio does not answer, or whose token it refuses, is made once
        more where the file has changed and nothing may have been taken. Otherwise it is
        answered with :data:`AWAY`."""
        for again in (True, False):
            written = self._written()
            try:
                status, reason, raw = super()._exchange(method, path, payload)
            except StudioError as exc:
                if again and not exc.sent and self._written() != written:
                    continue
                raise StudioError(AWAY, sent=exc.sent) from exc
            if status != 401:
                return status, reason, raw
            if self._written() == written:
                break
        raise StudioError(AWAY)

    def get(self, path: str, **query: object) -> dict[str, Any]:
        asked = {name: value for name, value in query.items() if value is not None}
        return self._object("GET", f"{path}?{urlencode(asked)}" if asked else path)

    def command(self, path: str, body: object) -> dict[str, Any]:
        """What came of a command. A refused one is answered too, with its reason."""
        status, reason, raw = self._exchange("POST", path, body)
        try:
            said = json.loads(raw)
        except ValueError:
            said = None
        if isinstance(said, dict) and {"command", "status"} <= said.keys():
            return said
        detail = said.get("detail", reason) if isinstance(said, dict) else reason
        raise StudioError(f"HTTP {status}: {detail}", status)


def _short(info: dict[str, Any]) -> dict[str, Any]:
    """A job without its result, and without parameters that are too long for one
    answer: ``jobs_result`` gives both by pages."""
    result = info.pop("result")
    if info.get("unrecorded"):
        info["note"] = UNRECORDED
    if result is not None:
        info["result_length"] = len(json.dumps(result, ensure_ascii=False))
    _leave_out_long_parameters(info)
    return info


def _leave_out_long_parameters(holder: dict[str, Any]) -> None:
    length = len(json.dumps(holder["parameters"], ensure_ascii=False))
    if length > PAGE:
        holder["parameters"], holder["parameters_length"] = None, length


def build_server(client: SessionClient, project: str, session: str) -> MCPServer:
    who: dict[str, Any] = {}

    def served() -> None:
        """Ask once who the token is for."""
        if not who:
            said = client.get("/session")
            if (said["project"], said["session"]) != (project, session):
                raise ValueError(
                    "The session's token is not for this project and session."
                )
            who.update(said)

    with contextlib.suppress(StudioError):  # Studio is away: the first call asks
        served()

    @contextlib.contextmanager
    def asking() -> Iterator[None]:
        """Round each tool's requests: the session is this one's, and why one failed."""
        with service_errors():
            try:
                served()
            except ValueError as exc:
                raise ToolError(str(exc)) from exc
            yield

    root = f"/workspace/projects/{project}"
    server = MCPServer(
        "ISD Studio",
        instructions="Tools for one ISD Studio project. workspace_describe says what "
        "there is. Submit work with jobs_submit, follow it with jobs_status and read "
        "its answer with jobs_result.",
    )

    def resource(ref: str) -> dict[str, Any]:
        with asking():
            return client.get(f"{root}/resource", ref=ref)

    def job(ref: str) -> dict[str, Any]:
        info: dict[str, Any] = resource(ref)["info"]
        if info["kind"] not in ("job", "run"):
            raise ToolError("Name a job or a run, as jobs_list does.")
        return info

    def send(
        op: str, command_id: str | None, targets: list[str], args: dict[str, Any]
    ) -> dict[str, Any]:
        with asking():
            pass
        sent = command_id or new_ulid()
        body = {
            "protocol": PROTOCOL_VERSION,
            "id": sent,
            "op": op,
            "targets": [{"uri": uri} for uri in targets],
            "args": args,
        }
        try:
            said = client.command(f"{root}/commands", body)
            if said["status"] == "pending_approval":
                said["note"] = ASKED
            return said
        except StudioError as exc:
            if not exc.sent:
                raise ToolError(str(exc)) from exc
            raise ToolError(
                f"{exc} To find out whether it was taken, make the same call again with "
                f"command_id {sent!r}: it is applied once."
            ) from exc

    @server.tool()
    def workspace_describe() -> dict[str, Any]:
        """This session and its project, the models, workflows and Atlas dictionaries
        there are, and each operation of jobs_submit with the schema of its
        parameters."""
        with asking():
            pass
        return {
            "project": project,
            "project_id": who["project_id"],
            "session": session,
            "protocol": PROTOCOL_VERSION,
            "models": sorted(MODELS),
            "workflows": sorted(WORKFLOWS),
            "saes": sorted(DICTIONARIES),
            "operations": {
                name: model.model_json_schema()
                for name, model in JOB_PARAMETERS.items()
            },
        }

    @server.tool()
    def workspace_resolve(q: str) -> dict[str, Any]:
        """Find what a reference or an @mention names, with its pinned reference."""
        with asking():
            return client.get(f"{root}/resolve", q=q)

    @server.tool()
    def workspace_get(ref: str) -> dict[str, Any]:
        """Read one resource of the project by its reference."""
        found = resource(ref)
        if found["info"]["kind"] in ("job", "run"):
            found["info"] = _short(found["info"])
        return found

    @server.tool()
    def workspace_list(
        kind: ListedKind,
        dataset: int | None = None,
        experiment: int | None = None,
        after: int = 0,
        limit: int = 50,
    ) -> dict[str, Any]:
        """List the project's resources of one kind, a page at a time: send the answer's
        'next' as 'after'. Records are listed with their dataset's number."""
        with asking():
            return client.get(
                f"{root}/resources",
                kind=kind,
                dataset=dataset,
                experiment=experiment,
                after=after,
                limit=limit,
            )

    @server.tool()
    def workspace_state() -> dict[str, Any]:
        """What the project is and, where the session may see it, what the person has
        open and selected."""
        with asking():
            return client.get(f"{root}/state")

    @server.tool()
    def workspace_changes(
        after: int | None = None,
        state_after: int | None = None,
        lineage: str | None = None,
    ) -> dict[str, Any]:
        """What changed after a revision ('after', 'state_after') of an earlier answer,
        with that answer's lineage. Without either, from the start."""
        if after is None and state_after is None:
            after = 0
        with asking():
            return client.get(
                f"{root}/changes",
                after=after,
                state_after=state_after,
                lineage=lineage,
            )

    @server.tool()
    def workspace_command(command_id: Ulid) -> dict[str, Any]:
        """What came of a command sent earlier, such as one that waits for the person."""
        with asking():
            said: dict[str, Any] = client.get(f"{root}/commands/{command_id}")
        args = said.get("request", {}).get("args", {})
        if "parameters" in args:  # what the caller sent, and need not read again
            _leave_out_long_parameters(args)
        if said["status"] == "pending_approval":
            said["note"] = ASKED
        return said

    @server.tool()
    def jobs_submit(
        operation: Annotated[
            str, Field(json_schema_extra={"enum": list(JOB_PARAMETERS)})
        ],
        parameters: dict[str, Any],
        targets: list[str] | None = None,
        device: Literal["auto", "cpu", "cuda", "mps"] = "auto",
        command_id: Ulid | None = None,
    ) -> dict[str, Any]:
        """Submit a scientific job. 'parameters' follow the operation's schema from
        workspace_describe. 'targets' are the pinned references, as workspace_list gives
        them, of each dataset, probe or job that the parameters use, and of nothing else.
        The answer's 'refs' name the job and its run once its status is 'applied'.
        A status of 'pending_approval' means that the person is being asked and nothing
        runs until they say yes: see workspace_command, and do not send it again."""
        args = {"operation": operation, "parameters": parameters, "device": device}
        return send("jobs.submit", command_id, targets or [], args)

    @server.tool()
    def jobs_status(job_ref: str) -> dict[str, Any]:
        """The state of a job or run, what it read and made, and why it failed. Where
        'unrecorded' is true it has ended and what it made is not listed yet."""
        return _short(job(job_ref))

    @server.tool()
    def jobs_result(
        job_ref: str,
        offset: Annotated[int, Field(ge=0)] = 0,
        part: Literal["result", "parameters"] = "result",
    ) -> dict[str, Any]:
        """A job's result, or its parameters, as JSON text, a page at a time: send the
        answer's 'next' as 'offset'."""
        info = job(job_ref)
        held = info[part]
        text = "" if held is None else json.dumps(held, ensure_ascii=False)
        end = offset + PAGE
        note = {"note": UNRECORDED} if info.get("unrecorded") else {}
        return {
            **note,
            "status": info["status"],
            "error": info["error"],
            "text": text[offset:end],
            "length": len(text),
            "next": end if end < len(text) else None,
        }

    @server.tool()
    def jobs_list(after: int = 0, limit: int = 50) -> dict[str, Any]:
        """The project's jobs, oldest first, a page at a time: send the answer's 'next'
        as 'after'."""
        with asking():
            return client.get(f"{root}/resources", kind="job", after=after, limit=limit)

    @server.tool()
    def jobs_cancel(job_ref: str, command_id: Ulid | None = None) -> dict[str, Any]:
        """Cancel a job, named by its job/ reference and not its run. A status of
        'pending_approval' means that the person is being asked and the job goes on
        until they say yes: see workspace_command, and do not send it again."""
        return send("jobs.cancel", command_id, [job_ref], {})

    return server


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-id", required=True, help="The project's UUID")
    parser.add_argument("--agent-session", required=True, help="The session's ID")
    args = parser.parse_args()
    try:
        client = SessionClient(Path(os.environ[VARIABLE]))
        server = build_server(client, args.project_id, args.agent_session)
    except ValueError as exc:
        parser.exit(1, f"{parser.prog}: {exc}\n")
    server.run(transport="stdio")
