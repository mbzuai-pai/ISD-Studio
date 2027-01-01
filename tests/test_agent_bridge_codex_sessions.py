"""Discovery, sign-in, models, and what a Codex session sends the runtime (ADR 0002, sections 4 to 7)."""

import asyncio
import json
import sys
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import (
    FAKE_CODEX,
    FakeCodex,
    cleanup,
    every_preset,
    only,
    opened,
    server_pids,
)
from agent_bridge_contract import PROJECT, Stream, secrets, spec, turn
from agent_bridge_process_support import (
    process_is_alive,
    scenario,
    wait_until,
)

from isd_agent_bridge import (
    AdapterError,
    ConversationGoneError,
    ExecutionPolicy,
    McpServer,
    PreparedTurn,
    UserTurn,
)
from isd_agent_bridge.codex import CodexAdapter, discovery
from isd_agent_bridge.codex import adapter as adapter_module
from isd_agent_bridge.codex import session as session_module
from isd_agent_bridge.core import Core


def studio_server() -> McpServer:
    return McpServer(
        name="isd",
        origin="studio",
        transport="stdio",
        command="isd-runtime",
        args=["mcp", "--project-id", "p"],
        env={"ISD_TOKEN_FILE": "token-file"},
        required=True,
    )


# -- the runtime


@scenario
async def test_a_runtime_in_the_tested_range_is_supported(tmp_path: Path) -> None:
    status = await FakeCodex(tmp_path).adapter.discover()
    assert status.installed and status.supported
    assert status.version == "0.160.1"
    assert status.problems == []


@scenario
async def test_a_version_outside_the_tested_range_is_reported_and_refused(
    tmp_path: Path,
) -> None:
    fake = FakeCodex(tmp_path, environment={"FAKE_CODEX_VERSION": "0.161.0"})
    status = await fake.adapter.discover()
    assert status.installed and not status.supported
    assert "tested range" in status.problems[0]
    with pytest.raises(AdapterError, match="tested range"):
        await fake.adapter.start(spec(tmp_path), secrets())
    # a person who has chosen to take the risk may
    again = FakeCodex(
        tmp_path / "again",
        environment={"FAKE_CODEX_VERSION": "0.161.0"},
        allow_untested_version=True,
    )
    info = await again.adapter.start(spec(tmp_path), secrets())
    await again.adapter.close(info.session_id)
    cleanup(again)


@scenario
async def test_a_missing_executable_is_reported_not_raised(tmp_path: Path) -> None:
    fake = FakeCodex(tmp_path)
    adapter = CodexAdapter(fake.adapter.host, executable=tmp_path / "no-such-codex")
    status = await adapter.discover()
    assert not status.installed and not status.supported
    assert status.executable is None and status.problems
    with pytest.raises(AdapterError):
        await adapter.start(spec(tmp_path), secrets())


# -- the account


@scenario
async def test_the_account_is_read_without_the_email_or_an_account_id(
    tmp_path: Path,
) -> None:
    adapter = FakeCodex(tmp_path).adapter
    status = await adapter.auth_status()
    assert status.state == "signed-in"
    assert status.method == "chatgpt" and status.plan == "plus"
    assert status.subscription is True
    text = repr(status)
    assert "example.invalid" not in text and "acct-" not in text


@scenario
async def test_a_signed_out_runtime_says_so(tmp_path: Path) -> None:
    adapter = FakeCodex(tmp_path, environment={"FAKE_CODEX_ACCOUNT": "none"}).adapter
    status = await adapter.auth_status()
    assert status.state == "signed-out"
    assert status.method is None


@scenario
async def test_a_device_code_sign_in_waits_and_is_cancelled_by_signing_out(
    tmp_path: Path,
) -> None:
    adapter = FakeCodex(tmp_path, environment={"FAKE_CODEX_ACCOUNT": "none"}).adapter
    started = await adapter.sign_in("chatgptDeviceCode")
    assert started["user_code"] == "ABCD-EFGH"
    assert started["verification_url"].startswith("https://")
    assert (await adapter.auth_status()).sign_in_pending == started["login_id"]
    with pytest.raises(AdapterError):  # one at a time
        await adapter.sign_in("chatgpt")
    await adapter.sign_out()  # while a sign-in waits, this cancels it (section 4)

    async def settled() -> bool:
        return (await adapter.auth_status()).sign_in_pending is None

    for _ in range(100):
        if await settled():
            break
        import asyncio

        await asyncio.sleep(0.05)
    status = await adapter.auth_status()
    assert status.sign_in_pending is None
    assert status.error == "cancelled"


@scenario
async def test_a_method_the_runtime_has_not_is_refused_and_a_key_is_needed_for_a_key(
    tmp_path: Path,
) -> None:
    adapter = FakeCodex(tmp_path).adapter
    with pytest.raises(AdapterError):
        await adapter.sign_in("password")
    with pytest.raises(AdapterError):
        await adapter.sign_in("apiKey")


@scenario
async def test_models_come_from_the_runtime_and_hidden_ones_are_left_out(
    tmp_path: Path,
) -> None:
    models = await FakeCodex(tmp_path).adapter.list_models()
    assert [m.id for m in models] == ["fake-small"]
    assert models[0].default and models[0].reasoning_efforts == ["low", "high"]


# -- what the session sends the runtime


@scenario
async def test_the_thread_is_started_with_studios_policy_and_configuration(
    tmp_path: Path,
) -> None:
    one = spec(tmp_path).model_copy(
        update={
            "mcp_servers": [studio_server()],
            "instructions": "Be brief.",
            "model": "fake-small",
            "reasoning_effort": "low",
        }
    )
    fake, adapter, info, _stream = await opened(tmp_path, session=one)
    try:
        (start,) = fake.received("thread/start")
        assert start["cwd"] == str(tmp_path)
        assert (
            start["sandbox"] == "read-only" and start["approvalPolicy"] == "on-request"
        )
        assert start["approvalsReviewer"] == "user"
        assert start["developerInstructions"] == "Be brief."
        assert start["model"] == "fake-small"
        config = start["config"]
        assert config["projects"] == {str(tmp_path): {"trust_level": "untrusted"}}
        assert config["web_search"] == "disabled"  # network is off
        assert config["model_reasoning_effort"] == "low"
        isd = config["mcp_servers"]["isd"]
        assert isd["command"] == "isd-runtime" and isd["required"] is True
        assert isd["default_tools_approval_mode"] == "approve"
        assert isd["tool_timeout_sec"] == 7200
        assert isd["env"] == {"ISD_TOKEN_FILE": "token-file"}
        assert "contract-session-token" not in repr(fake.log())
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_studio_configuration_only_switches_the_users_servers_off(
    tmp_path: Path,
) -> None:
    one = spec(tmp_path).model_copy(
        update={"use_runtime_config": False, "mcp_servers": [studio_server()]}
    )
    fake, adapter, info, stream = await opened(
        tmp_path, session=one, environment={"FAKE_CODEX_USER_SERVERS": "docs,maps"}
    )
    try:
        config = fake.received("thread/start")[0]["config"]
        assert config["mcp_servers"]["docs"] == {"enabled": False}
        assert config["mcp_servers"]["maps"] == {"enabled": False}
        assert config["mcp_servers"]["isd"]["command"] == "isd-runtime"
        assert config["features"] == {"apps": False, "plugins": False}
        notice = await stream.kind("notice")
        assert notice.data["code"] == "runtime-config"
        assert notice.data["studio_config_only"] == "partial"
        assert notice.data["mcp_servers"] == ["docs", "maps"]
        # the adapter's own event, not one of the core's, whose ``raw`` is empty
        assert notice.raw[0] == {"adapter": "codex", "event": "runtime-config"}
        # what the runtime reports it loaded, not only what its configuration names
        assert [e["name"] for e in notice.data["mcp_loaded"]] == ["isd", "docs", "maps"]
        # S9: it says what is switched off and that the rest of config.toml may still apply
        message = notice.data["message"]
        assert "MCP servers, apps and plugins" in message
        assert "notify" in message and "shell_environment_policy" in message
        assert "may still apply" in message
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_user_server_with_the_name_of_studios_own_is_not_switched_off(
    tmp_path: Path,
) -> None:
    # The two entries are merged by name: a user's `isd` switched off would switch Studio's
    # off, so Studio's entry says that it is on.
    one = spec(tmp_path).model_copy(
        update={"use_runtime_config": False, "mcp_servers": [studio_server()]}
    )
    fake, adapter, info, _stream = await opened(
        tmp_path, session=one, environment={"FAKE_CODEX_USER_SERVERS": "isd,docs"}
    )
    try:
        servers = fake.received("thread/start")[0]["config"]["mcp_servers"]
        assert servers["docs"] == {"enabled": False}
        assert servers["isd"]["enabled"] is True
        assert servers["isd"]["command"] == "isd-runtime"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_runtime_that_does_not_report_its_loaded_servers_is_said_not_to(
    tmp_path: Path,
) -> None:
    one = spec(tmp_path).model_copy(update={"use_runtime_config": False})
    fake, adapter, info, stream = await opened(
        tmp_path, session=one, environment={"FAKE_CODEX_NO_MCP_STATUS": "1"}
    )
    try:
        notice = await stream.kind("notice")
        assert notice.data["mcp_loaded"] is None
        assert "did not say which MCP servers it loaded" in notice.data["message"]
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_the_runtime_config_notice_reaches_the_first_listener_even_if_it_comes_late(
    tmp_path: Path,
) -> None:
    fake = FakeCodex(tmp_path)
    info = await fake.adapter.start(spec(tmp_path), secrets())
    try:
        events = fake.adapter.events(info.session_id)
        first = await anext(events)
        assert first.kind == "provider" or first.kind == "notice"
        seen = [first]
        while seen[-1].kind != "notice":
            seen.append(await anext(events))
        assert seen[-1].data["code"] == "runtime-config"
        assert [e.seq for e in seen] == list(range(1, len(seen) + 1))
        assert all(e.raw for e in seen)
    finally:
        await fake.adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_the_users_runtime_configuration_is_reported_when_it_applies(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        notice = await stream.kind("notice")
        assert "Studio configuration only" not in notice.data["message"]
        assert notice.data["studio_config_only"] is None
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_server_whose_secrets_would_go_to_codex_is_left_out_and_said_so(
    tmp_path: Path,
) -> None:
    docs = McpServer(
        name="docs",
        origin="user-authorised",
        transport="stdio",
        command="docs-server",
        secret_env=["DOCS_KEY"],
    )
    one = spec(tmp_path).model_copy(update={"mcp_servers": [studio_server(), docs]})
    fake, adapter, info, stream = await opened(tmp_path, session=one)
    try:
        servers = fake.received("thread/start")[0]["config"]["mcp_servers"]
        assert "docs" not in servers and "isd" in servers
        notice = await stream.kind("notice")
        assert notice.data["withheld"][0]["server"] == "docs"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)
    required = docs.model_copy(update={"required": True})
    refused = one.model_copy(update={"mcp_servers": [studio_server(), required]})
    with pytest.raises(AdapterError, match="required"):
        await FakeCodex(tmp_path / "r").adapter.start(refused, secrets())


@scenario
async def test_provider_options_pass_through_but_cannot_reach_what_studio_sets(
    tmp_path: Path,
) -> None:
    ok = spec(tmp_path).model_copy(update={"provider_options": {"serviceTier": "fast"}})
    fake, adapter, info, _stream = await opened(tmp_path, session=ok)
    try:
        assert fake.received("thread/start")[0]["serviceTier"] == "fast"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)
    for key in ("sandbox", "approvalPolicy", "config", "cwd"):
        bad = spec(tmp_path).model_copy(update={"provider_options": {key: "x"}})
        with pytest.raises(AdapterError, match="provider_options"):
            await FakeCodex(tmp_path / key).adapter.start(bad, secrets())


@scenario
async def test_a_turn_carries_the_text_its_mentions_the_context_and_the_sandbox(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        prepared = PreparedTurn(
            message_id="m1",
            text="look at naïve here",
            mentions=[(8, 14, "naïve")],
            context="[context]",
            files=[],
            images=[],
        )
        fake.next_turn_says("ok")
        await adapter.send(info.session_id, prepared)
        await stream.whole_turn()
        (params,) = fake.received("turn/start")
        first, second = params["input"]
        assert first["text"] == "look at naïve here"
        # UTF-8 byte offsets: "naïve" starts at byte 8 and is six bytes long
        assert first["text_elements"] == [
            {"byteRange": {"start": 8, "end": 14}, "placeholder": "naïve"}
        ]
        assert second == {"type": "text", "text": "[context]", "text_elements": []}
        assert params["sandboxPolicy"] == {"type": "readOnly", "networkAccess": False}
        assert params["approvalPolicy"] == "on-request"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_mention_that_cuts_a_character_or_leaves_the_text_is_refused(
    tmp_path: Path,
) -> None:
    fake, adapter, info, _stream = await opened(tmp_path)
    try:
        for mentions in ([(9, 11, "x")], [(0, 99, "x")], [(0, 4, "a"), (3, 6, "b")]):
            bad = PreparedTurn(
                message_id="m1",
                text="look at naïve here",
                mentions=mentions,
                context="",
                files=[],
                images=[],
            )
            with pytest.raises(AdapterError):
                await adapter.send(info.session_id, bad)
        assert fake.received("turn/start") == []
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_message_during_a_turn_steers_it(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.next_turn_does_not_end()
        running = await adapter.send(info.session_id, turn("first", "m1"))
        await stream.kind("turn.started")
        joined = await adapter.send(info.session_id, turn("second", "m2"))
        assert joined == running
        (steer,) = fake.received("turn/steer")
        assert steer["expectedTurnId"] == running
        assert steer["input"][0]["text"] == "second"
        assert len(fake.received("turn/start")) == 1
        await adapter.interrupt(info.session_id)
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_change_of_network_is_applied_by_resuming_the_thread_in_a_new_process(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.next_turn_says("one")
        await adapter.send(info.session_id, turn("a", "m1"))
        await stream.whole_turn()
        await adapter.configure(
            info.session_id,
            model="other",
            reasoning_effort="high",
            policy=ExecutionPolicy(preset="ask", network="on"),
        )
        assert len(set(server_pids(fake))) == 1  # nothing happens until the next turn
        fake.next_turn_says("two")
        await adapter.send(info.session_id, turn("b", "m2"))
        await stream.whole_turn()

        first_pid, second_pid = server_pids(fake)
        assert first_pid != second_pid
        await wait_until(lambda: not process_is_alive(first_pid), what="the old exit")
        (resume,) = fake.received("thread/resume")
        assert resume["threadId"] == info.native_id
        # a long thread's turns would all come back in one line on every resume
        assert resume["excludeTurns"] is True
        assert "web_search" not in resume["config"]  # the network is on now
        second = fake.received("turn/start")[1]
        assert second["sandboxPolicy"] == {"type": "readOnly", "networkAccess": True}
        assert second["model"] == "other" and second["effort"] == "high"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_change_of_model_alone_takes_no_new_process(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await adapter.configure(info.session_id, model="other", reasoning_effort=None)
        fake.next_turn_says("one")
        await adapter.send(info.session_id, turn("a", "m1"))
        await stream.whole_turn()
        assert len(set(server_pids(fake))) == 1
        assert fake.received("turn/start")[0]["model"] == "other"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_the_sessions_temporary_folder_is_removed_when_it_closes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    every_preset(monkeypatch)  # "project" is reported only where it was tried
    one = spec(tmp_path).model_copy(
        update={"policy": ExecutionPolicy(preset="project", network="off")}
    )
    fake, adapter, info, _stream = await opened(tmp_path, session=one)
    try:
        folders = list((tmp_path / "tmp").glob("isd-agent-*"))
        assert len(folders) == 1 and folders[0].is_dir()
        await adapter.close(info.session_id)
        assert list((tmp_path / "tmp").glob("isd-agent-*")) == []
    finally:
        cleanup(fake)


@scenario
async def test_who_is_signed_in_is_asked_of_the_session_s_codex(
    tmp_path: Path,
) -> None:
    _, adapter, info, _ = await opened(tmp_path)
    identifiers = await adapter.account_identifiers(info.session_id)
    assert identifiers == ["user@example.invalid", "acct-0000000000000"]
    await adapter.close(info.session_id)


@scenario
async def test_a_status_read_is_not_ended_under_it_when_the_sign_in_completes(
    tmp_path: Path,
) -> None:
    # The sign-in's process answers the reads that come while it waits. Its end (the
    # runtime says the sign-in completed) used to end it under a read that was in flight, and
    # the read failed; the reviewer saw it 5 times in 18 runs with other work going.
    fake = FakeCodex(
        tmp_path,
        environment={
            "FAKE_CODEX_ACCOUNT": "none",
            "FAKE_CODEX_SLOW": "account/read=0.4",
        },
    )
    adapter = fake.adapter
    await adapter.sign_in("chatgptDeviceCode")
    reading = asyncio.ensure_future(adapter.auth_status())
    await asyncio.sleep(
        0.1
    )  # the read is out; the cancel's `completed` comes 50 ms later
    await adapter.sign_out()
    status = await reading
    assert status.state == "signed-out"
    # afterwards the sign-in is over and the process it used is gone
    await wait_until(
        lambda: all(not process_is_alive(pid) for pid in server_pids(fake)),
        what="the exit of the sign-in's process",
    )
    assert (await adapter.auth_status()).error == "cancelled"
    cleanup(fake)


@scenario
async def test_what_comes_before_anyone_listens_is_kept_but_for_the_text_when_it_is_too_much(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(session_module, "BACKLOG", 40)
    fake = FakeCodex(tmp_path)
    info = await fake.adapter.start(spec(tmp_path), secrets())
    try:
        words = " ".join(f"w{n}" for n in range(300))
        fake.play({"say": words})
        await fake.adapter.send(info.session_id, turn("go"))
        await wait_until(lambda: bool(fake.events("turn-ended")), what="the turn")
        await asyncio.sleep(0.2)
        stream = Stream(fake.adapter, info.session_id)  # the first listener
        await stream.quiet_for(0.3)
        kinds_seen = [e.kind for e in stream.seen]
        for kept in ("turn.started", "message.completed", "turn.ended", "notice"):
            assert kept in kinds_seen, kept  # nothing but the text is left out
        deltas = kinds_seen.count("message.delta")
        assert 0 < deltas < 300
        notice = next(e for e in stream.seen if e.data.get("code") == "events-left-out")
        assert notice.data["left_out_events"] == 300 - deltas
        assert [e.seq for e in stream.seen if e.kind != "notice"] == sorted(
            e.seq for e in stream.seen if e.kind != "notice"
        )
    finally:
        await fake.adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_the_answer_of_discover_is_kept_for_a_few_seconds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runs: list[Path] = []
    real = discovery.read_version

    def counting(path: Path, *args: Any, **options: Any) -> str | None:
        runs.append(path)
        return real(path, *args, **options)

    monkeypatch.setattr(discovery, "read_version", counting)
    adapter = FakeCodex(tmp_path).adapter
    first = await adapter.discover()
    again = await adapter.discover()
    assert first == again and len(runs) == 1  # the second was the first's answer
    monkeypatch.setattr(adapter_module, "DISCOVER_CACHE", 0.0)
    await adapter.discover()
    assert len(runs) == 2  # once it is stale it is asked again


@scenario
async def test_what_discovery_found_for_one_project_is_not_the_answer_for_another(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A program is refused when it lies inside the project: an answer given for project A,
    # where it may not, must not be given for project B, where it lies inside (N31).
    asked: list[Path | None] = []
    adapter = FakeCodex(tmp_path).adapter
    real = adapter._discover

    async def noting(env: Any, project_root: Path | None) -> Any:
        asked.append(project_root)
        return await real(env, project_root)

    monkeypatch.setattr(adapter, "_discover", noting)
    one, other = tmp_path / "one", tmp_path / "other"
    await adapter.discover(one)
    await adapter.discover(one)
    await adapter.discover(other)
    assert asked == [one, other]  # one answer per project, each kept for its own


# -- threads


@scenario
async def test_a_thread_the_runtime_holds_no_record_of_and_this_service_never_marked_is_refused(
    tmp_path: Path,
) -> None:
    # Codex answers "no rollout found" for a thread that never had a turn and for one that
    # was deleted; only a thread this adapter started and has not seen a turn of is replaced
    # (N1; tests/test_agent_bridge_codex_threads.py). Any other is a session the runtime no
    # longer holds, which opens read-only (ADR 0002, section 11)
    fake = FakeCodex(tmp_path)
    gone = "00000000-0000-4000-8000-000000000000"
    try:
        with pytest.raises(ConversationGoneError, match="no longer holds"):
            await fake.adapter.resume(gone, spec(tmp_path), secrets())
        (resume,) = fake.received("thread/resume")
        assert resume["threadId"] == gone
        assert fake.received("thread/start") == []
    finally:
        cleanup(fake)


@scenario
async def test_native_sessions_are_the_threads_of_the_project_folder(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        # Codex lists a thread once it has a record, which it writes at the first turn
        assert await adapter.native_sessions(tmp_path) == []
        fake.next_turn_says("one")
        await adapter.send(info.session_id, turn("a", "m1"))
        await stream.whole_turn()
        found = await adapter.native_sessions(tmp_path)
        assert [s["native_id"] for s in found] == [info.native_id]
        assert await adapter.native_sessions(tmp_path / "elsewhere") == []
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_copy_s_session_forks_the_original_s_thread_and_leaves_it(
    tmp_path: Path,
) -> None:
    """What a resume in a copied project does (ADR 0014), against the stand-in."""
    original, copy = tmp_path / "original", tmp_path / "copy"
    original.mkdir()
    copy.mkdir()
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(original), secrets())
    stream = Stream(core, info.session_id)  # type: ignore[arg-type]  # read alike
    try:
        fake.next_turn_says("one")
        await core.send(info.session_id, UserTurn(message_id="m1", text="a"))
        await stream.whole_turn()  # a thread with no turn has no record to fork
        await core.close(info.session_id)
        store = fake.state / "threads.json"
        before = json.loads(store.read_text())[info.native_id]
        forked = await core.resume(
            "codex",
            info.native_id,
            spec(copy),
            secrets(),
            session_id="of-the-copy",
            after_seq=0,
            fork=True,
        )
        assert forked.native_id != info.native_id
        (asked,) = fake.received("thread/fork")
        assert (asked["threadId"], asked["cwd"]) == (info.native_id, str(copy))
        assert not fake.received("thread/resume")
        other = Stream(core, forked.session_id)  # type: ignore[arg-type]
        fake.next_turn_says("two")
        await core.send(forked.session_id, UserTurn(message_id="m2", text="b"))
        await other.whole_turn()
        await core.close(forked.session_id)
        assert json.loads(store.read_text())[info.native_id] == before
        assert fake.received("turn/start")[-1]["threadId"] == forked.native_id
    finally:
        cleanup(fake)


@scenario
async def test_a_fork_is_a_new_thread_of_its_own_session(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.next_turn_says("one")
        await adapter.send(info.session_id, turn("a", "m1"))
        await stream.whole_turn()  # a thread with no turn has no record to fork
        forked = await adapter.fork(info.native_id, spec(tmp_path), secrets())
        assert forked.native_id != info.native_id
        assert forked.session_id != info.session_id
        assert fake.received("thread/fork")[0]["threadId"] == info.native_id
        await adapter.close(forked.session_id)
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- processes


@scenario
async def test_a_runtime_that_ends_by_itself_fails_the_turn_and_the_next_message_restarts_it(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play(
            {"die": 9}
        )  # the app-server ends by itself, in the middle of the turn
        await adapter.send(info.session_id, turn("go"))
        await stream.kind("turn.started")
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "failed"
        error = await stream.kind("error")
        assert error.data["code"] == "process-ended"
        await wait_until(
            lambda: only(stream.seen, "session.state")[-1].data["state"] == "failed",
            what="the failed state",
        )
        fake.next_turn_says("recovered")
        await adapter.send(info.session_id, turn("again"))
        done = await stream.whole_turn()
        assert done[-1].data["status"] == "completed"
        assert len(set(server_pids(fake))) == 2
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_the_runtime_is_recorded_while_it_runs_and_forgotten_when_it_ends(
    tmp_path: Path,
) -> None:
    fake, adapter, info, _stream = await opened(tmp_path)
    try:
        record = adapter.registry.record_path(info.session_id)
        assert record.exists()
        await adapter.close(info.session_id)
        assert not record.exists()
    finally:
        cleanup(fake)


@scenario
async def test_what_the_agent_says_is_scrubbed_of_the_sessions_secrets(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.next_turn_says("the key is contract-api-key, really")
        await adapter.send(info.session_id, turn("go"))
        events = await stream.whole_turn()
        text = repr([e.model_dump(mode="json") for e in events])
        assert "contract-api-key" not in text
        assert "<secret>" in text
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_the_session_ids_of_one_run_are_unique_across_sessions(
    tmp_path: Path,
) -> None:
    fake = FakeCodex(tmp_path)
    one = await fake.adapter.start(spec(tmp_path), secrets())
    two = await fake.adapter.start(spec(tmp_path), secrets())
    try:
        assert one.session_id != two.session_id
        assert PROJECT in one.project.uri
    finally:
        await fake.adapter.close(one.session_id)
        await fake.adapter.close(two.session_id)
        cleanup(fake)


def test_the_fake_is_started_as_a_script_so_that_windows_can_run_it() -> None:
    assert FAKE_CODEX.exists() and sys.executable
    unused: Any = None
    assert unused is None


# -- the states and notices a session reports (review round 2, notes 11 and 12)


@scenario
async def test_a_session_that_failed_reports_failed_until_it_is_closed(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"die": 9})
        await adapter.send(info.session_id, turn("go"))
        await stream.kind("turn.ended")
        await wait_until(
            lambda: only(stream.seen, "session.state")[-1].data["state"] == "failed",
            what="the failed state",
        )
        before = len(only(stream.seen, "session.state"))
        await adapter.close(info.session_id)
        await wait_until(
            lambda: only(stream.seen, "session.state")[-1].data["state"] == "closed",
            what="the closed state",
        )
        after = [e.data["state"] for e in only(stream.seen, "session.state")[before:]]
        # not idle first: a close finds nothing pending and used to settle the state
        assert after == ["closed"]
    finally:
        cleanup(fake)


@scenario
async def test_the_start_notice_of_an_mcp_server_names_it_and_says_how_it_went(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play(
            {
                "notify": {
                    "method": "mcpServer/startupStatus/updated",
                    "params": {
                        "name": "isd",
                        "status": "failed",
                        "error": None,
                        "failureReason": "timed out",
                    },
                }
            },
            {"say": "ok"},
        )
        await adapter.send(info.session_id, turn("go"))
        notice = await stream.until(
            lambda e: (
                e.kind == "notice"
                and e.data.get("code") == "mcpServer/startupStatus/updated"
            )
        )
        assert notice.data["server"] == "isd"
        assert notice.data["status"] == "failed"
        assert notice.data["message"] == "MCP server isd: failed (timed out)"
        await stream.kind("turn.ended")
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)
