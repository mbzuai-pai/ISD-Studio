"""The bridge's models: what they accept, refuse, default and keep secret."""

import json
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, get_args

import pytest
from pydantic import ValidationError

from isd_agent_bridge import (
    ApprovalKind,
    ApprovalOption,
    ApprovalReply,
    ApprovalRequest,
    AuthStatus,
    BridgeEvent,
    BridgeModel,
    Capabilities,
    EventKind,
    ExecutionPolicy,
    McpServer,
    ModelOption,
    PreparedTurn,
    ReferenceAttachment,
    RuntimeStatus,
    SessionApproval,
    SessionInfo,
    SessionSecrets,
    SessionSpec,
    UserTurn,
    WorkspaceViewAttachment,
)
from isd_workspace_protocol import ResourceRef, WorkspaceView

NOW = datetime(2026, 12, 11, 9, 30, tzinfo=UTC)
PROJECT = "isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/"
REVISION = PROJECT + "?v=r41.k7m2q9xd"


def session_spec(tmp_path: Path) -> SessionSpec:
    return SessionSpec(
        project=ResourceRef(uri=PROJECT),
        working_directory=tmp_path,
        policy=ExecutionPolicy(preset="project", network="off"),
        mcp_servers=[
            McpServer(name="isd", origin="studio", transport="stdio", command="isd")
        ],
    )


def session_info() -> SessionInfo:
    return SessionInfo(
        session_id="s1",
        run_id="r1",
        provider="codex",
        native_id="thread-1",
        project=ResourceRef(uri=PROJECT),
        title=None,
        created_at=NOW,
        updated_at=NOW,
        state="idle",
        resumable=True,
    )


def workspace_view() -> WorkspaceView:
    return WorkspaceView(
        revision=ResourceRef(uri=REVISION), state_rev=3, focus=None, open=[]
    )


def user_turn() -> UserTurn:
    return UserTurn(
        message_id="m1",
        text="look at @RNA-001",
        attachments=[
            ReferenceAttachment(
                ref=ResourceRef(
                    uri=PROJECT + "dataset/7/record/RNA-001", label="RNA-001"
                ),
                span=(8, 16),
            ),
            WorkspaceViewAttachment(view=workspace_view()),
        ],
    )


def runtime_status(tmp_path: Path) -> RuntimeStatus:
    return RuntimeStatus(
        provider="codex",
        installed=True,
        executable=tmp_path / "codex",
        version="0.160.1",
        supported=True,
        problems=[],
    )


def auth_status() -> AuthStatus:
    return AuthStatus(
        state="signed-in",
        method="chatgpt",
        subscription=True,
        plan="plus",
        sign_in_pending=None,
        error=None,
        how_to_sign_in=None,
        raw={"type": "chatgpt"},
    )


def capabilities() -> Capabilities:
    return Capabilities(
        model_listing="runtime",
        sign_in_methods=["chatgpt", "chatgptDeviceCode", "apiKey"],
        mid_turn_input="steer",
        fork=True,
        approval_kinds=["command", "file-change"],
        reasoning="summary",
        plan_events=True,
        turn_diff=True,
        cost_reported=False,
        sandbox="commands-and-edits",
        studio_config_only="partial",
        network_allowlist=False,
        project_preset=False,
        full_preset=False,
        features={"codex.review": {"available": True}},
    )


def event() -> BridgeEvent:
    return BridgeEvent(
        seq=7,
        session_id="s1",
        turn_id="t1",
        item_id=None,
        at=NOW,
        kind="message.delta",
        data={"text": "hello"},
        provider="codex",
        raw=[{"method": "item/agentMessage/delta"}],
    )


def approval_request() -> ApprovalRequest:
    return ApprovalRequest(
        approval_id="a1",
        session_id="s1",
        turn_id="t1",
        item_id="i1",
        kind="command",
        title="Run a command",
        detail={"command": "ls", "cwd": "<project>"},
        options=[ApprovalOption(id="allow-once", label="Allow once")],
        raw={},
    )


def everything(tmp_path: Path) -> list[BridgeModel]:
    return [
        runtime_status(tmp_path),
        auth_status(),
        ModelOption(id="m", label="M", default=True, reasoning_efforts=["low"], raw={}),
        capabilities(),
        ExecutionPolicy(preset="project", network="off", extra_writable=[tmp_path]),
        McpServer(
            name="docs", origin="user-authorised", transport="http", url="http://x"
        ),
        PreparedTurn(
            message_id="m1",
            text="héllo @file",
            mentions=[(7, 12, "file")],
            context="[file]",
            files=[tmp_path / "a.txt"],
            images=[],
        ),
        session_spec(tmp_path),
        session_info(),
        user_turn(),
        event(),
        approval_request(),
        ApprovalReply(approval_id="a1", option="deny", message="no"),
        SessionApproval(
            session_approval_id="sa1",
            kind="command",
            rule={"command": "ls"},
            from_approval="a1",
            given_at=NOW,
        ),
    ]


def test_every_model_survives_a_trip_through_json(tmp_path: Path) -> None:
    for model in everything(tmp_path):
        text = model.model_dump_json()
        assert type(model).model_validate_json(text) == model, type(model).__name__


def test_paths_travel_as_strings_and_come_back_as_paths(tmp_path: Path) -> None:
    dumped = runtime_status(tmp_path).model_dump(mode="json")
    assert dumped["executable"] == str(tmp_path / "codex")
    assert RuntimeStatus.model_validate(dumped).executable == tmp_path / "codex"


def test_mention_ranges_are_pairs_of_byte_offsets_with_a_label() -> None:
    turn = PreparedTurn.model_validate(
        json.loads(
            '{"message_id": "m", "text": "t", "mentions": [[0, 1, "x"]],'
            ' "context": "", "files": [], "images": []}'
        )
    )
    assert turn.mentions == [(0, 1, "x")]
    with pytest.raises(ValidationError):
        PreparedTurn(
            message_id="m",
            text="t",
            mentions=[(0, 1)],  # type: ignore[list-item]
            context="",
            files=[],
            images=[],
        )


@pytest.mark.parametrize(
    "build",
    [
        lambda: ExecutionPolicy(preset="yolo", network="on"),  # type: ignore[arg-type]
        lambda: ExecutionPolicy(preset="ask", network="sometimes"),  # type: ignore[arg-type]
        lambda: BridgeEvent(**{**event().model_dump(), "kind": "message.partial"}),
        lambda: ApprovalRequest(**{**approval_request().model_dump(), "kind": "x"}),
        lambda: ApprovalReply(approval_id="a", option="allow-once", scope="forever"),  # type: ignore[arg-type]
        lambda: Capabilities(**{**capabilities().model_dump(), "mid_turn_input": "x"}),
        lambda: AuthStatus(**{**auth_status().model_dump(), "state": "maybe"}),
        lambda: McpServer(name="x", origin="anyone", transport="stdio"),  # type: ignore[arg-type]
    ],
)
def test_a_value_outside_a_literal_is_refused(build: Any) -> None:
    with pytest.raises(ValidationError):
        build()


def test_a_field_the_interface_does_not_have_is_refused() -> None:
    with pytest.raises(ValidationError, match="Extra inputs"):
        ExecutionPolicy(preset="ask", network="off", sandbox="none")  # type: ignore[call-arg]


def test_a_required_field_has_no_default() -> None:
    with pytest.raises(ValidationError):
        ExecutionPolicy(preset="ask")  # type: ignore[call-arg]
    with pytest.raises(ValidationError):
        ExecutionPolicy(network="off")  # type: ignore[call-arg]


def test_defaults_are_the_adrs_and_are_not_shared_between_instances() -> None:
    first = ExecutionPolicy(preset="ask", network="off")
    second = ExecutionPolicy(preset="ask", network="off")
    first.allowed_domains.append("example.org")
    first.extra_writable.append(Path("grant"))
    assert second.allowed_domains == [] and second.extra_writable == []

    server = McpServer(name="docs", origin="user-authorised", transport="stdio")
    assert (server.command, server.args, server.env, server.secret_env) == (
        None,
        [],
        {},
        [],
    )
    assert (server.url, server.required) == (None, False)

    reply = ApprovalReply(approval_id="a", option="deny")
    assert (reply.message, reply.updated_input, reply.answers) == (None, None, None)
    assert (reply.granted, reply.scope) == (None, None)


def test_the_name_isd_belongs_to_studios_own_server() -> None:
    McpServer(name="isd", origin="studio", transport="stdio", command="isd-runtime")
    with pytest.raises(ValidationError, match="reserved"):
        McpServer(name="isd", origin="user-authorised", transport="stdio")


def test_the_event_kinds_and_approval_kinds_are_the_adrs() -> None:
    assert len(get_args(EventKind)) == len(set(get_args(EventKind))) == 28
    assert {"approval.requested", "approval.answered", "approval.resolved"} <= set(
        get_args(EventKind)
    )
    assert get_args(ApprovalKind) == (
        "command",
        "file-change",
        "permissions",
        "tool",
        "mcp-elicitation",
        "user-input",
        "workspace",
    )


def test_secrets_stay_out_of_every_text_a_model_makes() -> None:
    secrets = SessionSecrets(
        session_token="token-value-1",  # type: ignore[arg-type]
        credentials={"ANTHROPIC_API_KEY": "key-value-2"},  # type: ignore[dict-item]
        server_secrets={"docs": "server-value-3"},  # type: ignore[dict-item]
    )
    texts = [
        repr(secrets),
        str(secrets),
        str(secrets.model_dump()),
        secrets.model_dump_json(),
        json.dumps(secrets.model_dump(mode="json")),
    ]
    for value in ("token-value-1", "key-value-2", "server-value-3"):
        assert not any(value in text for text in texts), value
    assert secrets.session_token.get_secret_value() == "token-value-1"


def test_a_validation_error_does_not_quote_a_secret() -> None:
    with pytest.raises(ValidationError) as caught:
        SessionSecrets(session_token="a-secret-in-the-wrong-place", surprise=1)  # type: ignore[call-arg, arg-type]
    assert "a-secret-in-the-wrong-place" not in str(caught.value)
    with pytest.raises(ValidationError) as caught:
        SessionSecrets(session_token=12345678)  # type: ignore[arg-type]
    assert "12345678" not in str(caught.value)
    error = caught.value
    assert "12345678" not in error.json(include_input=False)
    assert "12345678" not in str(error.errors(include_input=False))
    assert "12345678" in str(error.errors())  # the limit the model's comment states


def test_attachments_are_told_apart_by_their_type_when_read_back() -> None:
    back = UserTurn.model_validate_json(user_turn().model_dump_json())
    assert [type(a) for a in back.attachments] == [
        ReferenceAttachment,
        WorkspaceViewAttachment,
    ]
    assert back.attachments[0].type == "reference"
    with pytest.raises(ValidationError):
        UserTurn.model_validate(
            {"message_id": "m", "text": "t", "attachments": [{"type": "selection"}]}
        )


def test_a_message_carries_at_most_one_workspace_view() -> None:
    view = WorkspaceViewAttachment(view=workspace_view())
    UserTurn(message_id="m", text="t", attachments=[view])
    with pytest.raises(ValidationError, match="at most one workspace view"):
        UserTurn(message_id="m", text="t", attachments=[view, view])


def test_a_message_with_no_attachments_sends_nothing_but_its_words() -> None:
    turn = UserTurn(message_id="m", text="hello")
    assert turn.attachments == []


def test_the_workspace_view_is_the_protocols_and_keeps_its_own_checks() -> None:
    with pytest.raises(ValidationError):
        WorkspaceViewAttachment(
            view=WorkspaceView(
                revision=ResourceRef(uri=PROJECT), state_rev=0, focus=None, open=[]
            )
        )


@pytest.mark.parametrize(
    "uri",
    [
        PROJECT + "dataset/7",  # a resource of the project, not the project
        REVISION,  # pinned: the session's project is the project itself
    ],
)
def test_the_sessions_project_is_the_projects_own_uri(tmp_path: Path, uri: str) -> None:
    spec = session_spec(tmp_path).model_dump()
    spec["project"] = ResourceRef(uri=uri)
    with pytest.raises(ValidationError, match="isd://<uuid>/"):
        SessionSpec(**spec)
    info = session_info().model_dump()
    info["project"] = ResourceRef(uri=uri)
    with pytest.raises(ValidationError, match="isd://<uuid>/"):
        SessionInfo(**info)


def test_a_session_spec_has_the_adrs_defaults(tmp_path: Path) -> None:
    spec = session_spec(tmp_path)
    assert (spec.model, spec.reasoning_effort, spec.instructions) == (None, None, None)
    assert spec.use_runtime_config is True
    assert spec.provider_options == {}
    other = session_spec(tmp_path)
    spec.provider_options["serviceTier"] = "fast"
    assert other.provider_options == {}


def test_the_session_state_is_one_of_the_adrs() -> None:
    for state in (
        "starting",
        "idle",
        "running",
        "awaiting-approval",
        "closed",
        "failed",
    ):
        SessionInfo(**{**session_info().model_dump(), "state": state})
    with pytest.raises(ValidationError):
        SessionInfo(**{**session_info().model_dump(), "state": "paused"})


def test_a_timestamp_without_a_time_zone_is_refused() -> None:
    naive = datetime(2026, 12, 11, 9, 30)
    for build in (
        lambda: BridgeEvent(**{**event().model_dump(), "at": naive}),
        lambda: SessionInfo(**{**session_info().model_dump(), "created_at": naive}),
        lambda: SessionApproval(
            session_approval_id="x",
            kind="tool",
            rule={},
            from_approval="a",
            given_at=naive,
        ),
    ):
        with pytest.raises(ValidationError, match="time zone"):
            build()
    with pytest.raises(ValidationError, match="time zone"):
        BridgeEvent.model_validate_json(
            event()
            .model_dump_json()
            .replace("2026-12-11T09:30:00Z", "2026-12-11T09:30:00")
        )


def test_a_timestamp_with_an_offset_is_held_in_utc_and_written_with_z() -> None:
    plus_four = timezone(timedelta(hours=4))
    moved = BridgeEvent(
        **{
            **event().model_dump(),
            "at": datetime(2026, 12, 11, 13, 30, tzinfo=plus_four),
        }
    )
    assert moved.at == NOW and moved.at.utcoffset() == timedelta(0)
    assert '"at":"2026-12-11T09:30:00Z"' in moved.model_dump_json()
    read = BridgeEvent.model_validate_json(
        event().model_dump_json().replace("09:30:00Z", "13:30:00+04:00")
    )
    assert read.at == NOW and read.at.utcoffset() == timedelta(0)


def test_a_model_with_no_timestamp_is_not_touched_by_the_check() -> None:
    assert ExecutionPolicy(preset="ask", network="off").preset == "ask"
