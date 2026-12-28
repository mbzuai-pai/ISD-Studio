"""The launcher behind start, resume, fork and close (``agent_launcher``), on the fake
adapter with the service's own settings, tokens and run records."""

import asyncio
import json
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_process_support import scenario
from test_agent_event_log import Lab, host_of

from isd_agent_bridge import (
    AdapterError,
    BridgeEvent,
    Capabilities,
    McpServer,
    ModelNotListedError,
    RequestIdReusedError,
    SessionClosedError,
    SessionInfo,
    SessionSecrets,
    SessionSpec,
    SettingsChangedError,
    UnknownSessionError,
    UserTurn,
    offers,
)
from isd_agent_bridge.core import Core
from isd_agent_bridge.eventlog import file_logs
from isd_agent_bridge.fake import FakeAdapter, Hang, Say, default_capabilities
from isd_agent_bridge.index import SessionIndex
from isd_agent_bridge.wire import (
    ConfigureSession,
    ForkSession,
    ResumeSession,
    RunSettings,
    StartSession,
)
from isd_studio import agent_launcher
from isd_studio.agent_api import agent_router
from isd_studio.agent_launcher import AgentLauncher
from isd_studio.policy.state import VIEW, SettingsStore
from isd_studio.session_tokens import LIFETIME, TokenService
from isd_workspace_protocol import ResourceRef

URL = "http://127.0.0.1:4100"


class Runtime(FakeAdapter):
    """The fake, which keeps what it was given, and can be made to wait or to fail."""

    def __init__(self, capabilities: Capabilities | None = None) -> None:
        super().__init__(capabilities=capabilities)
        self.secrets: list[SessionSecrets] = []
        self.opens: list[str] = []  # what each start, resume and fork was
        self.fail: Exception | None = None
        self.gate: asyncio.Event | None = None
        self.refuses_configure: Exception | None = None
        self.native: str | None = None  # the name each new conversation is given

    async def _asked(self, what: str, secrets: SessionSecrets) -> None:
        self.opens.append(what)
        self.secrets.append(secrets)
        if self.gate is not None:
            await self.gate.wait()
        if self.fail is not None:
            raise self.fail

    async def start(self, spec: SessionSpec, secrets: SessionSecrets) -> SessionInfo:
        await self._asked("start", secrets)
        info = await super().start(spec, secrets)
        if self.native is None:
            return info
        return info.model_copy(update={"native_id": self.native})

    async def resume(
        self, native_id: str, spec: SessionSpec, secrets: SessionSecrets
    ) -> SessionInfo:
        await self._asked("resume", secrets)
        return await super().resume(native_id, spec, secrets)

    async def fork(
        self, native_id: str, spec: SessionSpec, secrets: SessionSecrets
    ) -> SessionInfo:
        await self._asked("fork", secrets)
        return await super().fork(native_id, spec, secrets)

    async def configure(self, session_id: str, **given: Any) -> None:
        if self.refuses_configure is not None:
            raise self.refuses_configure
        await super().configure(session_id, **given)

    def forgets_everything(self) -> None:
        self._native.clear()

    def running(self) -> int:
        return len(self._sessions)


class Service:
    """One run of the service over a lab's project."""

    def __init__(self, lab: Lab, runtime: Runtime | None = None, **given: Any) -> None:
        self.lab = lab
        self.runtime = runtime or Runtime()
        registry = lab.projects.registry
        self.settings = SettingsStore(registry)
        self.now = 1000.0

        def forgets(uuid: str) -> int | None:
            entry = registry.by_uuid(uuid)
            return None if entry is None or entry.forgotten else entry.forgets

        self.tokens = TokenService(
            URL, self.settings.snapshot, forgets, clock=lambda: self.now
        )
        self.logs_wait: asyncio.Event | None = None
        opened = file_logs(host_of(lab), home=lab.home)

        async def logs(session_id: str, run_id: str, spec: SessionSpec) -> Any:
            if self.logs_wait is not None:
                await self.logs_wait.wait()
            return await opened(session_id, run_id, spec)

        self.core = Core(
            {"fake": self.runtime}, logs=logs, listing=SessionIndex(lab.records)
        )
        self.ended: list[tuple[str, str]] = []
        self.launcher = AgentLauncher(
            self.core,
            lab.projects,
            self.settings,
            self.tokens,
            lab.records,
            ended=lambda project, session: self.ended.append((project, session)),
            **given,
        )

    async def start(self, request_id: str = "r1", **ask: Any) -> SessionInfo:
        return await self.launcher.start(
            self.lab.ref,
            StartSession(request_id=request_id, **{"provider": "fake", **ask}),
        )

    async def resume(self, session_id: str, request_id: str = "r2") -> SessionInfo:
        return await self.launcher.resume(
            self.lab.ref, session_id, ResumeSession(request_id=request_id)
        )

    async def fork(self, session_id: str, request_id: str = "r3") -> SessionInfo:
        return await self.launcher.fork(session_id, ForkSession(request_id=request_id))

    async def configure(self, session_id: str, **ask: Any) -> None:
        await self.launcher.configure(session_id, ConfigureSession(**ask))

    # ---- what there is to look at ------------------------------------------------

    def records(self) -> dict[str, Any]:
        return dict(self.settings.read(self.lab.project.uuid).held.sessions)

    def preset(self, session_id: str) -> str:
        return self.settings.read(self.lab.project.uuid).held.preset_of(session_id)

    def change(self, change: Callable[[Any], None]) -> None:
        self.settings.change(self.lab.project.uuid, change)

    def token(self, at: int = -1) -> str:
        return self.runtime.secrets[at].session_token.get_secret_value()

    def holds(self, at: int = -1) -> str | None:
        """The session whose token the runtime was given at that start still stands
        for, or None."""
        holder = self.tokens.check(self.token(at))
        return None if holder is None else holder.session

    def runs(self) -> list[str]:
        found = (self.lab.folder / ".isd" / "runs").glob("*/run.json")
        return sorted(json.loads(path.read_text())["status"] for path in found)

    def nothing_is_left(self) -> None:
        assert self.records() == {}
        assert all(status == "ended" for status in self.runs())
        assert self.runtime.running() == 0
        for at in range(len(self.runtime.secrets)):
            assert self.holds(at) is None


async def settled(done: Callable[[], bool]) -> None:
    for _ in range(500):
        if done():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("it did not happen")


@scenario
async def test_a_start_records_the_session_makes_its_token_and_notes_the_conversation(
    tmp_path: Path,
) -> None:
    asked: list[tuple[str, str, Path]] = []
    notes = McpServer(name="notes", origin="user-authorised", transport="stdio")

    def servers(project: str, session_id: str, token_file: Path) -> list[McpServer]:
        asked.append((project, session_id, token_file))
        return [notes]

    service = Service(Lab(tmp_path), servers=servers)
    info = await service.start(model="fake-small", reasoning_effort="low")

    record = service.records()[info.session_id]
    assert info.state == "idle" and info.project == service.lab.ref
    assert record.preset == "project" and record.grants == {VIEW}
    assert record.native == (info.native_id,)
    assert service.holds() == info.session_id
    assert service.runs() == ["running"]
    spec = service.runtime.started[0]
    assert spec.working_directory == service.lab.folder
    assert (spec.policy.preset, spec.policy.network) == ("project", "off")
    assert (spec.model, spec.reasoning_effort) == ("fake-small", "low")
    assert spec.mcp_servers == [notes]
    project, session_id, token_file = asked[0]
    assert (project, session_id) == (service.lab.project.uuid, info.session_id)
    assert service.token() in token_file.read_text(encoding="ascii")
    assert agent_router(service.launcher, service.lab.projects).routes
    await service.launcher.shutdown()


@scenario
async def test_a_close_ends_the_token_and_the_run_and_tells_the_service(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    await service.launcher.close(info.session_id)

    assert service.holds() is None
    assert service.runs() == ["ended"]
    assert service.ended == [(service.lab.project.uuid, info.session_id)]
    assert info.session_id in service.records()  # which a resume goes on with
    await service.launcher.close(info.session_id)
    assert len(service.ended) == 1
    with pytest.raises(UnknownSessionError):
        await service.launcher.close("agent-none")
    await service.launcher.shutdown()


@scenario
async def test_a_runtime_that_ends_by_itself_is_over_like_a_closed_one(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    await service.runtime.close(service.core._sessions[info.session_id].native_session)

    await settled(lambda: bool(service.ended))
    assert service.holds() is None
    assert service.ended == [(service.lab.project.uuid, info.session_id)]
    await settled(lambda: service.runs() == ["ended"])
    # the person's Close of it, whose runtime knows it no more, is no error
    await service.launcher.close(info.session_id)
    assert len(service.ended) == 1
    await service.launcher.shutdown()


@scenario
async def test_what_follows_an_end_is_done_before_the_session_is_opened_again(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    release = asyncio.Event()
    revoke = service.tokens.revoke

    async def slowly(session_id: str) -> None:
        await release.wait()
        await revoke(session_id)

    service.tokens.revoke = slowly  # type: ignore[method-assign]
    await service.runtime.close(service.core._sessions[info.session_id].native_session)
    await settled(lambda: service.core.ended(info.session_id))
    with pytest.raises(SessionClosedError):  # it is over, whatever is still to follow
        await service.configure(info.session_id, preset="read-only")
    assert service.preset(info.session_id) == "project"
    again = asyncio.ensure_future(service.resume(info.session_id))
    for _ in range(5):
        await asyncio.sleep(0.01)
    assert not again.done() and service.runtime.opens == ["start"]

    release.set()
    assert (await again).state == "idle"
    assert service.holds() == info.session_id  # the old end did not take it
    assert len(service.ended) == 1
    assert len(service.launcher._live) == 1
    await service.launcher.shutdown()


@scenario
async def test_shutdown_lets_a_close_finish(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    release = asyncio.Event()
    close = service.runtime.close

    async def slowly(session_id: str) -> None:
        await release.wait()
        await close(session_id)

    service.runtime.close = slowly  # type: ignore[method-assign]
    closing = asyncio.ensure_future(service.launcher.close(info.session_id))
    await settled(lambda: bool(service.launcher._busy))
    stopping = asyncio.ensure_future(service.launcher.shutdown())
    for _ in range(5):
        await asyncio.sleep(0.01)
    release.set()
    await stopping
    await closing
    assert service.holds() is None and service.runtime.running() == 0
    assert service.launcher._live == {}


@pytest.mark.parametrize(
    "what", ["runtime", "unknown-runtime", "token", "servers", "conversation", "full"]
)
@scenario
async def test_a_start_that_fails_leaves_nothing(tmp_path: Path, what: str) -> None:
    def servers(project: str, session_id: str, token_file: Path) -> list[McpServer]:
        if what == "servers":
            raise RuntimeError("no such server")
        return []

    service = Service(Lab(tmp_path), servers=servers)
    ask: dict[str, Any] = {}
    kind: type[Exception] = AdapterError
    if what == "runtime":
        service.runtime.fail = AdapterError("not signed in")
    elif what == "unknown-runtime":
        ask["provider"], kind = "other", UnknownSessionError
    elif what == "token":

        async def mint(session_id: str, project: ResourceRef) -> Any:
            raise OSError("no room")

        service.tokens.mint = mint  # type: ignore[method-assign]
    elif what == "servers":
        kind = RuntimeError
    elif what == "conversation":  # a fork that came back as what it was made from
        first = await service.start("r0")
        service.runtime.native = first.native_id
        await service.launcher.close(first.session_id)
    else:
        ask["preset"] = "full"

    with pytest.raises(kind) as refused:
        await service.start(**ask)
    if what == "token":
        assert str(refused.value) == "Studio could not make this session's token."

    if what == "conversation":
        assert list(service.records()) == [first.session_id]
        assert service.runs() == ["ended", "ended"]
        assert service.holds() is None
        assert service.runtime.running() == 0
    else:
        service.nothing_is_left()
    assert service.launcher._live == {}
    await service.launcher.shutdown()


@scenario
async def test_only_so_many_answered_requests_are_kept(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(agent_launcher, "REMEMBERED", 2)
    service = Service(Lab(tmp_path))
    service.runtime.gate = asyncio.Event()
    waiting = asyncio.ensure_future(service.start("under-way"))
    await settled(lambda: bool(service.runtime.opens))
    gate, service.runtime.gate = service.runtime.gate, None
    one, two, three = [await service.start(name) for name in ("one", "two", "three")]
    assert await service.start("three") == three
    assert await service.start("two") == two
    assert await service.start("one") != one  # the oldest: a new session
    again = asyncio.ensure_future(service.start("under-way"))
    gate.set()
    assert await again == await waiting
    assert service.runtime.opens.count("start") == 5
    await service.launcher.shutdown()


@scenario
async def test_a_repeated_request_id_answers_the_first_start(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    service.runtime.gate = asyncio.Event()
    first = asyncio.ensure_future(service.start())
    second = asyncio.ensure_future(service.start())  # while the first is under way
    await settled(lambda: bool(service.runtime.opens))
    service.runtime.gate.set()

    info = await first
    assert await second == info
    assert await service.start() == info  # and after it
    assert service.runtime.opens == ["start"]
    with pytest.raises(RequestIdReusedError):
        await service.start(model="fake-large")
    with pytest.raises(RequestIdReusedError):
        await service.fork(info.session_id, "r1")
    with pytest.raises(RequestIdReusedError):
        await service.resume(info.session_id, "r1")
    assert service.runtime.opens == ["start"]
    await service.launcher.shutdown()


@scenario
async def test_a_start_that_failed_may_be_asked_again(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    service.runtime.fail = AdapterError("not signed in")
    with pytest.raises(AdapterError):
        await service.start()
    service.runtime.fail = None
    info = await service.start()
    assert info.state == "idle"
    await service.launcher.shutdown()


@scenario
async def test_a_start_goes_on_where_its_client_goes_away(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    service.runtime.gate = asyncio.Event()
    gone = asyncio.ensure_future(service.start())
    await settled(lambda: bool(service.runtime.opens))
    gone.cancel()
    await asyncio.wait({gone})
    service.runtime.gate.set()

    info = await service.start()  # the client's second try
    assert info.state == "idle" and service.runtime.opens == ["start"]
    await service.launcher.shutdown()


@scenario
async def test_a_resume_goes_on_with_what_the_settings_hold(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start(preset="ask", network="on")
    assert service.runtime.started[0].policy.network == "on"
    await service.launcher.close(info.session_id)
    service.change(lambda draft: draft.set_preset(info.session_id, "read-only"))

    again = await service.resume(info.session_id)
    assert again.session_id == info.session_id
    assert again.native_id == info.native_id
    spec = service.runtime.started[-1]
    assert (spec.policy.preset, spec.policy.network) == ("read-only", "off")
    assert service.holds() == info.session_id
    assert service.holds(0) is None
    assert service.runs() == ["running"]  # its own run, not another
    assert await service.resume(info.session_id) == again  # the same request_id
    assert service.runtime.opens == ["start", "resume"]
    await service.launcher.shutdown()


@scenario
async def test_a_message_is_not_sent_into_a_resume_that_took_another_preset(
    tmp_path: Path,
) -> None:
    """The window showed the session as it was closed; the resume takes what the
    settings hold, which another window may have changed."""
    service = Service(Lab(tmp_path))
    info = await service.start(preset="ask")
    await service.launcher.close(info.session_id)
    service.change(lambda draft: draft.set_preset(info.session_id, "project"))
    await service.resume(info.session_id)
    message = UserTurn(message_id="m1", text="go")
    shown = RunSettings(preset="ask", network="off")
    with pytest.raises(SettingsChangedError):
        await service.core.send(info.session_id, message, runs_with=shown)
    assert service.runtime.sent == []
    shown = RunSettings(preset="project", network="off")
    assert await service.core.send(info.session_id, message, runs_with=shown)
    await service.launcher.shutdown()


@scenario
async def test_a_resume_of_an_open_session_answers_it(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    assert await service.resume(info.session_id) == info
    assert await service.launcher.open(service.lab.ref, info.session_id) == info
    assert service.runtime.opens == ["start"]
    assert service.holds() == info.session_id
    # also with no record, as after the settings were started again: it is not asked
    # which session the conversation is, which would start a second runtime on it
    service.change(lambda draft: draft.remove_session(info.session_id))
    assert await service.resume(info.session_id, "r4") == info
    assert service.runtime.opens == ["start"]
    await service.launcher.shutdown()


@scenario
async def test_a_conversation_the_runtime_lost_opens_to_read(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    await service.launcher.close(info.session_id)
    service.runtime.forgets_everything()

    seen = await service.resume(info.session_id)
    assert (seen.state, seen.resumable) == ("closed", False)
    assert seen.session_id == info.session_id
    assert service.runtime.opens == ["start", "resume"]
    assert service.holds() is None
    assert service.runs() == ["ended"]
    assert list(service.records()) == [info.session_id]
    await service.launcher.shutdown()


@scenario
async def test_after_a_restart_the_listed_session_is_opened_and_resumed(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    before = Service(lab)
    info = await before.start(preset="ask")
    await before.launcher.shutdown()
    assert before.holds() is None

    after = Service(lab, before.runtime)  # the runtime keeps its conversations
    assert [r.session_id for r in await after.launcher.listed(lab.ref)] == [
        info.session_id
    ]
    seen = await after.launcher.open(lab.ref, info.session_id)
    assert (seen.state, seen.resumable) == ("closed", True)
    again = await after.resume(info.session_id)
    assert (again.session_id, again.state) == (info.session_id, "idle")
    assert after.runtime.started[-1].policy.preset == "ask"
    await after.launcher.shutdown()


@scenario
async def test_after_a_restart_a_session_shows_what_its_list_says_it_ran_with(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    before = Service(lab)
    info = await before.start(preset="ask", model="fake-large", reasoning_effort="high")
    # chosen, and no turn has started with it when the service stops
    await before.configure(info.session_id, preset="read-only")
    await before.launcher.shutdown()

    after = Service(lab, before.runtime)
    await after.launcher.open(lab.ref, info.session_id)
    # the preset chosen, which the list does not have; the model that its last turn
    # would have had; and no effort, which the list does not hold
    again = {"preset": "read-only", "network": "off", "model": "fake-large"}
    assert await shown(after, info.session_id) == (again, None)
    await after.resume(info.session_id)
    # what the person chose holds from here, and the runtime is given the model named
    assert await shown(after, info.session_id) == (again, None)
    assert after.runtime.started[-1].model == "fake-large"
    await after.launcher.shutdown()


@scenario
async def test_after_a_restart_the_view_says_where_the_past_ends(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    before = Service(lab)
    info = await before.start()
    await before.core.send(info.session_id, UserTurn(message_id="m1", text="go"))
    await before.launcher.shutdown()
    after = Service(lab, before.runtime)

    async def past(upto: int) -> list[BridgeEvent]:
        given = after.core.events(info.session_id)
        events: list[BridgeEvent] = []
        async with asyncio.timeout(5):
            while not events or events[-1].seq < upto:
                events.append(await anext(given))
        await given.aclose()
        return events

    # read from its record: the numbers go on far above what the record holds
    await after.launcher.open(lab.ref, info.session_id)
    told = after.core.told_seq(info.session_id)
    assert [e async for e in after.core.events(info.session_id)][-1].seq == told
    assert after.core.last_seq(info.session_id) > told
    await after.resume(info.session_id)
    told = after.core.told_seq(info.session_id)
    assert (await past(told))[-1].seq == told
    await after.launcher.shutdown()


@scenario
async def test_after_a_restart_no_folder_of_the_person_is_shown(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    before = Service(lab)
    info = await before.start(model="fake-large")
    await before.launcher.shutdown()
    # the list is in the project, and says what it says
    index = SessionIndex(lab.records)
    (row,) = await index.sessions(lab.ref)
    named = f"{lab.home}/models/x {lab.folder}/y"
    await index.put(lab.ref, row.model_copy(update={"model": named}))
    after = Service(lab, before.runtime)
    await after.launcher.open(lab.ref, info.session_id)
    shown = after.launcher.core.settings(info.session_id).now.model
    assert shown == "~/models/x <project>/y"
    await after.launcher.shutdown()


@scenario
async def test_a_conversation_with_no_record_is_a_new_session(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start(preset="ask")
    await service.launcher.close(info.session_id)
    service.change(lambda draft: draft.remove_session(info.session_id))

    again = await service.resume(info.session_id)
    assert again.session_id != info.session_id
    assert again.native_id == info.native_id
    record = service.records()[again.session_id]
    assert record.preset == "project" and record.native == (info.native_id,)
    assert service.holds() == again.session_id
    assert service.runs() == ["ended", "running"]
    # the old row, chosen again, is the conversation that is open now
    assert await service.resume(info.session_id, "r4") == again
    assert service.runtime.opens == ["start", "resume"]
    await service.launcher.shutdown()


@scenario
async def test_a_resume_that_fails_takes_back_what_it_made(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start(preset="ask")
    await service.launcher.close(info.session_id)
    service.runtime.fail = AdapterError("not signed in")
    with pytest.raises(AdapterError):
        await service.resume(info.session_id)
    assert list(service.records()) == [info.session_id]  # it was there before
    assert service.preset(info.session_id) == "ask"
    assert service.holds() is None and service.runs() == ["ended"]

    service.change(lambda draft: draft.remove_session(info.session_id))
    with pytest.raises(AdapterError):
        await service.resume(info.session_id, "r4")
    service.nothing_is_left()
    await service.launcher.shutdown()


@scenario
async def test_a_session_of_another_project_is_not_answered(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    other = service.lab.projects.create("Other Lab", service.lab.folder.parent)
    elsewhere = ResourceRef(uri=f"isd://{other.uuid}/")

    for held in (True, False):
        with pytest.raises(UnknownSessionError):
            await service.launcher.resume(
                elsewhere, info.session_id, ResumeSession(request_id=f"x{held}")
            )
        with pytest.raises(UnknownSessionError):
            await service.launcher.open(elsewhere, info.session_id)
        await service.launcher.close(info.session_id)
    assert service.runtime.opens == ["start"]
    await service.launcher.shutdown()


@scenario
async def test_a_second_window_waits_for_the_resume_that_is_under_way(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    await service.launcher.close(info.session_id)
    service.runtime.gate = asyncio.Event()
    first = asyncio.ensure_future(service.resume(info.session_id, "a"))
    await settled(lambda: len(service.runtime.opens) == 2)
    second = asyncio.ensure_future(service.resume(info.session_id, "b"))
    closing = asyncio.ensure_future(service.launcher.close(info.session_id))
    with pytest.raises(AdapterError) as refused:
        await service.launcher.open(service.lab.ref, info.session_id)
    assert "being resumed" in str(refused.value)
    for _ in range(5):
        await asyncio.sleep(0.01)
    assert not second.done() and not closing.done()

    service.runtime.gate.set()
    answered = await first
    assert await second == answered
    await closing  # which came after it
    assert service.runtime.opens == ["start", "resume"]
    assert service.core.ended(info.session_id)
    assert service.holds() is None
    await service.launcher.shutdown()


@scenario
async def test_a_resume_while_a_session_is_opened_to_read_is_refused(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    before = Service(lab)
    info = await before.start()
    await before.launcher.shutdown()

    service = Service(lab, before.runtime)
    service.logs_wait = asyncio.Event()
    seeing = asyncio.ensure_future(service.launcher.open(lab.ref, info.session_id))
    again = asyncio.ensure_future(service.launcher.open(lab.ref, info.session_id))
    await settled(lambda: bool(service.core._opening))
    with pytest.raises(AdapterError) as refused:
        await service.resume(info.session_id)
    assert "being opened to read" in str(refused.value)

    service.logs_wait.set()
    assert await seeing == await again
    assert (await service.resume(info.session_id)).state == "idle"
    await service.launcher.shutdown()


@scenario
async def test_a_fork_is_a_new_session_with_its_own_record_and_token(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    source = await service.start(preset="ask", network="on")
    fork = await service.fork(source.session_id)

    assert fork.session_id != source.session_id
    assert fork.native_id != source.native_id
    record = service.records()[fork.session_id]
    assert record.preset == "ask" and record.native == (fork.native_id,)
    spec = service.runtime.started[-1]
    # its source's preset; the network is chosen for each run
    assert (spec.policy.preset, spec.policy.network) == ("ask", "off")
    assert service.holds() == fork.session_id
    assert service.holds(0) == source.session_id
    assert service.runs() == ["running", "running"]
    assert await service.fork(source.session_id) == fork
    with pytest.raises(UnknownSessionError):
        await service.fork("agent-none", "r4")
    await service.launcher.shutdown()


@scenario
async def test_a_fork_does_not_take_full_from_its_source(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    service.change(lambda draft: draft.set_full_allowed(True))
    source = await service.start(preset="full")
    fork = await service.fork(source.session_id)
    assert service.preset(source.session_id) == "full"
    assert service.preset(fork.session_id) == "project"
    await service.launcher.shutdown()


@pytest.mark.parametrize(
    ("chosen", "then", "gets"),
    [("project", "read-only", "read-only"), ("read-only", "ask", "read-only")],
)
@scenario
async def test_a_fork_is_never_looser_than_its_source_or_a_new_session(
    tmp_path: Path, chosen: str, then: str, gets: str
) -> None:
    service = Service(Lab(tmp_path))
    source = await service.start(preset=chosen)
    # what new sessions start with is changed after the source started
    service.change(lambda draft: draft.set_default_preset(then))
    fork = await service.fork(source.session_id)
    assert service.preset(fork.session_id) == gets
    assert service.runtime.started[-1].policy.preset == gets
    await service.launcher.shutdown()


@scenario
async def test_a_fork_of_a_session_the_person_revoked_takes_nothing_looser_from_it(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    service.change(lambda draft: draft.set_default_preset("ask"))
    source = await service.start(preset="project")
    service.change(lambda draft: draft.revoke(source.session_id))
    fork = await service.fork(source.session_id)
    assert service.preset(fork.session_id) == "ask"
    await service.launcher.shutdown()


def without_project(lab: Lab) -> Service:
    """A service whose runtime reports what Codex does on Linux: no ``project``."""
    reported = default_capabilities().model_copy(
        update={"project_preset": False, "full_preset": False}
    )
    return Service(lab, Runtime(capabilities=reported))


@pytest.mark.parametrize(
    ("default", "gets"),
    [(None, "ask"), ("project", "ask"), ("ask", "ask"), ("read-only", "read-only")],
)
@scenario
async def test_where_project_is_not_reported_a_start_without_a_preset_gets_ask(
    tmp_path: Path, default: str | None, gets: str
) -> None:
    service = without_project(Lab(tmp_path))
    service.change(lambda draft: draft.set_default_preset(default))
    info = await service.start()
    assert service.preset(info.session_id) == gets
    assert service.runtime.started[-1].policy.preset == gets
    held = service.settings.read(service.lab.project.uuid).held
    assert held.default_preset == default  # the project's own is not rewritten
    await service.launcher.shutdown()


@scenario
async def test_where_project_is_not_reported_a_message_is_compared_with_what_it_gets(
    tmp_path: Path,
) -> None:
    service = without_project(Lab(tmp_path))
    info = (
        await service.start()
    )  # the project's default is ``project``: it gets ``ask``
    message = UserTurn(message_id="m1", text="go")
    shown = RunSettings(preset="project", network="off")
    with pytest.raises(SettingsChangedError):
        await service.core.send(info.session_id, message, runs_with=shown)
    shown = RunSettings(preset="ask", network="off")
    assert await service.core.send(info.session_id, message, runs_with=shown)
    await service.launcher.shutdown()


@scenario
async def test_where_project_is_not_reported_asking_for_it_is_still_refused(
    tmp_path: Path,
) -> None:
    service = without_project(Lab(tmp_path))
    with pytest.raises(AdapterError, match="project"):
        await service.start(preset="project")
    service.nothing_is_left()
    await service.launcher.shutdown()


@scenario
async def test_where_project_is_not_reported_a_resume_and_a_fork_get_what_is(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    service = without_project(lab)
    source = await service.start(preset="read-only")
    assert service.preset((await service.fork(source.session_id)).session_id) == (
        "read-only"
    )
    await service.launcher.close(source.session_id)
    # a conversation with no record here, as after a copy from another computer
    service.change(lambda draft: draft.remove_session(source.session_id))
    again = await service.resume(source.session_id)
    assert service.preset(again.session_id) == "ask"
    assert service.runtime.started[-1].policy.preset == "ask"
    # and a fork of a session that has no record
    service.change(lambda draft: draft.remove_session(again.session_id))
    fork = await service.fork(again.session_id, "r4")
    assert service.preset(fork.session_id) == "ask"
    await service.launcher.shutdown()


@scenario
async def test_a_request_that_waits_for_an_offer_is_answered_at_the_stop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = Service(Lab(tmp_path))

    async def never() -> Any:
        await asyncio.Event().wait()

    monkeypatch.setattr(service.runtime, "list_models", never)
    waiting = asyncio.ensure_future(service.core.offers())
    await asyncio.sleep(0.05)
    await service.launcher.shutdown()
    (offer,) = await asyncio.wait_for(waiting, 1)
    assert set(offer.problems) == {"models"}


@scenario
async def test_a_fork_that_fails_takes_back_what_it_made(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    source = await service.start()
    service.runtime.fail = AdapterError("no")
    with pytest.raises(AdapterError):
        await service.fork(source.session_id)
    assert list(service.records()) == [source.session_id]
    assert service.holds(-1) is None
    assert service.holds(0) == source.session_id
    assert service.runs() == ["ended", "running"]
    await service.launcher.shutdown()


@scenario
async def test_configure_records_the_preset_and_gives_the_runtime_the_policy(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    given = service.runtime.configured

    await service.configure(info.session_id, preset="ask")
    assert service.preset(info.session_id) == "ask"
    assert (given[-1].preset, given[-1].network) == ("ask", "off")
    await service.configure(info.session_id, network="on")
    assert (given[-1].preset, given[-1].network) == ("ask", "on")
    await service.configure(info.session_id, preset="read-only")
    assert (given[-1].preset, given[-1].network) == ("read-only", "on")
    await service.configure(info.session_id, model="fake-large")
    assert len(given) == 3

    await service.launcher.close(info.session_id)
    with pytest.raises(SessionClosedError):
        await service.configure(info.session_id, preset="project")
    assert service.preset(info.session_id) == "read-only"
    await service.launcher.shutdown()


@pytest.mark.parametrize(
    ("first", "then", "kept"),
    [("read-only", "project", "read-only"), ("project", "read-only", "read-only")],
)
@scenario
async def test_where_the_runtime_refuses_a_preset_the_tighter_one_stays_recorded(
    tmp_path: Path, first: str, then: str, kept: str
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start(preset=first)
    service.runtime.refuses_configure = AdapterError("not now")
    with pytest.raises(AdapterError, match="not now") as refused:
        await service.configure(info.session_id, preset=then)
    assert service.preset(info.session_id) == kept
    # where the tighter one is recorded and the runtime may run the looser one
    assert ("limits it had" in str(refused.value)) == (then == "read-only")
    await service.launcher.shutdown()


@scenario
async def test_full_is_given_only_where_the_project_allows_it(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    with pytest.raises(AdapterError) as refused:
        await service.configure(info.session_id, preset="full")
    assert str(refused.value) and service.preset(info.session_id) == "project"
    assert service.runtime.configured == []

    service.change(lambda draft: draft.set_full_allowed(True))
    await service.configure(info.session_id, preset="full")
    assert service.preset(info.session_id) == "full"
    assert service.runtime.configured[-1].preset == "full"
    await service.launcher.shutdown()


@scenario
async def test_a_session_the_person_revoked_takes_no_preset(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    service.change(lambda draft: draft.revoke(info.session_id))
    with pytest.raises(AdapterError):
        await service.configure(info.session_id, preset="read-only")
    assert service.runtime.configured == []
    await service.launcher.shutdown()


@scenario
async def test_a_new_name_of_the_conversation_is_noted(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    session = service.core._sessions[info.session_id]
    session.take(
        BridgeEvent(
            seq=1,
            session_id=info.session_id,
            turn_id=None,
            item_id=None,
            at=info.created_at,
            kind="notice",
            data={
                "code": "thread-started-again",
                "message": "It began again.",
                "native_id": "native-99",
            },
            provider="fake",
            raw=[],
        )
    )

    def names() -> Any:
        return service.records()[info.session_id].native

    await settled(lambda: len(names()) == 2)
    assert names() == (info.native_id, "native-99")
    await service.launcher.shutdown()


@scenario
async def test_an_open_session_s_token_is_renewed(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path), renew_every=0.01)
    await service.start()
    for _ in range(3):
        service.now += LIFETIME - 1
        await asyncio.sleep(0.1)
    assert service.holds() is not None
    await service.launcher.shutdown()


@scenario
async def test_shutdown_closes_what_is_open_and_gives_up_what_is_starting(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    opened = await service.start("a")
    service.runtime.gate = asyncio.Event()
    waiting = asyncio.ensure_future(service.start("b"))
    await settled(lambda: len(service.runtime.opens) == 2)

    await service.launcher.shutdown()
    with pytest.raises(asyncio.CancelledError):
        await waiting
    assert list(service.records()) == [opened.session_id]
    assert service.holds(0) is None and service.holds(1) is None
    assert service.runs() == ["ended", "ended"]
    assert service.ended == [(service.lab.project.uuid, opened.session_id)]
    assert service.runtime.running() == 0
    with pytest.raises(AdapterError, match="stopping"):
        await service.start("c")
    with pytest.raises(AdapterError, match="stopping"):
        await service.launcher.open(service.lab.ref, opened.session_id)
    assert service.launcher._renewing is not None
    assert service.launcher._renewing.done()


@scenario
async def test_a_start_given_up_while_its_line_is_written_leaves_no_runtime(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    listing = service.core._listing
    assert listing is not None
    put, gate, asked = listing.put, asyncio.Event(), asyncio.Event()

    async def slowly(
        project: ResourceRef, row: Any, opening: str | None = None
    ) -> None:
        if not asked.is_set():
            asked.set()
            await gate.wait()
        await put(project, row, opening)

    listing.put = slowly  # type: ignore[method-assign]
    starting = asyncio.ensure_future(service.start("a"))
    await asked.wait()  # the runtime runs, and the session is being listed
    asyncio.get_running_loop().call_later(0.3, gate.set)  # the write takes a while
    await service.launcher.shutdown()
    with pytest.raises(asyncio.CancelledError):
        await starting
    service.nothing_is_left()
    assert all(service.core.ended(i) for i in service.core._sessions)


@scenario
async def test_two_rows_that_name_each_other_s_conversations_do_not_wait_forever(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    a, b = await service.start("a"), await service.start("b")
    await service.launcher.close(a.session_id)
    await service.launcher.close(b.session_id)
    listed = service.launcher._index.sessions
    swap = {a.native_id: b.native_id, b.native_id: a.native_id}

    async def written(project: ResourceRef) -> Any:  # as an agent can write .isd/
        return [
            row.model_copy(update={"native_id": swap[row.native_id]})
            for row in await listed(project)
        ]

    service.launcher._index.sessions = written  # type: ignore[method-assign]
    both = [
        asyncio.ensure_future(service.resume(a.session_id, "ra")),
        asyncio.ensure_future(service.resume(b.session_id, "rb")),
    ]
    done, waiting = await asyncio.wait(both, timeout=5)
    assert not waiting
    assert any(isinstance(task.exception(), AdapterError) for task in done)
    assert not service.launcher._busy
    await service.launcher.shutdown()


@scenario
async def test_a_conversation_that_another_project_holds_is_forked(
    tmp_path: Path,
) -> None:
    """A copied project lists the original's sessions: a resume there forks the
    conversation, and nothing is written into the original's (ADR 0014)."""
    service = Service(Lab(tmp_path))
    info = await service.start()
    await service.launcher.close(info.session_id)
    copy = service.lab.projects.create("Copied Lab", service.lab.folder.parent)
    there = ResourceRef(uri=f"isd://{copy.uuid}/")
    listed = service.launcher._index.sessions

    async def copied(project: ResourceRef) -> Any:  # the copy's .isd/ is the original's
        return await listed(service.lab.ref)

    service.launcher._index.sessions = copied  # type: ignore[method-assign]
    again = await service.launcher.resume(
        there, info.session_id, ResumeSession(request_id="rc")
    )
    assert again.session_id != info.session_id
    assert service.runtime.opens == ["start", "fork"]
    await service.launcher.shutdown()


def held_in_its_thread(
    service: Service, step: str
) -> tuple[threading.Event, threading.Event, list[Any]]:
    """Hold ``step`` while it makes something. What makes it goes on however the start
    that waits for it is given up, as a thread does. The list gets the tokens made."""
    entered, release = threading.Event(), threading.Event()
    tokens: list[Any] = []
    if step in ("record", "conversation"):
        name = "start_session" if step == "record" else "resume_session"
        real = getattr(service.settings, name)

        def in_the_thread(*args: Any) -> Any:
            entered.set()
            release.wait(5)
            return real(*args)

        setattr(service.settings, name, in_the_thread)
        return entered, release, tokens
    owner: Any = service.lab.records if step == "run" else service.tokens
    name = "start" if step == "run" else "mint"
    made = getattr(owner, name)

    async def later(*args: Any) -> Any:
        entered.set()
        await asyncio.to_thread(release.wait, 5)
        result = await made(*args)
        if step == "token":
            tokens.append(result)
        return result

    async def goes_on(*args: Any) -> Any:
        return await asyncio.shield(asyncio.ensure_future(later(*args)))

    setattr(owner, name, goes_on)
    return entered, release, tokens


@pytest.mark.parametrize("step", ["record", "run", "token", "conversation"])
@scenario
async def test_a_start_given_up_while_a_step_makes_something_takes_it_back(
    tmp_path: Path, step: str
) -> None:
    service = Service(Lab(tmp_path))
    if step == "conversation":  # a resume that records a session for it
        info = await service.start()
        await service.launcher.close(info.session_id)
        service.change(lambda draft: draft.remove_session(info.session_id))
    entered, release, tokens = held_in_its_thread(service, step)
    call = service.resume(info.session_id) if step == "conversation" else None
    under_way = asyncio.ensure_future(call or service.start())
    assert await asyncio.to_thread(entered.wait, 5)
    asyncio.get_running_loop().call_later(0.3, release.set)
    await service.launcher.shutdown()
    with pytest.raises(asyncio.CancelledError):
        await under_way
    await asyncio.to_thread(release.wait, 5)
    await asyncio.sleep(0.2)  # what went on by itself has ended
    service.nothing_is_left()
    assert [service.tokens.check(made.token.get_secret_value()) for made in tokens] == [
        None
    ] * len(tokens)
    assert not any(made.file.exists() for made in tokens)
    assert len(tokens) == (step == "token")


def _its_thread(name: str) -> "asyncio.Task[Any]":
    """The task of ``asyncio.to_thread`` that runs ``name``."""
    [task] = [
        task
        for task in asyncio.all_tasks()
        if task.get_coro().__name__ == "to_thread"  # type: ignore[union-attr]
        and getattr(
            task.get_coro().cr_frame.f_locals.get("func"),  # type: ignore[union-attr]
            "__name__",
            None,
        )
        == name
    ]
    return task


@scenario
async def test_a_resume_given_up_just_after_its_record_is_made_takes_it_back(
    tmp_path: Path,
) -> None:
    """The shutdown comes in the very turn of the loop in which the resume has its
    record and hands the rest to a task of its own: that task never runs."""
    service = Service(Lab(tmp_path))
    info = await service.start()
    await service.launcher.close(info.session_id)
    service.change(lambda draft: draft.remove_session(info.session_id))
    entered, release, _ = held_in_its_thread(service, "conversation")
    under_way = asyncio.ensure_future(service.resume(info.session_id))
    assert await asyncio.to_thread(entered.wait, 5)
    down: list[asyncio.Future[None]] = []

    def then(_: object) -> None:  # after the resume's own wait, so the resume goes on
        down.append(asyncio.ensure_future(service.launcher.shutdown()))

    _its_thread("in_the_thread").add_done_callback(then)
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await under_way
    await down[0]
    service.nothing_is_left()


@scenario
async def test_a_second_cancel_does_not_stop_what_is_taken_back(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    entered, release, _ = held_in_its_thread(service, "record")
    under_way = asyncio.ensure_future(service.start())
    assert await asyncio.to_thread(entered.wait, 5)
    first = asyncio.ensure_future(service.launcher.shutdown())
    await asyncio.sleep(0.05)
    second = asyncio.ensure_future(service.launcher.shutdown())  # cancels it again
    asyncio.get_running_loop().call_later(0.3, release.set)
    await asyncio.gather(first, second)
    with pytest.raises(asyncio.CancelledError):
        await under_way
    await asyncio.to_thread(release.wait, 5)
    await asyncio.sleep(0.2)  # what went on by itself has ended
    service.nothing_is_left()


def held_revoke(service: Service) -> tuple[asyncio.Event, asyncio.Event]:
    """Hold the taking back of a session's token until it is let go."""
    entered, release = asyncio.Event(), asyncio.Event()
    revoke = service.tokens.revoke

    async def slowly(session_id: str) -> None:
        entered.set()
        await release.wait()
        await revoke(session_id)

    service.tokens.revoke = slowly  # type: ignore[method-assign]
    return entered, release


@scenario
async def test_a_second_cancel_does_not_stop_what_a_failed_start_takes_back(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    entered, release = held_revoke(service)  # the first step of what is taken back
    service.runtime.gate = asyncio.Event()
    under_way = asyncio.ensure_future(service.start())
    await settled(lambda: bool(service.runtime.opens))
    first = asyncio.ensure_future(service.launcher.shutdown())
    await entered.wait()
    second = asyncio.ensure_future(service.launcher.shutdown())  # cancels it again
    await asyncio.sleep(0.05)
    release.set()
    await asyncio.gather(first, second)
    with pytest.raises(asyncio.CancelledError):
        await under_way
    service.nothing_is_left()


@scenario
async def test_a_shutdown_while_a_gone_conversation_is_taken_back_opens_nothing(
    tmp_path: Path,
) -> None:
    """A resume whose conversation is gone goes on to open the record; not one that
    the service has given up meanwhile."""
    service = Service(Lab(tmp_path))
    info = await service.start()
    await service.launcher.close(info.session_id)
    service.runtime.forgets_everything()
    read: list[str] = []
    open_record = service.core.open_record

    async def noted(row: Any, spec: Any, **given: Any) -> Any:
        read.append(row.session_id)
        return await open_record(row, spec, **given)

    service.core.open_record = noted  # type: ignore[method-assign]
    entered, release = held_revoke(service)
    under_way = asyncio.ensure_future(service.resume(info.session_id))
    await entered.wait()
    down = asyncio.ensure_future(service.launcher.shutdown())
    await asyncio.sleep(0.05)
    release.set()
    await down
    with pytest.raises(asyncio.CancelledError):
        await under_way
    assert read == []


@scenario
async def test_a_resume_given_up_just_after_it_went_on_keeps_its_record(
    tmp_path: Path,
) -> None:
    """The shutdown comes while the resume's own task makes its last step, so that it
    has opened the session before the resume has its answer: the record is that
    session's now, and only its close follows."""
    service = Service(Lab(tmp_path))
    info = await service.start()
    await service.launcher.close(info.session_id)
    service.change(lambda draft: draft.remove_session(info.session_id))
    keep = service.launcher._keep
    down: list[asyncio.Future[None]] = []

    def kept(project: str, session_id: str, network: str) -> None:
        keep(project, session_id, network)
        down.append(asyncio.ensure_future(service.launcher.shutdown()))

    service.launcher._keep = kept  # type: ignore[method-assign]
    with pytest.raises(asyncio.CancelledError):
        await service.resume(info.session_id)
    await down[0]
    (session_id,) = service.records()  # the one it went on under, closed
    assert session_id != info.session_id
    assert service.runtime.running() == 0


@scenario
async def test_a_shutdown_while_a_close_is_under_way_closes_the_runtime_once(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    one = await service.start(request_id="r1")
    closed: list[str] = []
    close = service.runtime.close

    async def counted(session_id: str) -> None:
        closed.append(session_id)
        await asyncio.sleep(0.2)  # a runtime takes a while to end
        await close(session_id)

    service.runtime.close = counted  # type: ignore[method-assign]
    closing = asyncio.ensure_future(service.launcher.close(one.session_id))
    await asyncio.sleep(0.05)  # the person's close is under way
    await service.launcher.shutdown()
    await closing
    assert len(closed) == 1


# What the view of a session that does not run says ----------------------------------


async def shown(service: Service, session_id: str) -> tuple[Any, Any]:
    held = await service.launcher.settings(session_id)
    after = None if held.next is None else held.next.model_dump(exclude_none=True)
    return held.now.model_dump(exclude_none=True), after


async def said_once(service: Service, session_id: str) -> None:
    """One whole turn."""
    before = service.core.last_seq(session_id)
    await service.core.send(session_id, UserTurn(message_id="m1", text="go"))
    async with asyncio.timeout(5):
        async for event in service.core.events(session_id, before):
            if event.kind == "turn.ended":
                break


async def taken_as_seen(service: Service, session_id: str) -> None:
    """A message with what the view said is taken after the resume."""
    seen = (await service.launcher.settings(session_id)).now
    await service.resume(session_id, "again")
    message = UserTurn(message_id="after", text="go on")
    assert await service.core.send(session_id, message, runs_with=seen)


@scenario
async def test_after_a_restart_the_view_names_the_preset_that_a_resume_takes(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    before = Service(lab)
    info = await before.start(preset="project")
    await said_once(before, info.session_id)
    await before.configure(info.session_id, preset="read-only")  # between turns
    await before.launcher.shutdown()

    after = Service(lab, before.runtime)
    await after.launcher.open(lab.ref, info.session_id)
    now, then = await shown(after, info.session_id)
    assert (now["preset"], now["network"], then) == ("read-only", "off", None)
    await taken_as_seen(after, info.session_id)
    assert after.runtime.started[-1].policy.preset == "read-only"
    await after.launcher.shutdown()


@scenario
async def test_the_view_of_a_closed_session_follows_the_settings(
    tmp_path: Path,
) -> None:
    """Another window, or the permissions' route, may choose after it was opened."""
    lab = Lab(tmp_path)
    service = Service(lab)
    info = await service.start(preset="ask", network="on")
    assert (await shown(service, info.session_id))[0]["network"] == "on"  # it runs
    await service.launcher.close(info.session_id)
    now, _ = await shown(service, info.session_id)
    assert (now["preset"], now["network"]) == ("ask", "off")
    service.change(lambda draft: draft.set_preset(info.session_id, "read-only"))
    assert (await shown(service, info.session_id))[0]["preset"] == "read-only"
    await service.launcher.open(lab.ref, info.session_id)
    service.change(lambda draft: draft.set_preset(info.session_id, "project"))
    assert (await shown(service, info.session_id))[0]["preset"] == "project"
    await service.launcher.shutdown()


@scenario
async def test_the_view_of_a_closed_session_has_what_was_chosen_and_not_used(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab)
    info = await service.start(preset="ask", network="on", model="fake-small")
    await said_once(service, info.session_id)
    await service.configure(
        info.session_id,
        preset="read-only",
        model="fake-large",
        reasoning_effort="high",
    )
    await service.launcher.close(info.session_id)
    chosen = {
        "preset": "read-only",
        "network": "off",
        "model": "fake-large",
        "reasoning_effort": "high",
    }
    assert await shown(service, info.session_id) == (chosen, None)
    await service.launcher.open(lab.ref, info.session_id)  # opened to read
    assert await shown(service, info.session_id) == (chosen, None)
    await taken_as_seen(service, info.session_id)
    await service.launcher.shutdown()


@scenario
async def test_a_model_chosen_between_turns_is_still_known_after_a_restart(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    before = Service(lab)
    info = await before.start(preset="ask", model="fake-small")
    await said_once(before, info.session_id)
    await before.configure(info.session_id, model="fake-large", reasoning_effort="high")
    await before.core._session(info.session_id).noted()
    (line,) = await before.launcher.listed(lab.ref)
    assert line.model == "fake-large"  # at once
    await before.launcher.shutdown()

    after = Service(lab, before.runtime)
    await after.launcher.open(lab.ref, info.session_id)
    again = {"preset": "ask", "network": "off", "model": "fake-large"}
    assert await shown(after, info.session_id) == (again, None)  # no effort is held
    await taken_as_seen(after, info.session_id)
    await after.launcher.shutdown()


@scenario
async def test_the_list_takes_a_chosen_model_with_no_secret_in_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab)

    async def takes_any(session_id: str, **given: Any) -> None:
        return None  # a runtime that takes a model's name as it comes, as Codex does

    monkeypatch.setattr(service.runtime, "configure", takes_any)
    info = await service.start(preset="ask")
    await said_once(service, info.session_id)
    token = service.token()
    with monkeypatch.context() as unlisted:
        cannot_list(unlisted, service)  # else the service refuses an unlisted name
        await service.configure(info.session_id, model=f"large {token}")

    async def listed_model() -> str:
        await service.core._session(info.session_id).noted()
        (line,) = await service.launcher.listed(lab.ref)
        return str(line.model)

    at_once = await listed_model()
    assert at_once.startswith("large ") and token not in at_once
    # and as the next turn takes it
    await service.core.send(info.session_id, UserTurn(message_id="m2", text="go"))
    await service.launcher.close(info.session_id)
    assert token not in await listed_model()
    await service.launcher.shutdown()


@scenario
async def test_a_model_chosen_during_a_turn_is_listed_when_that_turn_ends(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab)
    info = await service.start(preset="ask", model="fake-small")
    service.runtime.script(Say("working"), Hang())
    await service.core.send(info.session_id, UserTurn(message_id="m1", text="go"))
    await service.configure(info.session_id, model="fake-large")

    async def listed_model() -> str | None:
        await service.core._session(info.session_id).noted()
        (line,) = await service.launcher.listed(lab.ref)
        return line.model

    assert await listed_model() == "fake-small"  # the turn runs with it
    await service.core.interrupt(info.session_id)
    async with asyncio.timeout(5):
        while await listed_model() != "fake-large":
            await asyncio.sleep(0.01)
    await service.launcher.shutdown()


@pytest.mark.parametrize("reports_project", [True, False])
@scenario
async def test_the_view_of_a_conversation_with_no_record_says_what_a_new_one_gets(
    tmp_path: Path, reports_project: bool
) -> None:
    """As after a copy from another computer: the list names it, the data folder not."""
    lab = Lab(tmp_path)
    service = Service(lab) if reports_project else without_project(lab)
    gets = "project" if reports_project else "ask"
    info = await service.start(preset="read-only")
    await service.launcher.close(info.session_id)
    service.change(lambda draft: draft.remove_session(info.session_id))
    assert (await shown(service, info.session_id))[0]["preset"] == gets
    again = await service.resume(info.session_id)
    assert service.runtime.started[-1].policy.preset == gets
    assert service.preset(again.session_id) == gets
    await service.launcher.shutdown()


@scenario
async def test_the_view_names_the_preset_of_the_record_that_has_its_conversation(
    tmp_path: Path,
) -> None:
    """The list's line and the data folder's record of its conversation have other IDs:
    a resume goes on as the record's session, with its preset."""
    lab = Lab(tmp_path)
    service = Service(lab)
    info = await service.start(preset="ask")
    await service.launcher.close(info.session_id)

    def kept_elsewhere(draft: Any) -> None:
        draft.remove_session(info.session_id)
        grants = frozenset({VIEW})
        draft.add_session("kept", origin="internal", preset="read-only", grants=grants)
        draft.add_native("kept", info.native_id)

    service.change(kept_elsewhere)
    assert (await shown(service, info.session_id))[0]["preset"] == "read-only"
    again = await service.resume(info.session_id)
    assert again.session_id == "kept"
    assert service.runtime.started[-1].policy.preset == "read-only"
    await service.launcher.shutdown()


@scenario
async def test_no_preset_is_named_where_the_resume_would_be_refused(
    tmp_path: Path, private_data_directory: Path
) -> None:
    """After the settings were started again, a conversation with no record is refused."""
    lab = Lab(tmp_path)
    service = Service(lab)
    info = await service.start(preset="ask")
    await service.launcher.close(info.session_id)
    held = private_data_directory / "permissions" / f"{lab.project.uuid}.json"
    held.write_bytes(b"{")
    service.settings.start_again(lab.project.uuid)
    now, then = await shown(service, info.session_id)
    assert "preset" not in now and (now["network"], then) == ("off", None)
    with pytest.raises(AdapterError):
        await service.resume(info.session_id)
    await service.launcher.shutdown()


@scenario
async def test_a_preset_that_cannot_be_read_is_not_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab)
    info = await service.start(preset="ask")
    await service.launcher.close(info.session_id)

    def unreadable(project: str) -> Any:
        raise OSError("no")

    with monkeypatch.context() as broken:
        broken.setattr(service.settings, "read", unreadable)
        now, then = await shown(service, info.session_id)
    assert "preset" not in now and (now["network"], then) == ("off", None)
    await service.launcher.shutdown()


# ---- what a resume gives the runtime ---------------------------------------------


def ask_each_time(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep no list of models, for a test that changes what the runtime lists."""
    monkeypatch.setattr(offers, "KEPT", 0.0)


def cannot_list(monkeypatch: pytest.MonkeyPatch, service: Service) -> list[None]:
    """The runtime's models cannot be had. Returns one item for each time asked."""
    asked: list[None] = []

    async def list_models() -> list[Any]:
        asked.append(None)
        raise AdapterError("no list")

    monkeypatch.setattr(service.runtime, "list_models", list_models)
    return asked


async def closed_with(service: Service, **chosen: str) -> str:
    """A session that was closed after a turn and after a choice for its next one."""
    info = await service.start(preset="ask")
    await said_once(service, info.session_id)
    await service.configure(info.session_id, **chosen)
    await service.launcher.close(info.session_id)
    return info.session_id


def given(service: Service) -> tuple[str | None, str | None]:
    """The model and the effort that the runtime was last opened with."""
    spec = service.runtime.started[-1]
    return spec.model, spec.reasoning_effort


@scenario
@pytest.mark.parametrize("held", ["here", "opened again", "not opened"])
async def test_a_resume_gives_the_runtime_what_the_view_names(
    tmp_path: Path, held: str
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab)
    chosen = {"model": "fake-large", "reasoning_effort": "high"}
    session_id = await closed_with(service, **chosen)
    if held != "here":
        await service.launcher.shutdown()
        service = Service(lab, service.runtime)
        del chosen["reasoning_effort"]  # the list keeps none
        if held == "opened again":
            await service.launcher.open(lab.ref, session_id)
    if held != "not opened":
        seen = (await shown(service, session_id))[0]
        assert seen == {"preset": "ask", "network": "off", **chosen}
    await service.resume(session_id)
    assert given(service) == ("fake-large", chosen.get("reasoning_effort"))
    now = await service.launcher.settings(session_id)
    assert now.now.model_dump(exclude_none=True).items() >= chosen.items()
    # and a message has something to be compared with again
    other = now.now.model_copy(update={"model": "fake-small"})
    message = UserTurn(message_id="after", text="go on")
    with pytest.raises(SettingsChangedError):
        await service.core.send(session_id, message, runs_with=other)
    assert await service.core.send(session_id, message, runs_with=now.now)
    await service.launcher.shutdown()


@scenario
@pytest.mark.parametrize(
    ("offers", "gets", "told"),
    [
        ("no such model", (None, None), "model-not-offered"),
        ("not that effort", ("fake-small", None), "effort-not-offered"),
        ("no efforts", ("fake-small", "high"), None),
        ("no models", ("fake-small", "high"), None),
        ("cannot be asked", ("fake-small", "high"), None),
    ],
)
async def test_a_resume_leaves_out_what_the_runtime_no_longer_offers(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    offers: str,
    gets: tuple[str | None, str | None],
    told: str | None,
) -> None:
    ask_each_time(monkeypatch)
    lab = Lab(tmp_path)
    service = Service(lab)
    session_id = await closed_with(service, model="fake-small", reasoning_effort="high")
    small, large = await service.runtime.list_models()
    efforts = {"not that effort": ["low"], "no efforts": []}

    async def list_models() -> list[Any]:
        if offers == "cannot be asked":
            raise AdapterError("no")
        if offers == "no such model":
            return [large]
        if offers == "no models":
            return []
        return [small.model_copy(update={"reasoning_efforts": efforts[offers]}), large]

    def unknown(model: str) -> None:
        if offers == "no such model" and model == "fake-small":
            raise AdapterError("this runtime has no such model")

    monkeypatch.setattr(service.runtime, "list_models", list_models)
    monkeypatch.setattr(service.runtime, "_check_model", unknown)
    after = service.core.last_seq(session_id)
    await service.resume(session_id)
    assert given(service) == gets
    now = (await shown(service, session_id))[0]
    assert (now.get("model"), now.get("reasoning_effort")) == gets
    await service.core.send(session_id, UserTurn(message_id="after", text="go on"))
    notices = []
    async with asyncio.timeout(5):
        async for event in service.core.events(session_id, after):
            if event.kind == "notice" and event.data["code"].endswith("not-offered"):
                notices.append(event.data)
            if event.kind == "turn.ended":
                break
    assert [one["code"] for one in notices] == ([told] if told else [])
    if told:
        assert "fake-small" in notices[0]["message"]
    await service.launcher.shutdown()
    (row,) = await service.launcher.listed(lab.ref)
    assert row.model == gets[0]  # a restart does not bring back what is gone


@scenario
async def test_a_resume_of_a_session_with_no_choice_asks_for_no_models(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = Service(Lab(tmp_path))
    session_id = (await service.start(preset="ask")).session_id
    await service.launcher.close(session_id)

    asked: list[None] = []

    async def list_models() -> list[Any]:
        asked.append(None)
        return []

    monkeypatch.setattr(service.runtime, "list_models", list_models)
    await service.resume(session_id)
    assert given(service) == (None, None) and not asked
    await service.launcher.shutdown()


@scenario
@pytest.mark.parametrize("left_out", ["model", "reasoning_effort"])
async def test_a_message_sent_with_what_a_resume_left_out_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, left_out: str
) -> None:
    """The view named it before the resume; the runtime's own runs now."""
    ask_each_time(monkeypatch)
    lab = Lab(tmp_path)
    service = Service(lab)
    session_id = await closed_with(service, model="fake-small", reasoning_effort="high")
    seen = (await service.launcher.settings(session_id)).now
    small, large = await service.runtime.list_models()

    async def list_models() -> list[Any]:
        if left_out == "model":
            return [large]
        return [small.model_copy(update={"reasoning_efforts": ["low"]}), large]

    monkeypatch.setattr(service.runtime, "list_models", list_models)
    monkeypatch.setattr(service.runtime, "_check_model", lambda model: None)
    await service.resume(session_id)
    message = UserTurn(message_id="after", text="go on")
    with pytest.raises(SettingsChangedError):
        await service.core.send(session_id, message, runs_with=seen)
    now = (await service.launcher.settings(session_id)).now
    assert getattr(now, left_out) is None
    assert await service.core.send(session_id, message, runs_with=now)
    await service.launcher.shutdown()


_SHAPED = "sk-" + "a1" * 12
_HELD = "made-up-value-that-the-service-holds"  # no shape that says what it is


@scenario
@pytest.mark.parametrize("key", [_SHAPED, _HELD], ids=["shaped", "held"])
@pytest.mark.parametrize(
    ("before_it", "apart"),
    [("", ""), ("", "\u200b"), ("", "\u00ad"), ("y" * 60 + " ", "")],
    ids=["plain", "kept apart", "hyphenated", "at the cut"],
)
async def test_the_notice_of_a_model_left_out_has_no_secret_in_it(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    before_it: str,
    apart: str,
    key: str,
) -> None:
    """Also where a character that is not seen keeps it apart, which the notice
    leaves out, and where the notice's cut would fall inside it."""
    lab = Lab(tmp_path)
    service = Service(lab)
    service.core._own_secrets = (_HELD,)

    async def takes_any(session_id: str, **given: Any) -> None:
        return None  # a runtime that takes a model's name as it comes, as Codex does

    monkeypatch.setattr(service.runtime, "configure", takes_any)
    named = f"gone {before_it}{key[:3]}{apart}{key[3:]}"
    with monkeypatch.context() as unlisted:
        cannot_list(unlisted, service)  # else the service refuses an unlisted name
        session_id = await closed_with(service, model=named)
    after = service.core.last_seq(session_id)
    await service.resume(session_id)
    told = ""
    async with asyncio.timeout(5):
        async for event in service.core.events(session_id, after):
            if event.kind == "notice" and event.data["code"] == "model-not-offered":
                told = event.data["message"]
                break
    assert "gone " in told and key[:6] not in told
    await service.launcher.shutdown()


# A name as an agent could write it into the list, which lies in the project folder
_WRITTEN = "written-" + "x" * 390


@scenario
@pytest.mark.parametrize("held", ["opened again", "opened twice", "not opened"])
@pytest.mark.parametrize(
    ("row_says", "list_is", "gets", "told"),
    [
        (_WRITTEN, "had", None, "model-not-offered"),
        ("fake-large", "had", "fake-large", None),
        (_WRITTEN, "not had", None, "model-not-checked"),
        ("fake-large", "not had", None, "model-not-checked"),
        ("fake-large", "empty", None, "model-not-checked"),
    ],
)
async def test_a_model_that_only_the_list_names_is_given_only_where_it_is_listed(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    held: str,
    row_says: str,
    list_is: str,
    gets: str | None,
    told: str | None,
) -> None:
    lab = Lab(tmp_path)
    before = Service(lab)
    session_id = await closed_with(before, model="fake-large")
    await before.launcher.shutdown()
    index = SessionIndex(lab.records)
    (row,) = await index.sessions(lab.ref)
    await index.put(lab.ref, row.model_copy(update={"model": row_says}))

    service = Service(lab, before.runtime)
    offered = await service.runtime.list_models()

    async def list_models() -> list[Any]:
        if list_is == "not had":
            raise AdapterError("no")
        return [] if list_is == "empty" else offered

    monkeypatch.setattr(service.runtime, "list_models", list_models)
    monkeypatch.setattr(service.runtime, "_check_model", lambda model: None)
    seen = None
    if held != "not opened":  # its view names what the line says
        await service.launcher.open(lab.ref, session_id)
        if held == "opened twice":  # the line is still all that is known of it
            await service.launcher.open(lab.ref, session_id)
        seen = (await service.launcher.settings(session_id)).now
        assert seen.model == row_says
    await service.resume(session_id)
    assert given(service) == (gets, None)
    now = (await service.launcher.settings(session_id)).now
    assert now.model == gets
    message = UserTurn(message_id="after", text="go on")
    if seen is not None and gets is None:  # as for what a resume leaves out
        with pytest.raises(SettingsChangedError):
            await service.core.send(session_id, message, runs_with=seen)
    await service.core.send(session_id, message, runs_with=now)
    notices = []
    async with asyncio.timeout(5):
        async for event in service.core.events(session_id):
            if event.kind == "notice" and event.data["code"].startswith("model-"):
                notices.append(event.data)
            if event.kind == "input.sent" and event.data["message_id"] == "after":
                break
    assert [one["code"] for one in notices] == ([told] if told else [])
    if told:  # what it repeats of the line is short
        said = notices[0]["message"]
        assert row_says[:8] in said and len(said) < 260 and _WRITTEN not in said
    await service.launcher.shutdown()


@scenario
async def test_a_model_held_here_is_given_though_the_list_cannot_be_had(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Also after the session was opened to read: not known is not gone."""
    lab = Lab(tmp_path)
    service = Service(lab)
    session_id = await closed_with(service, model="fake-large")
    await service.launcher.open(lab.ref, session_id)

    async def list_models() -> list[Any]:
        raise AdapterError("no")

    monkeypatch.setattr(service.runtime, "list_models", list_models)
    await service.resume(session_id)
    assert given(service) == ("fake-large", None)
    await service.launcher.shutdown()


# ---- a model that the runtime does not list --------------------------------------


@scenario
@pytest.mark.parametrize("key", [_SHAPED, _HELD], ids=["shaped", "held"])
@pytest.mark.parametrize(
    ("before_it", "apart"),
    [("", ""), ("", "\u200b"), ("y" * 60 + " ", "")],
    ids=["plain", "kept apart", "at the cut"],
)
async def test_a_start_with_a_model_that_is_not_listed_is_refused(
    tmp_path: Path, before_it: str, apart: str, key: str
) -> None:
    service = Service(Lab(tmp_path))
    service.core._own_secrets = (_HELD,)
    named = f"gone {before_it}{key[:3]}{apart}{key[3:]} " + "x" * 80
    with pytest.raises(ModelNotListedError) as refused:
        await service.start(preset="ask", model=named)
    said = str(refused.value)
    assert "gone " in said and key[:6] not in said and len(said) < 180
    # nothing was made
    assert not service.records() and not service.runs() and not service.runtime.started
    # and the same request may be asked again
    info = await service.start(preset="ask", model="fake-large")
    assert service.runtime.started[-1].model == "fake-large" and info.state == "idle"
    await service.launcher.shutdown()


@scenario
async def test_a_change_to_a_model_that_is_not_listed_changes_nothing(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start(preset="ask", model="fake-large")
    before = await shown(service, info.session_id)
    with pytest.raises(ModelNotListedError, match="gone"):
        # the preset asked with it is tighter, and is not taken either
        await service.configure(info.session_id, model="gone", preset="read-only")
    assert await shown(service, info.session_id) == before
    assert service.preset(info.session_id) == "ask"
    await service.configure(info.session_id, model="fake-small")
    assert (await shown(service, info.session_id))[1] == {"model": "fake-small"}
    await service.launcher.shutdown()


@scenario
@pytest.mark.parametrize("list_is", ["not had", "empty"])
async def test_without_a_list_any_model_is_taken(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, list_is: str
) -> None:
    service = Service(Lab(tmp_path))

    async def empty() -> list[Any]:
        return []

    async def takes_any(session_id: str, **given: Any) -> None:
        return None

    if list_is == "empty":
        monkeypatch.setattr(service.runtime, "list_models", empty)
    else:
        cannot_list(monkeypatch, service)
    monkeypatch.setattr(service.runtime, "_check_model", lambda model: None)
    monkeypatch.setattr(service.runtime, "configure", takes_any)
    info = await service.start(preset="ask", model="gone")
    await service.configure(info.session_id, model="gone too")
    assert service.runtime.started[-1].model == "gone"
    await service.launcher.shutdown()


@scenario
async def test_the_list_is_asked_only_for_a_named_model_and_once_while_kept(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = Service(Lab(tmp_path))
    offered = await service.runtime.list_models()
    asked: list[None] = []

    async def list_models() -> list[Any]:
        asked.append(None)
        return offered

    monkeypatch.setattr(service.runtime, "list_models", list_models)
    info = await service.start(preset="ask")
    await service.configure(info.session_id, preset="read-only")
    assert not asked
    await service.core.offers()  # as the window does before a start
    assert len(asked) == 1
    await service.start("r2", preset="ask", model="fake-large")
    await service.configure(info.session_id, model="fake-small")
    assert len(asked) == 1
    await service.launcher.shutdown()


@scenario
async def test_a_start_withdrawn_while_the_list_is_asked_makes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = Service(Lab(tmp_path))
    asked, answer = asyncio.Event(), asyncio.Event()

    async def list_models() -> list[Any]:
        asked.set()
        await answer.wait()
        return []

    monkeypatch.setattr(service.runtime, "list_models", list_models)
    starting = asyncio.ensure_future(service.start(preset="ask", model="fake-large"))
    await asked.wait()
    gone = await service.launcher.withdraw_start(service.lab.ref, "r1")
    assert gone.session_id is None and not gone.kept
    with pytest.raises(AdapterError, match="withdrawn"):
        await starting
    assert not service.records() and not service.runs() and not service.runtime.started
    answer.set()
    await service.launcher.shutdown()
