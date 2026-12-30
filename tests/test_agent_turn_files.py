"""The ``turn-files`` notice: what changed in the project folder while an agent's turn ran
(ADR 0021), as the bridge's core says it and as the service finds it."""

import asyncio
import json
import sys
import threading
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FAKE_CODEX, FakeCodex, cleanup
from agent_bridge_contract import Stream, secrets, spec
from agent_bridge_process_support import scenario
from test_agent_bridge_core import (
    PERSON,
    Listening,
    emit,
    message,
    noticed,
    of,
)
from test_agent_event_log import Lab
from test_workspace_watcher import Clock, Wall, put, recorded

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    BridgeEvent,
    SessionInfo,
    UserTurn,
)
from isd_agent_bridge import core as core_module
from isd_agent_bridge.codex import CodexAdapter
from isd_agent_bridge.core import Core, MemoryLog
from isd_agent_bridge.fake import FakeAdapter, Hang, Say
from isd_agent_bridge.interface import Json
from isd_agent_bridge.wire import StartSession
from isd_studio.agent_folders import AgentFolders
from isd_studio.agent_host import agent_parts
from isd_studio.policy.state import SettingsStore
from isd_studio.session_tokens import TokenService
from isd_studio.workspace import watcher as watcher_module
from isd_studio.workspace.store import REVISION_REF_CAP
from isd_studio.workspace.watcher import Watcher
from isd_workspace_protocol import ResourceRef

FOUND: Json = {"looked": "all", "files": [], "more_files": 0, "other_sessions": False}


# What the core does with the service's look ------------------------------------------


class Turn:
    """One look, which keeps what became of it."""

    def __init__(self, folders: "Folders") -> None:
        self.folders = folders
        self.state = "running"
        # the turns that the runtime had been given when it began
        self.after = folders.runtime_turns()
        self.found: asyncio.Future[Json] | None = None

    def ended(self) -> Json | asyncio.Future[Json]:
        self.state = "ended"
        if not self.folders.slow:
            return FOUND
        self.found = asyncio.get_running_loop().create_future()
        return self.found

    def so_far(self) -> Json:
        self.state = "given up"
        return {"looked": "part"}

    def drop(self) -> None:
        self.state = "dropped"


class Folders:
    def __init__(self, runtime: FakeAdapter) -> None:
        self.runtime = runtime
        self.turns: list[Turn] = []
        self.folders: list[Path] = []
        self.slow = False  # a look is found only when a test says so

    def runtime_turns(self) -> int:
        return sum(session.turns for session in self.runtime._sessions.values())

    def turn(self, session: SessionInfo, folder: Path) -> Turn:
        self.folders.append(folder)
        self.turns.append(Turn(self))
        return self.turns[-1]


class Opened:
    def __init__(self, core: Core, fake: FakeAdapter, folders: Folders) -> None:
        self.core, self.fake, self.folders = core, fake, folders
        self.info: SessionInfo
        self.stream: Listening

    async def send(self, text: str, message_id: str = "m1", **how: Any) -> None:
        await self.core.send(self.info.session_id, message(text, message_id), **how)

    async def told(self, count: int = 1) -> list[BridgeEvent]:
        """The notices, once there are ``count`` of them."""
        async with asyncio.timeout(5):
            while len(found := noticed(self.stream.seen, "turn-files")) < count:
                await asyncio.sleep(0.001)
        return found


async def opened(tmp_path: Path, **options: Any) -> Opened:
    fake = FakeAdapter()
    folders = Folders(fake)
    here = Opened(Core({"fake": fake}, folders=folders, **options), fake, folders)
    here.info = await here.core.start("fake", spec(tmp_path), secrets(), run_id="run-1")
    here.stream = Listening(here.core.events(here.info.session_id))
    return here


@scenario
async def test_a_turn_says_what_changed_once_it_has_ended(tmp_path: Path) -> None:
    here = await opened(tmp_path)
    here.fake.script(Say("Hello"))
    await here.send("go")
    (notice,) = await here.told()
    (end,) = of(here.stream.seen, "turn.ended")
    assert notice.turn_id == end.turn_id and notice.seq > end.seq
    assert notice.data == {"code": "turn-files", **FOUND}
    assert notice.raw == []
    (turn,) = here.folders.turns
    assert (turn.after, turn.state) == (0, "ended")  # begun before the hand-over
    assert here.folders.folders == [tmp_path]


@scenario
async def test_nothing_waits_for_the_look(tmp_path: Path) -> None:
    here = await opened(tmp_path)
    here.folders.slow = True
    here.fake.script(Say("one"))
    here.fake.script(Say("two"))
    await here.send("go")
    await here.stream.until("turn.ended")
    await here.send("again", "m2")
    await here.stream.until("turn.ended", 2)
    first, second = here.folders.turns
    assert noticed(here.stream.seen, "turn-files") == []
    assert first.found is not None and second.found is not None
    second.found.set_result({"looked": "all"})
    first.found.set_result({"looked": "part"})
    notices = await here.told(2)
    ends = [end.turn_id for end in of(here.stream.seen, "turn.ended")]
    assert [(n.turn_id, n.data["looked"]) for n in notices] == [
        (ends[1], "all"),
        (ends[0], "part"),
    ]


@scenario
async def test_a_close_does_not_wait_for_the_look(tmp_path: Path) -> None:
    here = await opened(tmp_path)
    here.folders.slow = True
    here.fake.script(Say("one"))
    await here.send("go")
    await here.stream.until("turn.ended")
    async with asyncio.timeout(5):
        await here.core.close(here.info.session_id)
        await here.stream.task
    (notice,) = noticed(here.stream.seen, "turn-files")
    assert notice.data == {"code": "turn-files", "looked": "part"}
    (turn,) = here.folders.turns
    assert turn.state == "given up"
    assert turn.found is not None and turn.found.cancelled()


@scenario
async def test_a_turn_that_ends_with_its_session_says_what_is_known(
    tmp_path: Path,
) -> None:
    here = await opened(tmp_path)
    here.folders.slow = True
    here.fake.script(Hang())
    await here.send("go")
    await here.stream.until("turn.started")
    # one that the runtime began by itself, and never ends
    emit(here.core, here.fake, here.info, "turn.started", turn_id="another")
    await here.stream.until("turn.started", 2)
    await here.core.close(here.info.session_id)
    await here.stream.task
    ends = {end.turn_id for end in of(here.stream.seen, "turn.ended")}
    notices = noticed(here.stream.seen, "turn-files")
    assert {notice.turn_id for notice in notices} == ends and len(ends) == 2
    assert {notice.data["looked"] for notice in notices} == {"part"}


@scenario
async def test_a_look_that_fails_is_told_as_far_as_it_got(tmp_path: Path) -> None:
    here = await opened(tmp_path)
    here.folders.slow = True
    here.fake.script(Say("one"))
    await here.send("go")
    await here.stream.until("turn.ended")
    found = here.folders.turns[0].found
    assert found is not None
    found.set_exception(OSError("gone"))
    (notice,) = await here.told()
    assert notice.data == {"code": "turn-files", "looked": "part"}


@scenario
async def test_a_message_that_the_runtime_does_not_take_leaves_no_look(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    here = await opened(tmp_path)

    async def refuse(*args: Any) -> str:
        raise AdapterError("no")

    monkeypatch.setattr(here.fake, "send", refuse)
    with pytest.raises(AdapterError):
        await here.send("go")
    (turn,) = here.folders.turns
    assert turn.state == "dropped"
    await here.core.close(here.info.session_id)
    await here.stream.task
    assert noticed(here.stream.seen, "turn-files") == []


@scenario
async def test_a_send_that_returns_after_the_close_begins_no_look(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(core_module, "RECORD_LIMIT", 0.01)  # the close waits no longer
    here = await opened(tmp_path)
    go_on = asyncio.Event()

    async def slow(*args: Any) -> str:
        await go_on.wait()
        return "t"

    monkeypatch.setattr(here.fake, "send", slow)
    sending = asyncio.create_task(here.send("go"))
    async with asyncio.timeout(5):
        while not here.folders.turns:
            await asyncio.sleep(0.001)
    await here.core.close(here.info.session_id)
    go_on.set()
    await asyncio.gather(sending, return_exceptions=True)
    assert [turn.state for turn in here.folders.turns] == ["dropped"]


@scenario
async def test_a_turn_that_never_started_is_said_not_looked_at_when_the_stream_ends(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    here = await opened(tmp_path)
    here.fake.script(Hang())
    await here.send("go")
    await here.stream.until("turn.started")

    async def queued(*args: Any) -> str:
        return "queued"  # a turn that the runtime has not said to run

    monkeypatch.setattr(here.fake, "send", queued)
    await here.send("and then", "m2")
    await here.core.close(here.info.session_id)
    await here.stream.task
    notices = noticed(here.stream.seen, "turn-files")
    looked = {notice.turn_id: notice.data["looked"] for notice in notices}
    assert looked["queued"] == "none" and len(looked) == 2


@scenario
async def test_a_message_to_a_running_turn_begins_no_look(tmp_path: Path) -> None:
    here = await opened(tmp_path)
    here.fake.script(Hang())
    await here.send("go")
    await here.stream.until("turn.started")
    await here.send("and this", "m2")
    assert len(here.folders.turns) == 1
    await here.core.interrupt(here.info.session_id)
    (notice,) = await here.told()
    assert notice.turn_id == of(here.stream.seen, "turn.ended")[0].turn_id


@scenario
async def test_a_held_message_has_its_own_look(tmp_path: Path) -> None:
    here = await opened(tmp_path)
    here.fake.script(Say("one"))
    here.fake.script(Say("two"))
    await here.send("go")
    await here.send("then this", "m2", after_turn=True)
    notices = await here.told(2)
    ends = [end.turn_id for end in of(here.stream.seen, "turn.ended")]
    assert [notice.turn_id for notice in notices] == ends
    assert [turn.after for turn in here.folders.turns] == [0, 1]


@scenario
async def test_a_turns_end_that_is_told_twice_is_said_once(tmp_path: Path) -> None:
    here = await opened(tmp_path)
    for kind, data in (("turn.started", {}), ("turn.ended", {"status": "completed"})):
        emit(here.core, here.fake, here.info, kind, turn_id="t", data=data)
    emit(
        here.core,
        here.fake,
        here.info,
        "turn.ended",
        turn_id="t",
        data={"status": "completed"},
    )
    emit(here.core, here.fake, here.info, "turn.started", turn_id="t")
    await here.stream.until("turn.started", 2)
    (notice,) = await here.told()
    assert notice.turn_id == "t" and len(here.folders.turns) == 1


@scenario
async def test_a_turn_that_ends_before_its_message_is_answered_keeps_its_look(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    here = await opened(tmp_path)

    async def quick(*args: Any) -> str:
        done = {"status": "completed"}
        emit(here.core, here.fake, here.info, "turn.ended", turn_id="t", data=done)
        await here.stream.until("turn.ended")
        return "t"

    monkeypatch.setattr(here.fake, "send", quick)
    await here.send("go")
    (notice,) = await here.told()
    assert notice.data == {"code": "turn-files", **FOUND}
    (turn,) = here.folders.turns
    assert turn.state == "ended" and turn.after == 0


@scenario
async def test_a_turn_left_open_by_a_service_that_stopped_was_not_looked_at(
    tmp_path: Path,
) -> None:
    log = MemoryLog()

    async def logs(*args: Any) -> MemoryLog:
        return log

    before = await opened(tmp_path, logs=logs)
    before.fake.script(Hang())
    await before.send("go")
    turn = await before.stream.until("turn.started")
    fake = FakeAdapter()
    fake._native.update(before.fake._native)
    after = Core({"fake": fake}, logs=logs, folders=Folders(fake))
    info = await after.resume(
        "fake",
        before.info.native_id,
        spec(tmp_path),
        secrets(),
        session_id=before.info.session_id,
        after_seq=1000,
    )
    stream = Listening(after.events(info.session_id))
    await stream.until("notice")
    (notice,) = noticed(stream.seen, "turn-files")
    assert notice.turn_id == turn.turn_id
    assert notice.data == {"code": "turn-files", "looked": "none"}
    await before.core.close(before.info.session_id)
    await after.close(info.session_id)


# What the service finds --------------------------------------------------------------


class Watched:
    """A lab's project with a watcher that looks only when it is asked to, and the
    wall clock of :class:`Wall`."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.wall = Wall()
        monkeypatch.setattr(watcher_module, "times_of", self.wall.times_of)
        monkeypatch.setattr(watcher_module, "REST_SECONDS", 0.01)
        self.lab = Lab(tmp_path)
        self.folder = self.lab.folder
        self.watcher = self.watch(self.lab.project)

    def watch(self, project: Any) -> Watcher:
        project.watcher = Watcher(
            project.store,
            project.uuid,
            keep_out=(self.lab.data,),
            clock=Clock(),
            wall=self.wall,
        )
        project.watcher.look()
        self.wall.tick()
        return project.watcher  # type: ignore[no-any-return]

    def session(self, session_id: str = "s1", uuid: str | None = None) -> SessionInfo:
        when = datetime(2026, 1, 1, tzinfo=UTC)
        return SessionInfo(
            session_id=session_id,
            run_id="run-1",
            provider="fake",
            native_id="n",
            project=ResourceRef(uri=f"isd://{uuid or self.lab.project.uuid}/"),
            title=None,
            created_at=when,
            updated_at=when,
            state="idle",
            resumable=True,
        )


@pytest.fixture
def watched(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Watched]:
    one = Watched(tmp_path, monkeypatch)
    yield one
    one.lab.projects.close()  # stops the watchers


async def ends(turn: Any) -> Json:
    found = turn.ended()
    return found if isinstance(found, dict) else await found


def test_a_turn_of_a_watched_project_lists_what_changed(watched: Watched) -> None:
    async def run() -> Json:
        folders = AgentFolders(watched.lab.projects)
        turn = folders.turn(watched.session(), watched.folder)
        pin = put(watched.wall, watched.folder / "results" / "a.csv")
        watched.wall.tick()
        found = await ends(turn)
        uri = f"isd://{watched.lab.project.uuid}/file/results%2Fa.csv?v={pin}"
        assert found == {
            "looked": "all",
            "files": [{"path": "results/a.csv", "ref": uri}],
            "more_files": 0,
            "other_sessions": False,
        }
        assert not folders.running
        return found

    asyncio.run(run())


def test_what_is_written_before_the_look_runs_and_after_the_end_is_not_listed(
    watched: Watched,
) -> None:
    async def run() -> None:
        turn = AgentFolders(watched.lab.projects).turn(
            watched.session(), watched.folder
        )
        watched.wall.tick()
        found = turn.ended()
        assert not isinstance(found, dict)
        put(watched.wall, watched.folder / "after.txt")
        assert (await found)["files"] == []

    asyncio.run(run())


def test_only_so_many_files_are_listed_and_the_rest_counted(watched: Watched) -> None:
    async def run() -> None:
        turn = AgentFolders(watched.lab.projects).turn(
            watched.session(), watched.folder
        )
        for number in range(REVISION_REF_CAP + 5):
            put(watched.wall, watched.folder / f"{number:03}.txt")
        watched.wall.tick()
        found = await ends(turn)
        assert [one["path"] for one in found["files"]] == [
            f"{number:03}.txt" for number in range(REVISION_REF_CAP)
        ]
        assert (found["looked"], found["more_files"]) == ("all", 5)

    asyncio.run(run())


def turn_of(watched: Watched, change: Callable[[], None]) -> Json:
    """The notice of a turn that does ``change``, after a look of its own."""

    async def run() -> Json:
        turn = AgentFolders(watched.lab.projects).turn(
            watched.session(), watched.folder
        )
        watched.wall.tick()
        watched.watcher.look()
        change()
        watched.wall.said[watched.folder] = watched.wall.tick()
        return await ends(turn)

    return asyncio.run(run())


def named(found: Json) -> list[tuple[str, str]]:
    """Each file that the notice names, and what it says of it."""
    said = {True: "new", False: "written over", None: "not said"}
    return [
        (
            one["path"],
            "deleted" if one["ref"].endswith("?v=absent") else said[one.get("new")],
        )
        for one in found["files"]
    ]


def test_the_deleted_are_named_first_then_what_is_not_new(watched: Watched) -> None:
    wall, folder = watched.wall, watched.folder
    for name in ("b-raw.csv", "d-raw.csv", "f-old.csv", "h-old.csv"):
        put(wall, folder / name, "before")
    watched.watcher.look()
    wall.tick()

    def change() -> None:
        for name in ("a-fold.csv", "e-fold.csv", "d-raw.csv", "b-raw.csv"):
            put(wall, folder / name, "after")
        (folder / "h-old.csv").unlink()
        (folder / "f-old.csv").unlink()

    assert named(turn_of(watched, change)) == [
        ("f-old.csv", "deleted"),
        ("h-old.csv", "deleted"),
        ("b-raw.csv", "written over"),
        ("d-raw.csv", "written over"),
        ("a-fold.csv", "new"),
        ("e-fold.csv", "new"),
    ]


def test_of_more_than_are_named_it_is_new_files_that_are_left_out(
    watched: Watched,
) -> None:
    wall, folder = watched.wall, watched.folder
    for name in ("y-raw.csv", "z-old.csv"):
        put(wall, folder / name, "before")
    watched.watcher.look()
    wall.tick()

    def change() -> None:
        for number in range(REVISION_REF_CAP + 5):
            put(wall, folder / f"{number:03}.txt")
        put(wall, folder / "y-raw.csv", "after")
        (folder / "z-old.csv").unlink()

    found = turn_of(watched, change)
    assert named(found) == [
        ("z-old.csv", "deleted"),
        ("y-raw.csv", "written over"),
        *[(f"{number:03}.txt", "new") for number in range(REVISION_REF_CAP - 2)],
    ]
    assert (found["looked"], found["more_files"]) == ("all", 7)


def test_more_deletions_than_are_named_leave_room_for_nothing_else(
    watched: Watched,
) -> None:
    wall, folder = watched.wall, watched.folder
    old = [f"old-{number:03}.csv" for number in range(REVISION_REF_CAP + 3)]
    for name in old:
        put(wall, folder / name)
    watched.watcher.look()
    wall.tick()

    def change() -> None:
        put(wall, folder / "a-fold.csv")
        for name in old:
            (folder / name).unlink()

    found = turn_of(watched, change)
    assert named(found) == [(name, "deleted") for name in old[:REVISION_REF_CAP]]
    assert found["more_files"] == 4


@pytest.mark.parametrize("why", ["no watcher", "stopped", "not held", "unknown"])
def test_where_no_watcher_runs_nothing_was_looked_at(
    watched: Watched, why: str
) -> None:
    session = watched.session()
    if why == "no watcher":
        watched.lab.project.watcher = None
    elif why == "stopped":
        watched.watcher.stop()
    elif why == "not held":
        watched.lab.projects.close()
    else:
        session = watched.session(uuid="00000000-0000-4000-8000-000000000000")
    folders = AgentFolders(watched.lab.projects)
    turn = folders.turn(session, watched.folder)
    assert turn.ended() == {"looked": "none"}  # at once
    assert turn.so_far() == {"looked": "none"}


def test_a_session_that_works_outside_the_folder_is_partly_looked_at(
    watched: Watched, tmp_path: Path
) -> None:
    async def run() -> None:
        folders = AgentFolders(watched.lab.projects)
        inside = folders.turn(watched.session(), watched.folder / "sub")
        outside = folders.turn(watched.session(), tmp_path)
        watched.wall.tick()
        assert (await ends(inside))["looked"] == "all"
        assert (await ends(outside))["looked"] == "part"

    asyncio.run(run())


@pytest.mark.parametrize(
    ("second", "meanwhile", "shared"),
    [
        ("s2", True, True),
        ("s1", True, False),
        ("s2", False, False),
    ],
)
def test_another_sessions_turn_in_the_project_meanwhile_is_said(
    watched: Watched, second: str, meanwhile: bool, shared: bool
) -> None:
    async def run() -> None:
        folders = AgentFolders(watched.lab.projects)
        first = folders.turn(watched.session("s1"), watched.folder)
        if not meanwhile:
            early = await ends(first)
        other = folders.turn(watched.session(second), watched.folder)
        watched.wall.tick()
        late = await ends(other)
        if meanwhile:
            early = await ends(first)
        assert (early["other_sessions"], late["other_sessions"]) == (shared, shared)

    asyncio.run(run())


def test_a_session_of_another_project_and_a_refused_message_are_not_meanwhile(
    watched: Watched, tmp_path: Path
) -> None:
    async def run() -> None:
        (tmp_path / "more").mkdir()
        more = watched.lab.projects.create("More", tmp_path / "more")
        watched.watch(more)
        folders = AgentFolders(watched.lab.projects)
        turn = folders.turn(watched.session("s1"), watched.folder)
        folders.turn(watched.session("s2", more.uuid), more.folder)
        folders.turn(watched.session("s3"), watched.folder).drop()
        watched.wall.tick()
        assert (await ends(turn))["other_sessions"] is False
        assert len(folders.running) == 1  # the other project's

    asyncio.run(run())


def test_the_notice_says_which_files_are_new_where_that_can_be_told(
    watched: Watched,
) -> None:
    wall, folder = watched.wall, watched.folder
    put(wall, folder / "raw.csv", "raw")
    put(wall, folder / "old.txt")
    watched.watcher.look()
    wall.tick()

    async def run() -> None:
        turn = AgentFolders(watched.lab.projects).turn(watched.session(), folder)
        put(wall, folder / "early.txt")  # there at the first look of the turn
        wall.tick()
        watched.watcher.look()
        put(wall, folder / "raw.csv", "written over")
        put(wall, folder / "fold.csv")
        (folder / "old.txt").unlink()
        wall.said[folder] = wall.tick()
        files = (await ends(turn))["files"]
        assert [(one["path"], one.get("new", "not said")) for one in files] == [
            ("old.txt", "not said"),
            ("early.txt", "not said"),
            ("raw.csv", False),
            ("fold.csv", True),
        ]
        assert all(set(one) <= {"path", "ref", "new"} for one in files)

    asyncio.run(run())


def test_a_turn_that_is_given_up_is_no_longer_running(watched: Watched) -> None:
    folders = AgentFolders(watched.lab.projects)
    turn = folders.turn(watched.session(), watched.folder)
    assert turn.so_far() == {"looked": "none"}  # nothing was looked at yet
    assert not folders.running


def test_the_list_of_projects_is_not_read_on_the_loop(
    watched: Watched, monkeypatch: pytest.MonkeyPatch
) -> None:
    def reads(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("the list of projects is a database")

    monkeypatch.setattr(watched.lab.projects.registry, "_connect", reads)

    async def run() -> None:
        turn = AgentFolders(watched.lab.projects).turn(
            watched.session(), watched.folder
        )
        watched.wall.tick()
        assert (await ends(turn))["looked"] == "all"

    asyncio.run(run())
    monkeypatch.undo()  # to close the projects


def test_a_look_that_does_not_come_to_an_end_is_not_waited_for(
    watched: Watched, monkeypatch: pytest.MonkeyPatch
) -> None:
    held, gave_up = threading.Event(), []
    look = watched.watcher.look

    def stuck() -> Any:
        if not held.wait(5):
            gave_up.append(True)
        return look()

    monkeypatch.setattr(watched.watcher, "look", stuck)

    async def run() -> None:
        folders = AgentFolders(watched.lab.projects, limit=0)
        turn = folders.turn(watched.session(), watched.folder)
        put(watched.wall, watched.folder / "a.txt")
        look()
        found = await ends(turn)
        assert found["looked"] == "part"
        assert [one["path"] for one in found["files"]] == ["a.txt"]

    try:
        asyncio.run(run())
        assert not gave_up  # nor does the end of the service's loop wait for it
    finally:
        held.set()


# The whole of it ---------------------------------------------------------------------


@scenario
async def test_a_codex_sessions_turn_says_what_changed_in_the_project(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Through the service's own parts, over the stand-in ``codex``: the folder is
    looked at, the record holds what was found, and the revision names the session."""
    (tmp_path / "watched").mkdir()
    watched = Watched(tmp_path / "watched", monkeypatch)
    lab = watched.lab
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(lab.data))
    fake = FakeCodex(tmp_path / "codex")
    registry = lab.projects.registry
    settings = SettingsStore(registry)

    def forgets(uuid: str) -> int | None:
        entry = registry.by_uuid(uuid)
        return None if entry is None or entry.forgotten else entry.forgets

    parts = agent_parts(
        lab.projects,
        settings,
        TokenService("http://127.0.0.1:4100", settings.snapshot, forgets),
        secrets=[],
        environment=lambda: dict(fake.environment),
        codex=lambda host: CodexAdapter(
            host,
            executable=Path(sys.executable),
            launch_prefix=(str(FAKE_CODEX),),
            temp_root=tmp_path / "tmp",
        ),
    )
    try:
        ask = StartSession.model_validate(
            {"request_id": "r1", "provider": "codex", "preset": "ask"}
        )
        info = await parts.launcher.start(lab.ref, ask)
        stream = Stream(parts.launcher.core, info.session_id)  # type: ignore[arg-type]
        notes = watched.folder / "notes.md"
        change = {"path": str(notes), "kind": {"type": "add"}, "diff": "# Notes\n"}
        fake.play({"ask": "file-change", "changes": [change]}, {"say": "Written."})
        core = parts.launcher.core
        said = UserTurn(message_id="m1", text="Start a file of notes.")
        await core.send(info.session_id, said)
        asked = await stream.kind("approval.requested")
        pin = put(watched.wall, notes, "# Notes\n")  # which the stand-in does not
        allow = ApprovalReply(
            approval_id=asked.data["approval_id"], option="allow-once"
        )
        await core.reply(info.session_id, allow, actor=PERSON)
        notice = await stream.until(
            lambda e: e.kind == "notice" and e.data["code"] == "turn-files"
        )
        uri = f"isd://{lab.project.uuid}/file/notes.md?v={pin}"
        assert notice.data == {
            "code": "turn-files",
            "looked": "all",
            "files": [{"path": "notes.md", "ref": uri}],
            "more_files": 0,
            "other_sessions": False,
        }
        assert recorded(lab.project)[0].actor == {"kind": "studio"}
        await parts.launcher.close(info.session_id)
        (log,) = (watched.folder / ".isd" / "runs").glob("*/events.jsonl")
        kept = [json.loads(line) for line in log.read_text("utf-8").splitlines()]
        assert [e for e in kept if e.get("data", {}).get("code") == "turn-files"]
    finally:
        await parts.launcher.shutdown()
        cleanup(fake)
        lab.projects.close()
