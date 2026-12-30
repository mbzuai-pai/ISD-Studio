"""What a message is worked on with, against what its sender saw (``runs_with``)."""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FakeCodex, cleanup, every_preset
from agent_bridge_contract import secrets, spec
from agent_bridge_process_support import wait_until
from test_agent_bridge_core import (
    PERSON,
    Listening,
    message,
    of,
    opened,
    scenario,
    settle,
)

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    ExecutionPolicy,
    PreparedTurn,
    SessionInfo,
    SettingsChangedError,
    UserTurn,
)
from isd_agent_bridge.codex.rpc import AppServer
from isd_agent_bridge.core import Core, plain_turn
from isd_agent_bridge.fake import Ask, Hang, Say
from isd_agent_bridge.wire import RunSettings

ASK = ExecutionPolicy(preset="ask", network="off")  # what ``spec`` starts with
PROJECT = ExecutionPolicy(preset="project", network="off")


@pytest.fixture(autouse=True)
def _on_every_system(monkeypatch: pytest.MonkeyPatch) -> None:
    every_preset(monkeypatch)  # "project" is reported only where it was tried


def saw(preset: str, **more: Any) -> RunSettings:
    return RunSettings.model_validate({"preset": preset, "network": "off", **more})


async def slowly(session: SessionInfo, turn: UserTurn) -> PreparedTurn:
    await asyncio.sleep(0.05)
    return await plain_turn(session, turn)


@pytest.mark.parametrize(
    "other", [saw("project"), saw("ask", network="on"), saw("read-only")]
)
def test_a_message_is_refused_where_its_turn_would_run_with_other_limits(
    tmp_path: Path, other: RunSettings
) -> None:
    async def body() -> None:
        core, fake, info, stream = await opened(tmp_path)
        sid = info.session_id
        await settle()
        before = len(stream.seen)
        with pytest.raises(SettingsChangedError, match="not sent"):
            await core.send(sid, message("go"), runs_with=other)
        await settle()
        assert (fake.sent, stream.seen[before:]) == ([], [])
        # its ID is not taken: it goes again under it, and so would another message
        fake.script(Say("done"))
        assert await core.send(sid, message("stop"), runs_with=saw("ask"))
        await stream.until("turn.ended")
        await core.close(sid)

    asyncio.run(body())


@scenario
async def test_a_value_that_is_not_known_on_either_side_is_no_difference(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("done"))
    nothing = RunSettings()
    assert await core.send(info.session_id, message("go"), runs_with=nothing)
    await stream.until("turn.ended")
    # nobody named a model, so whatever the person saw of one is not compared
    fake.script(Say("done"))
    seen = saw("ask", model="some-model", reasoning_effort="high")
    assert await core.send(info.session_id, message("on", "m2"), runs_with=seen)
    await stream.until("turn.ended", 2)
    await core.close(info.session_id)


def test_a_model_is_compared_as_the_session_view_says_it(tmp_path: Path) -> None:
    """A model's name is told without the session's secrets, and it is the name as it
    is told that a window has."""

    async def body() -> None:
        fake = FakeCodex(tmp_path)
        core = Core({"codex": fake.adapter})
        given = secrets()
        info = await core.start("codex", spec(tmp_path), given)
        sid = info.session_id
        try:
            secret = given.revealed()[0]
            await core.configure(sid, model=f"model-{secret}")
            view = core.settings(sid).next
            assert view is not None and view.model is not None
            assert secret not in view.model
            with pytest.raises(SettingsChangedError):
                other = saw("ask", model="another")
                await core.send(sid, message("go"), runs_with=other)
            fake.play({"say": "done"})
            seen = saw("ask", model=view.model)
            assert await core.send(sid, message("go"), runs_with=seen)
            await core.close(sid)
        finally:
            cleanup(fake)

    asyncio.run(body())


@scenario
async def test_a_choice_made_while_no_turn_runs_counts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    sid = info.session_id
    await core.configure(sid, policy=PROJECT)  # in another window: no event tells
    await settle()
    assert of(stream.seen, "session.configured") == []
    with pytest.raises(SettingsChangedError):
        await core.send(sid, message("go"), runs_with=saw("ask"))
    fake.script(Say("done"))
    assert await core.send(sid, message("go"), runs_with=saw("project"))
    assert (await stream.until("turn.started")).data["preset"] == "project"
    await core.close(sid)


@scenario
async def test_a_message_that_joins_a_turn_is_compared_with_that_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    sid = info.session_id
    fake.script(Hang())
    await core.send(sid, message("go"))
    await stream.until("turn.started")
    await core.configure(sid, policy=PROJECT)  # from the next turn
    with pytest.raises(SettingsChangedError):
        await core.send(sid, message("more", "m2"), runs_with=saw("project"))
    assert await core.send(sid, message("more", "m2"), runs_with=saw("ask"))
    sent = await stream.until("input.sent", 2)
    assert sent.data["how"] == "steer"
    await core.close(sid)


@scenario
async def test_a_turn_that_has_a_change_is_compared_with_it_before_it_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    sid = info.session_id
    await core.configure(sid, policy=PROJECT)
    fake.script(Hang())
    await core.send(sid, message("go"))  # the turn begins with the change
    assert of(stream.seen, "turn.started") == []  # and has not been heard of yet
    with pytest.raises(SettingsChangedError):
        await core.send(sid, message("more", "m2"), runs_with=saw("ask"))
    assert await core.send(sid, message("more", "m2"), runs_with=saw("project"))
    await core.close(sid)


@scenario
async def test_with_a_turn_from_each_side_of_a_change_the_later_one_counts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """For a moment two turns read as running: a stopped one and the one that the
    runtime began for the next message. What was chosen between them is joined."""
    core, _, info, _ = await opened(tmp_path)
    s = core._sessions[info.session_id]
    s.turns = {"before", "after"}
    s.change = {"preset": "project", "network": "off"}, {"before"}
    with pytest.raises(SettingsChangedError):
        s.as_seen(saw("ask"), held=False)
    s.as_seen(saw("project"), held=False)
    s.turns, s.change = set(), None
    await core.close(info.session_id)


def test_a_turn_that_the_runtime_has_ended_is_not_joined(tmp_path: Path) -> None:
    """The adapter knows that the turn is over before the core has taken it in, and a
    message then begins the next turn, with what was chosen for it."""

    async def body() -> None:
        fake = FakeCodex(tmp_path)

        async def ends_the_turn(session: SessionInfo, turn: UserTurn) -> PreparedTurn:
            if turn.message_id == "m2":
                native = fake.adapter._sessions[core._sessions[sid].native_session]
                ended = {"id": native.turn_id, "status": "completed"}
                native._turn_completes({"turn": ended}, {})
            return await plain_turn(session, turn)

        core = Core({"codex": fake.adapter}, render=ends_the_turn)
        info = await core.start("codex", spec(tmp_path), secrets())
        sid = info.session_id
        try:
            stream = Listening(core.events(sid))
            fake.play({"hang": True})
            await core.send(sid, message("go"))
            await stream.until("turn.started")
            await core.configure(sid, policy=PROJECT)
            with pytest.raises(SettingsChangedError):
                await core.send(sid, message("more", "m2"), runs_with=saw("ask"))
            await core.close(sid)
        finally:
            cleanup(fake)

    asyncio.run(body())


@pytest.mark.parametrize("seen", ["ask", "project"])
def test_a_message_to_a_stopped_turn_must_fit_the_next_turn_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, seen: str
) -> None:
    """A turn that the person stopped may be over before the message reaches the
    runtime, which then begins the next turn with it: until the stopped turn has
    ended, a message fits only where both turns have what its sender saw."""
    # Codex ends the turn as soon as it has the cancel: its end is kept back until the
    # message has been decided on, so that the message meets the stopped turn
    dispatch = AppServer._dispatch
    kept_back: list[tuple[AppServer, bytes]] | None = []

    def later(server: AppServer, line: bytes) -> None:
        if kept_back is not None and b'"turn/completed"' in line:
            kept_back.append((server, line))
        else:
            dispatch(server, line)

    async def body() -> None:
        nonlocal kept_back
        fake = FakeCodex(tmp_path)
        core = Core({"codex": fake.adapter})
        info = await core.start("codex", spec(tmp_path), secrets())
        sid = info.session_id
        try:
            stream = Listening(core.events(sid))
            fake.play({"ask": "command"}, {"say": "x"})
            await core.send(sid, message("go"))
            asked = (await stream.until("approval.requested")).data["approval_id"]
            monkeypatch.setattr(AppServer, "_dispatch", later)
            stop = ApprovalReply(approval_id=asked, option="deny-and-stop")
            await core.reply(sid, stop, actor=PERSON)
            await core.configure(sid, policy=PROJECT)  # from the next turn
            sent = asyncio.create_task(
                core.send(sid, message("more", "m2"), runs_with=saw(seen))
            )
            await asyncio.sleep(0.05)  # it is refused, or with the runtime
            held, kept_back = kept_back or [], None
            for server, line in held:
                dispatch(server, line)
            with pytest.raises(SettingsChangedError):
                await sent
            await stream.until("turn.ended")
            fake.play({"say": "done"})
            assert await core.send(sid, message("more", "m2"), runs_with=saw("project"))
            assert (await stream.until("turn.started", 2)).data["preset"] == "project"
            await core.close(sid)
        finally:
            cleanup(fake)

    asyncio.run(body())


def test_a_stop_that_ends_the_process_leaves_no_turn_to_join(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The Stop of a running command ends Codex, and a message that comes before the
    turn's end is told begins a turn in a new process."""

    async def body() -> None:
        fake = FakeCodex(tmp_path)
        core = Core({"codex": fake.adapter})
        info = await core.start("codex", spec(tmp_path), secrets())
        sid = info.session_id
        release = asyncio.Event()
        closed = AppServer.closed

        async def held_open(server: AppServer) -> None:
            await closed(server)
            await release.wait()  # the process has ended, and the Stop is not done

        try:
            stream = Listening(core.events(sid))
            fake.play({"command": True, "seconds": 600})
            await core.send(sid, message("go"))
            await stream.until("command.started")
            await wait_until(lambda: bool(fake.events("command")), what="the command")
            monkeypatch.setattr(AppServer, "closed", held_open)
            stopping = asyncio.create_task(core.interrupt(sid))
            session = fake.adapter._sessions[core._sessions[sid].native_session]
            link = session._link
            assert link is not None
            await wait_until(lambda: link.ended, what="the end of the process")
            await core.configure(sid, policy=PROJECT)
            try:
                with pytest.raises(SettingsChangedError):
                    await core.send(sid, message("more", "m2"), runs_with=saw("ask"))
            finally:
                release.set()
            await stopping
            await core.close(sid)
        finally:
            release.set()
            cleanup(fake)

    asyncio.run(body())


def test_a_change_that_a_failed_turn_has_taken_up_is_still_what_comes(
    tmp_path: Path,
) -> None:
    """The adapter takes a change up before it asks for the turn: where that is refused,
    the runtime's next turn has the change all the same, and so does the comparison."""

    async def body() -> None:
        fake = FakeCodex(tmp_path, environment={"FAKE_CODEX_REFUSE_ONCE": "turn/start"})
        core = Core({"codex": fake.adapter})
        info = await core.start("codex", spec(tmp_path), secrets())
        sid = info.session_id
        try:
            stream = Listening(core.events(sid))
            await core.configure(sid, policy=PROJECT)
            with pytest.raises(AdapterError):
                await core.send(sid, message("go"), runs_with=saw("project"))
            with pytest.raises(SettingsChangedError):
                await core.send(sid, message("go"), runs_with=saw("ask"))
            fake.play({"say": "done"})
            assert await core.send(sid, message("go"), runs_with=saw("project"))
            assert (await stream.until("turn.started")).data["preset"] == "project"
            received = fake.events("received")
            asked = [e for e in received if e["method"] == "turn/start"][-1]["params"]
            assert asked["sandboxPolicy"]["type"] == "workspaceWrite"
            await core.close(sid)
        finally:
            cleanup(fake)

    asyncio.run(body())


@scenario
async def test_a_held_message_is_compared_with_what_the_next_turn_gets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    sid = info.session_id
    fake.script(Ask("command", "Run it?", {"command": "ls", "cwd": "/w"}))
    fake.script(Say("then"))
    await core.send(sid, message("go"))
    asked = (await stream.until("approval.requested")).data["approval_id"]
    await core.configure(sid, policy=PROJECT)
    later = message("then this", "m2")
    with pytest.raises(SettingsChangedError):
        await core.send(sid, later, after_turn=True, runs_with=saw("ask"))
    await settle()
    assert of(stream.seen, "input.held") == []
    kept = await core.send(sid, later, after_turn=True, runs_with=saw("project"))
    assert kept is None
    await stream.until("input.held")
    reply = ApprovalReply(approval_id=asked, option="allow-once")
    await core.reply(sid, reply, actor=PERSON)
    await stream.until("turn.started", 2)
    await core.close(sid)


@scenario
async def test_a_choice_made_before_a_held_message_goes_is_told(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A held message goes with what is chosen by then. A choice that is taken between
    the turn's end and its going, when no turn runs, is told all the same."""
    core, fake, info, stream = await opened(tmp_path)
    sid = info.session_id
    fake.script(Ask("command", "Run it?", {"command": "ls", "cwd": "/w"}))
    fake.script(Say("then"))
    await core.send(sid, message("go"))
    asked = (await stream.until("approval.requested")).data["approval_id"]
    await core.send(sid, message("then this", "m2"), after_turn=True)
    async with core._sessions[sid].sending:  # as while another message is on its way
        chosen = asyncio.create_task(core.configure(sid, policy=PROJECT))
        await settle()  # it is in line before the held message is
        reply = ApprovalReply(approval_id=asked, option="allow-once")
        await core.reply(sid, reply, actor=PERSON)
        await stream.until("turn.ended")
        await settle()
    await chosen
    assert (await stream.until("turn.started", 2)).data["preset"] == "project"
    await stream.until("session.configured", 2)
    told = [
        (e.kind, e.data.get("status") or e.data.get("message_id"))
        for e in stream.seen
        if e.kind in ("session.configured", "input.sent")
    ]
    assert told == [
        ("input.sent", "m1"),
        ("session.configured", "pending"),
        ("input.sent", "m2"),
        ("session.configured", "applied"),
    ]
    await core.close(sid)


@scenario
async def test_a_message_that_has_gone_out_or_is_held_answers_as_before(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    sid = info.session_id
    fake.script(Hang())
    turn_id = await core.send(sid, message("go"), runs_with=saw("ask"))
    await stream.until("turn.started")
    later = message("then this", "m2")
    await core.send(sid, later, after_turn=True, runs_with=saw("ask"))
    await core.configure(sid, policy=PROJECT)
    assert await core.send(sid, message("go"), runs_with=saw("read-only")) == turn_id
    again = await core.send(sid, later, after_turn=True, runs_with=saw("ask"))
    assert again is None
    assert len(fake.sent) == 1
    await core.close(sid)


@pytest.mark.parametrize("seen", ["ask", "project"])
def test_a_message_waits_for_the_choice_that_is_being_made(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, seen: str
) -> None:
    async def body() -> None:
        core, fake, info, stream = await opened(tmp_path)
        sid = info.session_id
        configure = fake.configure

        async def slowly_chosen(session_id: str, **given: Any) -> None:
            await asyncio.sleep(0.05)
            await configure(session_id, **given)

        monkeypatch.setattr(fake, "configure", slowly_chosen)
        fake.script(Say("done"))
        chosen = asyncio.create_task(core.configure(sid, policy=PROJECT))
        await asyncio.sleep(0)  # the choice is under way
        sent = core.send(sid, message("go"), runs_with=saw(seen))
        if seen == "ask":
            with pytest.raises(SettingsChangedError):
                await sent
            assert fake.sent == []
        else:
            assert await sent
            assert (await stream.until("turn.started")).data["preset"] == "project"
        await chosen
        await core.close(sid)

    asyncio.run(body())


@pytest.mark.parametrize("seen", ["ask", "project"])
def test_a_choice_waits_for_the_message_that_is_on_its_way(
    tmp_path: Path, seen: str
) -> None:
    async def body() -> None:
        core, fake, info, stream = await opened(tmp_path, render=slowly)
        sid = info.session_id
        fake.script(Say("done"))
        sent = asyncio.create_task(core.send(sid, message("go"), runs_with=saw(seen)))
        await asyncio.sleep(0.01)  # the message is on its way
        chosen = asyncio.create_task(core.configure(sid, policy=PROJECT))
        if seen == "ask":  # it goes out before the choice is taken
            assert await sent
            assert (await stream.until("turn.started")).data["preset"] == "ask"
        else:
            with pytest.raises(SettingsChangedError):
                await sent
            assert fake.sent == []
        await chosen
        await core.close(sid)

    asyncio.run(body())
