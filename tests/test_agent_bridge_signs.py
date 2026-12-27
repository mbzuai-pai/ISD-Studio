"""Which of the signs of a hidden part in a request an agent wrote itself (ADR 0002,
sections 4 and 8): ``<secret>`` is also ordinary shell, so the window has to know whose it
is before it says that Studio hid something."""

from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FakeCodex, cleanup
from agent_bridge_contract import SECRETS, Stream, secrets, spec
from agent_bridge_process_support import scenario
from test_agent_approval_broker import Workspace, asked
from test_agent_bridge_core import emit, message, opened

from isd_agent_bridge.core import Core
from isd_agent_bridge.eventlog import LogScrubber
from isd_agent_bridge.fake import Ask, Hang
from isd_agent_bridge.payloads import CommandDetail
from isd_agent_bridge.redact import Redactor, written_signs

KEY = SECRETS[1]  # a value of the session's that is hidden wherever it stands


def own(signs: list[dict[str, Any]]) -> dict[tuple[str | int, ...], int]:
    return {tuple(sign["at"]): sign["count"] for sign in signs}


def test_the_agent_s_signs_are_found_with_the_way_to_each() -> None:
    value = {
        "command": "cat <secret> keys",
        "actions": [{"command": "<secret> <secret>"}, "plain", None, 7],
        "<secret>": "x",
        "arguments": {"to-<secret>": ["<secret>"]},
    }
    assert own(written_signs(value)) == {
        ("command",): 1,
        ("actions", 0, "command"): 2,
        ("<secret>",): 1,  # the sign in a name counts for what stands under it
        ("arguments", "to-<secret>"): 1,
        ("arguments", "to-<secret>", 0): 1,
    }
    assert written_signs({"command": "ls", "cwd": None}) == []


@pytest.mark.parametrize(
    ("line", "shown", "written"),
    [
        ("cat <secret> keys", "cat <secret> keys", 1),
        (f"curl -H {KEY} a.example", "curl -H <secret> a.example", 0),
        (f"cat <secret> {KEY}", "cat <secret> <secret>", 1),
    ],
    ids=["the agent's", "Studio's", "both"],
)
@scenario
async def test_a_command_says_which_signs_the_agent_wrote(
    tmp_path: Path, line: str, shown: str, written: int
) -> None:
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(tmp_path), secrets())
    stream = Stream(core, info.session_id)  # type: ignore[arg-type]  # read alike
    try:
        fake.play({"ask": "command", "command_line": line})
        await core.send(info.session_id, message("go"))
        data = (await stream.kind("approval.requested")).data
        assert data["detail"]["command"] == shown
        signs = data["detail"]["agent_signs"]
        for at in (("command",), ("actions", 0, "command")):
            assert own(signs).get(at, 0) == written, at
        # and so it is where the request is read, not only where it was told
        record = core.request(info.session_id, data["approval_id"])
        assert own(record.request.detail["agent_signs"]) == own(signs)
    finally:
        await core.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_change_to_a_file_says_it_of_the_difference_and_of_the_name(
    tmp_path: Path,
) -> None:
    changes = [
        {
            "path": "notes-<secret>.txt",
            "kind": {"type": "add"},
            "diff": f"cat <secret> keys\n{KEY}\n",  # as Codex gives an added file
        }
    ]
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(tmp_path), secrets())
    stream = Stream(core, info.session_id)  # type: ignore[arg-type]
    try:
        fake.play({"ask": "file-change", "changes": changes})
        await core.send(info.session_id, message("go"))
        changed = (await stream.kind("file.changed")).data
        request = (await stream.kind("approval.requested")).data
        assert changed["changes"][0]["diff"] == "+cat <secret> keys\n+<secret>\n"
        assert own(changed["agent_signs"]) == {
            ("changes", 0, "path"): 1,
            ("changes", 0, "diff"): 1,
        }
        # the request names the file and holds no difference
        assert request["detail"]["changes"] == [
            {"path": "notes-<secret>.txt", "kind": "add"}
        ]
        assert own(request["detail"]["agent_signs"]) == {("changes", 0, "path"): 1}
    finally:
        await core.close(info.session_id)
        cleanup(fake)


@pytest.mark.parametrize(
    ("of_request", "of_file", "whole"),
    [
        ([], [("path", 1), ("diff", 2)], {("changes", 0, "path"): 1}),
        ([], None, None),
        (None, [("path", 1)], None),
    ],
    ids=["both known", "file not known", "request not known"],
)
@scenario
async def test_what_is_not_known_of_a_part_is_not_known_of_the_request(
    tmp_path: Path,
    of_request: list[Any] | None,
    of_file: list[tuple[str, int]] | None,
    whole: dict[tuple[str | int, ...], int] | None,
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Hang())
    turn_id = await core.send(info.session_id, message("go"))
    change: dict[str, Any] = {"changes": [{"path": "a", "kind": "add"}]}
    if of_file is not None:
        change["agent_signs"] = [
            {"at": ["changes", 0, name], "count": count} for name, count in of_file
        ]
    emit(
        core,
        fake,
        info,
        "file.changed",
        turn_id=turn_id,
        item_id="i1",
        data={**change, "status": "inProgress"},
    )
    detail = {} if of_request is None else {"agent_signs": of_request}
    request = asked("change-1").model_copy(
        update={"kind": "file-change", "item_id": "i1", "detail": detail}
    )
    emit(
        core,
        fake,
        info,
        "approval.requested",
        turn_id=turn_id,
        item_id="i1",
        data=request.model_dump(mode="json"),
    )
    told = (await stream.until("approval.requested")).data
    assert told["detail"]["changes"] == [{"path": "a", "kind": "add"}]
    found = told["detail"].get("agent_signs")
    assert (None if found is None else own(found)) == whole
    await core.close(info.session_id)


@scenario
async def test_a_request_of_the_workspace_s_is_looked_at_before_anything_is_hidden(
    tmp_path: Path,
) -> None:
    core, fake, info, stream = await opened(tmp_path, workspace=Workspace())
    fake.script(Hang())
    await core.send(info.session_id, message("go"))
    detail = {"reason": f"cat <secret> {KEY}", "command": {KEY: "<secret>"}}
    core.ask_workspace(info.session_id, asked().model_copy(update={"detail": detail}))
    told = (await stream.until("approval.requested")).data["detail"]
    signs = told.pop("agent_signs")
    assert told == {
        "reason": "cat <secret> <secret>",
        "command": {"<secret>": "<secret>"},
    }
    # the way to a text is renamed as the text's own name is
    assert own(signs) == {("reason",): 1, ("command", "<secret>"): 1}
    await core.close(info.session_id)


def test_two_names_that_come_to_be_one_leave_the_agent_s_signs_not_known() -> None:
    """The later value stands in the earlier one's place, so a count taken for the
    earlier one would be taken of the later one's signs, which Studio may have put."""
    env = {"<secret>": "cat <secret> keys", KEY: f"use {KEY}"}
    detail = {"actions": [{"env": env}]}
    data = {"detail": {**detail, "agent_signs": written_signs(detail)}}
    shown = Redactor([KEY])(data)["detail"]
    assert shown["actions"] == [{"env": {"<secret>": "use <secret>"}}]
    assert shown["agent_signs"] is None
    # one name for each, of whatever is hidden: the count stays
    detail = {"actions": [{"env": {KEY: "cat <secret> keys"}}]}
    data = {"detail": {**detail, "agent_signs": written_signs(detail)}}
    shown = Redactor([KEY])(data)["detail"]
    assert own(shown["agent_signs"]) == {("actions", 0, "env", "<secret>"): 1}


@scenario
async def test_a_request_of_the_workspace_s_that_says_none_is_looked_at_too(
    tmp_path: Path,
) -> None:
    """``WorkspaceDetail(...).model_dump()`` holds the key, with None."""
    core, fake, info, stream = await opened(tmp_path, workspace=Workspace())
    fake.script(Hang())
    await core.send(info.session_id, message("go"))
    detail = {"reason": "cat <secret> keys", "agent_signs": None}
    core.ask_workspace(info.session_id, asked().model_copy(update={"detail": detail}))
    told = (await stream.until("approval.requested")).data["detail"]
    assert own(told["agent_signs"]) == {("reason",): 1}
    await core.close(info.session_id)


@scenario
async def test_an_adapter_that_does_not_say_leaves_it_not_known(
    tmp_path: Path,
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Ask("command", "Run it?", {"command": f"cat <secret> {KEY}"}))
    await core.send(info.session_id, message("go"))
    data = (await stream.until("approval.requested")).data
    assert "agent_signs" not in data["detail"]
    # so reads a record from before this was noted, and it is not "none"
    assert CommandDetail.model_validate(data["detail"]).agent_signs is None
    await core.close(info.session_id)


def test_what_the_record_hides_later_is_not_counted_as_the_agent_s(
    tmp_path: Path,
) -> None:
    """The record hides what only looks like a key too: that sign is Studio's, and the
    count of the agent's is as it was."""
    token = "sk-" + "a1" * 12
    detail = {"command": f"cat <secret> {token}"}
    data = {"detail": {**detail, "agent_signs": written_signs(detail)}}
    kept = LogScrubber(project=tmp_path, home=tmp_path / "home")(data)["detail"]
    assert kept["command"] == "cat <secret> <secret>"
    assert kept["agent_signs"] == [{"at": ["command"], "count": 1}]


def test_a_name_that_the_record_tells_apart_leaves_the_agent_s_signs_not_known(
    tmp_path: Path,
) -> None:
    """Two spellings of one folder are two names in the record, ``(again)`` on the second:
    ``at`` leads to the first, so the record does not say whose the signs are."""
    home = tmp_path / "home"
    project = home / "proj"
    detail = {
        "requested_schema": {
            "properties": {
                f"{project}/a": {"description": "plain"},
                "<project>/a": {"description": "cat <secret> keys"},
            }
        }
    }
    data = {"detail": {**detail, "agent_signs": written_signs(detail)}}
    kept = LogScrubber(project=project, home=home)(data)["detail"]
    assert list(kept["requested_schema"]["properties"]) == [
        "<project>/a",
        "<project>/a (again)",
    ]
    assert kept["agent_signs"] is None
    # one name for each: the count stays
    plain = {"command": "cat <secret> keys", "cwd": str(project)}
    data = {"detail": {**plain, "agent_signs": written_signs(plain)}}
    kept = LogScrubber(project=project, home=home)(data)["detail"]
    assert kept["agent_signs"] == [{"at": ["command"], "count": 1}]
