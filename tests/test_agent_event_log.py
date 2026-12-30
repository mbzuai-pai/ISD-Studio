"""A session's events in its run's file (ADR 0002, section 11): what is written and what is
not, what a stopped service leaves, what shows that someone else wrote, and what the person
is told when nothing can be written."""

import asyncio
import errno
import json
import os
import threading
from collections.abc import Callable, Iterator, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from urllib.parse import quote

import pytest
from agent_bridge_contract import secrets, spec
from test_agent_bridge_core import Listening, message, of, scenario
from test_agent_bridge_host import make_host
from test_workspace_runs import no_hazard

from isd_agent_bridge import (
    AdapterError,
    BridgeEvent,
    BridgeHost,
    LogStamp,
    ReferenceAttachment,
    RunLog,
    SessionInfo,
    SessionSpec,
    UserTurn,
    eventlog,
)
from isd_agent_bridge.core import Core, MemoryLog
from isd_agent_bridge.eventlog import FileLog, LogScrubber, file_logs, read_event
from isd_agent_bridge.fake import FakeAdapter, Say, UseTool
from isd_agent_bridge.payloads import DELTA_KINDS
from isd_studio.agent_records import AgentRunRecords
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.runs import RunError, SessionLog
from isd_workspace_protocol import ResourceRef

NO_SPACE = OSError(errno.ENOSPC, "No space left on device")


class Lab:
    """One project, its service's records and a data folder."""

    def __init__(self, tmp_path: Path) -> None:
        self.data = tmp_path / "data"
        self.home = tmp_path / "home é"
        self.home.mkdir()
        parent = self.home / "My Work"
        parent.mkdir()
        self.projects = Projects(self.data, port=4100, detector=no_hazard)
        self.project = self.projects.create("My Lab", parent)
        self.folder = self.project.folder
        self.ref = ResourceRef(uri=f"isd://{self.project.uuid}/")
        self.records = AgentRunRecords(self.projects)
        self.told: list[str] = []

    def run(self) -> str:
        return asyncio.run(self.records.start(self.ref, "agent-1"))

    def path(self, run_id: str) -> Path:
        return self.folder / ".isd" / "runs" / run_id / "events.jsonl"

    def kept(self, run_id: str) -> Path:
        return self.data / "agent-logs" / self.project.uuid / f"{run_id}.json"

    def record(self, run_id: str) -> dict[str, Any]:
        text = self.path(run_id).with_name("run.json").read_text(encoding="utf-8")
        return cast(dict[str, Any], json.loads(text))

    async def log(self, run_id: str, file: RunLog | None = None) -> FileLog:
        log = await FileLog.open(
            file or self.records.events(self.ref, run_id),
            self.kept(run_id),
            LogScrubber(project=self.folder, home=self.home),
        )
        log.watch(lambda code, message: self.told.append(code))
        return log


@pytest.fixture
def lab(tmp_path: Path) -> Iterator[Lab]:
    made = Lab(tmp_path)
    yield made
    made.projects.close()


class Wrapped:
    """A run's log that a test can get between."""

    def __init__(self, inner: RunLog) -> None:
        self.inner = inner
        self.before: Callable[[bytes], None] = lambda data: None

    def read(self) -> bytes | None:
        return self.inner.read()

    def stamp(self) -> LogStamp | None:
        return self.inner.stamp()

    def append(self, data: bytes) -> LogStamp:
        self.before(data)
        return self.inner.append(data)

    def mark_altered(self) -> None:
        self.inner.mark_altered()


def event(seq: int, kind: str = "notice", **data: Any) -> BridgeEvent:
    return BridgeEvent(
        seq=seq,
        session_id="agent-1",
        turn_id=None,
        item_id=None,
        at=datetime(2026, 1, 1, tzinfo=UTC),
        kind=kind,  # type: ignore[arg-type]
        data=data or {"code": f"n{seq}"},
        provider="fake",
        raw=[],
    )


async def written(log: FileLog, *events: BridgeEvent) -> None:
    for one in events:
        log.append(one)
    await log.flush()


def seqs(content: bytes) -> list[int]:
    return [json.loads(line)["seq"] for line in content.splitlines() if line]


# ---- what is written ----------------------------------------------------------------


def host_of(lab: Lab) -> BridgeHost:
    host = make_host(lab.data)
    return BridgeHost(**{**host.__dict__, "runs": cast(Any, lab.records)})


@scenario
async def test_a_session_s_events_go_to_its_run_s_file_without_the_deltas(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    core = Core({"fake": fake}, logs=file_logs(host_of(lab), home=lab.home))
    run_id = await lab.records.start(lab.ref, "agent-1")
    given: SessionSpec = spec(lab.folder).model_copy(update={"project": lab.ref})
    info = await core.start(
        "fake", given, secrets(), session_id="agent-1", run_id=run_id
    )
    stream = Listening(core.events(info.session_id))
    fake.script(Say("Hello there"), UseTool("search"))
    await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    await core.close(info.session_id)

    lines = [json.loads(line) for line in lab.path(run_id).read_bytes().splitlines()]
    live = [e for e in stream.seen if e.kind not in DELTA_KINDS]
    assert [(e["seq"], e["kind"]) for e in lines] == [(e.seq, e.kind) for e in live]
    assert of(stream.seen, "message.delta"), "there were deltas to leave out"
    assert all("raw" in e for e in lines) and any(e["raw"] for e in lines)
    record = lab.record(run_id)
    assert (record["kind"], record["replayable"], record["events"]) == (
        "session",
        False,
        "events.jsonl",
    )
    lab.projects.close()


@scenario
async def test_what_is_written_names_no_home_no_project_folder_and_no_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    run_id = await lab.records.start(lab.ref, "agent-1")
    log = await lab.log(run_id)
    project, home = str(lab.folder), str(lab.home)
    token = "sk-" + "a1B2" * 8
    real = os.path.realpath(project)
    spellings = [
        project,
        real,
        json.dumps(project)[1:-1],
        json.dumps(home)[1:-1],  # é as é
        json.dumps(json.dumps({"cwd": project})),
        "file://" + quote(project),
        project.replace("/", "\\/"),
        f"cd {project.replace(' ', chr(92) + ' ')} && ls",
        "cat ~/My Work/My Lab/a.py $HOME/My Work/My Lab",
    ]
    event_ = event(1, text=" ".join(spellings), files={f"{project}/a.py": 1})
    event_ = event_.model_copy(
        update={
            "raw": [
                {"cwd": project, f"{home}/notes": token, "beside": f"{home}2/x"},
            ]
        }
    )
    await written(log, event_)
    content = lab.path(run_id).read_text(encoding="utf-8")
    for gone in [project, real, home, json.dumps(home)[1:-1], quote(home), token]:
        assert gone not in content.replace(f"{home}2", ""), gone
    stored = json.loads(content)
    assert "Lab" not in stored["data"]["text"], stored["data"]["text"]
    assert stored["data"]["files"] == {"<project>/a.py": 1}
    assert stored["raw"][0]["cwd"] == "<project>"
    assert stored["raw"][0]["~/notes"] == "<secret>"
    assert stored["raw"][0]["beside"] == f"{home}2/x"  # another folder, not the home
    lab.projects.close()


@scenario
async def test_half_a_surrogate_pair_does_not_stop_the_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    run_id = await lab.records.start(lab.ref, "agent-1")
    log = await lab.log(run_id)
    await written(log, event(1, text="a\udcffb"))
    assert lab.told == []
    assert b"a\\udcffb" in lab.path(run_id).read_bytes()  # kept as it was written
    again = await lab.log(run_id)
    # what is read is what can be served: the core mends such text before it gets here
    assert again.after(0)[0].data == {"text": "a\ufffdb"}
    again.after(0)[0].model_dump_json()
    lab.projects.close()


@scenario
async def test_the_reference_a_message_carries_is_pinned_as_it_is_recorded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def pin(session: SessionInfo, turn: UserTurn) -> UserTurn:
        (attachment,) = turn.attachments
        assert isinstance(attachment, ReferenceAttachment)
        pinned = ResourceRef(uri=attachment.ref.uri + "?v=r1.k7m2q9xd")
        return turn.model_copy(
            update={"attachments": [attachment.model_copy(update={"ref": pinned})]}
        )

    fake = FakeAdapter()

    async def rendered(session: SessionInfo, turn: UserTurn) -> Any:
        from isd_agent_bridge.core import plain_turn

        bare = turn.model_copy(update={"attachments": []})
        return await plain_turn(session, bare)

    core = Core({"fake": fake}, pin=pin, render=rendered)
    info = await core.start("fake", spec(tmp_path), secrets())
    stream = Listening(core.events(info.session_id))
    project = "isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/dataset/7"
    turn = UserTurn(
        message_id="m1",
        text="this",
        attachments=[ReferenceAttachment(ref=ResourceRef(uri=project))],
    )
    await core.send(info.session_id, turn)
    sent = await stream.until("input.sent")
    assert sent.data["attachments"][0]["ref"]["uri"] == project + "?v=r1.k7m2q9xd"
    await core.close(info.session_id)


# ---- order and disk -----------------------------------------------------------------


@scenario
async def test_the_end_of_a_turn_is_on_disk_before_anyone_is_given_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    release = threading.Event()
    held = threading.Event()

    def before(data: bytes) -> None:
        if b'"turn.ended"' in data:
            held.set()
            assert release.wait(10)

    async def logs(session_id: str, run_id: str, given: SessionSpec) -> FileLog:
        file = Wrapped(lab.records.events(lab.ref, run_id))
        file.before = before
        return await lab.log(run_id, file)

    fake = FakeAdapter()
    core = Core({"fake": fake}, logs=logs)
    run_id = await lab.records.start(lab.ref, "agent-1")
    info = await core.start("fake", spec(lab.folder), secrets(), run_id=run_id)
    stream = Listening(core.events(info.session_id))
    fake.script(Say("Hello"))
    await core.send(info.session_id, message("go"))
    await asyncio.to_thread(held.wait, 10)
    for _ in range(50):
        await asyncio.sleep(0.001)
    assert not of(stream.seen, "turn.ended")
    late = Listening(core.events(info.session_id))  # nor is it replayed
    for _ in range(50):
        await asyncio.sleep(0.001)
    assert not of(late.seen, "turn.ended")

    at_delivery: list[bool] = []

    async def watch() -> None:
        await stream.until("turn.ended")
        at_delivery.append(b'"turn.ended"' in lab.path(run_id).read_bytes())

    watching = asyncio.create_task(watch())
    release.set()
    await watching
    assert at_delivery == [True]
    await core.close(info.session_id)

    def whole(events: list[BridgeEvent]) -> list[int]:
        return [e.seq for e in events if e.kind not in DELTA_KINDS]

    for seen in (stream.seen, late.seen):
        assert [e.seq for e in seen] == sorted({e.seq for e in seen})
    assert whole(late.seen) == whole(stream.seen)
    lab.projects.close()


# ---- a service that stopped ---------------------------------------------------------


class Stopped(BaseException):
    pass


@pytest.mark.parametrize("got", ["nothing", "a start", "zeros", "all"])
def test_a_write_that_a_stopped_service_left_is_finished_and_is_no_alteration(
    lab: Lab, got: str
) -> None:
    run_id = lab.run()

    async def stopped() -> bytes:
        file = Wrapped(lab.records.events(lab.ref, run_id))
        log = await lab.log(run_id, file)
        await written(log, event(1))
        left: dict[str, bytes] = {}

        def before(data: bytes) -> None:
            left["kept"] = lab.kept(run_id).read_bytes()  # as the death leaves it
            half = data[: len(data) // 2]
            part = {
                "nothing": b"",
                "a start": half,
                "zeros": half + bytes(len(data) - len(half)),  # a length, no bytes
                "all": data,
            }
            if part[got]:
                file.inner.append(part[got])
            raise Stopped

        file.before = before
        log.append(event(2))
        with pytest.raises(Stopped):
            await log.flush()
        return left["kept"]

    kept = asyncio.run(stopped())
    lab.kept(run_id).write_bytes(kept)

    async def next_service() -> None:
        log = await lab.log(run_id)
        assert [e.seq for e in log.after(0)] == [1, 2]
        assert not log.altered and lab.told == []

    asyncio.run(next_service())
    lines = lab.path(run_id).read_bytes().splitlines()
    assert [e.seq for line in lines if (e := read_event(line)) is not None] == [1, 2]
    assert not lab.record(run_id).get("altered")


@pytest.mark.parametrize("how", ["dies", "cannot keep it"])
@pytest.mark.parametrize("got", ["a start", "zeros"])
def test_a_stop_while_a_stopped_write_is_finished_is_no_alteration_either(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, got: str, how: str
) -> None:
    run_id = lab.run()

    async def stopped() -> bytes:
        file = Wrapped(lab.records.events(lab.ref, run_id))
        log = await lab.log(run_id, file)
        await written(log, event(1))
        left: dict[str, bytes] = {}

        def before(data: bytes) -> None:
            left["kept"] = lab.kept(run_id).read_bytes()
            half = data[: len(data) // 2]
            if got == "zeros":
                half += bytes(len(data) - len(half))
            file.inner.append(half)
            raise Stopped

        file.before = before
        log.append(event(2))
        log.append(event(3))
        with pytest.raises(Stopped):
            await log.flush()
        return left["kept"]

    lab.kept(run_id).write_bytes(asyncio.run(stopped()))

    # the next service finishes that write, and stops before it has recorded so
    left: dict[str, bytes] = {}

    def no_room(path: Path, data: bytes, *, flush_drive: bool = True) -> None:
        raise NO_SPACE

    class Finishing(Wrapped):
        def append(self, data: bytes) -> LogStamp:
            stamp = self.inner.append(data)
            left["kept"] = lab.kept(run_id).read_bytes()
            if how == "dies":
                raise Stopped
            monkeypatch.setattr(eventlog, "_replace", no_room)
            return stamp

    async def finishing() -> None:
        file = Finishing(lab.records.events(lab.ref, run_id))
        if how == "dies":
            with pytest.raises(Stopped):
                await lab.log(run_id, file)
        else:
            assert not (await lab.log(run_id, file)).recording

    asyncio.run(finishing())
    monkeypatch.undo()
    if how == "dies":
        lab.kept(run_id).write_bytes(left["kept"])  # as the death leaves it

    async def next_service() -> None:
        lab.told.clear()
        log = await lab.log(run_id)
        assert not log.altered and "log-altered" not in lab.told
        assert [e.seq for e in log.after(0)] == [1, 2, 3]

    asyncio.run(next_service())
    assert not lab.record(run_id).get("altered")


# ---- what someone else did ----------------------------------------------------------


def one_more(path: Path) -> None:
    path.write_bytes(path.read_bytes() + b'{"seq": 99}\n')


def a_change(path: Path) -> None:
    path.write_bytes(path.read_bytes().replace(b'"n1"', b'"n9"'))


def cut(path: Path) -> None:
    path.write_bytes(path.read_bytes().splitlines(keepends=True)[0])


@pytest.mark.parametrize("edit", [one_more, a_change, cut])
@pytest.mark.parametrize("when", ["while it is open", "before it is opened"])
def test_a_change_by_someone_else_is_marked_and_nothing_is_taken_out(
    lab: Lab, edit: Callable[[Path], None], when: str
) -> None:
    run_id = lab.run()

    async def act() -> bytes:
        log = await lab.log(run_id)
        await written(log, event(1), event(2))
        edit(lab.path(run_id))
        theirs = lab.path(run_id).read_bytes()
        if when == "before it is opened":
            log = await lab.log(run_id)
            assert lab.told == ["log-altered"]
        await written(log, event(3))
        assert log.altered and lab.told == ["log-altered"]
        return theirs

    theirs = asyncio.run(act())
    content = lab.path(run_id).read_bytes()
    assert content.startswith(theirs) and seqs(content[len(theirs) :]) == [3]
    assert lab.record(run_id)["altered"] is True

    async def next_service() -> None:
        lab.told.clear()
        assert (await lab.log(run_id)).altered
        assert lab.told == ["log-marked"]

    asyncio.run(next_service())


def test_an_unfinished_line_that_someone_left_stays_a_line_of_its_own(
    lab: Lab,
) -> None:
    run_id = lab.run()

    async def act() -> None:
        log = await lab.log(run_id)
        await written(log, event(1))
        lab.path(run_id).write_bytes(lab.path(run_id).read_bytes() + b'{"seq": 7')
        await written(log, event(2))
        assert [e.seq for e in (await lab.log(run_id)).after(0)] == [1, 2]

    asyncio.run(act())


@pytest.mark.parametrize("when", ["while it is open", "before it is opened"])
def test_a_log_that_was_removed_is_begun_again_and_told_once(
    lab: Lab, when: str
) -> None:
    run_id = lab.run()

    async def act() -> None:
        log = await lab.log(run_id)
        await written(log, event(1))
        lab.path(run_id).unlink()
        if when == "before it is opened":
            log = await lab.log(run_id)
        await written(log, event(2))
        lab.path(run_id).unlink()
        await written(log, event(3))
        assert log.altered and lab.told == ["log-removed"]

    asyncio.run(act())
    assert seqs(lab.path(run_id).read_bytes()) == [3]


class Blind(Wrapped):
    """A log whose change leaves identity, size and times as they were."""

    def stamp(self) -> LogStamp | None:
        content = self.inner.read()
        return None if content is None else LogStamp(0, 0, len(content), 0, 0)

    def append(self, data: bytes) -> LogStamp:
        self.inner.append(data)
        return LogStamp(0, 0, len(self.inner.read() or b""), 0, 0)


def test_a_change_that_the_times_do_not_show_is_found_when_the_session_closes(
    lab: Lab,
) -> None:
    run_id = lab.run()

    async def act() -> None:
        log = await lab.log(run_id, Blind(lab.records.events(lab.ref, run_id)))
        await written(log, event(1))
        a_change(lab.path(run_id))
        await written(log, event(2))
        assert lab.told == [] and not log.altered  # not before
        await log.check()
        assert lab.told == ["log-altered"] and log.altered
        await written(log, event(3))

    asyncio.run(act())
    assert seqs(lab.path(run_id).read_bytes()) == [1, 2, 3]
    assert lab.record(run_id)["altered"] is True


@scenario
async def test_a_session_that_closes_has_its_record_looked_over(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    run_id = await lab.records.start(lab.ref, "agent-1")

    async def logs(session_id: str, run_id: str, given: SessionSpec) -> FileLog:
        return await lab.log(run_id, Blind(lab.records.events(lab.ref, run_id)))

    fake = FakeAdapter()
    core = Core({"fake": fake}, logs=logs)
    info = await core.start("fake", spec(lab.folder), secrets(), run_id=run_id)
    stream = Listening(core.events(info.session_id))
    fake.script(Say("Hello"))
    await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    path = lab.path(run_id)
    path.write_bytes(path.read_bytes().replace(b'"go"', b'"no"'))
    await core.close(info.session_id)
    said = [e.data["code"] for e in of(stream.seen, "notice")]
    assert "log-altered" in said
    assert b'"log-altered"' in path.read_bytes()
    lab.projects.close()


# ---- who is signed in ---------------------------------------------------------------

EMAIL = "person.name@example.invalid"
ACCOUNT = "acct-0f8e2c71-55aa"
OTHER = "second@example.invalid"


async def signed_in(
    lab: Lab, fake: FakeAdapter, **options: Any
) -> tuple[Core, str, Listening]:
    run_id = await lab.records.start(lab.ref, "agent-1")
    logs = file_logs(host_of(lab), home=lab.home)
    core = Core({"fake": fake}, logs=logs, **options)
    given = spec(lab.folder).model_copy(update={"project": lab.ref})
    await core.start("fake", given, secrets(), session_id="agent-1", run_id=run_id)
    return core, run_id, Listening(core.events("agent-1"))


@scenario
async def test_the_e_mail_and_ids_of_who_is_signed_in_are_not_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    fake.account = [EMAIL, ACCOUNT]
    core, run_id, stream = await signed_in(lab, fake)
    text = f"by {EMAIL} and {EMAIL.upper()} <{quote(EMAIL, safe='')}> of {ACCOUNT}"
    fake.script(Say(text))
    await core.send("agent-1", message(f"ask someone@else.invalid about {text}"))
    await stream.until("turn.ended")
    await core.close("agent-1")
    content = lab.path(run_id).read_text(encoding="utf-8")
    for gone in [EMAIL, EMAIL.upper(), quote(EMAIL, safe=""), ACCOUNT]:
        assert gone not in content, gone
    assert "<account>" in content
    assert "someone@else.invalid" in content  # not every address
    lab.projects.close()


@scenario
async def test_nothing_is_written_before_it_is_known_who_is_signed_in(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    asked, answer = asyncio.Event(), asyncio.Event()

    async def slow(self: FakeAdapter, session_id: str) -> list[str]:
        asked.set()
        await answer.wait()
        return [EMAIL]

    monkeypatch.setattr(FakeAdapter, "account_identifiers", slow)
    run_id = await lab.records.start(lab.ref, "agent-1")
    logs = file_logs(host_of(lab), home=lab.home)
    core = Core({"fake": FakeAdapter()}, logs=logs)
    given = spec(lab.folder).model_copy(update={"project": lab.ref, "model": None})
    opening = asyncio.create_task(
        core.start("fake", given, secrets(), session_id="agent-1", run_id=run_id)
    )
    await asked.wait()
    for _ in range(50):
        await asyncio.sleep(0.001)
    assert not lab.path(run_id).exists()
    answer.set()
    await opening
    await core.close("agent-1")
    assert lab.path(run_id).read_bytes()
    lab.projects.close()


@pytest.mark.parametrize("how", ["it fails", "it takes too long"])
def test_a_runtime_that_does_not_say_leaves_a_record_that_says_so(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    how: str,
) -> None:
    async def silent(self: FakeAdapter, session_id: str) -> list[str]:
        if how == "it fails":
            raise AdapterError(f"no account for {EMAIL}")
        await asyncio.sleep(60)
        return []

    monkeypatch.setattr(FakeAdapter, "account_identifiers", silent)

    async def act() -> None:
        lab = Lab(tmp_path)
        core, run_id, stream = await signed_in(
            lab, FakeAdapter(), identify_timeout=0.05
        )
        await core.close("agent-1")
        content = lab.path(run_id).read_text(encoding="utf-8")
        assert '"log-identifiers"' in content and EMAIL not in content
        said = [e.data["code"] for e in of(stream.seen, "notice")]
        assert said.count("log-identifiers") == 1
        lab.projects.close()

    asyncio.run(act())
    assert EMAIL not in caplog.text


@scenario
async def test_an_account_of_before_is_still_left_out_after_another_signed_in(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    fake.account = [EMAIL]
    core, run_id, stream = await signed_in(lab, fake)
    fake.script(Say("Hello"))
    await core.send("agent-1", message("go"))
    await stream.until("turn.ended")
    native = core.info("agent-1").native_id
    await core.close("agent-1")
    fake.account = [OTHER]
    given = spec(lab.folder).model_copy(update={"project": lab.ref})
    await core.resume(
        "fake",
        native,
        given,
        secrets(),
        session_id="agent-1",
        run_id=run_id,
        after_seq=0,
    )
    again = Listening(core.events("agent-1"))
    fake.script(Say(f"{EMAIL} then {OTHER}"))
    await core.send("agent-1", message("who", "m2"))
    await again.until("turn.ended", 2)
    await core.close("agent-1")
    content = lab.path(run_id).read_text(encoding="utf-8")
    assert EMAIL not in content and OTHER not in content
    lab.projects.close()


class Noting(MemoryLog):
    def __init__(self) -> None:
        super().__init__()
        self.hidden: list[str] = []

    def hide(self, values: Sequence[str]) -> None:
        self.hidden = list(values)


@scenario
async def test_a_new_log_of_a_session_is_told_the_accounts_of_before(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made: list[Noting] = []

    async def logs(session_id: str, run_id: str, given: SessionSpec) -> Noting:
        made.append(Noting())
        return made[-1]

    fake = FakeAdapter()
    core = Core({"fake": fake}, logs=logs)
    first, moved = tmp_path / "first", tmp_path / "moved"
    fake.account = [EMAIL]
    await core.start("fake", spec(first), secrets(), session_id="agent-1")
    native = core.info("agent-1").native_id
    await core.close("agent-1")
    fake.account = [OTHER]
    await core.resume(  # the project's folder is another one now
        "fake", native, spec(moved), secrets(), session_id="agent-1", after_seq=0
    )
    fake.account = [ACCOUNT]
    await core.fork("agent-1", spec(moved), secrets())
    assert [log.hidden for log in made] == [
        [EMAIL],
        [EMAIL, OTHER],
        [EMAIL, OTHER, ACCOUNT],
    ]
    for info in core.sessions():
        if info.state != "closed":
            await core.close(info.session_id)


# ---- what cannot be written ---------------------------------------------------------


@pytest.mark.parametrize("partly", [False, True])
def test_a_full_disk_ends_the_record_and_not_the_session(
    lab: Lab, partly: bool
) -> None:
    run_id = lab.run()

    async def act() -> None:
        file = Wrapped(lab.records.events(lab.ref, run_id))
        log = await lab.log(run_id, file)
        await written(log, event(1))

        def full(data: bytes) -> None:
            if partly:
                file.inner.append(data[:10])
            raise NO_SPACE

        file.before = full
        done = log.append(event(2, "turn.ended", status="completed"))
        assert done is not None
        async with asyncio.timeout(5):
            await done  # nobody is left waiting
        assert lab.told == ["log-stopped"] and not log.recording
        assert log.append(event(3, "turn.ended", status="completed")) is None
        assert [e.seq for e in log.after(0)] == [1, 2, 3]

    asyncio.run(act())

    async def next_service() -> None:
        lab.told.clear()
        log = await lab.log(run_id)
        assert lab.told == ["log-gap"] and not log.altered
        # the write that failed is finished; what came after it is not there
        assert [e.seq for e in log.after(0)] == [1, 2]

    asyncio.run(next_service())


def test_a_disk_that_is_still_full_at_the_next_open_keeps_what_it_knows(
    lab: Lab,
) -> None:
    run_id = lab.run()

    def full(data: bytes) -> None:
        raise NO_SPACE

    async def act() -> None:
        file = Wrapped(lab.records.events(lab.ref, run_id))
        log = await lab.log(run_id, file)
        await written(log, event(1))
        file.before = full
        await written(log, event(2))
        lab.told.clear()
        second = Wrapped(lab.records.events(lab.ref, run_id))
        second.before = full
        log = await lab.log(run_id, second)
        assert lab.told == ["log-stopped"] and not log.recording
        lab.told.clear()
        log = await lab.log(run_id)  # there is room again
        assert lab.told == ["log-gap"] and not log.altered
        assert [e.seq for e in log.after(0)] == [1, 2]

    asyncio.run(act())


@pytest.mark.skipif(os.name == "nt", reason="needs symbolic links")
@pytest.mark.parametrize("kind", ["symbolic", "hard"])
def test_nothing_is_written_through_a_link(lab: Lab, tmp_path: Path, kind: str) -> None:
    run_id = lab.run()
    outside = tmp_path / "outside"
    outside.write_bytes(b"theirs\n")
    if kind == "symbolic":
        lab.path(run_id).symlink_to(outside)
    else:
        os.link(outside, lab.path(run_id))

    async def act() -> None:
        log = await lab.log(run_id)
        await written(log, event(1))
        assert not log.recording and lab.told == ["log-stopped"]

    asyncio.run(act())
    assert outside.read_bytes() == b"theirs\n"


@pytest.mark.skipif(os.name == "nt", reason="needs symbolic links")
@pytest.mark.parametrize("kind", ["symbolic", "hard"])
def test_a_link_put_there_after_the_look_is_not_written_through_either(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    run_id = lab.run()
    outside = tmp_path / "outside"
    outside.write_bytes(b"theirs\n")
    if kind == "symbolic":
        lab.path(run_id).symlink_to(outside)
    else:
        os.link(outside, lab.path(run_id))
    monkeypatch.setattr(SessionLog, "_find", lambda self, root: None)
    with pytest.raises((OSError, RunError)):
        lab.records.events(lab.ref, run_id).append(b"mine\n")
    assert outside.read_bytes() == b"theirs\n"


def test_a_folder_that_is_not_the_project_s_any_more_is_not_written(lab: Lab) -> None:
    run_id = lab.run()

    async def act() -> None:
        log = await lab.log(run_id)
        await written(log, event(1))
        lab.folder.rename(lab.folder.with_name("Moved"))
        await written(log, event(2))
        assert not log.recording and lab.told == ["log-stopped"]
        assert not lab.folder.exists()

    asyncio.run(act())


# ---- reading it back ----------------------------------------------------------------


def test_what_a_newer_studio_wrote_is_read_as_far_as_it_is_known(lab: Lab) -> None:
    run_id = lab.run()
    line = json.loads(event(1).model_dump_json())
    newer = {**line, "seq": 2, "kind": "hologram.shown", "tint": "blue"}
    lines = [json.dumps(line), "not json", "[1]", json.dumps(newer), '{"seq": 3}']
    lab.path(run_id).write_text("\n".join(lines) + "\n", encoding="utf-8")

    async def act() -> None:
        log = await lab.log(run_id)
        assert [(e.seq, e.kind) for e in log.after(0)] == [
            (1, "notice"),
            (2, "provider"),
        ]
        assert log.after(1)[0].data == {"method": "hologram.shown"}
        assert lab.told == ["log-unchecked"]

    asyncio.run(act())


@scenario
async def test_a_session_resumed_after_a_restart_replays_its_record_and_numbers_on(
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
    fake.script(Say("Hello"))
    await first.send("agent-1", message("go"))
    await stream.until("turn.ended")
    await first.close("agent-1")
    last = max(e.seq for e in stream.seen)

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
    numbers = [e.seq for e in again.seen]
    assert numbers == sorted(set(numbers))
    assert [e.seq for e in again.seen if e.seq <= last] == [
        e.seq for e in stream.seen if e.kind not in DELTA_KINDS
    ]
    await second.close("agent-1")
    lab.projects.close()
