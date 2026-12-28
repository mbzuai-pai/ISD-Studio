"""The record of an answer and "allow for this session" (ADR 0017)."""

import asyncio
import contextlib
import json
from collections import defaultdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FakeCodex, cleanup
from agent_bridge_contract import secrets, spec
from agent_bridge_process_support import scenario as parametrized
from test_agent_bridge_core import (
    PERSON,
    Listening,
    emit,
    message,
    noticed,
    of,
    opened,
    scenario,
    settle,
)
from test_agent_event_log import Lab
from test_agent_session_index import Service, database, recorded

from isd_agent_bridge import (
    AdapterError,
    ApprovalOption,
    ApprovalReply,
    ApprovalRequest,
    BridgeEvent,
    ExecutionPolicy,
    SessionInfo,
    UnknownApprovalError,
)
from isd_agent_bridge.approvals import Approvals, hidden, leads_to, scope_of
from isd_agent_bridge.codex.session import _network
from isd_agent_bridge.core import Core, _Session, _typed
from isd_agent_bridge.errors import ApprovalRefusedError
from isd_agent_bridge.fake import Ask, FakeAdapter, Hang
from isd_workspace_protocol import Actor

PIP = {"command": "pip install x", "cwd": "/w"}


def run(detail: dict[str, Any] | None = None) -> Ask:
    return Ask("command", "Run it?", PIP if detail is None else detail)


class Seen:
    """A session, and what its runtime was given."""

    def __init__(
        self,
        core: Core,
        fake: FakeAdapter,
        info: SessionInfo,
        stream: Listening,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        self.core, self.fake, self.info, self.stream = core, fake, info, stream
        self.id = info.session_id
        self.given: list[str] = []
        self.monkeypatch = monkeypatch
        real = fake.reply

        async def reply(answer: ApprovalReply) -> None:
            self.given.append(answer.option)
            await real(answer)

        monkeypatch.setattr(fake, "reply", reply)

    async def asked(self, number: int = 1) -> dict[str, Any]:
        return dict((await self.stream.until("approval.requested", number)).data)

    async def resolved(self, number: int = 1) -> dict[str, Any]:
        return dict((await self.stream.until("approval.resolved", number)).data)

    async def answer(self, request: dict[str, Any], option: str, **more: Any) -> None:
        reply = ApprovalReply(approval_id=request["approval_id"], option=option, **more)
        await self.core.reply(self.id, reply, actor=PERSON)

    async def turn(self, *steps: Any, message_id: str = "m1") -> str:
        self.fake.script(*steps)
        turn_id = await self.core.send(self.id, message("go", message_id))
        assert turn_id is not None
        return turn_id

    def offers(self, request: dict[str, Any]) -> list[str]:
        return [option["id"] for option in request["options"]]

    def state(self, request: dict[str, Any]) -> str:
        return self.core.request(self.id, request["approval_id"]).state


async def session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, **options: Any
) -> Seen:
    core, fake, info, stream = await opened(tmp_path, **options)
    return Seen(core, fake, info, stream, monkeypatch)


async def approved(s: Seen, step: Ask) -> dict[str, Any]:
    """The person allows one request of ``step`` for the session, in a turn."""
    await s.turn(step)
    request = await s.asked()
    await s.answer(request, "allow-session")
    await s.stream.until("turn.ended")
    return request


# ---- what an approval covers --------------------------------------------------------


@scenario
async def test_an_approval_answers_the_same_again_and_nothing_else(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    other = run({"command": "pip install y", "cwd": "/w"})
    elsewhere = run({"command": "pip install x", "cwd": "/v"})
    await s.turn(run(), run(), other, elsewhere)
    first = await s.asked()
    assert s.offers(first) == [
        "allow-once",
        "allow-session",
        "deny",
        "deny-and-stop",
    ]
    assert first["session_scope"] == {
        "kind": "command",
        "items": [{"about": "start", **PIP}],
    }
    await s.answer(first, "allow-session")
    resolved = await s.resolved()
    assert (resolved["source"], resolved["option"]) == ("person", "allow-session")
    (approval,) = s.core.session_approvals(s.id)
    assert approval.from_approval == first["approval_id"]
    assert approval.rule == first["session_scope"]

    second = await s.asked(2)
    covered = await s.resolved(2)
    assert covered == {
        "approval_id": second["approval_id"],
        "source": "session-approval",
        "reason": "answered",
        "option": "allow-session",
        "session_approval_id": approval.session_approval_id,
    }
    for number in (3, 4):
        request = await s.asked(number)
        await settle()
        assert s.state(request) == "waiting"
        await s.answer(request, "deny")
    await s.stream.until("turn.ended")
    assert s.given == ["allow-once", "allow-once", "deny", "deny"]
    answered = [e.data for e in of(s.stream.seen, "approval.answered")]
    assert [(a["option"], a["source"]) for a in answered] == [
        ("allow-session", "person"),
        ("allow-session", "session-approval"),
        ("deny", "person"),
        ("deny", "person"),
    ]
    assert answered[1]["session_approval_id"] == approval.session_approval_id
    kinds = [e.kind for e in s.stream.seen]
    assert kinds.index("approval.answered") < kinds.index("approval.resolved")
    await s.core.close(s.id)


@pytest.mark.parametrize(
    ("kind", "detail", "item_command", "items"),
    [
        ("command", {"command": "ls", "cwd": "/w"}, None, [{"about": "start"}]),
        (
            "command",
            {"about": "connection", "network": {"host": "h", "protocol": "https"}},
            None,
            [{"about": "connection", "host": "h", "protocol": "https"}],
        ),
        (
            "command",
            {"about": "rerun", "network": {"host": "h"}},
            "make",
            [{"about": "rerun", "command": "make", "host": "h"}],
        ),
        ("command", {"about": "rerun", "network": {"host": "h"}}, None, None),
        ("command", {"about": "start"}, "make", None),
        ("command", {"about": "input", "command": "write_stdin 1 y"}, None, None),
        ("command", {"about": "connection", "network": {"host": ""}}, None, None),
        ("command", {"about": "rerun", "network": {"host": ""}}, "make", None),
        ("command", {"about": "start", "network": {"host": "h"}}, None, None),
        ("command", {"about": "connection"}, None, None),
        (
            "file-change",
            {"changes": [{"path": "a", "kind": "update", "move_to": "b"}]},
            None,
            [{"path": "a", "change": "update", "move_to": "b"}],
        ),
        (
            "file-change",
            {
                "changes": [
                    {"path": "a", "kind": "add"},
                    {"path": "b", "kind": "delete"},
                ]
            },
            None,
            None,
        ),
        (
            "file-change",
            {"changes": [{"path": "a", "kind": "add"}], "grant_root": "/w"},
            None,
            None,
        ),
        ("file-change", {"changes": [{"path": "a", "kind": "rename"}]}, None, None),
        ("file-change", {"changes": []}, None, None),
        ("file-change", {}, None, None),
        (
            "tool",
            {"server": "s", "tool": "t", "arguments": {"x": 1}},
            None,
            [{"server": "s", "tool": "t"}],
        ),
        ("tool", {"tool": "t"}, None, None),
        ("tool", {"server": "s"}, None, None),
        (
            "mcp-elicitation",
            {"server": "s", "tool": "t", "requested_schema": {"properties": {}}},
            None,
            [{"server": "s", "tool": "t"}],
        ),
        (
            "mcp-elicitation",
            {"server": "s", "tool": "t", "requested_schema": {"properties": {"a": 1}}},
            None,
            None,
        ),
        ("mcp-elicitation", {"server": "s", "message": "Allow?"}, None, None),
        ("permissions", {"permissions": {"network": True}}, None, None),
        ("user-input", {"questions": []}, None, None),
        ("workspace", {"command": "tag"}, None, None),
    ],
)
def test_what_a_rule_can_name(
    kind: str,
    detail: dict[str, Any],
    item_command: str | None,
    items: list[dict[str, Any]] | None,
) -> None:
    scope = scope_of(kind, detail, command=item_command)
    if items is None:
        assert scope is None
        return
    assert scope is not None
    assert scope.kind == ("tool" if "tool" in kind or "mcp" in kind else kind)
    for expected, found in zip(items, scope.items, strict=True):
        assert expected.items() <= found.items()


@scenario
async def test_a_runtime_s_own_for_this_session_is_not_passed_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    await s.turn(Ask("permissions", "More?", {"permissions": {"network": True}}))
    request = await s.asked()
    assert s.offers(request) == ["allow-once", "deny", "deny-and-stop"]
    assert request.get("session_scope") is None
    with pytest.raises(AdapterError):
        await s.answer(request, "allow-session")
    assert s.given == []
    await s.core.close(s.id)


@pytest.mark.parametrize("preset", ["read-only", "full", "something-newer"])
def test_under_these_limits_nothing_is_offered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, preset: str
) -> None:
    async def body() -> None:
        fake = FakeAdapter()
        core = Core({"fake": fake})
        policy = ExecutionPolicy.model_construct(
            preset=preset, network="off", allowed_domains=[], extra_writable=[]
        )
        given = spec(tmp_path).model_copy(update={"policy": policy})
        info = await core.start("fake", given, secrets(), run_id="run-1")
        stream = Listening(core.events(info.session_id))
        fake.script(run())
        await core.send(info.session_id, message("go"))
        request = (await stream.until("approval.requested")).data
        assert "allow-session" not in [o["id"] for o in request["options"]]
        await core.close(info.session_id)

    asyncio.run(body())


@scenario
async def test_a_file_is_covered_with_its_change_and_its_move_while_it_stays(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    (tmp_path / "a.txt").write_text("a")
    (tmp_path / "elsewhere.txt").write_text("e")

    def change(**more: Any) -> Ask:
        one = {"path": "a.txt", "kind": "update", "diff": "+x", **more}
        return Ask("file-change", "Apply?", {"changes": [one]})

    first = await approved(s, change())
    assert first["detail"]["changes"] == [{"path": "a.txt", "kind": "update"}]
    assert first["session_scope"]["items"] == [{"path": "a.txt", "change": "update"}]

    await s.turn(change(diff="+y"), change(move_to="b.txt"), message_id="m2")
    assert (await s.resolved(2))["source"] == "session-approval"
    moved = await s.asked(3)
    assert s.state(moved) == "waiting"
    await s.answer(moved, "deny")
    await s.stream.until("turn.ended", 2)

    (tmp_path / "a.txt").unlink()
    (tmp_path / "a.txt").symlink_to(tmp_path / "elsewhere.txt")
    await s.turn(change(), message_id="m3")
    linked = await s.asked(4)
    await settle()
    assert s.state(linked) == "waiting"
    await s.core.close(s.id)


@scenario
async def test_every_file_of_a_change_must_be_covered_by_one_approval(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)

    def change(*paths: str) -> Ask:
        changes = [{"path": path, "kind": "add"} for path in paths]
        return Ask("file-change", "Apply?", {"changes": changes})

    await approved(s, change("a", "b"))
    changed = [{"path": "a", "kind": "update"}, {"path": "b", "kind": "add"}]
    other = Ask("file-change", "Apply?", {"changes": changed})
    await s.turn(change("b"), other, change("a", "c"), message_id="m2")
    assert (await s.resolved(2))["source"] == "session-approval"
    for number in (3, 4):
        request = await s.asked(number)
        await settle()
        assert s.state(request) == "waiting"
        await s.answer(request, "deny")
    await s.core.close(s.id)


@scenario
async def test_a_request_of_a_stopped_turn_is_not_answered_from_an_approval(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    await approved(s, run())
    turn_id = await s.turn(Hang(), message_id="m2")

    async def not_yet(session_id: str) -> None:
        pass

    monkeypatch.setattr(s.fake, "interrupt", not_yet)
    await s.core.interrupt(s.id)
    request = ApprovalRequest(
        approval_id="late",
        session_id=s.id,
        turn_id=turn_id,
        item_id=None,
        kind="command",
        title="Run it?",
        detail=dict(PIP),
        options=[ApprovalOption(id="allow-once", label="Allow once")],
        raw={},
    )
    data = request.model_dump(mode="json")
    emit(s.core, s.fake, s.info, "approval.requested", turn_id=turn_id, data=data)
    await s.asked(2)
    await settle()
    assert s.given == ["allow-once"]
    assert s.core.request(s.id, "late").state == "waiting"
    await s.core.close(s.id)


@scenario
async def test_a_request_that_comes_while_a_stop_is_under_way_takes_no_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    turn_id = await s.turn(Hang())
    await s.stream.until("turn.started")
    runtime = s.fake._sessions[s.core._sessions[s.id].native_session]
    real, reached, release = s.fake.interrupt, asyncio.Event(), asyncio.Event()

    async def slow(session_id: str) -> None:
        reached.set()
        await release.wait()
        await real(session_id)

    monkeypatch.setattr(s.fake, "interrupt", slow)
    stop = asyncio.create_task(s.core.interrupt(s.id))
    await reached.wait()  # the runtime has not stopped yet, and asks
    ask = asyncio.create_task(
        s.fake._ask(runtime, turn_id, "item-x", "command", "Run it?", PIP)
    )
    request = await s.asked()
    for option in ("allow-once", "allow-session", "deny"):
        with pytest.raises(ApprovalRefusedError, match="A Stop came first"):
            await s.answer(request, option)
    assert s.given == [] and s.core.session_approvals(s.id) == []
    release.set()
    await stop
    ask.cancel()
    await s.core.close(s.id)


def test_a_path_that_goes_through_a_link_is_offered_nothing(tmp_path: Path) -> None:
    real = tmp_path / "real"
    real.mkdir()
    (tmp_path / "outside.txt").write_text("o")
    (real / "notes.txt").symlink_to(tmp_path / "outside.txt")
    (real / "away").symlink_to(tmp_path, target_is_directory=True)
    alias = tmp_path / "alias"  # the working folder, reached by a link
    alias.symlink_to(real, target_is_directory=True)

    def leads(folder: Path, path: str, **more: str) -> dict[str, str] | None:
        detail = {"changes": [{"path": path, "kind": "update", **more}]}
        scope = scope_of("file-change", detail, command=None)
        assert scope is not None
        return leads_to(folder, scope)

    for folder in (real, alias):
        assert leads(folder, "a.txt") is not None
        assert leads(folder, str(folder / "sub" / "a.txt")) is not None
        assert leads(folder, "notes.txt") is None
        assert leads(folder, str(folder / "notes.txt")) is None
        assert leads(folder, "away/a.txt") is None
        assert leads(folder, "away/../a.txt") is None  # out through the link, then up
        assert leads(folder, str(folder / "away" / ".." / "a.txt")) is None
        assert leads(folder, "sub/../a.txt") is not None  # no link on the way
        assert leads(folder, "a.txt", move_to="notes.txt") is None
    assert leads(alias, str(real / "a.txt")) is not None  # by the folder's own name
    assert leads(real, str(tmp_path / "outside.txt")) is not None  # named as it is


def test_an_approval_holds_for_the_file_it_was_given_for() -> None:
    detail = {"changes": [{"path": "a", "kind": "add"}]}
    scope = scope_of("file-change", detail, command=None)
    assert scope is not None
    approvals = Approvals()
    given = approvals.give(scope, {"a": "/w/one/a"}, "r1", datetime.now(UTC))
    assert approvals.covering(scope, {"a": "/w/one/a"}) == given
    # the working folder is a link, and now leads to another place
    assert approvals.covering(scope, {"a": "/w/two/a"}) is None


@scenario
async def test_a_tool_is_covered_whatever_its_arguments(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)

    def call(tool: str, q: str, server: str = "lab") -> Ask:
        detail = {"server": server, "tool": tool, "arguments": {"q": q}}
        return Ask("tool", "Call?", detail)

    await approved(s, call("search", "a"))
    await s.turn(
        call("search", "b"),
        call("remove", "a"),
        call("search", "a", server="other"),
        message_id="m2",
    )
    assert (await s.resolved(2))["source"] == "session-approval"
    for number in (3, 4):
        request = await s.asked(number)
        await settle()
        assert s.state(request) == "waiting"
        await s.answer(request, "deny")
    await s.core.close(s.id)


@scenario
async def test_two_that_wait_and_get_the_same_yes_leave_one_approval(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    turn_id = await s.turn(Hang())
    await s.stream.until("turn.started")
    for n in (1, 2):
        request = ApprovalRequest(
            approval_id=f"w{n}",
            session_id=s.id,
            turn_id=turn_id,
            item_id=None,
            kind="command",
            title="Run it?",
            detail=dict(PIP),
            options=[ApprovalOption(id="allow-once", label="Allow once")],
            raw={},
        )
        data = request.model_dump(mode="json")
        emit(s.core, s.fake, s.info, "approval.requested", turn_id=turn_id, data=data)
    first, second = await s.asked(1), await s.asked(2)
    given: list[str] = []

    async def reply(answer: ApprovalReply) -> None:
        given.append(answer.option)

    monkeypatch.setattr(s.fake, "reply", reply)
    await s.answer(first, "allow-session")
    await s.answer(second, "allow-session")
    assert given == ["allow-once", "allow-once"]
    assert len(s.core.session_approvals(s.id)) == 1
    await s.core.close(s.id)


@scenario
async def test_an_answer_that_could_not_be_given_leaves_no_approval(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    await s.turn(run())
    request = await s.asked()

    async def fails(answer: ApprovalReply) -> None:
        raise AdapterError("not now")

    monkeypatch.setattr(s.fake, "reply", fails)
    with pytest.raises(AdapterError):
        await s.answer(request, "allow-session")
    assert s.core.session_approvals(s.id) == []
    assert s.state(request) == "waiting"
    await s.core.close(s.id)


@scenario
async def test_a_covered_answer_that_is_not_given_is_put_to_the_person(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    await approved(s, run())
    real = s.fake.reply
    refused: list[str] = []

    async def once(answer: ApprovalReply) -> None:
        if not refused:
            refused.append(answer.approval_id)
            raise AdapterError("not now")
        await real(answer)

    monkeypatch.setattr(s.fake, "reply", once)
    await s.turn(run(), message_id="m2")
    request = await s.asked(2)
    notice = await s.stream.until("notice", 2)
    assert notice.data["code"] == "approval-not-given"
    assert notice.data["approval_id"] == request["approval_id"] == refused[0]
    assert s.state(request) == "waiting"
    await s.answer(request, "allow-once")
    resolved = await s.resolved(2)
    assert (resolved["source"], resolved["option"]) == ("person", "allow-once")
    await s.stream.until("turn.ended", 2)
    await s.core.close(s.id)


# ---- how long it lasts --------------------------------------------------------------


@scenario
async def test_tighter_limits_end_it_from_the_next_turn_and_for_good(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)

    def under(preset: str) -> ExecutionPolicy:
        return ExecutionPolicy.model_validate({"preset": preset, "network": "off"})

    async def covers(number: int, message_id: str) -> bool:
        """A new turn asks the same again; whether an approval answered it."""
        await s.turn(run(), message_id=message_id)
        request = await s.asked(number)
        await settle()
        waits = s.state(request) == "waiting"
        if waits:
            await s.answer(request, "deny")
        await s.stream.until("turn.ended", number)
        return not waits

    await approved(s, run())
    (approval,) = s.core.session_approvals(s.id)
    await s.core.configure(s.id, policy=under("project"))  # looser: it stays
    assert await covers(2, "m2")
    await s.core.configure(s.id, policy=under("ask"))  # tighter, from the next turn
    (before,) = s.core.session_approvals(s.id)
    assert before.suspended_by is None
    assert not await covers(3, "m3")
    (after,) = s.core.session_approvals(s.id)
    assert after.suspended_by == "ask"
    (told,) = [
        e.data
        for e in of(s.stream.seen, "notice")
        if e.data["code"] == "approval-suspended"
    ]
    assert told["session_approval_id"] == approval.session_approval_id
    assert told["from_approval"] == approval.from_approval
    await s.core.configure(s.id, policy=under("project"))
    assert not await covers(4, "m4")  # it does not come back
    await s.core.close(s.id)


@scenario
async def test_the_person_revokes_it_and_nobody_else(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    await approved(s, run())
    (approval,) = s.core.session_approvals(s.id)
    name = approval.session_approval_id
    for actor in (Actor(kind="agent", session=s.id), Actor(kind="local")):
        with pytest.raises(ApprovalRefusedError, match="Only you"):
            await s.core.revoke(s.id, name, actor=actor)
    with pytest.raises(UnknownApprovalError):
        await s.core.revoke(s.id, "another", actor=PERSON)
    await s.core.revoke(s.id, name, actor=PERSON)
    assert s.core.session_approvals(s.id) == []
    notice = await s.stream.until("notice")
    while notice.data["code"] != "approval-revoked":
        await settle()
        notice = of(s.stream.seen, "notice")[-1]
    assert notice.data["session_approval_id"] == name
    assert notice.data["from_approval"] == approval.from_approval
    assert "approval_id" not in notice.data  # nothing was refused
    await s.turn(run(), message_id="m2")
    request = await s.asked(2)
    await settle()
    assert s.state(request) == "waiting"
    await s.core.close(s.id)


@pytest.mark.parametrize("by", ["revoke", "stop", "close"])
def test_what_comes_while_a_covered_allow_waits_leaves_it_ungiven(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, by: str
) -> None:
    async def body() -> None:
        s = await session(tmp_path, monkeypatch)
        await approved(s, run())
        written: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        real = _Session.answering

        def answering(self: _Session, pending: Any, reply: ApprovalReply) -> Any:
            real(self, pending, reply)
            return written

        monkeypatch.setattr(_Session, "answering", answering)
        await s.turn(run(), message_id="m2")
        request = await s.asked(2)
        await settle()
        assert s.state(request) == "sending"
        if by == "revoke":
            (approval,) = s.core.session_approvals(s.id)
            name = approval.session_approval_id
            await s.core.revoke(s.id, name, actor=PERSON)
        elif by == "stop":
            await s.core.interrupt(s.id)
        else:
            await s.core.close(s.id)
        written.set_result(None)
        await settle()
        assert s.given == ["allow-once"]  # the person's own, before
        if by == "revoke":
            assert s.state(request) == "waiting"
            await s.answer(request, "deny")
            await s.core.close(s.id)
        else:
            assert s.state(request) == "ended"
            if by == "stop":
                await s.core.close(s.id)

    asyncio.run(body())


@scenario
async def test_a_closed_session_has_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    await approved(s, run())
    await s.core.close(s.id)
    assert s.core.session_approvals(s.id) == []


@scenario
async def test_a_resumed_session_starts_with_none_and_the_list_shows_what_was_given(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab, FakeAdapter())
    run_id = await service.start()
    core, fake = service.core, service.fake
    stream = Listening(core.events("agent-1"))
    inside = {"command": f"cat {lab.folder}/notes", "cwd": str(lab.folder)}
    fake.script(run(inside))
    await core.send("agent-1", message("go"))
    request = (await stream.until("approval.requested")).data
    reply = ApprovalReply(approval_id=request["approval_id"], option="allow-session")
    await core.reply("agent-1", reply, actor=PERSON)
    await stream.until("turn.ended")
    for _ in range(100):
        row = await service.row()
        if row.session_approvals:
            break
        await asyncio.sleep(0.01)
    (shown,) = row.session_approvals
    assert shown["from_approval"] == request["approval_id"]
    assert str(lab.folder) not in json.dumps(shown)  # the list is in the project
    native_id = row.native_id
    await core.close("agent-1")
    assert (await service.row()).session_approvals  # it shows, and grants nothing

    await service.resume(native_id, run_id)
    assert core.session_approvals("agent-1") == []
    again = Listening(core.events("agent-1"))
    fake.script(run(inside))
    await core.send("agent-1", message("go", "m2"))
    asked = (await again.until("approval.requested", 2)).data
    await settle()
    assert core.request("agent-1", asked["approval_id"]).state == "waiting"
    assert (await service.row()).session_approvals == []
    assert database(lab.folder).exists()
    await core.close("agent-1")
    lab.projects.close()


# ---- the record of an answer --------------------------------------------------------


@scenario
async def test_an_allow_is_on_disk_before_the_runtime_has_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab, FakeAdapter())
    run_id = await service.start()
    core, fake = service.core, service.fake
    stream = Listening(core.events("agent-1"))
    fake.script(run())
    await core.send("agent-1", message("go"))
    request = (await stream.until("approval.requested")).data
    at_the_runtime: list[list[str]] = []
    real = fake.reply

    async def reply(answer: ApprovalReply) -> None:
        at_the_runtime.append([e["kind"] for e in recorded(lab, run_id)])
        await real(answer)

    monkeypatch.setattr(fake, "reply", reply)
    answer = ApprovalReply(approval_id=request["approval_id"], option="allow-once")
    await core.reply("agent-1", answer, actor=PERSON)
    await stream.until("turn.ended")
    assert "approval.answered" in at_the_runtime[0]
    assert "approval.resolved" not in at_the_runtime[0]
    await core.close("agent-1")
    lab.projects.close()


@pytest.mark.parametrize("by", ["person", "session-approval"])
def test_after_a_crash_an_answer_keeps_who_gave_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, by: str
) -> None:
    async def body() -> None:
        lab = Lab(tmp_path)
        before = Service(lab, FakeAdapter())
        run_id = await before.start()
        core, fake = before.core, before.fake
        stream = Listening(core.events("agent-1"))
        real = fake.reply

        async def never(answer: ApprovalReply) -> None:
            await asyncio.Event().wait()

        if by == "person":
            monkeypatch.setattr(fake, "reply", never)
            fake.script(run())
        else:
            fake.script(run(), run())
        await core.send("agent-1", message("go"))
        request = (await stream.until("approval.requested")).data
        reply = ApprovalReply(
            approval_id=request["approval_id"], option="allow-session"
        )
        if by == "person":
            answering = asyncio.create_task(core.reply("agent-1", reply, actor=PERSON))
        else:
            calls = 0

            async def once(answer: ApprovalReply) -> None:
                nonlocal calls
                calls += 1
                await (real(answer) if calls == 1 else asyncio.Event().wait())

            monkeypatch.setattr(fake, "reply", once)
            answering = asyncio.create_task(core.reply("agent-1", reply, actor=PERSON))
            await stream.until("approval.answered", 2)
        await stream.until("approval.answered")
        native_id = (await before.row()).native_id
        gone = core._sessions["agent-1"].reader
        assert gone is not None
        await before.stops_without_a_word()
        with contextlib.suppress(asyncio.CancelledError):
            await gone
        answering.cancel()

        after = Service(lab, fake)  # the runtime still has the conversation
        await after.resume(native_id, run_id)
        assert after.core.session_approvals("agent-1") == []
        await after.core.close("agent-1")  # and all of it is on the disk
        last = [e for e in recorded(lab, run_id) if e["kind"] == "approval.resolved"]
        data = last[-1]["data"]
        assert (data["source"], data["reason"], data["option"]) == (
            by,
            "service-restarted",
            "allow-session",
        )
        assert ("session_approval_id" in data) == (by == "session-approval")
        lab.projects.close()

    asyncio.run(body())


@scenario
async def test_a_denial_s_reason_and_typed_words_are_kept_and_no_secret_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    questions = [{"id": "colour"}, {"id": "pass", "isSecret": True}]
    await s.turn(run(), Ask("user-input", "Which?", {"questions": questions}), Hang())
    first = await s.asked()
    await s.answer(first, "deny", message="not this one")
    second = await s.asked(2)
    typed = {"colour": "red", "pass": "hunter2hunter2", "unasked": "also unnamed"}
    await s.answer(second, "allow-once", answers=typed)
    await s.stream.until("approval.answered", 2)
    kept = [e.data for e in of(s.stream.seen, "approval.answered")]
    assert kept[0]["message"] == "not this one"
    assert kept[1]["answers"] == {"colour": "red"}
    assert kept[1]["secret_answers"] == ["pass", "unasked"]
    assert "message" not in kept[1]
    emit(s.core, s.fake, s.info, "notice", data={"code": "x", "message": typed["pass"]})
    await s.stream.until("approval.resolved", 2)
    await settle()
    assert [e for e in of(s.stream.seen, "notice") if e.data["code"] == "x"]
    everything = json.dumps([e.model_dump(mode="json") for e in s.stream.seen])
    assert "hunter2hunter2" not in everything and "also unnamed" not in everything
    await s.core.close(s.id)


def test_a_form_s_secret_fields_are_only_named() -> None:
    fields = {
        "name": {"type": "string"},
        "token": {"type": "string", "writeOnly": True},
        "pass": {"type": "string", "format": "password"},
    }
    request = ApprovalRequest(
        approval_id="f",
        session_id="s",
        turn_id=None,
        item_id=None,
        kind="mcp-elicitation",
        title="Fill in",
        detail={"server": "s", "requested_schema": {"properties": fields}},
        options=[ApprovalOption(id="allow-once", label="Allow once")],
        raw={},
    )
    given = {"name": "a", "token": "b", "pass": "c", "unasked": "d"}
    typed, marked = _typed(request, given)
    assert typed == {"name": "a"}
    assert list(marked) == ["token", "pass", "unasked"]


# ---- what is hidden -----------------------------------------------------------------


def test_what_is_hidden_is_found_at_any_depth() -> None:
    for value in ({"<secret>": 1}, {"a": [{"b": "x <secret>"}]}, ["<secret>"]):
        assert hidden(value)
    assert not hidden({"a": [{"b": "secret"}], "c": None, "d": 1})


def test_a_request_that_names_no_host_is_not_given_one() -> None:
    assert _network({"networkApprovalContext": {}}) == {"host": "", "protocol": None}


# each is shaped like a key, and is a part of an ordinary name
FIRST, SECOND = "sk-learn-cluster-results.py", "sk-somebody-elses-notes.py"


def command(line: str, **more: Any) -> dict[str, Any]:
    return {"ask": "command", "command_line": line, **more}


def change(path: str, **kind: str) -> dict[str, Any]:
    one = {"path": path, "kind": {"type": "update", **kind}, "diff": "+x"}
    return {"ask": "file-change", "changes": [one]}


@pytest.mark.parametrize(
    "steps",
    [
        [
            command("python sk-learn-cluster-results.py"),
            command("python sk-delete-everything-here.py"),
        ],
        [
            command("rm bearer results/old-table"),
            command("rm bearer ../../other/project"),
        ],
        [change(FIRST), change(SECOND)],
        [command("ls", cwd=f"/w/{FIRST}")],
        [change("a.txt", move_path=FIRST)],
        [command("ls", extra_permissions={"fileSystem": {"write": [f"/w/{FIRST}"]}})],
        [{"ask": "mcp-elicitation", "tool": "sk-abcdefghijklmnopqrstu"}],
        [command(f"curl -H {secrets().session_token.get_secret_value()} x")],
    ],
    ids=[
        "a command",
        "a bearer",
        "a file",
        "a folder",
        "a move",
        "more permissions",
        "a tool",
        "the session's token",
    ],
)
def test_over_codex_what_is_hidden_is_offered_nothing(
    tmp_path: Path, steps: list[dict[str, Any]]
) -> None:
    async def body() -> None:
        fake = FakeCodex(tmp_path)
        core = Core({"codex": fake.adapter})
        info = await core.start("codex", spec(tmp_path), secrets())
        try:
            stream = Listening(core.events(info.session_id))
            fake.play(*steps)
            await core.send(info.session_id, message("go"))
            for number in range(1, len(steps) + 1):
                request = (await stream.until("approval.requested", number)).data
                assert "<secret>" in json.dumps(request["detail"])  # it was hidden
                options = [o["id"] for o in request["options"]]
                assert "allow-once" in options and "allow-session" not in options
                assert request.get("session_scope") is None
                reply = ApprovalReply(
                    approval_id=request["approval_id"], option="allow-once"
                )
                await core.reply(info.session_id, reply, actor=PERSON)
            await stream.until("turn.ended")
            assert core.session_approvals(info.session_id) == []
            await core.close(info.session_id)
        finally:
            cleanup(fake)

    asyncio.run(body())


@scenario
async def test_what_the_bridge_itself_would_hide_is_offered_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    token = secrets().session_token.get_secret_value()
    typed = "a-typed-secret"
    ask = Ask("user-input", "?", {"questions": [{"id": "p", "isSecret": True}]})
    await s.turn(ask, run({"command": f"login {typed}"}), run({"command": token}))
    first = await s.asked()
    await s.answer(first, "allow-once", answers={"p": typed})
    for number in (2, 3):
        request = await s.asked(number)
        assert "<secret>" in request["detail"]["command"]
        assert "allow-session" not in s.offers(request)
        assert request.get("session_scope") is None
        await s.answer(request, "deny")
    await s.core.close(s.id)


# ---- over the Codex adapter ---------------------------------------------------------


@scenario
async def test_over_codex_a_command_and_a_tool_are_covered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(tmp_path), secrets())
    try:
        stream = Listening(core.events(info.session_id))
        tool = {"ask": "mcp-elicitation", "tool": "workspace_command"}
        fake.play({"ask": "command"}, {"ask": "command"}, tool, tool)
        await core.send(info.session_id, message("go"))
        for number in (1, 3):
            request = (await stream.until("approval.requested", number)).data
            assert "allow-session" in [o["id"] for o in request["options"]]
            reply = ApprovalReply(
                approval_id=request["approval_id"], option="allow-session"
            )
            await core.reply(info.session_id, reply, actor=PERSON)
        await stream.until("turn.ended")
        sources = [e.data["source"] for e in of(stream.seen, "approval.resolved")]
        assert sources == ["person", "session-approval"] * 2
        named = of(stream.seen, "approval.requested")[2].data
        assert named["session_scope"]["items"] == [
            {"server": "isd", "tool": "workspace_command"}
        ]
        answered = [
            e.get("decision") or e["answer"]["action"] for e in fake.events("answered")
        ]
        assert answered == ["accept"] * 4
        await core.close(info.session_id)
    finally:
        cleanup(fake)


@scenario
async def test_over_codex_a_call_that_is_done_does_not_name_a_later_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(tmp_path), secrets())
    try:
        stream = Listening(core.events(info.session_id))
        first = {"ask": "mcp-elicitation", "tool": "list"}
        fake.play(first, {"ask": "mcp-elicitation", "tool": "remove"})
        await core.send(info.session_id, message("go"))
        for number, tool in ((1, "list"), (2, "remove")):
            request = (await stream.until("approval.requested", number)).data
            assert request["detail"]["tool"] == tool
            reply = ApprovalReply(
                approval_id=request["approval_id"], option="allow-once"
            )
            await core.reply(info.session_id, reply, actor=PERSON)
        await stream.until("turn.ended")
        await core.close(info.session_id)
    finally:
        cleanup(fake)


@scenario
async def test_over_codex_a_call_of_another_turn_does_not_name_the_tool(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(tmp_path), secrets())
    try:
        stream = Listening(core.events(info.session_id))
        step = {"beside": "list", "beside_turn": "a-turn-before"}
        fake.play({"ask": "mcp-elicitation", "tool": "remove", **step})
        await core.send(info.session_id, message("go"))
        request = (await stream.until("approval.requested")).data
        assert request["detail"]["tool"] == "remove"
        await core.close(info.session_id)
    finally:
        cleanup(fake)


@scenario
async def test_over_codex_two_calls_that_fit_leave_the_tool_unnamed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(tmp_path), secrets())
    try:
        stream = Listening(core.events(info.session_id))
        fake.play({"ask": "mcp-elicitation", "tool": "remove", "beside": "list"})
        await core.send(info.session_id, message("go"))
        request = (await stream.until("approval.requested")).data
        assert "allow-session" not in [o["id"] for o in request["options"]]
        assert request["detail"].get("tool") is None
        await core.close(info.session_id)
    finally:
        cleanup(fake)


@scenario
async def test_over_codex_a_request_that_names_no_call_offers_no_approval(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(tmp_path), secrets())
    try:
        stream = Listening(core.events(info.session_id))
        fake.play({"ask": "mcp-elicitation"}, {"ask": "permissions"})
        await core.send(info.session_id, message("go"))
        for number in (1, 2):
            request = (await stream.until("approval.requested", number)).data
            assert [o["id"] for o in request["options"]] == [
                "allow-once",
                "deny",
                "deny-and-stop",
            ]
            reply = ApprovalReply(approval_id=request["approval_id"], option="deny")
            await core.reply(info.session_id, reply, actor=PERSON)
        await core.close(info.session_id)
    finally:
        cleanup(fake)


# ---- a refusal ends it (ADR 0019) ----------------------------------------------------


async def revoked(s: Seen) -> list[BridgeEvent]:
    await settle()
    return noticed(s.stream.seen, "approval-revoked")


def not_given_once(s: Seen, monkeypatch: pytest.MonkeyPatch) -> None:
    """The runtime does not take the next answer, and takes those after it."""
    real = s.fake.reply

    async def fails(answer: ApprovalReply) -> None:
        monkeypatch.setattr(s.fake, "reply", real)
        raise AdapterError("not now")

    monkeypatch.setattr(s.fake, "reply", fails)


async def put_to_the_person(
    s: Seen, step: Ask, monkeypatch: pytest.MonkeyPatch
) -> dict[str, Any]:
    """A request that an approval covers, whose answer was not given."""
    not_given_once(s, monkeypatch)
    await s.turn(step, message_id="m2")
    request = await s.asked(2)
    await settle()
    assert noticed(s.stream.seen, "approval-not-given")
    assert s.state(request) == "waiting"
    return request


async def asked_again(s: Seen, step: Ask) -> dict[str, Any]:
    """A new turn asks the same; the request that then waits for the person."""
    before = len(of(s.stream.seen, "approval.requested"))
    await s.turn(step, message_id="again")
    request = await s.asked(before + 1)
    await settle()
    assert s.state(request) == "waiting"
    return request


@pytest.mark.parametrize("option", ["deny", "deny-and-stop"])
@parametrized
async def test_a_refusal_ends_the_approval_that_covers_the_request(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, option: str
) -> None:
    s = await session(tmp_path, monkeypatch)
    await approved(s, run())
    (approval,) = s.core.session_approvals(s.id)
    request = await put_to_the_person(s, run(), monkeypatch)
    had: list[int] = []  # what was in force when the runtime got the answer
    real = s.fake.reply

    async def reply(answer: ApprovalReply) -> None:
        had.append(len(s.core.session_approvals(s.id)))
        await real(answer)

    monkeypatch.setattr(s.fake, "reply", reply)
    await s.answer(request, option)

    assert had == [0] and s.core.session_approvals(s.id) == []
    (told,) = await revoked(s)
    assert told.data["session_approval_id"] == approval.session_approval_id
    assert told.data["from_approval"] == approval.from_approval
    assert told.data["approval_id"] == request["approval_id"]
    assert told.data["message"].startswith("You refused")
    resolved = await s.stream.until("approval.resolved", 2)
    (answer,) = [
        e
        for e in of(s.stream.seen, "approval.answered")
        if e.data["approval_id"] == request["approval_id"]
        and e.data["option"] == option
    ]
    assert told.seq < answer.seq < resolved.seq
    await s.stream.until("turn.ended", 2)
    await asked_again(s, run())
    await s.core.close(s.id)


@scenario
async def test_a_refusal_that_is_not_given_ends_it_all_the_same(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    await approved(s, run())
    request = await put_to_the_person(s, run(), monkeypatch)
    not_given_once(s, monkeypatch)
    with pytest.raises(AdapterError):
        await s.answer(request, "deny")
    assert s.core.session_approvals(s.id) == []
    assert s.state(request) == "waiting"
    assert len(await revoked(s)) == 1
    await s.answer(request, "deny")  # and again, which ends nothing more
    assert len(await revoked(s)) == 1
    await s.core.close(s.id)


@scenario
async def test_allow_once_and_a_refusal_of_what_it_does_not_cover_leave_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    await approved(s, run())
    (approval,) = s.core.session_approvals(s.id)
    request = await put_to_the_person(s, run(), monkeypatch)
    await s.answer(request, "allow-once")
    await s.stream.until("turn.ended", 2)

    await s.turn(run({"command": "pip install y", "cwd": "/w"}), message_id="m3")
    other = await s.asked(3)
    await s.answer(other, "deny")
    await s.stream.until("turn.ended", 3)

    assert s.core.session_approvals(s.id) == [approval]
    assert await revoked(s) == []
    await s.core.close(s.id)


@scenario
async def test_a_no_to_one_that_was_asked_before_the_yes_ends_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    turn_id = await s.turn(Hang())
    await s.stream.until("turn.started")
    for n in (1, 2):
        request = ApprovalRequest(
            approval_id=f"w{n}",
            session_id=s.id,
            turn_id=turn_id,
            item_id=None,
            kind="command",
            title="Run it?",
            detail=dict(PIP),
            options=[
                ApprovalOption(id="allow-once", label="Allow once"),
                ApprovalOption(id="deny", label="Deny"),
            ],
            raw={},
        )
        data = request.model_dump(mode="json")
        emit(s.core, s.fake, s.info, "approval.requested", turn_id=turn_id, data=data)
    first, second = await s.asked(1), await s.asked(2)

    async def reply(answer: ApprovalReply) -> None:
        s.given.append(answer.option)

    monkeypatch.setattr(s.fake, "reply", reply)
    await s.answer(first, "allow-session")
    assert len(s.core.session_approvals(s.id)) == 1
    await s.answer(second, "deny")
    assert s.core.session_approvals(s.id) == []
    assert len(await revoked(s)) == 1
    await s.core.close(s.id)


@scenario
async def test_every_approval_that_covers_what_is_refused_ends(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)

    def change(*paths: str) -> Ask:
        each = [{"path": path, "kind": "update", "diff": "+x"} for path in paths]
        return Ask("file-change", "Apply?", {"changes": each})

    await approved(s, change("a.txt"))
    await s.turn(change("a.txt", "b.txt"), message_id="m1b")  # not all covered
    wider = await s.asked(2)
    await s.answer(wider, "allow-session")
    await s.stream.until("turn.ended", 2)
    assert len(s.core.session_approvals(s.id)) == 2

    not_given_once(s, monkeypatch)
    await s.turn(change("a.txt"), message_id="m2")
    request = await s.asked(3)
    await settle()
    await s.answer(request, "deny")
    assert s.core.session_approvals(s.id) == []
    assert len(await revoked(s)) == 2
    await s.core.close(s.id)


@scenario
async def test_a_request_that_ends_unanswered_ends_no_approval(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    await approved(s, run())
    (approval,) = s.core.session_approvals(s.id)
    request = await put_to_the_person(s, run(), monkeypatch)
    await s.core.interrupt(s.id)
    await s.stream.until("turn.ended", 2)
    assert s.state(request) != "waiting"
    assert s.core.session_approvals(s.id) == [approval]
    assert await revoked(s) == []
    await s.core.close(s.id)


def held_writes(monkeypatch: pytest.MonkeyPatch) -> dict[str, asyncio.Event]:
    """Each answer's write into the record is done only once its event is set."""
    gates: defaultdict[str, asyncio.Event] = defaultdict(asyncio.Event)
    answering = _Session.answering

    def held(self: _Session, pending: Any, answer: ApprovalReply) -> Any:
        done = answering(self, pending, answer)

        async def written() -> None:
            if done is not None:
                await done
            await gates[answer.approval_id].wait()

        return asyncio.ensure_future(written())

    monkeypatch.setattr(_Session, "answering", held)
    return gates


async def two_waiting(
    s: Seen, second: dict[str, Any] = PIP
) -> tuple[str, dict[str, Any], dict[str, Any]]:
    """Two requests of a command that wait at once, "w1" and "w2", and their turn."""
    turn_id = await s.turn(Hang())
    await s.stream.until("turn.started")
    for name, detail in (("w1", PIP), ("w2", second)):
        request = ApprovalRequest(
            approval_id=name,
            session_id=s.id,
            turn_id=turn_id,
            item_id=None,
            kind="command",
            title="Run it?",
            detail=dict(detail),
            options=[
                ApprovalOption(id="allow-once", label="Allow once"),
                ApprovalOption(id="deny", label="Deny"),
            ],
            raw={},
        )
        data = request.model_dump(mode="json")
        emit(s.core, s.fake, s.info, "approval.requested", turn_id=turn_id, data=data)

    async def reply(answer: ApprovalReply) -> None:  # and says that it has it
        s.given.append(answer.option)
        data = {
            "approval_id": answer.approval_id,
            "source": "person",
            "reason": "answered",
            "option": answer.option,
        }
        emit(s.core, s.fake, s.info, "approval.resolved", turn_id=turn_id, data=data)

    s.monkeypatch.setattr(s.fake, "reply", reply)
    return turn_id, await s.asked(1), await s.asked(2)


@pytest.mark.parametrize(
    "written", [("w1", "w2"), ("w2", "w1")], ids=["the-yes-first", "the-no-first"]
)
@parametrized
async def test_a_no_that_comes_while_a_yes_for_the_session_is_written_ends_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, written: tuple[str, str]
) -> None:
    """The yes was pressed first, the no while the yes was on its way to the disk: the
    no is the person's last word, in whichever order the two are written."""
    s = await session(tmp_path, monkeypatch)
    _, first, second = await two_waiting(s)
    gates = held_writes(monkeypatch)
    noted: list[int] = []  # how many the list's line was last given
    note = _Session.note_approvals

    def noting(self: _Session) -> None:
        noted.append(len(self.approvals.listed()))
        note(self)

    monkeypatch.setattr(_Session, "note_approvals", noting)
    allowing = asyncio.ensure_future(s.answer(first, "allow-session"))
    await settle()
    assert not allowing.done() and s.given == []  # held at its write
    await s.answer(second, "deny")  # which waits for no write
    assert s.given == ["deny"] and s.core.session_approvals(s.id) == []
    for name in written:
        gates[name].set()
        await settle()
    await allowing

    assert s.given == ["deny", "allow-once"]
    assert s.core.session_approvals(s.id) == [] and noted[-1] == 0
    await s.stream.until("approval.resolved", 2)
    (told,) = await revoked(s)
    assert told.data["approval_id"] == "w2"
    assert told.data["from_approval"] == first["approval_id"]
    assert told.data["message"].startswith("You refused")
    # the notice comes when the approval is made, which is after the no was delivered
    refused = of(s.stream.seen, "approval.resolved")[0]
    assert refused.data["approval_id"] == "w2" and refused.seq < told.seq
    await s.core.close(s.id)


@scenario
async def test_the_list_s_line_no_longer_shows_an_approval_that_a_refusal_ended(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = Service(Lab(tmp_path), FakeAdapter())
    await service.start()
    core, fake = service.core, service.fake
    s = Seen(
        core, fake, core.info("agent-1"), Listening(core.events("agent-1")), monkeypatch
    )

    async def listed(number: int) -> None:
        for _ in range(100):
            if len((await service.row()).session_approvals) == number:
                return
            await asyncio.sleep(0.01)
        raise AssertionError(f"the line does not show {number} approvals")

    await approved(s, run())
    await listed(1)
    not_given_once(s, monkeypatch)
    await s.turn(run(), message_id="m2")
    request = await s.asked(2)
    for _ in range(100):  # the answer waits for the disk before it is given, and fails
        if noticed(s.stream.seen, "approval-not-given"):
            break
        await asyncio.sleep(0.01)
    await s.answer(request, "deny")
    await listed(0)
    await core.close("agent-1")


@scenario
async def test_a_covered_answer_is_not_given_where_the_approval_has_ended(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Also where nothing is recorded, so that nothing waits for the disk: the approval
    can end between the request and the answer to it."""
    held = asyncio.Event()
    cover = Core._cover

    async def later(self: Core, session: _Session, pending: Any) -> None:
        await held.wait()
        await cover(self, session, pending)

    monkeypatch.setattr(Core, "_cover", later)
    s = await session(tmp_path, monkeypatch)
    await approved(s, run())
    (approval,) = s.core.session_approvals(s.id)
    answering = _Session.answering

    def unrecorded(self: _Session, pending: Any, answer: ApprovalReply) -> None:
        answering(self, pending, answer)  # as where the record has stopped

    monkeypatch.setattr(_Session, "answering", unrecorded)
    await s.turn(run(), message_id="m2")
    request = await s.asked(2)
    await s.core.revoke(s.id, approval.session_approval_id, actor=PERSON)
    held.set()
    await settle()
    assert s.given == ["allow-once"]  # the person's own, to the first request
    assert s.state(request) == "waiting"
    await s.core.close(s.id)


@pytest.mark.parametrize("case", ["before-the-yes", "of-another-command"])
@parametrized
async def test_a_no_that_is_not_the_last_word_on_the_command_leaves_the_yes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    s = await session(tmp_path, monkeypatch)
    other = {"command": "pip install y", "cwd": "/w"}
    _, first, second = await two_waiting(
        s, other if case == "of-another-command" else PIP
    )
    gates = held_writes(monkeypatch)
    if case == "before-the-yes":
        await s.answer(second, "deny")
        gates["w1"].set()
        await s.answer(first, "allow-session")
    else:
        allowing = asyncio.ensure_future(s.answer(first, "allow-session"))
        await settle()
        await s.answer(second, "deny")  # while the yes is held at its write
        gates["w1"].set()
        await allowing
    gates["w2"].set()
    (approval,) = s.core.session_approvals(s.id)
    assert approval.from_approval == "w1"
    await s.core.close(s.id)


# An answer whose giver goes away --------------------------------------------------


def slow_runtime(s: Seen, lost: bool = False) -> tuple[asyncio.Event, asyncio.Event]:
    """The runtime takes an answer only when the second is set, or then loses it."""
    set_out, take = asyncio.Event(), asyncio.Event()
    reply = s.fake.reply

    async def slowly(answer: ApprovalReply) -> None:
        set_out.set()
        await take.wait()
        if lost:
            raise AdapterError("gone")
        await reply(answer)

    s.monkeypatch.setattr(s.fake, "reply", slowly)
    return set_out, take


async def given_up_on(s: Seen, lost: bool) -> tuple[dict[str, Any], asyncio.Event]:
    """An answer for the session, given up on while the runtime takes it."""
    set_out, take = slow_runtime(s, lost)
    await s.turn(run())
    request = await s.asked()
    answering = asyncio.ensure_future(s.answer(request, "allow-session"))
    await set_out.wait()
    answering.cancel()
    with pytest.raises(asyncio.CancelledError):
        await answering
    return request, take


@scenario
async def test_an_answer_that_has_set_out_goes_on_where_its_giver_goes_away(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    request, take = await given_up_on(s, lost=False)
    assert s.state(request) == "sending"  # not to be answered a second time
    with pytest.raises(ApprovalRefusedError):
        await s.answer(request, "deny")
    take.set()
    ended = await s.resolved()
    assert (ended["source"], ended["reason"], ended["option"]) == (
        "person",
        "answered",
        "allow-session",
    )
    assert len(s.core.session_approvals(s.id)) == 1
    await s.core.close(s.id)


@scenario
async def test_one_that_is_then_lost_waits_again_and_the_person_is_told(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = await session(tmp_path, monkeypatch)
    request, take = await given_up_on(s, lost=True)
    take.set()
    async with asyncio.timeout(5):
        while not noticed(s.stream.seen, "approval-not-given"):
            await asyncio.sleep(0.001)
    assert s.state(request) == "waiting"
    assert s.core.session_approvals(s.id) == []
    await s.core.close(s.id)
