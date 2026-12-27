"""No event of the bridge's core holds a secret of its session (ADR 0006, section 9)."""

import asyncio
import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_contract import SECRETS, secrets, spec
from leaks import Canary, assert_absent
from pydantic import SecretStr
from test_agent_bridge_core import PERSON, Listening, emit, message, of, scenario

from isd_agent_bridge import ApprovalReply, BridgeEvent, SessionInfo, SessionSecrets
from isd_agent_bridge.core import Core
from isd_agent_bridge.fake import (
    Ask,
    Fail,
    FakeAdapter,
    Hang,
    RunCommand,
    Say,
    Think,
    UseTool,
)
from isd_agent_bridge.payloads import DELTA_KINDS
from isd_agent_bridge.redact import REMOVED, Redactor


def planted(
    token: Canary, key: Canary | None = None, server: Canary | None = None
) -> SessionSecrets:
    return SessionSecrets(
        session_token=SecretStr(token.value),
        credentials={"API_KEY": SecretStr(key.value)} if key else {},
        server_secrets={"docs": SecretStr(server.value)} if server else {},
    )


async def opened(
    tmp_path: Path, given: SessionSecrets, **options: Any
) -> tuple[Core, FakeAdapter, SessionInfo, Listening]:
    fake = FakeAdapter()
    core = Core({"fake": fake}, **options)
    info = await core.start("fake", spec(tmp_path), given)
    return core, fake, info, Listening(core.events(info.session_id))


def written(events: Sequence[BridgeEvent]) -> list[str]:
    return [event.model_dump_json() for event in events]


def test_every_field_of_the_session_secrets_is_revealed() -> None:
    assert sorted(secrets().revealed()) == sorted(SECRETS)
    # a new field has to be added to revealed(), which is what gets removed
    assert set(SessionSecrets.model_fields) == {
        "session_token",
        "credentials",
        "server_secrets",
    }


@scenario
async def test_no_event_of_a_session_holds_its_secrets_or_the_services(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    token, key = Canary("token"), Canary("key")
    server, service = Canary("key"), Canary("secret")
    core, fake, info, stream = await opened(
        tmp_path, planted(token, key, server), own_secrets=[service.value]
    )
    quoted = f"{token.value} {key.value} {server.value} {service.value}"
    fake.script(
        Say(quoted),
        Think(quoted),
        UseTool("read", updates=(quoted,), result=quoted),
        RunCommand(f"echo {quoted}", output=quoted),
        Ask("command", quoted, {"command": quoted}),
        Fail(quoted),
    )
    turn_id = await core.send(info.session_id, message(quoted))
    request = (await stream.until("approval.requested")).data
    emit(core, fake, info, "provider", turn_id=turn_id, raw={key.value: quoted})
    await core.reply(
        info.session_id,
        ApprovalReply(approval_id=request["approval_id"], option="allow-once"),
        actor=PERSON,
    )
    await stream.until("turn.ended")
    await core.close(info.session_id)
    await stream.task
    stored = Listening(core.events(info.session_id))
    await stored.task

    everything = [token, key, server, service]
    assert_absent(everything, live=written(stream.seen), stored=written(stored.seen))
    # the values did go by: they were removed, not left out by the script
    removed = {e.kind for e in stream.seen if REMOVED in e.model_dump_json()}
    assert removed >= {
        "input.sent",
        "message.delta",
        "message.completed",
        "reasoning.delta",
        "reasoning.completed",
        "tool.updated",
        "tool.ended",
        "command.started",
        "command.output",
        "approval.requested",
        "provider",
        "turn.ended",
    }


@scenario
async def test_a_secret_that_came_in_two_pieces_is_not_in_what_records_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = Canary("token")
    core, fake, info, stream = await opened(tmp_path, planted(token))
    fake.script(Hang())
    turn_id = await core.send(info.session_id, message("go"))
    half = len(token.value) // 2
    for piece in (token.value[:half], token.value[half:]):
        for kind, item_id in (("message.delta", "m"), ("command.output", "c")):
            emit(
                core,
                fake,
                info,
                kind,
                turn_id=turn_id,
                item_id=item_id,
                data={"text": piece},
            )
    emit(
        core,
        fake,
        info,
        "command.ended",
        turn_id=turn_id,
        item_id="c",
        data={"status": "completed", "exit_code": 0},
    )
    await core.interrupt(info.session_id)
    await stream.until("turn.ended")
    await core.close(info.session_id)
    await stream.task

    assert [e.data["text"] for e in of(stream.seen, "message.completed")] == [REMOVED]
    assert [e.data["output"] for e in of(stream.seen, "command.ended")] == [REMOVED]
    records = [e for e in stream.seen if e.kind not in DELTA_KINDS]
    assert_absent([token], records=written(records))


@scenario
async def test_the_place_of_what_was_left_out_counts_the_text_as_it_is_sent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = Canary("token")
    core, fake, info, stream = await opened(tmp_path, planted(token), item_cap=400)
    fake.script(Hang())
    turn_id = await core.send(info.session_id, message("go"))
    # in two pieces, so that the core holds the value itself until it records it
    half = len(token.value) // 2
    # "#" is in no token, so no run of it reads as a part of one
    for piece in (token.value[:half], token.value[half:] + "#" * 1000 + "END"):
        emit(
            core,
            fake,
            info,
            "message.delta",
            turn_id=turn_id,
            item_id="m",
            data={"text": piece},
        )
    await core.interrupt(info.session_id)
    record = (await stream.until("message.completed")).data
    await core.close(info.session_id)

    at = record["left_out_at"]
    head, tail = record["text"][:at], record["text"][at:]
    # the first quarter of the cap, with the value removed, and the other three whole
    assert head == REMOVED + "#" * (100 - len(token.value))
    assert len(tail) == 300 and tail.endswith("END")


@pytest.mark.parametrize("side", ["the end of the start", "the start of the end"])
def test_no_part_of_a_secret_is_left_where_an_item_is_cut(
    tmp_path: Path, side: str
) -> None:
    asyncio.run(cut_inside_a_secret(tmp_path, side))


async def cut_inside_a_secret(tmp_path: Path, side: str) -> None:
    token = Canary("token")
    core, fake, info, stream = await opened(tmp_path, planted(token), item_cap=400)
    fake.script(Hang())
    turn_id = await core.send(info.session_id, message("go"))
    value, half = token.value, len(token.value) // 2
    if side == "the end of the start":
        # the start is 100 characters, so the value's first 20 are its last
        said = ["a" * 80 + value[:half], value[half:] + "b" * 500]
    else:
        # the end is 300 characters, so the value's last 30 are its first
        said = ["a" * 500 + value[:half], value[half:] + "b" * 270]
    items = [("message.delta", "m"), ("command.output", "c"), ("tool.updated", "t")]
    items.append(("reasoning.delta", "r"))
    begun: tuple[tuple[str, str, dict[str, Any]], ...] = (
        ("command.started", "c", {"command": "run", "cwd": "."}),
        ("tool.started", "t", {"tool": "read"}),
    )
    for kind, item_id, first in begun:
        emit(core, fake, info, kind, turn_id=turn_id, item_id=item_id, data=first)
    for kind, item_id in items:
        for piece in said:
            data: dict[str, Any] = {"text": piece}
            if kind == "reasoning.delta":
                data |= {"part": "summary", "index": 0}
            emit(core, fake, info, kind, turn_id=turn_id, item_id=item_id, data=data)
    await core.interrupt(info.session_id)
    await stream.until("turn.ended")
    await core.close(info.session_id)
    await stream.task

    records = written([e for e in stream.seen if e.kind not in DELTA_KINDS])
    cut = [e for e in records if "left_out" in e]
    assert len(cut) == 4, "each of the four items was cut and recorded"
    for one in cut:
        data = json.loads(one)["data"]
        texts = data.get("text"), data.get("output"), *data.get("summary", [])
        kept = sum(len(text) for text in texts if text)
        # what went with the part of the value is counted as left out too
        assert data["left_out"] + kept == sum(map(len, said)), data
    for length in (8, len(value)):
        for start in range(len(value) - length + 1):
            assert not any(value[start : start + length] in e for e in records)


@scenario
async def test_the_name_the_runtime_gives_a_session_holds_no_secret(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = Canary("token")
    start = FakeAdapter.start

    async def named(self: FakeAdapter, *given: Any) -> SessionInfo:
        info = await start(self, *given)
        return info.model_copy(update={"title": f"about {token.value}"})

    monkeypatch.setattr(FakeAdapter, "start", named)
    core, _, info, _ = await opened(tmp_path, planted(token))
    held = [info, core.info(info.session_id), *core.sessions()]
    assert [i.title for i in held] == [f"about {REMOVED}"] * 3
    await core.close(info.session_id)


@scenario
async def test_a_session_opened_again_or_forked_still_removes_what_it_was_given(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, second, third = Canary("token"), Canary("token"), Canary("token")
    core, fake, info, _ = await opened(tmp_path, planted(first))
    await core.close(info.session_id)
    await core.resume(
        "fake",
        info.native_id,
        spec(tmp_path),
        planted(second),
        session_id=info.session_id,
        after_seq=1000,
    )
    again = Listening(core.events(info.session_id, after=1000))
    fake.script(Say(f"{first.value} {second.value}"))
    await core.send(info.session_id, message("go"))
    await again.until("turn.ended")
    forked = await core.fork(info.session_id, spec(tmp_path), planted(third))
    fork = Listening(core.events(forked.session_id))
    fake.script(Say(f"{first.value} {second.value} {third.value}"))
    await core.send(forked.session_id, message("go", "m2"))
    await fork.until("turn.ended")
    await core.close(info.session_id)
    await core.close(forked.session_id)

    said = of(again.seen, "message.completed") + of(fork.seen, "message.completed")
    assert [e.data["text"] for e in said] == [
        f"{REMOVED} {REMOVED}",
        f"{REMOVED} {REMOVED} {REMOVED}",
    ]
    assert_absent(
        [first, second, third], again=written(again.seen), fork=written(fork.seen)
    )


@pytest.mark.parametrize("mark", ["+", "-", " "])
def test_a_secret_of_several_lines_is_found_among_the_lines_of_a_difference(
    mark: str,
) -> None:
    key = "-----BEGIN MADE UP-----\nmade-up-line-one\nmade-up-line-two\n-----END-----\n"
    marked = "".join(mark + line for line in key.splitlines(keepends=True))
    redact = Redactor([key])
    assert redact(marked) == mark + REMOVED + "\n"
    assert redact(json.dumps(marked)) == json.dumps(mark + REMOVED + "\n")
    assert redact(key) == REMOVED
