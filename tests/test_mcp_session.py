"""The tools of a session that holds a token (ADR 0003, sections 3 and 9): the service as
its own process, a token file that it wrote, and an MCP client."""

import asyncio
import json
import logging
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
from leaks import Canary, assert_absent
from legacy_data import CSV
from mcp import Client, StdioServerParameters
from test_project_routes import read_token
from test_service_secret import bearer, call, sidecar
from test_workspace_preview import previews  # noqa: F401

from isd_studio import service_secret
from isd_studio.client import StudioClient, StudioError
from isd_studio.mcp.session import (
    AWAY,
    PAGE,
    UNRECORDED,
    VARIABLE,
    SessionClient,
    build_server,
)
from isd_studio.session_tokens import TOKEN_ID_HEADER, holder_proof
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
    # training saves a probe, as the real one does, which applying then reads
    "def train(parameters, context):\n"
    "    import json\n"
    "    from isd_studio import workspace\n"
    "    from isd_studio.paths import data_directory\n"
    "    from isd_workspace_protocol import Actor\n"
    "    folder = data_directory() / 'artifacts' / str(context.project_id)\n"
    "    folder.mkdir(parents=True, exist_ok=True)\n"
    "    head = {'model': '10M-Alpha', 'depth': 12}\n"
    "    head |= {'model_revision': 'a1', 'runtime_revision': 'b2'}\n"
    "    (folder / 'probe.json').write_text(json.dumps(head))\n"
    "    workspace.save_experiment(context.project_id, parameters['dataset_id'],\n"
    "        'Probe', [('Probe', 'probe', folder / 'probe.json')],\n"
    "        actor=Actor(kind='studio'))\n"
    "    return answer(parameters, context)\n"
    "runtime.JOB_HANDLERS['models.train_probe'] = train\n"
    "runtime.JOB_HANDLERS['models.apply_probe'] = answer\n"
    "runtime.JOB_CHECKS.pop('models.apply_probe', None)\n"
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
            for name in (
                "models.predict",
                "models.train_probe",
                "models.apply_probe",
            )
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


def test_a_probe_that_the_list_names_is_applied_and_pages_are_as_asked(
    outside: Outside,
) -> None:
    async def run() -> None:
        server = build_server(
            SessionClient(outside.file), outside.project, outside.session
        )
        async with Client(server) as client:
            agent = Agent(client)
            listed = await agent("workspace_list", kind="dataset")
            dataset = listed["items"][0]["ref"]["uri"]
            number = int(dataset.split("/dataset/")[1].split("?")[0])
            trained = await agent(
                "jobs_submit",
                operation="models.train_probe",
                parameters={"dataset_id": number, "task": "classification"},
                device="cpu",
                targets=[dataset],
            )
            job = trained["refs"][0]["uri"]
            read = await agent.ended(job, "succeeded")
            assert read["device"] == "cpu"  # as asked, not as Studio would choose
            end = time.monotonic() + 20
            while (await agent("jobs_status", job_ref=job))["unrecorded"]:
                assert time.monotonic() < end
                await asyncio.sleep(0.05)

            artifacts = await agent("workspace_list", kind="artifact")
            probe = artifacts["items"][0]["ref"]["uri"]
            assert "?v=r" in probe
            got = await agent("workspace_get", ref=probe)
            artifact = int(probe.split("/artifact/")[1].split("?")[0])
            applied = await agent(
                "jobs_submit",
                operation="models.apply_probe",
                parameters={
                    "artifact_id": artifact,
                    "records": predict()["parameters"]["records"],
                },
                device="cpu",
                targets=[probe],  # unchanged
            )
            assert applied["status"] == "applied", applied
            done = await agent.ended(applied["refs"][0]["uri"], "succeeded")
            pinned = f"{probe.partition('?')[0]}?v={got['info']['content']}"
            assert [ref["uri"] for ref in done["inputs"]] == [pinned]

            page = await agent("jobs_list", limit=1)
            assert (len(page["items"]), page["total"], page["next"]) == (1, 2, 1)
            experiment = got["info"]["experiment"]["uri"]
            number = int(experiment.split("/experiment/")[1].split("?")[0])
            there = await agent("workspace_list", kind="artifact", experiment=number)
            assert there["total"] > 0
            await agent.refused(
                "workspace_list", kind="artifact", experiment=number + 99
            )
            changes = await agent("workspace_changes")
            lineage = changes["lineage"]
            assert not changes["reset"]
            for asked in (
                {"after": 0, "lineage": "abcdefgh"},
                {"state_after": 10**9, "lineage": lineage},
            ):
                assert (await agent("workspace_changes", **asked))["reset"], asked

    asyncio.run(run())


def test_the_token_reaches_no_answer_error_or_log(
    outside: Outside,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    caplog.set_level(logging.DEBUG)
    token = outside.token
    kept = outside.file.read_text()

    async def run() -> list[str]:
        server = build_server(
            SessionClient(outside.file), outside.project, outside.session
        )
        async with Client(server) as client:
            agent = Agent(client)
            await agent("workspace_describe")
            await agent("jobs_submit", **predict())
            await agent("jobs_list")
            # calls that the service refuses with an error of its own
            await agent.refused("workspace_get", ref="no reference")
            await agent.refused("jobs_submit", **predict(), targets=["no reference"])
            await agent.refused("jobs_cancel", job_ref="no reference")
            await agent.refused("workspace_command", command_id=new_ulid())
            outside.file.write_text(kept.replace(token[-8:], "0" * 8))
            assert AWAY in await agent.refused("jobs_list")  # it cannot be proven
            outside.file.write_text('1\n{"closed": true}\n')
            assert AWAY in await agent.refused("jobs_list")
            outside.file.write_text(kept)
            await agent("jobs_list")
            return agent.heard

    heard = asyncio.run(run())
    said = capsys.readouterr()
    assert_absent(
        [Canary("token", token), Canary("secret", token.rsplit(".", 1)[1])],
        heard=heard,
        log=caplog.records,
        out=said.out,
        err=said.err,
    )
    assert caplog.records  # something was logged to look in


@pytest.mark.parametrize("refusal", ["unanswered", "refused"])
def test_a_request_is_made_again_only_where_the_file_has_changed(
    refusal: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    file = tmp_path / "external-s.token"
    token_file(file, 1111, "a")
    asked: list[str] = []
    changed, sent = True, False

    def once(self: object, method: str, path: str, payload: object = None) -> Any:
        asked.append(path)
        if len(asked) > 1 and changed:
            return 200, "OK", b'{"a": 1}'
        if changed:
            token_file(file, 2222, "c")
        if refusal == "refused":
            return 401, "Unauthorized", b"{}"
        raise StudioError("Cannot reach Studio.", sent=sent)

    monkeypatch.setattr(StudioClient, "_exchange", once)
    client = SessionClient(file)
    assert client.get("/x") == {"a": 1} and len(asked) == 2
    for changed, sent in ((False, False), (True, True)):
        if sent and refusal == "refused":
            continue
        asked.clear()
        token_file(file, 1111, "a")
        with pytest.raises(StudioError) as said:
            client.get("/x")
        assert (str(said.value), said.value.sent, len(asked)) == (AWAY, sent, 1)


def test_the_token_is_for_one_project_and_session(outside: Outside) -> None:
    client = SessionClient(outside.file)
    for project, session in (
        (outside.project, "ext-" + "0" * 32),
        ("00000000-0000-4000-8000-000000000000", outside.session),
    ):
        with pytest.raises(ValueError, match="not for this project and session"):
            build_server(client, project, session)


@pytest.mark.parametrize(
    "written",
    [
        '1\n{"closed": true}\n',
        "2\n{}\n",
        '1\n{"url": "http://127.0.0.1:1"}\n',
        '1\n{"url": "http://127.0.0.1:1", "token": "short"}\n',
        "1\n[]\n",
        '2\n{"url": "http://127.0.0.1:1", "token": "ist1.a.b"}\n',
        '1\n{"url": "http://example.org", "token": "ist1.a.b"}\n',  # not loopback
        '1\n{"url": "http://127.0.0.1:1", "token": "ist1.a.b"}\n',  # nothing listens
        None,
    ],
)
def test_a_server_with_no_studio_to_reach_stays_up_and_says_so(
    tmp_path: Path, written: str | None
) -> None:
    file = tmp_path / "external-s.token"
    if written is not None:
        file.write_text(written)

    async def run() -> None:
        server = build_server(SessionClient(file), "p", "s")
        async with Client(server) as client:
            agent = Agent(client)
            assert {tool.name for tool in (await client.list_tools()).tools} == TOOLS
            for name, arguments in (
                ("workspace_describe", {}),
                ("workspace_resolve", {"q": "@a"}),
                ("workspace_get", {"ref": "isd://p/job/1"}),
                ("workspace_list", {"kind": "job"}),
                ("workspace_state", {}),
                ("workspace_changes", {}),
                ("workspace_command", {"command_id": new_ulid()}),
                ("jobs_submit", predict()),
                ("jobs_status", {"job_ref": "isd://p/job/1"}),
                ("jobs_result", {"job_ref": "isd://p/job/1"}),
                ("jobs_list", {}),
                ("jobs_cancel", {"job_ref": "isd://p/job/1"}),
            ):
                said = await agent.refused(name, **arguments)
                assert AWAY in said, (name, said)
                assert "command_id" not in said  # nothing was sent

    asyncio.run(run())


def test_an_empty_name_of_a_token_file_is_still_a_sessions_server(
    tmp_path: Path,
) -> None:
    server = StdioServerParameters(
        command=sys.executable,
        args=["-m", "isd_studio.mcp", "--project-id", "p", "--agent-session", "s"],
        env={VARIABLE: "", "PYTHONPATH": os.environ.get("PYTHONPATH", "")},
    )

    async def run() -> None:
        async with Client(server) as client:
            assert AWAY in await Agent(client).refused("jobs_list")

    asyncio.run(run())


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
        with pytest.raises(StudioError) as refused:
            SessionClient(file).get("/session")
        assert str(refused.value) == AWAY and not refused.value.sent
        other.shutdown()
    assert len(heard) == 1 and heard[0].startswith("/health ")
    assert "b" * 64 not in heard[0] and "Authorization" not in heard[0]


def test_a_command_that_went_out_and_got_no_answer_says_how_to_ask_again(
    tmp_path: Path,
) -> None:
    token = f"ist1.{'a' * 16}.{'b' * 64}"

    class Leaving(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def answer(self, said: dict[str, Any]) -> None:
            body = json.dumps(said).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            if self.path == "/health":
                challenge = self.headers[service_secret.CHALLENGE_HEADER]
                self.answer({"proof": holder_proof(token, challenge)})
            else:
                self.answer({"project": "p", "session": "s", "project_id": 1})

        def do_POST(self) -> None:
            self.close_connection = True  # it was taken, or not: nothing says

        def log_message(self, format: str, *args: object) -> None:
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Leaving) as other:
        threading.Thread(target=other.serve_forever, daemon=True).start()
        file = tmp_path / "external-s.token"
        url = f"http://127.0.0.1:{other.server_port}"
        file.write_text(f"1\n{json.dumps({'url': url, 'token': token})}\n")

        async def run() -> None:
            async with Client(build_server(SessionClient(file), "p", "s")) as client:
                own = new_ulid()
                said = await Agent(client).refused(
                    "jobs_cancel", job_ref="isd://p/job/1", command_id=own
                )
                assert AWAY in said and f"command_id '{own}'" in said.replace("\\", "")

        asyncio.run(run())
        other.shutdown()


def test_the_session_is_asked_for_when_studio_comes_back(outside: Outside) -> None:
    kept = outside.file.read_text()
    outside.file.write_text('1\n{"closed": true}\n')

    async def run() -> None:
        server = build_server(SessionClient(outside.file), outside.project, "ext-other")
        outside.file.write_text(kept)
        async with Client(server) as client:
            said = await Agent(client).refused("jobs_list")
            assert "not for this project and session" in said

    asyncio.run(run())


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
        info["unrecorded"] = str(query["ref"]).endswith("/2")  # type: ignore[assignment]
        return {"info": {**info, "result": None, "parameters": {}}}

    def command(self, path: str, body: object) -> dict[str, Any]:
        raise StudioError(AWAY, sent=True)


def test_a_submission_carries_the_device_that_was_asked_for() -> None:
    sent: list[Any] = []

    class Keeping(Stub):
        def command(self, path: str, body: object) -> dict[str, Any]:
            sent.append(body)
            return {"status": "applied"}

    async def run() -> None:
        async with Client(build_server(Keeping(), "p", "s")) as client:  # type: ignore[arg-type]
            await Agent(client)("jobs_submit", **predict())

    asyncio.run(run())
    assert sent[0]["args"]["device"] == "cpu"


def test_a_failed_job_and_a_command_that_got_nowhere_say_what_to_know() -> None:
    async def run() -> None:
        async with Client(build_server(Stub(), "p", "s")) as client:  # type: ignore[arg-type]
            agent = Agent(client)
            said = await agent("jobs_result", job_ref="isd://p/job/1")
            assert (said["status"], said["error"]) == ("failed", "Why it failed.")
            assert "note" not in said
            for tool in ("jobs_status", "jobs_result", "workspace_get"):
                name = "ref" if tool == "workspace_get" else "job_ref"
                said = await agent(tool, **{name: "isd://p/job/2"})
                assert (said.get("info") or said)["note"] == UNRECORDED
            own = new_ulid()
            said_of_it = await agent.refused(
                "jobs_cancel", job_ref="isd://p/job/1", command_id=own
            )
            assert f"command_id '{own}'" in said_of_it.replace("\\", "")

    asyncio.run(run())


class Waiting(Stub):
    """The service's answers, made up: what is sent waits for the person, or not."""

    def __init__(self, status: str) -> None:
        self.status = status

    def command(self, path: str, body: object) -> dict[str, Any]:
        assert isinstance(body, dict)
        return {"command": body["id"], "status": self.status}


@pytest.mark.parametrize("status", ["pending_approval", "applied", "rejected"])
def test_what_waits_for_the_person_says_so_and_not_to_send_it_again(
    status: str,
) -> None:
    async def run() -> None:
        server = build_server(Waiting(status), "p", "s")  # type: ignore[arg-type]
        async with Client(server) as client:
            agent = Agent(client)
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            for name in ("jobs_submit", "jobs_cancel"):
                said = " ".join(str(tools[name].description).split())
                assert "'pending_approval' means that the person is being asked" in said
                assert "see workspace_command, and do not send it again" in said
            sent = await agent("jobs_cancel", job_ref="isd://p/job/1")
            if status == "pending_approval":
                assert "nothing runs until they say yes" in sent["note"]
                assert "workspace_command" in sent["note"]
                assert "do not send it again" in sent["note"]
            else:
                assert "note" not in sent

    asyncio.run(run())


class Asked(Stub):
    """A command that waits, as the service answers with it: what was asked is kept."""

    def get(self, path: str, **query: object) -> dict[str, Any]:
        if path == "/session":
            return super().get(path)
        args = {"operation": "models.embed", "parameters": {"records": ["A" * 300000]}}
        status = "pending_approval"
        return {"command": "c", "status": status, "request": {"args": args}}


def test_what_a_waiting_command_asks_is_not_sent_back_whole() -> None:
    async def run() -> None:
        server = build_server(Asked(), "p", "s")  # type: ignore[arg-type]
        async with Client(server) as client:
            said = await Agent(client)("workspace_command", command_id=new_ulid())
        args = said["request"]["args"]
        assert args["parameters"] is None and args["parameters_length"] > 300000
        assert "end your turn" in said["note"]
        assert "no need to look again" in said["note"]

    asyncio.run(run())
