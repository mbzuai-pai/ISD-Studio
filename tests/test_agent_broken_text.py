"""Half of a character, which nothing can encode: what a client sends with one is refused
before anything is recorded, and what a runtime says with one is mended where its event
is made."""

from pathlib import Path
from typing import Any

import pytest
from agent_bridge_contract import PROJECT, secrets, spec
from test_agent_bridge_core import (
    PERSON,
    Listening,
    a_row,
    emit,
    message,
    of,
    opened,
    scenario,
    settle,
)
from test_agent_event_log import Lab, host_of

from isd_agent_bridge import (
    ApprovalReply,
    BrokenTextError,
    UserTurn,
    WorkspaceViewAttachment,
)
from isd_agent_bridge.core import Core
from isd_agent_bridge.encoding import is_whole, made_whole, whole
from isd_agent_bridge.eventlog import file_logs
from isd_agent_bridge.fake import Ask, FakeAdapter, RunCommand, Say
from isd_workspace_protocol import ResourceRef, WorkspaceView
from isd_workspace_protocol.state import OpenTab

HALF = "cut \ud83d"  # half of an emoji, as a text that was cut in the middle of one
MENDED = "cut \ufffd"


def test_halves_side_by_side_are_joined_and_one_alone_is_shown() -> None:
    assert whole("a \ud83d\ude00 b") == "a \U0001f600 b"
    assert whole(HALF) == MENDED
    assert whole("\ude00\ud83d") == "\ufffd\ufffd"
    kept = "as it was, \U0001f600"
    assert whole(kept) is kept
    assert made_whole({HALF: [HALF, 1, None]}) == {MENDED: [MENDED, 1, None]}
    assert is_whole({"a": ["b", 1, None]})
    assert not is_whole({"a": [HALF]}) and not is_whole({HALF: 1})


def viewing(viewer: str) -> WorkspaceViewAttachment:
    tab = OpenTab(ref=ResourceRef(uri=f"{PROJECT}files/a.py"), viewer=viewer)
    view = WorkspaceView(
        revision=ResourceRef(uri=f"{PROJECT}?v=r1.k7m2q9xd"),
        state_rev=1,
        focus=None,
        open=[tab],
    )
    return WorkspaceViewAttachment(view=view)


@scenario
async def test_a_message_with_half_a_character_is_not_taken(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    sid = info.session_id
    await settle()  # what a start publishes
    before = core.last_seq(sid)
    for turn in (
        message(HALF),
        message("go", HALF),
        UserTurn(message_id="m1", text="go", attachments=[viewing(HALF)]),
    ):
        with pytest.raises(BrokenTextError):
            await core.send(sid, turn)
    await settle()
    assert core.last_seq(sid) == before  # nothing was recorded
    # and the ID is free for the message with its text mended
    fake.script(Say("ok"))
    assert await core.send(sid, message("go"))
    await stream.until("turn.ended")
    assert [e.data["message_id"] for e in of(stream.seen, "input.sent")] == ["m1"]
    await core.close(sid)


@pytest.mark.parametrize(
    "broken",
    [
        {"option": "deny", "message": HALF},
        {"option": "allow-once", "updated_input": {"command": HALF}},
        {"option": "allow-once", "answers": {"q": [HALF]}},
        {"option": "allow-once", "granted": {HALF: True}},
    ],
    ids=["reason", "edited-input", "answers", "name-in-granted"],
)
def test_an_answer_with_half_a_character_is_not_taken(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, broken: dict[str, Any]
) -> None:
    @scenario
    async def body(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        core, fake, info, stream = await opened(tmp_path)
        sid = info.session_id
        fake.script(Ask("command", "Run it?", {"command": "ls", "cwd": "/w"}))
        await core.send(sid, message("go"))
        asked = (await stream.until("approval.requested")).data["approval_id"]
        with pytest.raises(BrokenTextError):
            await core.reply(
                sid, ApprovalReply(approval_id=asked, **broken), actor=PERSON
            )
        await settle()
        assert not of(stream.seen, "approval.answered")
        assert [r.request.approval_id for r in core.requests(sid)] == [asked]
        mended = ApprovalReply(approval_id=asked, option="deny", message="no")
        await core.reply(sid, mended, actor=PERSON)
        await stream.until("turn.ended")
        await core.close(sid)

    body(tmp_path, monkeypatch)


@scenario
async def test_a_model_or_an_effort_with_half_a_character_is_not_taken(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, _ = await opened(tmp_path)
    sid = info.session_id
    await settle()
    before = core.last_seq(sid)
    with pytest.raises(BrokenTextError):
        await core.configure(sid, model=HALF)
    with pytest.raises(BrokenTextError):
        await core.configure(sid, reasoning_effort=HALF)
    held = len(fake._sessions)
    for field in ("model", "reasoning_effort"):
        given = spec(tmp_path).model_copy(update={field: HALF})
        with pytest.raises(BrokenTextError):
            await core.start("fake", given, secrets())
        with pytest.raises(BrokenTextError):
            await core.fork(sid, given, secrets())
        with pytest.raises(BrokenTextError):
            await core.resume(
                "fake", "native", given, secrets(), session_id="other", after_seq=0
            )
    await settle()
    assert len(fake._sessions) == held  # no runtime was started for any of them
    assert core.last_seq(sid) == before
    await core.close(sid)


@scenario
async def test_a_runtime_s_half_character_is_mended_where_its_event_is_made(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    sid = info.session_id
    fake.script(Say(HALF), RunCommand(HALF, output=HALF))
    await core.send(sid, message("go"))
    await stream.until("turn.ended")
    emit(core, fake, info, "message.completed", data={"text": HALF}, item_id=HALF)
    fake.script(Say("and on"))
    await core.send(sid, message("more", "m2"))
    await stream.until("turn.ended", 2)
    for event in stream.seen:
        event.model_dump_json()  # each can be served
    texts = [e.data["text"] for e in of(stream.seen, "message.completed")]
    assert texts == [MENDED, MENDED, "and on"]
    assert of(stream.seen, "command.started")[0].data["command"] == MENDED
    assert of(stream.seen, "message.completed")[1].item_id == MENDED
    await core.close(sid)


@scenario
async def test_a_runtime_s_name_for_a_session_is_mended(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeAdapter()
    start = fake.start

    async def named(given: Any, held: Any) -> Any:
        return (await start(given, held)).model_copy(update={"title": HALF})

    monkeypatch.setattr(fake, "start", named)
    core = Core({"fake": fake})
    info = await core.start("fake", spec(tmp_path), secrets())
    assert info.title == MENDED
    core.info(info.session_id).model_dump_json()
    await core.close(info.session_id)
    # as the list has it, which the person or an agent can write (ADR 0014)
    stored = a_row(provider="fake", title=HALF)
    read = await core.open_record(stored, spec(tmp_path), gone=False)
    assert read.title == MENDED


@scenario
async def test_a_stream_goes_on_past_it_also_when_read_again_from_the_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    logs = file_logs(host_of(lab), home=lab.home)
    run_id = await lab.records.start(lab.ref, "agent-1")
    given = spec(lab.folder).model_copy(update={"project": lab.ref})
    fake = FakeAdapter()
    first = Core({"fake": fake}, logs=logs)
    info = await first.start(
        "fake", given, secrets(), session_id="agent-1", run_id=run_id
    )
    stream = Listening(first.events("agent-1"))
    fake.script(Say(HALF))
    await first.send("agent-1", message("go"))
    await stream.until("turn.ended")
    await first.close("agent-1")

    second = Core({"fake": fake}, logs=logs)
    await second.resume(
        "fake",
        info.native_id,
        given,
        secrets(),
        session_id="agent-1",
        run_id=run_id,
        after_seq=0,
    )
    again = Listening(second.events("agent-1"))
    fake.script(Say("Back"))
    await second.send("agent-1", message("more", "m2"))
    await again.until("turn.ended", 2)
    for event in again.seen:
        event.model_dump_json()
    texts = [e.data["text"] for e in of(again.seen, "message.completed")]
    assert texts == [MENDED, "Back"]
    await second.close("agent-1")
    lab.projects.close()
