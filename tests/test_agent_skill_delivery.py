"""Studio's skills reach a session (ADR 0022): what the launcher puts into the session's
spec, and what a Codex session tells Codex, with the fake adapter and the stand-in
``codex``. The folder that the service writes is in ``test_agent_skill_folder``."""

import asyncio
import errno
import logging
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FakeCodex, cleanup, opened
from agent_bridge_contract import Stream, secrets, spec, turn
from agent_bridge_process_support import scenario
from test_agent_bridge_codex_host import Service as CodexService
from test_agent_event_log import Lab
from test_agent_launcher import Service as FakeService
from test_agent_launcher import settled
from test_agent_skill_folder import contents

from isd_agent_bridge import AdapterError, BridgeEvent, ExecutionPolicy, SessionSpec
from isd_agent_bridge.codex import session as session_module
from isd_studio import agent_skills

SKILLS = Path(__file__).resolve().parents[1] / "src" / "isd_studio" / "skills"
SHIPPED_SKILL = "isd-find-project-data-and-results"


# ---- what the launcher puts into the spec ----------------------------------------


def not_loaded(events: list[BridgeEvent]) -> list[BridgeEvent]:
    return [e for e in events if e.data.get("code") == "skills-not-loaded"]


async def told(service: FakeService, session_id: str) -> list[BridgeEvent]:
    """The events that say a session has no skills; it is closed first."""
    await service.launcher.close(session_id)
    return not_loaded([event async for event in service.core.events(session_id)])


@scenario
async def test_a_start_a_resume_and_a_fork_are_given_the_skills(
    tmp_path: Path,
) -> None:
    asked: list[threading.Thread] = []

    def skills() -> list[Path]:
        asked.append(threading.current_thread())
        return [tmp_path / f"skills-{len(asked)}"]

    service = FakeService(Lab(tmp_path), skills=skills)
    info = await service.start()
    await service.launcher.close(info.session_id)
    await service.resume(info.session_id)
    await service.fork(info.session_id)
    assert [s.skill_folders for s in service.runtime.started] == [
        [tmp_path / f"skills-{n}"] for n in (1, 2, 3)
    ]
    assert threading.current_thread() not in asked  # it may block
    await service.launcher.shutdown()


@scenario
async def test_skills_that_cannot_be_had_keep_no_session_from_starting(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    def skills() -> list[Path]:
        raise OSError(errno.ENOSPC, "full", str(tmp_path))

    service = FakeService(Lab(tmp_path), skills=skills)
    with caplog.at_level(logging.WARNING):
        info = await service.start()
    assert info.state == "idle" and service.runtime.started[-1].skill_folders == []
    assert "Studio's skills could not be made ready: OSError ENOSPC" in caplog.text
    assert str(tmp_path) not in caplog.text
    (notice,) = await told(service, info.session_id)
    assert notice.kind == "notice"
    assert notice.data == {
        "code": "skills-not-loaded",
        "message": (
            "Studio could not make its skills ready, "
            "so this session goes on without them."
        ),
    }
    # a resume and a fork say it too: each is a start of a runtime without them
    await service.resume(info.session_id)
    fork = await service.fork(info.session_id)
    assert len(await told(service, fork.session_id)) == 1
    assert len(await told(service, info.session_id)) == 2
    await service.launcher.shutdown()


@scenario
async def test_a_session_with_its_skills_says_nothing_of_them(tmp_path: Path) -> None:
    service = FakeService(Lab(tmp_path), skills=list)  # none to give is no fault
    info = await service.start()
    assert not await told(service, info.session_id)
    await service.launcher.shutdown()


@scenario
async def test_a_start_that_is_withdrawn_while_the_skills_are_made_stays_withdrawn(
    tmp_path: Path,
) -> None:
    making, made = threading.Event(), threading.Event()

    def skills() -> list[Path]:
        making.set()
        made.wait(30)
        return []

    service = FakeService(Lab(tmp_path), skills=skills)
    start = asyncio.create_task(service.start())
    await settled(making.is_set)
    await service.launcher.withdraw_start(service.lab.ref, "r1")
    made.set()
    with pytest.raises(AdapterError):
        await start
    service.nothing_is_left()
    await service.launcher.shutdown()


# ---- what a Codex session tells Codex --------------------------------------------


@pytest.fixture
def fakes() -> Iterator[list[FakeCodex]]:
    made: list[FakeCodex] = []
    yield made
    for fake in made:
        cleanup(fake)


def with_skills(tmp_path: Path, *folders: str) -> SessionSpec:
    return spec(tmp_path).model_copy(
        update={"skill_folders": [tmp_path / folder for folder in folders]}
    )


def asked(fake: FakeCodex) -> list[str]:
    return [entry["method"] for entry in fake.log() if entry.get("event") == "received"]


async def everything(stream: Stream) -> list[BridgeEvent]:
    """All the events of a session that was closed."""
    async with asyncio.timeout(10):
        while not stream.ended:
            await asyncio.sleep(0.001)
    return stream.seen


async def a_turn(adapter: Any, stream: Stream, session_id: str, n: int) -> None:
    await adapter.send(session_id, turn(f"m{n}"))
    await stream.whole_turn()


async def another_process(adapter: Any, session_id: str) -> None:
    """A change of preset ends the process; the next message starts another."""
    policy = ExecutionPolicy(preset="read-only", network="off")
    await adapter.configure(session_id, policy=policy)


@scenario
async def test_a_session_names_the_folders_before_it_opens_its_thread(
    tmp_path: Path, fakes: list[FakeCodex]
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, session=with_skills(tmp_path, "one", "two")
    )
    fakes.append(fake)
    methods = asked(fake)
    wanted = ["initialize", "skills/extraRoots/set", "config/read", "thread/start"]
    assert sorted(wanted, key=methods.index) == wanted
    (given,) = fake.received("skills/extraRoots/set")
    assert given == {"extraRoots": [str(tmp_path / "one"), str(tmp_path / "two")]}
    await a_turn(adapter, stream, info.session_id, 1)
    await adapter.close(info.session_id)
    assert not not_loaded(await everything(stream))


@scenario
async def test_a_session_without_folders_says_nothing_to_codex(
    tmp_path: Path, fakes: list[FakeCodex]
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    fakes.append(fake)
    await adapter.close(info.session_id)
    assert not fake.received("skills/extraRoots/set")
    assert not not_loaded(await everything(stream))


@scenario
async def test_every_process_of_a_session_is_told_the_folders(
    tmp_path: Path, fakes: list[FakeCodex]
) -> None:
    given = with_skills(tmp_path, "one")
    fake, adapter, info, stream = await opened(tmp_path, session=given)
    fakes.append(fake)
    await a_turn(adapter, stream, info.session_id, 1)
    await another_process(adapter, info.session_id)
    await a_turn(adapter, stream, info.session_id, 2)
    assert len(fake.received("skills/extraRoots/set")) == 2
    await adapter.close(info.session_id)
    resumed = await adapter.resume(info.native_id, given, secrets())
    forked = await adapter.fork(info.native_id, given, secrets())
    assert len(fake.received("skills/extraRoots/set")) == 4
    methods = asked(fake)
    for opening in ("thread/resume", "thread/fork"):
        at = methods.index(opening)
        assert "skills/extraRoots/set" in methods[at - 3 : at]
    await adapter.close(resumed.session_id)
    await adapter.close(forked.session_id)


NOT_KNOWN = {"FAKE_CODEX_NO_SKILLS": "1"}  # a Codex from before the method
SILENT = {"FAKE_CODEX_NEVER": "skills/extraRoots/set"}


@scenario
@pytest.mark.parametrize(
    ("first", "later", "why"),
    [
        (NOT_KNOWN, {}, "error -32600"),  # and the next process says it again
        ({}, NOT_KNOWN, "error -32600"),  # only a later process
        (SILENT, {}, "no answer"),
    ],
    ids=["from-the-start", "at-a-restart", "no-answer"],
)
async def test_a_codex_that_does_not_take_the_folders_goes_on_and_says_so_once(
    tmp_path: Path,
    fakes: list[FakeCodex],
    monkeypatch: pytest.MonkeyPatch,
    first: dict[str, str],
    later: dict[str, str],
    why: str,
) -> None:
    if why == "no answer":
        monkeypatch.setattr(session_module, "SKILLS_TIMEOUT", 0.2)
    before = time.monotonic()
    fake, adapter, info, stream = await opened(
        tmp_path, session=with_skills(tmp_path, "one"), environment=dict(first)
    )
    fakes.append(fake)
    assert time.monotonic() - before < 30  # not the minute of any other request
    assert info.state == "idle" and fake.received("thread/start")
    await a_turn(adapter, stream, info.session_id, 1)
    fake.environment.update(later)  # the next process
    await another_process(adapter, info.session_id)
    await a_turn(adapter, stream, info.session_id, 2)
    assert len(fake.received("skills/extraRoots/set")) == 2
    await adapter.close(info.session_id)
    (notice,) = not_loaded(await everything(stream))
    assert notice.kind == "notice"
    assert notice.data == {
        "code": "skills-not-loaded",
        "message": (
            "Codex did not take Studio's skills, so this session goes on without them."
        ),
    }
    assert notice.raw == [
        {"adapter": "codex", "event": "skills-not-loaded", "why": why}
    ]


@scenario
@pytest.mark.parametrize(
    "how",
    [
        {"FAKE_CODEX_DIE_ON": "skills/extraRoots/set"},
        # silent about the skills, and gone by the next request
        {**SILENT, "FAKE_CODEX_DIE_ON": "config/read"},
    ],
    ids=["at-the-request", "after-no-answer"],
)
async def test_a_codex_that_dies_over_the_skills_is_reported_as_dead(
    tmp_path: Path,
    fakes: list[FakeCodex],
    monkeypatch: pytest.MonkeyPatch,
    how: dict[str, str],
) -> None:
    monkeypatch.setattr(session_module, "SKILLS_TIMEOUT", 0.2)
    fake, adapter, info, stream = await opened(
        tmp_path, session=with_skills(tmp_path, "one")
    )
    fakes.append(fake)
    await a_turn(adapter, stream, info.session_id, 1)
    fake.environment.update(how)  # the next process
    await another_process(adapter, info.session_id)
    with pytest.raises(AdapterError, match="the Codex process ended during resume"):
        await adapter.send(info.session_id, turn("m2"))
    await adapter.close(info.session_id)
    assert not not_loaded(await everything(stream))


# ---- the service as it is put together -------------------------------------------


@pytest.fixture
def service(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Callable[[], CodexService]]:
    made: list[CodexService] = []

    def make() -> CodexService:
        made.append(CodexService(tmp_path, monkeypatch))
        return made[-1]

    yield make
    for one in made:
        cleanup(one.fake)


@scenario
async def test_a_session_that_the_service_starts_has_studios_skills(
    service: Callable[[], CodexService], monkeypatch: pytest.MonkeyPatch
) -> None:
    shipped = agent_skills.shipped()
    one = service()
    monkeypatch.setattr(agent_skills, "shipped", pytest.fail)  # read when it started
    info, _ = await one.start()
    (given,) = one.fake.received("skills/extraRoots/set")
    (folder,) = map(Path, given["extraRoots"])
    assert folder.parent == one.lab.data.resolve() / "studio-skills"
    assert contents(folder) == shipped
    assert (folder / SHIPPED_SKILL / "SKILL.md").read_bytes() == (
        SKILLS / SHIPPED_SKILL / "SKILL.md"
    ).read_bytes()
    await one.launcher.close(info.session_id)
    await one.launcher.shutdown()


@scenario
async def test_skills_that_cannot_be_read_do_not_stop_the_service(
    service: Callable[[], CodexService],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def unreadable() -> dict[str, bytes]:
        raise PermissionError(errno.EACCES, "no", "a-file-of-a-skill")

    monkeypatch.setattr(agent_skills, "shipped", unreadable)
    with caplog.at_level(logging.WARNING):
        one = service()
        info, stream = await one.start()
    assert not one.fake.received("skills/extraRoots/set")
    assert "Studio's skills could not be read: PermissionError EACCES" in caplog.text
    assert "could not be made ready: there are no skills to give" in caplog.text
    assert "a-file-of-a-skill" not in caplog.text
    await one.launcher.close(info.session_id)
    assert len(not_loaded(await everything(stream))) == 1
    await one.launcher.shutdown()
