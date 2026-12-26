"""Where the Codex adapter shortens what the runtime says, it removes the secrets first.

A value that the cut goes through is left in part, and no search finds a part (ADR 0006,
section 9). Each test puts the session token across one of the places where the adapter
shortens text.
"""

import json
from pathlib import Path

import pytest
from agent_bridge_codex_support import cleanup, only, opened
from agent_bridge_contract import SECRETS, turn
from agent_bridge_process_support import scenario

from isd_agent_bridge import BridgeEvent

TOKEN = SECRETS[0]  # the session token the helpers give every session


def assert_no_part(events: list[BridgeEvent]) -> None:
    said = [event.model_dump_json() for event in events]
    for start in range(len(TOKEN) - 8 + 1):
        part = TOKEN[start : start + 8]
        assert not [one for one in said if part in one], f"characters {start} on"


@scenario
async def test_the_title_of_an_approval_holds_no_part_of_a_value(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        # the title keeps 117 characters of a long command: the token starts 10 before
        command = "x" * 107 + TOKEN + " " + "y" * 40
        fake.play({"ask": "command", "command_line": command}, {"say": "done"})
        await adapter.send(info.session_id, turn("go"))
        asked = await stream.kind("approval.requested")
        shown = "x" * 107 + "<secret> " + "y" * 40
        assert asked.data["title"] == "Run: " + shown[:117] + "..."
        assert_no_part(stream.seen)
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_the_end_of_the_standard_error_holds_no_part_of_a_value(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        # the last 300 characters of it are kept: they start inside the token
        printed = "a" * 50 + TOKEN + "b" * 290
        fake.play({"stderr": printed}, {"pause": 0.5}, {"die": 3})
        await adapter.send(info.session_id, turn("go"))
        ended = await stream.until(lambda e: e.data.get("code") == "process-ended")
        assert ended.raw[0]["stderr"] == "aa<secret>" + "b" * 290
        assert_no_part(stream.seen)
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# Each is a line that the adapter cannot use and quotes in part; the token lies across the
# place where the quote is cut. ``said`` is how the line is quoted once the token is gone.
UNREADABLE = {
    "not JSON": (
        "unparseable-output",
        "x" * 190 + TOKEN + " and more",
        "x" * 190 + "<secret> a",
    ),
    "not an object": (
        "unparseable-output",
        json.dumps(["x" * 184, TOKEN]),
        "['" + "x" * 184 + "', '<secret>']",
    ),
    "neither a request nor an answer": (
        "unparseable-output",
        json.dumps({"note": "x" * 180 + TOKEN}),
        "{'note': '" + "x" * 180 + "<secret>'}",
    ),
    "an answer under an ID nobody gave": (
        "response-to-unsent-request",
        json.dumps({"id": "x" * 29 + TOKEN, "result": {}}),
        "'" + "x" * 29 + "<secret>'",
    ),
}


@pytest.mark.parametrize("case", UNREADABLE)
def test_output_that_cannot_be_read_is_quoted_without_a_part_of_a_value(
    tmp_path: Path, case: str
) -> None:
    unreadable(tmp_path, *UNREADABLE[case])


@scenario
async def unreadable(tmp_path: Path, code: str, line: str, said: str) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"line": line}, {"say": "done"})
        await adapter.send(info.session_id, turn("go"))
        await stream.whole_turn()
        problems = [e for e in only(stream.seen, "error") if e.data["code"] == code]
        assert [e.raw[0]["text"] for e in problems] == [said]
        assert_no_part(stream.seen)
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_long_unreadable_line_is_still_quoted_in_part(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"line": "z" * 5000}, {"say": "done"})
        await adapter.send(info.session_id, turn("go"))
        await stream.whole_turn()
        problems = [e for e in only(stream.seen, "error") if "text" in e.raw[0]]
        assert [e.raw[0]["text"] for e in problems] == ["z" * 200]
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)
