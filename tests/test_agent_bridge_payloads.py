"""The typed fields of events and requests (``isd_agent_bridge.payloads``).

``conftest.py`` checks every event that an adapter makes in the bridge's tests. Here:
that the models cover every kind, that they refuse what they do not name, and that what
Codex was recorded to send maps to what they name.
"""

import json
import re
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, get_args

import pytest
from pydantic import ValidationError

from isd_agent_bridge import ApprovalKind, BridgeEvent, EventKind
from isd_agent_bridge.codex import events as mapping
from isd_agent_bridge.codex import session as codex_session
from isd_agent_bridge.payloads import (
    DELTA_KINDS,
    EVENT_DATA,
    REQUEST_DETAIL,
    check_event,
)

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "agent" / "codex"


def test_every_kind_has_a_model_and_no_model_is_for_no_kind() -> None:
    assert set(EVENT_DATA) == set(get_args(EventKind))
    assert set(REQUEST_DETAIL) == set(get_args(ApprovalKind))


def test_the_deltas_are_the_events_that_the_adr_does_not_store() -> None:
    adr = (ROOT / "docs" / "adr" / "0002-agent-adapter-interface.md").read_text(
        encoding="utf-8"
    )
    (named,) = re.findall(r"every event except deltas \(([^)]*)\)", adr)
    assert DELTA_KINDS == set(re.findall(r"`([a-z.]+)`", named))


def event(kind: EventKind, data: dict[str, Any]) -> BridgeEvent:
    return BridgeEvent(
        seq=1,
        session_id="s",
        turn_id=None,
        item_id=None,
        at=datetime(2026, 12, 25, tzinfo=UTC),
        kind=kind,
        data=data,
        provider="fake",
        raw=[],
    )


@pytest.mark.parametrize(
    ("kind", "data"),
    [
        ("message.delta", {"text": "a", "delta": "a"}),  # a field nobody names
        ("message.delta", {}),  # one that is missing
        ("turn.ended", {"status": "inProgress"}),  # a value of one runtime's own
        ("command.ended", {"status": "stopped", "ended_by": "codex"}),
        # a number where the model says a date-time
        ("usage", {"rate_limits": [{"window": "primary", "resets_at": 1}]}),
        (
            "approval.requested",
            {
                "approval_id": "a",
                "session_id": "s",
                "turn_id": None,
                "item_id": None,
                "kind": "command",
                "title": "Run ls",
                "detail": {"commandLine": "ls"},
                "options": [],
                "raw": {},
            },
        ),
    ],
)
def test_data_that_no_model_names_is_refused(
    kind: EventKind, data: dict[str, Any]
) -> None:
    with pytest.raises(ValidationError):
        check_event(event(kind, data))


def recorded() -> Iterator[tuple[str, dict[str, Any]]]:
    for path in sorted(FIXTURES.glob("*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            entry = json.loads(line)
            message = entry.get("msg")
            received = entry.get("dir") == "in" and isinstance(message, dict)
            if received and "method" in message:
                yield path.name, message


def test_what_codex_was_recorded_to_send_maps_to_what_the_models_name() -> None:
    kinds: set[str] = set()
    requests: set[str] = set()
    for name, message in recorded():
        method, params = message["method"], message.get("params") or {}
        if "id" in message:
            request = codex_session.REQUEST_KINDS.get(method)
            if request is None:
                continue
            detail = codex_session._detail(request, params, None)
            REQUEST_DETAIL[request].model_validate(detail)
            requests.add(request)
            continue
        if method in ("item/started", "item/completed"):
            item = params.get("item") or {}
            kind = mapping.item_kind(method, item)
            data = mapping.item_data(method, item)
        elif method in ("turn/started", "turn/completed"):
            continue  # the session makes these two, and conftest checks them
        else:
            found = mapping.NOTIFICATION_KINDS.get(method)
            if found is None or method in mapping.PROVIDER_ONLY:
                continue
            kind, data = found, mapping.notification_data(method, params)
        if kind == "approval.resolved":
            continue  # the session makes it from its own record of the request
        try:
            EVENT_DATA[kind].model_validate(data)
        except ValidationError as error:
            raise AssertionError(f"{name}: {method} as {kind}: {error}") from None
        kinds.add(kind)
    # the recordings reach most of what there is to map
    assert {"message.completed", "command.ended", "file.changed", "usage"} <= kinds
    assert {"command", "file-change", "mcp-elicitation"} <= requests


def test_a_rate_limit_keeps_its_window_and_not_the_persons_plan() -> None:
    snapshot = {
        "planType": "pro",
        "primary": {"usedPercent": 41.5, "windowDurationMins": 300, "resetsAt": 1},
        "secondary": {"usedPercent": 1, "resetsAt": 10**20},  # no date is that far
    }
    data = mapping.notification_data(
        "account/rateLimits/updated", {"rateLimits": snapshot}
    )
    check_event(event("usage", data))
    assert data["rate_limits"] == [
        {
            "window": "primary",
            "used_percent": 41.5,
            "window_minutes": 300,
            "resets_at": "1970-01-01T00:00:01+00:00",
        },
        {"window": "secondary", "used_percent": 1, "resets_at": None},
    ]
    assert "pro" not in str(data)


def test_a_plan_of_codexs_reads_as_the_models_spell_it() -> None:
    plan = [
        {"step": "look", "status": "completed"},
        {"step": "fix", "status": "inProgress"},
        {"step": "test", "status": "pending"},
        {"step": "rest", "status": "a status of a newer Codex"},
    ]
    data = mapping.notification_data("turn/plan/updated", {"plan": plan})
    steps = EVENT_DATA["plan.updated"].model_validate(data).model_dump()["steps"]
    assert [s["status"] for s in steps] == [
        "completed",
        "in-progress",
        "pending",
        "pending",
    ]


def test_a_turns_error_is_codexs_words_and_its_code() -> None:
    error = {"message": "no usage left", "codexErrorInfo": "usageLimitExceeded"}
    assert mapping.turn_error(error) == {
        "error": "no usage left",
        "error_info": "usageLimitExceeded",
    }
    assert mapping.turn_error(None) == {"error": None}
