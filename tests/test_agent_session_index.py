"""The list of a project's sessions and what a restart of the service does (ADR 0002,
section 11; ADR 0007; ADR 0014; ADR 0016)."""

import asyncio
import json
import shutil
import sqlite3
from collections.abc import AsyncIterator, Collection
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_contract import secrets, spec
from test_agent_bridge_core import Listening, message, of, scenario
from test_agent_event_log import Lab, host_of

from isd_agent_bridge import (
    BridgeEvent,
    ConversationGoneError,
    McpServer,
    SessionClosedError,
    SessionInfo,
    SessionSecrets,
    SessionSpec,
    UnknownSessionError,
    eventlog,
)
from isd_agent_bridge.core import Core
from isd_agent_bridge.eventlog import file_logs
from isd_agent_bridge.fake import Ask, FakeAdapter, Hang, Say
from isd_agent_bridge.index import SessionIndex
from isd_agent_bridge.payloads import DELTA_KINDS
from isd_studio.agent_records import AgentRunRecords
from isd_studio.policy.state import SettingsStore
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol import ResourceRef

from test_workspace_runs import no_hazard  # isort: skip


class Service:
    """One run of the service over a lab's project: its core and its list."""

    def __init__(self, lab: Lab, fake: FakeAdapter) -> None:
        self.lab, self.fake = lab, fake
        self.index = SessionIndex(lab.records)
        self.core = Core(
            {"fake": fake},
            logs=file_logs(host_of(lab), home=lab.home),
            listing=self.index,
        )

    async def start(
        self, session_id: str = "agent-1", given: SessionSpec | None = None
    ) -> str:
        run_id = await self.lab.records.start(self.lab.ref, session_id)
        await self.core.start(
            "fake",
            given or given_to(self.lab),
            secrets(),
            session_id=session_id,
            run_id=run_id,
        )
        return run_id

    async def resume(self, native_id: str, run_id: str) -> None:
        await self.core.resume(
            "fake",
            native_id,
            given_to(self.lab),
            secrets(),
            session_id="agent-1",
            run_id=run_id,
            after_seq=0,
        )

    async def row(self, session_id: str = "agent-1") -> Any:
        rows = await self.index.sessions(self.lab.ref)
        return next(row for row in rows if row.session_id == session_id)

    async def stops_without_a_word(self) -> None:
        """What a crash leaves: nothing is closed, and nothing more is read."""
        for s in self.core._sessions.values():
            await s.settle()
            assert s.reader is not None
            s.reader.cancel()


def given_to(lab: Lab) -> SessionSpec:
    return spec(lab.folder).model_copy(update={"project": lab.ref})


def recorded(lab: Lab, run_id: str) -> list[dict[str, Any]]:
    return [json.loads(line) for line in lab.path(run_id).read_bytes().splitlines()]


def database(folder: Path) -> Path:
    return folder / ".isd" / "studio.sqlite3"


@scenario
async def test_a_session_is_listed_with_what_was_applied_and_no_secret(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab, FakeAdapter())
    server = McpServer(
        name="notes",
        origin="user-authorised",
        transport="stdio",
        command="/opt/secret-tool",
        args=["--token=hunter2-argument"],
        env={"NOTES": "hunter2-environment"},
        secret_env=["NOTES_KEY"],
    )
    base = given_to(lab)
    given = base.model_copy(
        update={
            "model": "fake-small",
            "mcp_servers": [server],
            "policy": base.policy.model_copy(
                update={"extra_writable": [lab.home / "data"]}
            ),
        }
    )
    run_id = await service.start(given=given)
    row = await service.row()
    assert (row.run_id, row.provider, row.runtime_version) == (run_id, "fake", "fake-1")
    assert (row.state, row.model, row.use_runtime_config) == (
        "idle",
        "fake-small",
        True,
    )
    assert row.policy["preset"] == base.policy.preset
    assert row.policy["extra_writable"] == ["~/data"]
    assert row.mcp_servers == [
        {
            "name": "notes",
            "origin": "user-authorised",
            "transport": "stdio",
            "required": False,
        }
    ]
    assert (row.grants, row.session_approvals) == ([], [])
    await service.core.close("agent-1")
    lab.projects.close()
    stored = b"".join(p.read_bytes() for p in (lab.folder / ".isd").glob("studio.*"))
    for secret in (b"hunter2", b"secret-tool", str(lab.home).encode()):
        assert secret not in stored


@scenario
async def test_the_list_and_the_run_say_whether_the_session_is_open(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    service = Service(lab, fake)
    run_id = await service.start()
    made = (await service.row()).created_at
    stream = Listening(service.core.events("agent-1"))
    fake.script(Hang())
    await service.core.send("agent-1", message("go"))
    await stream.until("turn.started")
    await service.core._sessions["agent-1"].settle()
    assert (await service.row()).state == "running"
    await service.core.interrupt("agent-1")
    await stream.until("turn.ended")
    await service.core.configure(
        "agent-1",
        policy=given_to(lab).policy.model_copy(update={"preset": "read-only"}),
    )
    assert (await service.row()).policy["preset"] != "read-only", "not applied yet"
    fake.script(Say("ok"))
    await service.core.send("agent-1", message("again", "m2"))
    await stream.until("turn.ended", 2)
    await service.core._sessions["agent-1"].settle()
    assert (await service.row()).policy["preset"] == "read-only"
    native = service.core.info("agent-1").native_id
    await service.core.close("agent-1")
    assert (await service.row()).state == "closed"
    assert lab.record(run_id)["status"] == "ended"

    await service.resume(native, run_id)
    row = await service.row()
    assert (row.state, row.created_at) == ("idle", made)
    assert lab.record(run_id)["status"] == "running"
    assert lab.record(run_id)["finished"] is None
    await service.core.close("agent-1")
    assert lab.record(run_id)["status"] == "ended"
    lab.projects.close()


@scenario
async def test_a_session_whose_runtime_stops_reporting_is_listed_as_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()

    async def nothing(session_id: str) -> AsyncIterator[BridgeEvent]:
        none: list[BridgeEvent] = []
        for event in none:
            yield event

    monkeypatch.setattr(fake, "events", nothing)
    service = Service(lab, fake)
    run_id = await service.start()
    reader = service.core._sessions["agent-1"].reader
    assert reader is not None
    await asyncio.wait_for(reader, 5)
    assert (await service.row()).state == "failed"
    assert lab.record(run_id)["status"] == "ended"
    lab.projects.close()


@scenario
async def test_what_a_stopped_service_left_open_is_closed_at_the_next_open(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    first = Service(lab, fake)
    run_id = await first.start()
    native = first.core.info("agent-1").native_id
    stream = Listening(first.core.events("agent-1"))
    fake.script(Ask("command", "run it"))
    turn = await first.core.send("agent-1", message("go"))
    asked = await stream.until("approval.requested")
    held = {
        "message_id": "m2",
        "text": "and then plot it",
        "attachments": [{"type": "reference", "ref": {"uri": lab.ref.uri}}],
    }
    runtime = fake._sessions[first.core._sessions["agent-1"].native_session]
    fake._emit(runtime, "input.held", data=held, turn_id=turn)
    await stream.until("input.held")
    fake._emit(runtime, "message.delta", data={"text": "unkept"})
    delta = await stream.until("message.delta")
    await first.stops_without_a_word()
    before = recorded(lab, run_id)

    second = Service(lab, fake)
    await second.resume(native, run_id)
    again = Listening(second.core.events("agent-1"))
    await again.until("input.withdrawn")
    # what the resumed runtime says comes after what closes the last service's
    closing_ones = [e for e in again.seen if e.seq > delta.seq and e.kind != "notice"]
    assert [e.kind for e in closing_ones] == [
        "approval.resolved",
        "turn.ended",
        "input.withdrawn",
        "session.state",
    ], "numbered above what was given, a delta that no log holds included"
    void, ended, withdrawn, now = closing_ones
    assert now.data == {"state": "idle"}  # the record said "awaiting-approval"
    assert void.data == {
        "approval_id": asked.data["approval_id"],
        "source": "void",
        "reason": "service-restarted",
    }
    assert (void.turn_id, ended.turn_id, ended.data["status"]) == (
        turn,
        turn,
        "interrupted",
    )
    assert withdrawn.data == {**held, "reason": "service-restarted"}
    after = recorded(lab, run_id)
    assert after[: len(before)] == before, "nothing was rewritten"
    await second.core.close("agent-1")

    third = Service(lab, fake)  # it was closed properly: nothing to close again
    await third.resume(native, run_id)
    kinds = [e["kind"] for e in recorded(lab, run_id)]
    for kind in ("approval.resolved", "turn.ended", "input.withdrawn"):
        assert kinds.count(kind) == 1, kind
    await third.core.close("agent-1")
    # a start says none; each opening again says what the record did not
    states = [
        e["data"]["state"]
        for e in recorded(lab, run_id)
        if e["kind"] == "session.state"
    ]
    assert states == [
        "running",
        "awaiting-approval",
        "idle",
        "closed",
        "idle",
        "closed",
    ]
    lab.projects.close()


@scenario
async def test_numbers_are_noted_as_a_session_goes_and_none_is_given_twice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(eventlog, "RESERVED", 10)  # far fewer than the turn gives
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    first = Service(lab, fake)
    run_id = await first.start()
    native = first.core.info("agent-1").native_id
    stream = Listening(first.core.events("agent-1"))
    fake.script(Hang())
    await first.core.send("agent-1", message("go"))
    await stream.until("turn.started")
    runtime = fake._sessions[first.core._sessions["agent-1"].native_session]
    for _ in range(80):  # of a message that never completes: no log holds them
        fake._emit(runtime, "message.delta", data={"text": "word "})
    await stream.until("message.delta", 80)
    await first.stops_without_a_word()
    highest = max(e.seq for e in stream.seen)
    assert highest > max(e["seq"] for e in recorded(lab, run_id)) + 70

    second = Service(lab, fake)
    await second.resume(native, run_id)
    again = Listening(second.core.events("agent-1", after=highest))
    ended = await again.until("turn.ended")
    assert ended.seq > highest
    await second.core.close("agent-1")
    lab.projects.close()


@scenario
async def test_what_was_noted_is_kept_by_an_open_that_gives_no_number(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    run_id = await lab.records.start(lab.ref, "agent-1")
    first = await lab.log(run_id)
    first.numbered(500_000)  # deltas, which no log holds
    await first.flush()
    await lab.log(run_id)  # a service that stops before it gives a number
    assert (await lab.log(run_id)).given >= 500_000
    lab.projects.close()


@scenario
async def test_the_name_in_the_list_holds_no_project_or_home_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    real = fake.start

    async def titled(spec: SessionSpec, secrets: SessionSecrets) -> SessionInfo:
        info = await real(spec, secrets)
        title = f"look at {lab.folder}/a.py and {lab.home}/b"
        return info.model_copy(update={"title": title})

    monkeypatch.setattr(fake, "start", titled)
    service = Service(lab, fake)
    await service.start()
    assert (await service.row()).title == "look at <project>/a.py and ~/b"
    await service.core.close("agent-1")
    lab.projects.close()


@scenario
async def test_a_write_of_the_list_keeps_what_it_is_not_given(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab, FakeAdapter())
    await service.start()
    row = await service.row()
    named = row.model_copy(update={"title": "Binder screen", "grants": ["ignored"]})
    await service.index.put(lab.ref, named)
    with lab.records.database(lab.ref) as db:
        db.execute("""UPDATE agent_sessions SET grants = '["workspace.view"]'""")
    await service.index.put(
        lab.ref, row.model_copy(update={"title": None, "runtime_version": None})
    )
    kept = await service.row()
    assert (kept.title, kept.runtime_version) == ("Binder screen", "fake-1")
    assert kept.grants == ["workspace.view"]
    await service.core.close("agent-1")
    lab.projects.close()


@scenario
async def test_a_session_opened_while_the_list_is_set_right_stays_open_in_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab, FakeAdapter())
    real = service.index.settle
    runs: list[str] = []

    async def meanwhile(project: ResourceRef, held: Collection[str]) -> Any:
        runs.append(await service.start("agent-4"))  # not among ``held``
        return await real(project, held)

    monkeypatch.setattr(service.index, "settle", meanwhile)
    await service.core.settle_listing(lab.ref)
    await service.core._sessions["agent-4"].settle()
    assert (await service.row("agent-4")).state == "idle"
    assert lab.record(runs[0])["status"] == "running"
    await service.core.close("agent-4")
    lab.projects.close()


@scenario
async def test_a_session_open_again_in_one_service_is_not_taken_for_a_stopped_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    service = Service(lab, fake)
    run_id = await service.start()
    native = service.core.info("agent-1").native_id
    fake._emit(
        fake._sessions[service.core._sessions["agent-1"].native_session],
        "input.held",
        data={"message_id": "m2", "text": "later", "attachments": []},
    )
    await service.core.close("agent-1")
    await service.resume(native, run_id)
    await service.core.close("agent-1")
    assert not [e for e in recorded(lab, run_id) if e["kind"] == "input.withdrawn"]
    lab.projects.close()


@scenario
async def test_a_conversation_the_runtime_no_longer_has_opens_to_be_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    first = Service(lab, fake)
    run_id = await first.start()
    native = first.core.info("agent-1").native_id
    stream = Listening(first.core.events("agent-1"))
    fake.script(Say("Hello"), Hang())
    await first.core.send("agent-1", message("go"))
    await stream.until("message.completed")
    await first.stops_without_a_word()

    fresh = FakeAdapter()  # a runtime that has no record of it
    second = Service(lab, fresh)
    with pytest.raises(ConversationGoneError):
        await second.resume(native, run_id)
    row = await second.row()
    info = await second.core.open_record(row, given_to(lab))
    assert (info.state, info.resumable, info.run_id) == ("closed", False, run_id)
    assert info.updated_at == row.updated_at  # reading it changes nothing

    async def read() -> list[BridgeEvent]:
        return [e async for e in second.core.events("agent-1")]

    events = await asyncio.wait_for(read(), 5)
    assert [e for e in events if e.kind == "message.completed"]
    assert [e.data["status"] for e in of(events, "turn.ended")] == ["interrupted"]
    assert of(events, "session.state")[-1].data["state"] == "closed"  # not "running"
    codes = [e.data["code"] for e in of(events, "notice")]
    assert codes.count("conversation-gone") == 1
    assert (await second.row()).state == "closed"
    assert lab.record(run_id)["status"] == "ended"
    for act in (
        second.core.send("agent-1", message("more", "m2")),
        second.core.interrupt("agent-1"),
    ):
        with pytest.raises(UnknownSessionError):
            await act
    await second.core.close("agent-1")  # nothing runs, and nothing to close

    third = Service(lab, fresh)
    await third.core.open_record(await third.row(), given_to(lab))
    kinds = [e["data"].get("code") for e in recorded(lab, run_id)]
    assert kinds.count("conversation-gone") == 1
    assert [e["kind"] for e in recorded(lab, run_id)].count("turn.ended") == 1
    lab.projects.close()


@scenario
async def test_the_owner_that_opens_a_project_ends_what_was_left_running(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    first = Service(lab, fake)
    left = await first.start("agent-1")
    closed = await first.start("agent-2")
    await first.core.close("agent-2")
    await first.stops_without_a_word()
    assert lab.record(left)["status"] == "running"

    second = Service(lab, fake)
    mine = await second.start("agent-3")
    assert await second.core.settle_listing(lab.ref) == ["agent-1"]
    states = {r.session_id: r.state for r in await second.index.sessions(lab.ref)}
    assert states == {"agent-1": "closed", "agent-2": "closed", "agent-3": "idle"}
    assert lab.record(left)["status"] == "ended"
    assert lab.record(closed)["status"] == "ended"
    assert lab.record(mine)["status"] == "running"
    assert await second.core.settle_listing(lab.ref) == []
    await second.core.close("agent-3")
    lab.projects.close()


@scenario
async def test_an_edited_list_says_neither_which_session_nor_what_it_may_do(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    service = Service(lab, fake)
    settings = SettingsStore(lab.projects.registry)
    project = lab.project.uuid
    settings.start_session(project, "agent-1")
    await service.start()
    native = service.core.info("agent-1").native_id
    settings.note_native(project, "agent-1", native)
    await service.core.close("agent-1")
    preset = settings.read(project).held.sessions["agent-1"].preset
    lab.projects.close()

    with closing(sqlite3.connect(database(lab.folder))) as db, db:
        db.execute(  # what an agent that can write the project folder could do
            "UPDATE agent_sessions SET session_id = 'agent-9', policy = ?, "
            "grants = ?, session_approvals = ?",
            (
                json.dumps({"preset": "full", "network": "on"}),
                json.dumps(["workspace.view"]),
                json.dumps([{"allow": "everything"}]),
            ),
        )

    lab.projects = Projects(lab.data, port=4100, detector=no_hazard)
    lab.projects.open(lab.folder)
    settings = SettingsStore(lab.projects.registry)
    resumed = settings.resume_session(project, native)
    assert (resumed.session_id, resumed.fork) == ("agent-1", False)
    held = settings.read(project).held.sessions
    assert held["agent-1"].preset == preset != "full"
    assert "agent-9" not in held
    lab.projects.close()


@scenario
async def test_a_row_that_names_another_session_s_run_opens_nothing_of_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab, FakeAdapter())
    await service.start("agent-2")
    await service.core.close("agent-2")
    run_id = await service.start("agent-1")
    await service.core._sessions["agent-1"].settle()
    before = lab.path(run_id).read_bytes()
    with lab.records.database(lab.ref) as db:  # what an agent could write
        db.execute(
            "UPDATE agent_sessions SET run_id = ? WHERE session_id = 'agent-2'",
            (run_id,),
        )
    row = await service.row("agent-2")
    other = Service(lab, FakeAdapter())
    with pytest.raises(eventlog.OtherSessionsLog):
        await other.core.open_record(row, given_to(lab))
    with pytest.raises(eventlog.OtherSessionsLog):
        await other.core.resume(
            "fake",
            row.native_id,
            given_to(lab),
            secrets(),
            session_id="agent-2",
            run_id=run_id,
            after_seq=0,
        )
    assert lab.path(run_id).read_bytes() == before
    assert not lab.record(run_id).get("altered")
    assert lab.record(run_id)["status"] == "running"
    await service.core.close("agent-1")
    lab.projects.close()


@scenario
async def test_a_row_that_cannot_be_read_is_left_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    service = Service(lab, FakeAdapter())
    await service.start("agent-1")
    await service.start("agent-2")
    with lab.records.database(lab.ref) as db:
        db.execute(
            "UPDATE agent_sessions SET policy = 'not json' WHERE session_id = 'agent-1'"
        )
    listed = await service.index.sessions(lab.ref)
    assert [row.session_id for row in listed] == ["agent-2"]
    await service.core.close("agent-1")
    await service.core.close("agent-2")
    lab.projects.close()


@scenario
async def test_a_copy_of_the_project_takes_the_history_along_to_be_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    service = Service(lab, fake)
    settings = SettingsStore(lab.projects.registry)
    settings.start_session(lab.project.uuid, "agent-1")
    run_id = await service.start()
    native = service.core.info("agent-1").native_id
    settings.note_native(lab.project.uuid, "agent-1", native)
    stream = Listening(service.core.events("agent-1"))
    fake.script(Say("Hello"))
    await service.core.send("agent-1", message("go"))
    await stream.until("turn.ended")
    await service.core.close("agent-1")
    original = lab.project.uuid
    lab.projects.close()
    folder = lab.folder.with_name("My Lab copy")
    shutil.copytree(lab.folder, folder)

    lab.projects = Projects(lab.data, port=4100, detector=no_hazard)
    lab.projects.open(lab.folder)
    copy = lab.projects.open(folder)
    assert copy.uuid != original
    lab.records = AgentRunRecords(lab.projects)
    lab.project, lab.folder = copy, copy.folder
    lab.ref = ResourceRef(uri=f"isd://{copy.uuid}/")
    later = Service(lab, FakeAdapter())
    row = await later.row()
    assert (row.run_id, row.native_id) == (run_id, native)
    await later.core.open_record(row, given_to(lab))
    events = [e async for e in later.core.events("agent-1")]
    assert [e.seq for e in events][: len(stream.seen)] and [
        e.seq for e in events if e.kind != "notice"
    ] == [
        e.seq for e in stream.seen if e.kind not in DELTA_KINDS and e.kind != "notice"
    ]
    # not the original's: what a resume here would be is a fork under another ID
    settings = SettingsStore(lab.projects.registry)
    resumed = settings.resume_session(copy.uuid, native)
    assert resumed.fork and resumed.session_id != "agent-1"
    lab.projects.close()


@scenario
async def test_a_list_that_cannot_be_written_is_told_once_and_the_session_goes_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    service = Service(lab, fake)

    async def put(project: ResourceRef, row: Any, opening: str | None = None) -> None:
        raise sqlite3.OperationalError("database or disk is full")

    monkeypatch.setattr(service.index, "put", put)
    await service.start()
    stream = Listening(service.core.events("agent-1"))
    fake.script(Say("Hello"))
    await service.core.send("agent-1", message("go"))
    await stream.until("turn.ended")
    await service.core.close("agent-1")
    events = [e async for e in service.core.events("agent-1")]
    codes = [e.data["code"] for e in of(events, "notice")]
    assert codes.count("index-failed") == 1
    lab.projects.close()


@scenario
async def test_a_stored_session_is_read_without_saying_that_it_is_lost(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    first = Service(lab, FakeAdapter())
    await first.start()
    await first.core.close("agent-1")
    row = (await first.row()).model_copy(update={"state": "failed"})

    again = Service(lab, FakeAdapter())  # as after a restart
    info = await again.core.open_record(row, given_to(lab), gone=False)
    assert (info.state, info.resumable) == ("failed", True)
    assert not [e for e in again.core._sessions["agent-1"].log.after(0) if _lost(e)]
    assert again.fake.started == []  # no runtime
    with pytest.raises(SessionClosedError):
        await again.core.send("agent-1", message("go"))

    # where the conversation is gone, that is said, and stays said when it is read
    info = await again.core.open_record(row, given_to(lab))
    assert (info.state, info.resumable) == ("closed", False)
    assert [e for e in again.core._sessions["agent-1"].log.after(0) if _lost(e)]
    info = await again.core.open_record(row, given_to(lab), gone=False)
    assert info.resumable is False


def _lost(event: BridgeEvent) -> bool:
    return event.kind == "notice" and event.data.get("code") == "conversation-gone"
