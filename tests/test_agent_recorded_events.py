"""The recorded events that the window's tests read are what the bridge sends now.

``packaging/record_agent_events.py`` writes them. Where a change of the bridge changes
an event, this test is red until the files are written again. It runs where CI runs it,
and on macOS; it starts no real ``codex``, only the stand-in.
"""

import asyncio
import difflib
import importlib
import json
import sys
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import refuse_other_starts, running_a_codex_test

from isd_agent_bridge import BridgeEvent
from isd_agent_bridge.payloads import check_event

PACKAGING = Path(__file__).resolve().parents[1] / "packaging"
FILES = PACKAGING.parent / "apps/desktop/tests/fixtures/agent-events"
AGAIN = "python packaging/record_agent_events.py"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="the recorder runs on macOS and Linux"
)


@pytest.fixture(scope="module")
def recorder() -> Any:
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module("record_agent_events")
    finally:
        sys.path.remove(str(PACKAGING))


def test_the_files_are_what_the_bridge_sends_now(
    recorder: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    refuse_other_starts(monkeypatch, tmp_path.parent)
    with running_a_codex_test():
        asyncio.run(recorder.write(tmp_path))
    now = {path.name: path.read_text("utf-8") for path in tmp_path.glob("*.json")}
    kept = {path.name: path.read_text("utf-8") for path in FILES.glob("*.json")}
    unwritten = sorted(set(kept) - set(now))
    assert not unwritten, f"no scenario writes these, so remove them: {unwritten}"
    assert sorted(kept) == sorted(now), f"write the files again: {AGAIN}"
    for name, text in now.items():
        changed = "".join(
            difflib.unified_diff(
                kept[name].splitlines(keepends=True),
                text.splitlines(keepends=True),
                name,
                "recorded now",
            )
        )
        assert not changed, f"write the files again: {AGAIN}\n{changed[:4000]}"


def test_a_sign_that_does_not_come_is_named(
    recorder: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each step that hears a request waits for one of its own, so a second does not
    pass on the first. What was waited for is in the error."""

    async def twice(window: Any) -> None:
        hear = {"hear": "turn/steer"}
        window.fake.play(recorder.command_line(window), hear, {"say": "No."})
        window.fake.play(hear, {"say": "Nor now."})
        await window.send("Make one.txt.")
        await window.answer("deny", message="Do not add files.")
        await window.idle()
        await window.send("And again.", 2)
        await window.idle(2)

    monkeypatch.setattr(recorder, "TIMEOUT", 10.0)
    monkeypatch.setitem(recorder.SCENARIOS, "two-hears", ("", twice))
    refuse_other_starts(monkeypatch, tmp_path.parent)
    (tmp_path / "home").mkdir()
    with (
        running_a_codex_test(),
        recorder._home(tmp_path / "home"),
        pytest.raises(RuntimeError, match="waited for hear turn/steer"),
    ):
        asyncio.run(recorder._record("two-hears", tmp_path))


@pytest.mark.parametrize("path", sorted(FILES.glob("*.json")), ids=lambda p: p.stem)
def test_each_recorded_event_fits_its_model(path: Path) -> None:
    recorded = json.loads(path.read_text("utf-8"))
    assert recorded["about"] and recorded["events"]
    for event in recorded["events"]:
        check_event(BridgeEvent.model_validate(event))
