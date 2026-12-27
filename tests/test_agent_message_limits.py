"""What a message is worked on with, against what its sender saw (``runs_with``)."""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FakeCodex, cleanup
from agent_bridge_contract import secrets, spec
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
    SettingsChangedError,
    UserTurn,
)
from isd_agent_bridge.core import Core, plain_turn
from isd_agent_bridge.fake import Ask, Hang, Say
from isd_agent_bridge.wire import RunSettings

ASK = ExecutionPolicy(preset="ask", network="off")  # what ``spec`` starts with
PROJECT = ExecutionPolicy(preset="project", network="off")


def saw(preset: str, **more: Any) -> RunSettings:
    return RunSettings.model_validate({"preset": preset, "network": "off", **more})


async def slowly(turn: UserTurn) -> PreparedTurn:
    await asyncio.sleep(0.05)
    return await plain_turn(turn)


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


def test_a_turn_that_the_runtime_has_ended_is_not_joined(tmp_path: Path) -> None:
    """The adapter knows that the turn is over before the core has taken it in, and a
    message then begins the next turn, with what was chosen for it."""

    async def body() -> None:
        fake = FakeCodex(tmp_path)

        async def ends_the_turn(turn: UserTurn) -> PreparedTurn:
            if turn.message_id == "m2":
                session = fake.adapter._sessions[core._sessions[sid].native_session]
                ended = {"id": session.turn_id, "status": "completed"}
                session._turn_completes({"turn": ended}, {})
            return await plain_turn(turn)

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
