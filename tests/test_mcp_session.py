"""The tools of a session that holds a token (ADR 0003, sections 3 and 9): the service as
its own process, a token file that it wrote, and an MCP client."""

import asyncio
import json
import os
import secrets
import sys
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from legacy_data import CSV
from mcp import Client, StdioServerParameters
from test_project_routes import read_token
from test_service_secret import bearer, call, sidecar
from test_workspace_preview import previews  # noqa: F401

from isd_studio.client import StudioError
from isd_studio.mcp.session import PAGE, VARIABLE, SessionClient, build_server
from isd_studio.session_tokens import TOKEN_ID_HEADER
from isd_studio.workspace.ids import new_ulid
from isd_workspace_protocol.jobs import JOB_PARAMETERS

# a stand-in for the scientific work, which waits to be cancelled where a record says so
CODE = (
    "import time\n"
    "from isd_studio import runtime\n"
    "def answer(parameters, context):\n"
    "    end = time.monotonic() + 20\n"
    "    first = parameters.get('records', [{}])[0].get('id')\n"
    "    while first == 'hold' and time.monotonic() < end:\n"
    "        context.checkpoint()\n"
    "        time.sleep(0.02)\n"
    "    return {'long': 'x' * 30000}\n"
    "for name in ('models.predict', 'models.train_probe'):\n"
    "    runtime.JOB_HANDLERS[name] = answer\n"
    "    runtime.JOB_CHECKS.pop(name, None)\n"
)
TOOLS = {
    "workspace_describe",
    "workspace_resolve",
    "workspace_get",
    "workspace_list",
    "workspace_state",
    "workspace_changes",
    "workspace_command",
    "jobs_submit",
    "jobs_status",
    "jobs_result",
    "jobs_list",
    "jobs_cancel",
}


def predict(record: str = "r1") -> dict[str, Any]:
    return {
        "operation": "models.predict",
        "parameters": {
            "model": "10M-Alpha",
            "workflow": "rna_classification",
            "records": [{"id": record, "sequence": "GGGAAACCCUUUGGGAAACCC"}],
        },
        "device": "cpu",
    }


@dataclass
class Outside:
    """A project with a session of a program outside Studio, as the person made it."""

    project: str
    session: str
    file: Path

    @property
    def token(self) -> str:
        return str(read_token(self.file)["token"])


@pytest.fixture
def outside(previews: None, tmp_path: Path) -> Iterator[Outside]:  # noqa: F811
    desktop = secrets.token_hex(32)
    with sidecar(
        tmp_path / "data", secrets.token_hex(32), shell=desktop, code=CODE
    ) as service:

        def person(method: str, path: str, body: object = None) -> Any:
            status, _, raw = call(service.port, method, path, bearer(desktop), body)
            assert status in (200, 201), raw
            return json.loads(raw)

        number = person("POST", "/workspace/projects", {"name": "Lab"})["id"]
        data = {"filename": "a.csv", "text": CSV}
        person("POST", f"/workspace/projects/{number}/datasets", data)
        permissions = f"/permissions/projects/{number}"
        made = person("POST", f"{permissions}/external-sessions", {})
        session = made["made"]
        grants = [
            {"operation": "jobs.submit", "scope": name}
            for name in ("models.predict", "models.train_probe")
        ]
        person("PATCH", f"{permissions}/sessions/{session}", {"grants": grants})
        file = Path(made["sessions"][0]["token_file"])
        who = call(service.port, "GET", "/session", bearer(read_token(file)["token"]))
        yield Outside(json.loads(who[2])["project"], session, file)


class Agent:
    """The tools, as an MCP client calls them; what each said is kept."""

    def __init__(self, client: Client) -> None:
        self.client = client
        self.heard: list[str] = []

    async def __call__(self, name: str, **arguments: Any) -> dict[str, Any]:
        reply = await self.client.call_tool(name, arguments)
        self.heard.append(str(reply.content))
        assert not reply.is_error, reply.content
        said = reply.structured_content
        assert isinstance(said, dict)
        return said

    async def refused(self, name: str, **arguments: Any) -> str:
        reply = await self.client.call_tool(name, arguments)
        self.heard.append(str(reply.content))
        assert reply.is_error, reply.content
        return str(reply.content)

    async def ended(self, job: str, status: str) -> dict[str, Any]:
        end = time.monotonic() + 20
        while (said := await self("jobs_status", job_ref=job))["status"] != status:
            assert time.monotonic() < end, said
            await asyncio.sleep(0.05)
        return said


def test_a_session_submits_follows_and_reads_its_jobs(outside: Outside) -> None:
    async def run() -> None:
        server = build_server(
            SessionClient(outside.file), outside.project, outside.session
        )
        async with Client(server) as client:
            agent = Agent(client)
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            assert set(tools) == TOOLS
            device = tools["jobs_submit"].input_schema["properties"]["device"]
            assert device["default"] == "auto"  # Studio chooses, as the window's does

            there = await agent("workspace_describe")
            assert there["session"] == outside.session
            assert "10M-Alpha" in there["models"] and there["saes"]
            assert set(there["operations"]) == set(JOB_PARAMETERS)
            assert "records" in there["operations"]["models.predict"]["properties"]

            sent = await agent("jobs_submit", **predict())
            assert sent["status"] == "applied", sent
            job, run_ref = (ref["uri"] for ref in sent["refs"])
            done = await agent.ended(job, "succeeded")
            assert "result" not in done and done["result_length"] > PAGE
            assert done["parameters"]["model"] == "10M-Alpha"
            assert done["actor"] == {"kind": "agent", "session": outside.session}

            text, offset = "", 0
            while offset is not None:
                page = await agent("jobs_result", job_ref=job, offset=offset)
                assert len(page["text"]) <= PAGE
                text, offset = text + page["text"], page["next"]
            assert json.loads(text) == {"long": "x" * 30000}
            asked = await agent("jobs_result", job_ref=run_ref, part="parameters")
            assert json.loads(asked["text"]) == predict()["parameters"]

            got = await agent("workspace_get", ref=job)
            assert "result" not in got["info"] and got["info"]["status"] == "succeeded"
            assert got["ref"]["uri"] == job
            for tool, arguments in (
                ("jobs_list", {}),
                ("workspace_list", {"kind": "job"}),
            ):
                items = (await agent(tool, **arguments))["items"]
                assert [item["ref"]["uri"] for item in items] == [job]
            found = await agent("workspace_resolve", q=run_ref)
            assert found["matches"][0]["state"] == "current"
            assert (await agent("workspace_state"))["rev"] > 0
            changes = await agent("workspace_changes")
            assert "jobs.submit" in [r["op"] for r in changes["revisions"]]
            command = await agent("workspace_command", command_id=sent["command"])
            assert command["status"] == "applied"

            # the same command again is answered, and no second job is made
            again = await agent("jobs_submit", **predict(), command_id=sent["command"])
            assert again["replayed"] and again["refs"] == sent["refs"]
            assert (await agent("jobs_list"))["total"] == 1
            assert (await agent("jobs_list", after=1))["items"] == []

            held = await agent("jobs_submit", **predict("hold"))
            holding = held["refs"][0]["uri"]
            await agent.ended(holding, "running")
            own = new_ulid()
            stopped = await agent("jobs_cancel", job_ref=holding, command_id=own)
            assert (stopped["status"], stopped["command"]) == ("applied", own), stopped
            await agent.ended(holding, "cancelled")

            # without its grant, no job: the answer names what was not allowed
            embed = {
                "operation": "models.embed",
                "parameters": {
                    "model": "10M-Alpha",
                    "records": predict()["parameters"]["records"],
                },
            }
            denied = await agent("jobs_submit", **embed)
            assert denied["status"] == "rejected", denied
            assert denied["error"]["code"] == "denied"
            assert "models.embed" in denied["error"]["message"]
            assert (await agent("jobs_list"))["total"] == 2

            # parameters too long for one answer are given by pages, as a result is
            long = predict()["parameters"] | {
                "records": [{"id": f"r{n}", "sequence": "A" * 16000} for n in (1, 2)]
            }
            big = await agent("jobs_submit", **predict() | {"parameters": long})
            big_job = big["refs"][0]["uri"]
            read = await agent.ended(big_job, "succeeded")
            assert read["parameters"] is None and read["parameters_length"] > PAGE
            first = await agent("jobs_result", job_ref=big_job, part="parameters")
            second = await agent(
                "jobs_result",
                job_ref=big_job,
                part="parameters",
                offset=first["next"],
            )
            assert second["next"] is None
            assert json.loads(first["text"] + second["text"]) == long

            listed = await agent("workspace_list", kind="dataset")
            dataset = listed["items"][0]["ref"]["uri"]
            number = int(dataset.split("/dataset/")[1].split("?")[0])
            records = await agent("workspace_list", kind="record", dataset=number)
            assert records["total"] > 0
            train = {
                "operation": "models.train_probe",
                "parameters": {"dataset_id": number, "task": "classification"},
                "device": "cpu",
            }
            unnamed = await agent("jobs_submit", **train)
            assert unnamed["status"] == "rejected", unnamed
            assert "does not name what this job reads" in unnamed["error"]["message"]
            used = await agent("jobs_submit", **train, targets=[dataset])
            assert used["status"] == "applied", used["error"]
            read = await agent.ended(used["refs"][0]["uri"], "succeeded")
            assert [ref["uri"] for ref in read["inputs"]] == [dataset]
            said = await agent.refused("jobs_status", job_ref=dataset)
            assert "Name a job or a run" in said
            # a command's ID is checked before it becomes part of a path
            said = await agent.refused("workspace_command", command_id="../../health")
            assert "should match pattern" in said
            await agent.refused("jobs_submit", operation="models.predict")
            assert outside.token not in " ".join(agent.heard)
            assert outside.token.rsplit(".", 1)[1] not in " ".join(agent.heard)

    asyncio.run(run())


def test_the_token_is_for_one_project_and_session(outside: Outside) -> None:
    client = SessionClient(outside.file)
    for project, session in (
        (outside.project, "ext-" + "0" * 32),
        ("00000000-0000-4000-8000-000000000000", outside.session),
    ):
        with pytest.raises(ValueError, match="not for this project and session"):
            build_server(client, project, session)


@pytest.mark.parametrize(
    ("written", "reason"),
    [
        ('1\n{"closed": true}\n', "no longer serves"),
        ("2\n{}\n", "cannot read"),
        ('1\n{"url": "http://127.0.0.1:1"}\n', "cannot read"),
        ('1\n{"url": "http://127.0.0.1:1", "token": "short"}\n', "cannot read"),
        ("1\n[]\n", "cannot read"),
        ('2\n{"url": "http://127.0.0.1:1", "token": "ist1.a.b"}\n', "cannot read"),
        (None, "cannot read"),
    ],
)
def test_a_token_file_that_gives_no_token_is_refused(
    tmp_path: Path, written: str | None, reason: str
) -> None:
    file = tmp_path / "external-s.token"
    if written is not None:
        file.write_text(written)
    with pytest.raises(StudioError, match=reason):
        SessionClient(file)


def test_the_token_is_not_sent_to_a_program_that_cannot_prove_it_knows_it(
    tmp_path: Path,
) -> None:
    heard: list[str] = []

    class Impostor(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self) -> None:
            heard.append(f"{self.path} {self.headers}")
            body = json.dumps({"proof": "0" * 64}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:
            pass

    token = f"ist1.{'a' * 16}.{'b' * 64}"
    with ThreadingHTTPServer(("127.0.0.1", 0), Impostor) as other:
        threading.Thread(target=other.serve_forever, daemon=True).start()
        file = tmp_path / "external-s.token"
        url = f"http://127.0.0.1:{other.server_port}"
        file.write_text(f"1\n{json.dumps({'url': url, 'token': token})}\n")
        with pytest.raises(StudioError, match="nothing was sent to it"):
            SessionClient(file).get("/session")
        other.shutdown()
    assert len(heard) == 1 and heard[0].startswith("/health ")
    assert "b" * 64 not in heard[0] and "Authorization" not in heard[0]


def test_the_installed_command_serves_a_session_without_the_service_record(
    outside: Outside, tmp_path: Path
) -> None:
    empty = tmp_path / "elsewhere"  # no service record, and no token file but the one
    server = StdioServerParameters(
        command=sys.executable,
        args=[
            "-m",
            "isd_studio.mcp",
            "--project-id",
            outside.project,
            "--agent-session",
            outside.session,
        ],
        env={
            VARIABLE: str(outside.file),
            "ISD_STUDIO_DATA_DIR": str(empty),
            "PYTHONPATH": os.environ.get("PYTHONPATH", ""),
        },
    )

    async def run() -> None:
        async with Client(server) as client:
            agent = Agent(client)
            assert {tool.name for tool in (await client.list_tools()).tools} == TOOLS
            assert (await agent("jobs_list"))["total"] == 0

    asyncio.run(run())
    assert not (empty / "run").exists()


def token_file(file: Path, port: int, mark: str) -> str:
    """Write a token file as the service does; the token, whose ID is ``mark``."""
    token = f"ist1.{mark * 16}.{'b' * 64}"
    said = {"url": f"http://127.0.0.1:{port}", "token": token}
    file.write_text(f"1\n{json.dumps(said)}\n")
    return token


def test_the_token_file_is_read_again_for_every_request(tmp_path: Path) -> None:
    file = tmp_path / "external-s.token"
    token_file(file, 1111, "a")
    client = SessionClient(file)
    token = token_file(file, 2222, "c")  # another service serves the project now
    sent, beside, _ = client._credential()
    assert (client.port, sent, beside) == (2222, token, {TOKEN_ID_HEADER: "c" * 16})


def test_why_a_command_was_not_taken_is_said(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    token_file(tmp_path / "external-s.token", 1111, "a")
    client = SessionClient(tmp_path / "external-s.token")
    refusal = (403, "Forbidden", b'{"detail": "Not this one."}')
    monkeypatch.setattr(client, "_exchange", lambda *sent: refusal)
    with pytest.raises(StudioError, match="HTTP 403: Not this one"):
        client.command("/commands", {})


class Stub:
    """The service's answers, made up: a job that failed, and no command gets through."""

    def get(self, path: str, **query: object) -> dict[str, Any]:
        if path == "/session":
            return {"project": "p", "session": "s", "project_id": 1}
        info = {"kind": "job", "status": "failed", "error": "Why it failed."}
        return {"info": {**info, "result": None, "parameters": {}}}

    def command(self, path: str, body: object) -> dict[str, Any]:
        raise StudioError("Cannot reach Studio.")


def test_a_failed_job_and_a_command_that_got_nowhere_say_what_to_know() -> None:
    async def run() -> None:
        async with Client(build_server(Stub(), "p", "s")) as client:  # type: ignore[arg-type]
            agent = Agent(client)
            said = await agent("jobs_result", job_ref="isd://p/job/1")
            assert (said["status"], said["error"]) == ("failed", "Why it failed.")
            own = new_ulid()
            said_of_it = await agent.refused(
                "jobs_cancel", job_ref="isd://p/job/1", command_id=own
            )
            assert f"command_id '{own}'" in said_of_it.replace("\\", "")

    asyncio.run(run())
