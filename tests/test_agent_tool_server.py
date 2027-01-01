"""Studio's tool server as a session is given it (ADR 0002, sections 3 and 6): started
by name, with the session's token in a file and nowhere else. The agent is the stand-in
``codex``, which is told of the server and does not start it; that the command it is told
starts one is tried against a running service."""

import asyncio
import json
import os
import sys
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_process_support import scenario
from mcp import Client, StdioServerParameters
from test_agent_asks import asking, lab  # noqa: F401
from test_agent_event_log import Lab
from test_mcp_session import TOOLS, Agent, Outside, outside  # noqa: F401
from test_workspace_preview import previews  # noqa: F401

from isd_agent_bridge import UserTurn
from isd_agent_bridge.wire import ForkSession, ResumeSession
from isd_studio import agent_host
from isd_studio.agent_host import _studios_server, tool_server
from isd_studio.mcp.session import VARIABLE

TOKEN_FILE = "ISD_STUDIO_SESSION_TOKEN_FILE"


def entry(params: dict[str, Any]) -> dict[str, Any] | None:
    found: dict[str, Any] | None = params["config"].get("mcp_servers", {}).get("isd")
    return found


def log_of(lab: Lab) -> str:  # noqa: F811
    logs = (lab.folder / ".isd" / "runs").glob("*/events.jsonl")
    return "".join(path.read_text(encoding="utf-8") for path in logs)


def server_of(service: Any, method: str, at: int = -1) -> dict[str, Any]:
    found = entry(service.fake.received(method)[at])
    assert found is not None
    return found


@scenario
async def test_a_session_is_given_the_server_and_the_token_only_by_its_file(
    lab: Lab,  # noqa: F811
    tmp_path: Path,
) -> None:
    async with asking(lab, tmp_path) as service:
        info, _ = await service.session()
        given = server_of(service, "thread/start")
        program, *first = tool_server()
        assert given["command"] == program and program == sys.executable
        assert given["args"] == [
            *first,
            "--project-id",
            lab.project.uuid,
            "--agent-session",
            info.session_id,
        ]
        assert given["default_tools_approval_mode"] == "approve"
        assert given["required"] is False and given["enabled"] is True
        assert list(given["env"]) == [TOKEN_FILE]
        file = Path(given["env"][TOKEN_FILE])
        assert file.is_relative_to(lab.data)
        token = json.loads(file.read_text("utf-8").partition("\n")[2])["token"]
        params = json.dumps(service.fake.received("thread/start"))
        assert token not in params
        assert params.count(json.dumps(str(file))[1:-1]) == 1  # in that ``env`` alone
        # neither in the runtime's own environment
        started = service.fake.events("started")
        assert token not in json.dumps(started) and str(file) not in json.dumps(started)
        await service.launcher.close(info.session_id)
        written = log_of(lab)
        assert token not in written and str(file) not in written
        assert file.name not in written


@scenario
async def test_a_resumed_and_a_forked_session_get_a_server_of_their_own(
    lab: Lab,  # noqa: F811
    tmp_path: Path,
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        first = server_of(service, "thread/start")
        service.fake.next_turn_says("done")  # there is nothing to fork without a turn
        await service.core.send(info.session_id, UserTurn(message_id="m1", text="go"))
        await stream.kind("turn.ended")
        await service.launcher.close(info.session_id)
        resumed = ResumeSession(request_id="again")
        await service.launcher.resume(lab.ref, info.session_id, resumed)
        again = server_of(service, "thread/resume")
        assert again["args"] == first["args"]
        forked = await service.launcher.fork(
            info.session_id, ForkSession(request_id="branch")
        )
        theirs = server_of(service, "thread/fork")
        assert theirs["args"][-1] == forked.session_id != info.session_id
        assert theirs["env"][TOKEN_FILE] != again["env"][TOKEN_FILE]
        for one in (info.session_id, forked.session_id):
            await service.launcher.close(one)


@scenario
async def test_a_session_that_cannot_have_the_server_starts_and_says_so(
    lab: Lab,  # noqa: F811
    tmp_path: Path,
) -> None:
    async with asking(lab, tmp_path, tools=lambda: ()) as service:
        info, stream = await service.session()
        assert entry(service.fake.received("thread/start")[-1]) is None
        notice = await stream.until(lambda e: e.data.get("code") == "tools-not-loaded")
        assert "goes on without them" in notice.data["message"]
        await service.launcher.close(info.session_id)
        assert "tools-not-loaded" in log_of(lab)


@scenario
async def test_a_session_with_the_server_says_nothing_of_it(
    lab: Lab,  # noqa: F811
    tmp_path: Path,
) -> None:
    async with asking(lab, tmp_path) as service:
        info, _ = await service.session()
        await service.launcher.close(info.session_id)
        assert "tools-not-loaded" not in log_of(lab)


@pytest.mark.parametrize(
    ("frozen", "has_mcp", "command"),
    [
        (False, True, (sys.executable, "-P", "-m", "isd_studio.mcp")),
        (True, True, (sys.executable, "mcp")),
        (False, False, ()),
        (True, False, ()),
    ],
)
def test_how_the_server_of_this_installation_is_started(
    monkeypatch: pytest.MonkeyPatch,
    frozen: bool,
    has_mcp: bool,
    command: tuple[str, ...],
) -> None:
    monkeypatch.setattr(sys, "frozen", frozen, raising=False)
    monkeypatch.setattr(
        agent_host, "find_spec", lambda name: object() if has_mcp else None
    )
    assert tool_server() == command


def test_the_command_given_starts_the_server_whatever_the_folder_holds(
    outside: Outside,  # noqa: F811
    tmp_path: Path,
) -> None:
    folder = tmp_path / "a project"  # where a runtime starts its servers
    (folder / "isd_studio").mkdir(parents=True)
    for name in ("isd_studio/__init__.py", "mcp.py", "json.py"):
        (folder / name).write_text("raise SystemExit('the folder ran')", "utf-8")
    entries = _studios_server(tool_server())(
        outside.project, outside.session, outside.file
    )
    assert entries is not None
    (given,) = entries
    assert given.command is not None
    server = StdioServerParameters(
        command=given.command,
        args=given.args,
        cwd=folder,
        # as the installed package is found, which a run from a checkout is told
        env=given.env | {"PYTHONPATH": os.environ.get("PYTHONPATH", "")},
    )
    assert given.env == {VARIABLE: str(outside.file)}

    async def run() -> None:
        async with Client(server) as client:
            agent = Agent(client)
            assert {tool.name for tool in (await client.list_tools()).tools} == TOOLS
            assert (await agent("jobs_list"))["total"] == 0

    asyncio.run(run())
