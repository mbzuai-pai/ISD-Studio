"""The service's side of the bridge (``agent_host``): its core and launcher on the Codex
adapter, with the service's own settings, tokens and run records, and the stand-in
``codex``."""

import asyncio
import json
import os
import signal
import sys
import time
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agent_bridge_codex_support import (
    FAKE_CODEX,
    FakeCodex,
    cleanup,
    not_yet_written,
    server_pids,
)
from agent_bridge_contract import Stream
from agent_bridge_process_support import (
    process_is_alive,
    runtime_environment,
    scenario,
    wait_until,
)
from test_agent_bridge_core import PERSON
from test_agent_event_log import Lab

from isd_agent_bridge import (
    AdapterError,
    ApprovalRefusedError,
    ApprovalReply,
    BridgeEvent,
    ModelNotListedError,
    ReferenceAttachment,
    SessionInfo,
    UserTurn,
)
from isd_agent_bridge.codex import CodexAdapter
from isd_agent_bridge.codex import adapter as codex_adapter
from isd_agent_bridge.codex.rpc import ANSWER_LIMIT, AppServer
from isd_agent_bridge.process import InputClosed
from isd_agent_bridge.process.runtime import EXIT_GRACE, RuntimeProcess
from isd_agent_bridge.redact import REMOVED
from isd_agent_bridge.wire import ConfigureSession, ResumeSession, StartSession
from isd_studio import safeguards, service_end
from isd_studio.agent_host import (
    agent_parts,
    child_environment,
    credential_values,
)
from isd_studio.policy.state import SettingsStore
from isd_studio.session_tokens import TokenService
from isd_workspace_protocol import ResourceRef

URL = "http://127.0.0.1:4100"
SERVICE_SECRET = "5e" * 32
# made up, and none has a shape that the redactor knows without being told
CREDENTIALS = {
    "GITHUB_TOKEN": "made-up-token-of-a-forge-0001",
    "DB_PASSWORD": "made-up-password-0002",
    "AWS_SECRET_ACCESS_KEY": "made/up+key+of+a+cloud+0003",
    "AWS_BEARER_TOKEN_BEDROCK": "made-up-bearer-of-a-cloud-0004",
}


class Service:
    """One run of the service over a lab's project, with the stand-in ``codex``."""

    def __init__(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        **inherited: str,
    ) -> None:
        self.lab = Lab(tmp_path)
        monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(self.lab.data))
        self.fake = FakeCodex(tmp_path / "codex", environment=inherited)
        registry = self.lab.projects.registry
        self.settings = SettingsStore(registry)

        def forgets(uuid: str) -> int | None:
            entry = registry.by_uuid(uuid)
            return None if entry is None or entry.forgotten else entry.forgets

        self.tokens = TokenService(URL, self.settings.snapshot, forgets)
        parts = agent_parts(
            self.lab.projects,
            self.settings,
            self.tokens,
            secrets=[SERVICE_SECRET],
            environment=lambda: dict(self.fake.environment),
            codex=lambda host: CodexAdapter(
                host,
                executable=Path(sys.executable),
                launch_prefix=(str(FAKE_CODEX),),
                temp_root=tmp_path / "tmp",
            ),
        )
        self.launcher = parts.launcher
        self.core = parts.launcher.core

    async def start(
        self, request_id: str = "r1", preset: str | None = "ask"
    ) -> tuple[SessionInfo, Stream]:
        # ``ask``, which every system has; the default, ``project``, only macOS does
        ask = StartSession.model_validate(
            {"request_id": request_id, "provider": "codex", "preset": preset}
        )
        info = await self.launcher.start(self.lab.ref, ask)
        return info, Stream(self.core, info.session_id)  # type: ignore[arg-type]

    async def say(self, session_id: str, text: str, message_id: str = "m1") -> None:
        await self.core.send(session_id, UserTurn(message_id=message_id, text=text))

    def runs(self) -> list[str]:
        folder = self.lab.folder / ".isd" / "runs"
        return [
            json.loads(path.read_text(encoding="utf-8"))["status"]
            for path in folder.glob("*/run.json")
        ]

    def written(self) -> str:
        """Every session's event log, as it is on the disk."""
        folder = self.lab.folder / ".isd" / "runs"
        return "".join(
            path.read_text(encoding="utf-8") for path in folder.glob("*/events.jsonl")
        )

    def nothing_runs(self) -> None:
        pids = server_pids(self.fake)
        assert pids and not any(process_is_alive(pid) for pid in pids)


@pytest.fixture
def services() -> Iterator[list[Service]]:
    """What a test starts is ended, whatever became of it."""
    made: list[Service] = []
    yield made
    for service in made:
        cleanup(service.fake)


def said(events: list[BridgeEvent]) -> str:
    return "".join(str(e.data["text"]) for e in events if e.kind == "message.completed")


@pytest.fixture
def as_on_linux(monkeypatch: pytest.MonkeyPatch) -> None:
    """The adapter reports of the system what it reports of Linux."""
    monkeypatch.setattr(codex_adapter, "sys", SimpleNamespace(platform="linux"))


@scenario
async def test_where_the_project_preset_is_not_reported_a_start_without_one_gets_ask(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    services: list[Service],
    as_on_linux: None,
) -> None:
    service = Service(tmp_path, monkeypatch)
    services.append(service)
    with pytest.raises(AdapterError, match="project preset is not available"):
        await service.start(preset="project")  # asked for, it is still refused
    assert service.runs() == ["ended"] and not server_pids(service.fake)
    info, _ = await service.start("r2", preset=None)
    held = service.settings.read(service.lab.project.uuid).held
    assert held.preset_of(info.session_id) == "ask"
    await service.launcher.close(info.session_id)


@scenario
async def test_a_session_starts_takes_a_message_is_stopped_and_is_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, services: list[Service]
) -> None:
    service = Service(tmp_path, monkeypatch, ISD_STUDIO_SOMETHING="of-the-service")
    services.append(service)
    info, stream = await service.start()
    service.fake.play({"env": ["ISD_STUDIO_SOMETHING", "CODEX_HOME"]})
    await service.say(info.session_id, "go")
    answer = said(await stream.whole_turn())
    assert "ISD_STUDIO_SOMETHING=<unset>" in answer
    assert "CODEX_HOME=<unset>" not in answer  # what is not Studio's is inherited
    service.fake.next_turn_does_not_end()
    await service.say(info.session_id, "wait", "m2")
    await stream.kind("turn.started")
    await service.core.interrupt(info.session_id)
    await stream.kind("turn.ended")
    await service.launcher.close(info.session_id)
    service.nothing_runs()
    assert service.runs() == ["ended"]
    assert not service.tokens.serves(info.session_id)
    await service.launcher.shutdown()


@scenario
async def test_what_an_agent_prints_of_its_environment_is_neither_sent_nor_stored(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, services: list[Service]
) -> None:
    service = Service(tmp_path, monkeypatch, **CREDENTIALS)
    services.append(service)
    info, stream = await service.start()
    service.fake.play({"env": list(CREDENTIALS)}, {"say": SERVICE_SECRET})
    await service.say(info.session_id, "go")
    answer = said(await stream.whole_turn())
    for name in CREDENTIALS:  # the runtime has each, and no event holds it
        assert f"{name}={REMOVED}" in answer
    await service.launcher.shutdown()
    sent = json.dumps([e.model_dump(mode="json") for e in stream.seen])
    stored = service.written()
    assert "DB_PASSWORD=" in stored
    for value in [*CREDENTIALS.values(), SERVICE_SECRET]:
        assert value not in sent
        assert value not in stored
        assert safeguards.SECRETS.text(value) == REMOVED  # nor any log or refusal


def test_which_values_of_an_environment_no_event_may_hold() -> None:
    held = {
        "OPENAI_API_KEY": "v" * 12,
        "SOME_APIKEY": "w" * 12,
        "HF_TOKEN": "x" * 12,
        "CLIENT_SECRET": "y" * 12,
        "PGPASSWORD": "z" * 12,
        "password": "p" * 12,
        "MYSQL_PWD": "a" * 12,
        "OPENAI_KEY": "b" * 12,
        "DEPLOY_PRIVATE_KEY": "c" * 12,
        "SECRET_KEY_BASE": "d" * 12,
        "GITHUB_PAT": "e" * 12,
        "SYSTEM_ACCESSTOKEN": "f" * 12,
        "CF_APITOKEN": "g" * 12,
    }
    other = {
        "SHORT_TOKEN": "s" * 11,  # it would be found in ordinary words
        "MAX_OUTPUT_TOKENS": "1" * 12,
        "TOKEN_FILE": "/somewhere/else",
        "AWS_ACCESS_KEY_ID": "i" * 20,
        "SSH_AUTH_SOCK": "/somewhere/agent.sock",
        "PATH": "/usr/bin:/bin",
        "GOOGLE_APPLICATION_CREDENTIALS": "/somewhere/account.json",  # a path
        "CACHE_KEY": "k" * 20,
        "OLDPWD": "/somewhere/before",
    }
    assert credential_values(held | other) == list(held.values())
    assert child_environment({"ISD_STUDIO_DATA_DIR": "d", "isd_studio_x": "e"}) == {}


@scenario
async def test_a_message_with_an_attachment_is_refused_and_not_held(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, services: list[Service]
) -> None:
    service = Service(tmp_path, monkeypatch)
    services.append(service)
    info, stream = await service.start()
    service.fake.next_turn_does_not_end()
    await service.say(info.session_id, "wait")
    await stream.kind("turn.started")
    attached = UserTurn(
        message_id="m2",
        text="look",
        attachments=[ReferenceAttachment(ref=ResourceRef(uri=service.lab.ref.uri))],
    )
    for after_turn in (False, True):
        with pytest.raises(AdapterError) as refused:
            await service.core.send(info.session_id, attached, after_turn=after_turn)
        assert str(refused.value) == (
            f'The project itself cannot go with a message yet. Take "{service.lab.ref.uri}" '
            "off and send again."
        )
    # the message has not taken its ID: it goes out without what was attached
    await service.core.send(
        info.session_id, UserTurn(message_id="m2", text="look"), after_turn=True
    )
    held = await stream.kind("input.held")
    assert held.data["text"] == "look"
    await service.launcher.shutdown()


@scenario
async def test_two_runtimes_that_ignore_everything_are_ended_within_the_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, services: list[Service]
) -> None:
    """Each ignores the interrupt, its closed input and SIGTERM, and reads nothing after
    the turn's start: a message of a few megabytes then fills the pipe, and the answer
    that the close owes the pending request is behind it."""
    service = Service(
        tmp_path,
        monkeypatch,
        FAKE_CODEX_IGNORE_TERM="1",
        FAKE_CODEX_IGNORE_EOF="1",
        FAKE_CODEX_IGNORE_INTERRUPT="1",
        FAKE_CODEX_DEAF_AFTER="turn/start",
    )
    services.append(service)
    sending: list[asyncio.Task[None]] = []
    sessions: list[str] = []
    for n in (1, 2):
        info, stream = await service.start(f"r{n}")
        service.fake.next_turn_asks("command")
        await service.say(info.session_id, "go")
        await stream.kind("approval.requested")
        sending.append(
            asyncio.create_task(service.say(info.session_id, "long " * 800_000, "m2"))
        )
        sessions.append(info.session_id)
    await asyncio.sleep(0.5)
    assert not any(task.done() for task in sending)  # the pipes are full

    began = time.monotonic()
    await service.launcher.shutdown()
    took = time.monotonic() - began

    # one after the other they would take twice the time that each takes
    assert took < min(service_end.LIMIT, 2 * EXIT_GRACE)
    service.nothing_runs()
    assert service.runs() == ["ended", "ended"]
    assert not any(service.tokens.serves(one) for one in sessions)
    await asyncio.wait(sending)
    errors: list[Any] = [task.exception() for task in sending]
    assert all(isinstance(error, AdapterError) for error in errors)


@scenario
async def test_several_answers_that_are_not_read_are_waited_for_once() -> None:
    class Unread:
        """A process whose input is full: what is written to it stays in line."""

        def __init__(self) -> None:
            self.line: list[bytes] = []
            self.reads = False

        async def send(self, data: bytes) -> None:
            self.line.append(data)
            if not self.reads:
                await asyncio.Event().wait()

    process = Unread()
    server = AppServer(
        process,  # type: ignore[arg-type]
        on_notification=lambda message: None,
        on_request=lambda message: None,
        on_problem=lambda code, text: None,
        on_end=lambda: None,
    )
    began = time.monotonic()
    for request_id in (1, 2, 3):
        await server.respond(request_id, {})
    await server.respond_error(4, -32601, "not answered")
    assert ANSWER_LIMIT <= time.monotonic() - began < 2 * ANSWER_LIMIT
    assert [json.loads(line)["id"] for line in process.line] == [1, 2, 3, 4]
    # once it reads again an answer is waited for again
    process.reads = True
    await server.respond(5, {})
    process.reads = False
    began = time.monotonic()
    await server.respond(6, {})
    assert time.monotonic() - began >= ANSWER_LIMIT


@scenario
async def test_an_answer_is_waited_for_again_once_a_real_runtime_reads(
    tmp_path: Path,
) -> None:
    """With a process of its own, whose input is written by a thread: an answer that
    was given up is still written, and that ends the time of not waiting."""
    reads_later = "import sys, time; time.sleep(3); sys.stdin.buffer.read()"
    process = await RuntimeProcess.start(
        [sys.executable, "-c", reads_later], cwd=tmp_path, env=runtime_environment()
    )
    try:
        server = AppServer(
            process,
            on_notification=lambda message: None,
            on_request=lambda message: None,
            on_problem=lambda code, text: None,
            on_end=lambda: None,
        )
        began = time.monotonic()
        await server.respond(1, {"fill": "x" * 400_000})  # more than the pipe holds
        assert ANSWER_LIMIT <= time.monotonic() - began < 2 * ANSWER_LIMIT
        assert server._unread
        # it reads in the end, that answer too: the next one is waited for again
        await wait_until(lambda: not server._unread, what="the late write")
    finally:
        await process.stop()


@scenario
async def test_a_session_whose_process_failed_shows_what_its_next_turn_runs_with(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, services: list[Service]
) -> None:
    """It is not over: its next message starts Codex again, with what was chosen."""
    service = Service(tmp_path, monkeypatch)
    services.append(service)
    info, stream = await service.start(preset="ask")
    session_id = info.session_id
    service.fake.play({"say": "one"})
    await service.say(session_id, "go")
    await stream.kind("turn.ended")
    pid = server_pids(service.fake)[-1]  # the session's: a list is asked of another
    await service.launcher.configure(
        session_id, ConfigureSession(preset="read-only", model="fake-small")
    )
    os.kill(pid, signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
    await wait_until(
        lambda: service.core.info(session_id).state == "failed", what="failed"
    )
    assert not service.core.ended(session_id)
    seen = await service.launcher.settings(session_id)
    assert seen.next is not None
    then = seen.next.model_dump(exclude_none=True)
    assert then == {"preset": "read-only", "model": "fake-small"}
    service.fake.play({"say": "two"})
    after = service.core.last_seq(session_id)
    runs_with = seen.now.model_copy(update=then)
    message = UserTurn(message_id="m2", text="again")
    await service.core.send(session_id, message, runs_with=runs_with)
    started = await stream.until(lambda e: e.kind == "turn.started" and e.seq > after)
    ran = (started.data["preset"], started.data["model"])
    assert ran == ("read-only", "fake-small")


@pytest.mark.parametrize("then", ["written", "stopped"])
@scenario
async def test_an_answer_on_its_way_is_recorded_as_had_only_once_it_is_written(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    services: list[Service],
    then: str,
) -> None:
    """The reply returns after the bound with the request still on its way, and the
    record ends it once: as answered when the write is done, and else with why."""
    service = Service(tmp_path, monkeypatch)
    services.append(service)
    _, take = not_yet_written(monkeypatch)
    info, stream = await service.start()
    service.fake.next_turn_asks("command")
    await service.say(info.session_id, "go")
    asked = await stream.kind("approval.requested")
    approval_id = str(asked.data["approval_id"])
    core, session_id = service.core, info.session_id
    answer = ApprovalReply(approval_id=approval_id, option="allow-once")
    try:
        record = await core.reply(session_id, answer, actor=PERSON)
        assert record.state == "sending"
        assert [r.state for r in core.requests(session_id)] == ["sending"]
        with pytest.raises(ApprovalRefusedError):  # it counts once
            await core.reply(session_id, answer, actor=PERSON)
        if then == "written":
            take.set()
        else:
            await core.interrupt(session_id)
        resolved = (await stream.kind("approval.resolved")).data
        why = "answered" if then == "written" else "stopped"
        assert (resolved["source"], resolved["reason"]) == ("person", why)
        assert resolved["option"] == "allow-once"
        await stream.kind("turn.ended")
        assert core.requests(session_id) == []
    finally:
        take.set()
        await service.launcher.shutdown()


@scenario
async def test_an_answer_that_is_not_written_leaves_the_request_waiting_in_the_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, services: list[Service]
) -> None:
    service = Service(tmp_path, monkeypatch)
    services.append(service)
    send = RuntimeProcess.send
    failures = [True]

    async def failing_once(process: RuntimeProcess, line: bytes) -> None:
        if b'"result"' in line and failures:
            failures.pop()
            raise InputClosed("the runtime's input is closed")
        await send(process, line)

    monkeypatch.setattr(RuntimeProcess, "send", failing_once)
    info, stream = await service.start()
    service.fake.next_turn_asks("command")
    await service.say(info.session_id, "go")
    asked = await stream.kind("approval.requested")
    core, session_id = service.core, info.session_id
    answer = ApprovalReply(
        approval_id=str(asked.data["approval_id"]), option="allow-once"
    )
    try:
        with pytest.raises(AdapterError, match="not given"):
            await core.reply(session_id, answer, actor=PERSON)
        notice = await stream.until(
            lambda e: e.kind == "notice" and e.data["code"] == "approval-not-given"
        )
        assert notice.data["approval_id"] == answer.approval_id
        [waiting] = core.requests(session_id)
        assert waiting.state == "waiting"
        await core.reply(session_id, answer, actor=PERSON)
        resolved = (await stream.kind("approval.resolved")).data
        assert (resolved["source"], resolved["reason"]) == ("person", "answered")
        await stream.kind("turn.ended")
        assert core.requests(session_id) == []
        assert [e.kind for e in stream.seen].count("approval.answered") == 2
    finally:
        await service.launcher.shutdown()


@scenario
async def test_a_resume_gives_codex_the_model_and_effort_that_the_view_names(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, services: list[Service]
) -> None:
    service = Service(tmp_path, monkeypatch)
    services.append(service)
    info, stream = await service.start(preset="ask")
    session_id = info.session_id
    chosen = ConfigureSession(model="fake-small", reasoning_effort="high")
    await service.launcher.configure(session_id, chosen)
    service.fake.play({"say": "one"})
    await service.say(session_id, "go")
    await stream.kind("turn.ended")
    await service.launcher.close(session_id)
    seen = (await service.launcher.settings(session_id)).now
    assert (seen.model, seen.reasoning_effort) == ("fake-small", "high")
    ask = ResumeSession(request_id="r2")
    await service.launcher.resume(service.lab.ref, session_id, ask)
    assert service.fake.received("thread/resume")[-1]["model"] == "fake-small"
    service.fake.play({"say": "two"})
    after = service.core.last_seq(session_id)
    message = UserTurn(message_id="m2", text="again")
    await service.core.send(session_id, message, runs_with=seen)
    again = Stream(service.core, session_id)  # type: ignore[arg-type]
    await again.until(lambda e: e.kind == "turn.ended" and e.seq > after)
    turn = service.fake.received("turn/start")[-1]
    assert (turn["model"], turn["effort"]) == ("fake-small", "high")


@scenario
async def test_the_list_names_no_model_that_nobody_chose(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, services: list[Service]
) -> None:
    """A resume after a restart reads the list's model as a choice: Codex's own
    configuration names one too, which is not written there."""
    service = Service(tmp_path, monkeypatch)
    services.append(service)
    info, stream = await service.start(preset="ask")
    service.fake.play({"say": "one"})
    await service.say(info.session_id, "go")
    await stream.kind("turn.ended")
    loaded = next(e for e in stream.seen if e.data.get("code") == "runtime-config")
    assert loaded.data["model"]  # the runtime runs one
    (row,) = await service.launcher.listed(service.lab.ref)
    assert row.model is None


@scenario
async def test_a_model_that_codex_leaves_out_of_its_list_cannot_be_chosen(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, services: list[Service]
) -> None:
    service = Service(tmp_path, monkeypatch)
    services.append(service)
    hidden = {"request_id": "r0", "provider": "codex", "preset": "ask"}
    ask = StartSession.model_validate({**hidden, "model": "fake-hidden"})
    with pytest.raises(ModelNotListedError, match="fake-hidden"):
        await service.launcher.start(service.lab.ref, ask)
    assert not service.runs() and not service.fake.received("thread/start")
    info, _ = await service.start(preset="ask")
    with pytest.raises(ModelNotListedError):
        await service.launcher.configure(
            info.session_id, ConfigureSession(model="fake-hidden")
        )
