"""A project folder that stops answering holds up its own project and nothing else.

A folder is made to hang by having what looks into it wait: ``os.stat`` and its like,
``open`` and ``sqlite3.connect``, for paths under that folder. A drive that really hangs is
not tried here.
"""

import builtins
import io
import logging
import os
import shutil
import sqlite3
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import Future
from functools import partial
from pathlib import Path
from typing import Any, TypeVar
from urllib.parse import unquote
from uuid import uuid4

import pytest
from test_project_routes import (  # noqa: F401
    DESKTOP,
    command,
    desktop,
    only_the_routes_look,
    until,
    window,
)
from test_workspace_preview import own_folders, previews  # noqa: F401

from isd_studio import paths, preview, project_routes, runtime
from isd_studio.policy.state import SettingsStore
from isd_studio.workspace import answering
from isd_studio.workspace import projects as project_module
from isd_studio.workspace import registry as registry_module
from isd_studio.workspace.answering import Unanswered
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.projectfile import read_info
from isd_studio.workspace.projects import ProjectError, Projects
from isd_studio.workspace.registry import Registry, UnknownProject, same_folder

STUDIO = {"kind": "studio"}
SOON = 8.0  # what an unhindered call takes at most, on a busy machine

_Found = TypeVar("_Found")


class Drive:
    """Folders that stop answering: what looks into one waits until it answers again."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self._hung: dict[str, tuple[tuple[str, ...], bool]] = {}
        self._answers = threading.Event()
        self.reached = threading.Event()
        self.waiting = 0
        for module, name in (
            (os, "stat"),
            (os, "lstat"),
            (os, "open"),
            (os, "access"),
            (os, "scandir"),
            (io, "open"),
            (builtins, "open"),
            (sqlite3, "connect"),
        ):
            monkeypatch.setattr(
                module, name, self._hanging(name, getattr(module, name))
            )

    def _hanging(self, name: str, real: Callable[..., Any]) -> Callable[..., Any]:
        def call(*args: Any, **kwargs: Any) -> Any:
            if self._hung and args and not isinstance(args[0], int):
                asked = unquote(os.fsdecode(args[0]))  # a path, or a database's URI
                looking = threading.current_thread().name == "isd-look"
                for folder, (only, looks) in list(self._hung.items()):
                    if (
                        folder in asked
                        and (not only or name in only)
                        and (looking or not looks)
                    ):
                        self.waiting += 1
                        self.reached.set()
                        self._answers.wait(60)
            return real(*args, **kwargs)

        return call

    def hang(self, folder: Path, *only: str, looks: bool = False) -> None:
        """The folder stops answering; with ``only``, to those calls, and with ``looks``,
        to the looks that are made on threads of their own."""
        self._hung[str(folder)] = only, looks

    def answer(self) -> None:
        self._hung.clear()
        self._answers.set()


def begin(call: Callable[[], _Found]) -> "Future[_Found]":
    """``call`` on a thread of its own, which the test does not wait for at its end."""
    future: Future[_Found] = Future()

    def run() -> None:
        try:
            future.set_result(call())
        except BaseException as exc:  # noqa: BLE001 (the future's to raise)
            future.set_exception(exc)

    threading.Thread(target=run, daemon=True).start()
    return future


def no_hazard(folder: Path) -> list[Hazard]:
    return []


@pytest.fixture
def drive(monkeypatch: pytest.MonkeyPatch) -> Iterator[Drive]:
    made = Drive(monkeypatch)
    yield made
    made.answer()


@pytest.fixture
def work(tmp_path: Path) -> Path:
    path = tmp_path.resolve() / "work"
    path.mkdir()
    return path


@pytest.fixture
def data_dir(tmp_path: Path) -> Path:
    return tmp_path.resolve() / "data"


@pytest.fixture
def projects(data_dir: Path, drive: Drive) -> Iterator[Projects]:
    service = Projects(data_dir, port=4100, detector=no_hazard)
    yield service
    drive.answer()  # before the close, which would wait for the folder
    service.close()


@pytest.fixture
def quick(monkeypatch: pytest.MonkeyPatch) -> None:
    """Calls count as slow and stuck much sooner, and looks give up sooner."""
    monkeypatch.setattr(answering, "SLOW", 0.3)
    monkeypatch.setattr(answering, "STUCK", 1.5)
    monkeypatch.setattr(answering, "LOOK", 0.5)


def commit(project: project_module.Project) -> None:
    with project.store.transaction(STUDIO, "files.changed"):
        pass


def timed(call: Callable[[], _Found]) -> _Found:
    """What ``call`` gives, which it has to give soon."""
    return begin(call).result(SOON)


# One project stuck, the others not ----------------------------------------------------


@pytest.mark.usefixtures("quick")
def test_a_stuck_project_holds_up_no_other_and_keeps_what_it_has(
    projects: Projects, work: Path, drive: Drive
) -> None:
    alpha = projects.create("alpha", work)
    beta = projects.create("beta", work)
    drive.hang(alpha.folder)
    stuck = begin(lambda: projects.get(alpha.project_id))
    assert drive.reached.wait(SOON)

    assert timed(lambda: projects.get(beta.project_id)) is beta
    timed(lambda: commit(beta))
    assert timed(lambda: beta.store.snapshot().rev) == 1
    assert not stuck.done()

    time.sleep(answering.STUCK)  # the folder has not answered for that long now
    for asked in (
        lambda: projects.get(alpha.project_id),
        alpha.store.snapshot,  # a stream that stays open reads without ``get``
        lambda: commit(alpha),
        alpha.store.check,
    ):
        with pytest.raises(Unanswered) as refused:
            timed(asked)
        assert refused.value.code == "folder_not_answering"
        assert refused.value.retry_after > 0
        assert "does not answer" in str(refused.value)
    # nothing is closed, released or taken out of the table for it
    assert projects.live(alpha.project_id) is alpha and alpha in projects.held()
    assert alpha.lock is not None and alpha.lock.held and not alpha.store.closed

    drive.answer()
    assert stuck.result(SOON) is alpha
    commit(alpha)


def test_no_more_than_four_wait_for_a_project_whose_call_is_slow(
    projects: Projects, work: Path, drive: Drive, monkeypatch: pytest.MonkeyPatch
) -> None:
    """So one hung folder cannot take the service's threads before it counts as stuck."""
    monkeypatch.setattr(answering, "SLOW", 0.3)
    alpha = projects.create("alpha", work)
    drive.hang(alpha.folder)
    stuck = begin(lambda: projects.get(alpha.project_id))
    assert drive.reached.wait(SOON)
    time.sleep(answering.SLOW * 2)

    asking = [begin(lambda: projects.get(alpha.project_id)) for _ in range(7)]
    until(lambda: sum(one.done() for one in asking) >= 3, SOON)
    time.sleep(0.5)
    refused = [one for one in asking if one.done()]
    assert len(refused) == 3
    for one in refused:
        error = one.exception()
        assert isinstance(error, Unanswered) and error.code == "project_busy_now"
        assert "busy" in str(error)

    drive.answer()
    assert stuck.result(SOON) is alpha
    assert [one.result(SOON) for one in asking if one not in refused] == [alpha] * 4


@pytest.mark.usefixtures("quick")
def test_another_folder_is_opened_and_made_while_one_is_stuck(
    projects: Projects, work: Path, drive: Drive
) -> None:
    """Making and opening look at every listed folder, to compare them."""
    alpha = projects.create("alpha", work)
    (work / "gamma").mkdir()
    drive.hang(alpha.folder)
    beta = timed(lambda: projects.create("beta", work))
    gamma = timed(lambda: projects.open(work / "gamma"))
    assert beta.owner and gamma.owner
    assert [entry.name for entry in projects.entries()] == ["alpha", "beta", "gamma"]
    assert projects.live(alpha.project_id) is alpha  # not said to have moved


@pytest.mark.usefixtures("quick")
def test_folders_that_do_not_answer_are_compared_by_their_paths(
    work: Path, drive: Drive
) -> None:
    for name in ("alpha", "beta"):
        (work / name).mkdir()
    drive.hang(work / "alpha")
    started = time.monotonic()
    assert not same_folder(work / "alpha", work / "beta")
    assert same_folder(work / "alpha", work / "alpha")
    assert time.monotonic() - started < SOON
    asked = drive.waiting
    assert not same_folder(work / "alpha", work / "beta")
    assert drive.waiting == asked  # the look that is still out is not made twice


def test_a_look_at_a_store_does_not_wait_for_the_write_under_way(
    projects: Projects, work: Path
) -> None:
    alpha = projects.create("alpha", work)
    inside, go = threading.Event(), threading.Event()

    def write() -> None:
        with alpha.store.transaction(STUDIO, "files.changed"):
            inside.set()
            assert go.wait(60)

    writing = begin(write)
    assert inside.wait(SOON)
    try:
        assert timed(alpha.store.check) is None
    finally:
        go.set()
    writing.result(SOON)


# Ways out -----------------------------------------------------------------------------


def test_a_stuck_project_can_be_forgotten(
    projects: Projects, work: Path, drive: Drive, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(project_module, "LOOK", 0.3)
    alpha = projects.create("alpha", work)
    lock = alpha.lock
    assert lock is not None
    drive.hang(alpha.folder)
    forgotten = timed(lambda: projects.forget(alpha.project_id))
    assert forgotten.forgotten and projects.entries() == []
    assert lock.held  # its close is still under way

    drive.answer()
    until(lambda: projects.live(alpha.project_id) is None and not lock.held)


def test_a_project_forgotten_while_it_is_opened_stays_forgotten(
    projects: Projects, work: Path, drive: Drive
) -> None:
    number = projects.create("alpha", work).project_id
    folder = work / "alpha"
    projects.close()
    drive.hang(folder, "connect")
    stuck = begin(lambda: projects.get(number))
    assert drive.reached.wait(SOON)
    timed(lambda: projects.forget(number))
    drive.answer()
    with pytest.raises(UnknownProject):
        stuck.result(SOON)
    assert projects.entries() == [] and projects.held() == []


def test_a_project_forgotten_after_the_list_was_read_is_not_held(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The open has made sure that the list has it, and is not yet done."""
    number = projects.create("alpha", work).project_id
    projects.close()
    real = Projects._left_behind
    once: list[bool] = []

    def forgotten_now(self: Projects, folder: Path, name: str) -> Any:
        if not once:
            once.append(True)
            self.forget(number)
        return real(self, folder, name)

    monkeypatch.setattr(Projects, "_left_behind", forgotten_now)
    with pytest.raises(UnknownProject):
        projects.get(number)
    assert projects.entries() == [] and projects.held() == []


def test_a_stop_closes_the_others_and_names_the_stuck_one(
    projects: Projects,
    work: Path,
    drive: Drive,
    caplog: pytest.LogCaptureFixture,
) -> None:
    alpha = projects.create("alpha", work)
    beta = projects.create("beta", work)
    stuck, free = alpha.lock, beta.lock
    assert stuck is not None and free is not None
    drive.hang(alpha.folder)
    started = time.monotonic()
    with caplog.at_level(logging.WARNING):
        projects.shutdown(time.monotonic() + 2)
    assert time.monotonic() - started < SOON
    assert beta.store.closed and projects.live(beta.project_id) is None
    assert stuck.held and not free.held  # nothing is released for the stuck one
    assert f"do not answer: {alpha.folder}" in caplog.text

    drive.answer()
    until(lambda: not stuck.held)


@pytest.mark.usefixtures("quick")
def test_no_second_store_is_opened_beside_one_whose_close_is_stuck(
    projects: Projects, work: Path, drive: Drive
) -> None:
    alpha = projects.create("alpha", work)
    drive.hang(alpha.folder)
    closing = begin(projects.close)
    assert drive.reached.wait(SOON)
    assert projects.live(alpha.project_id) is None and projects.held() == []
    opening = begin(lambda: projects.get(alpha.project_id))
    time.sleep(0.5)
    assert not opening.done()  # it waits for the close
    with pytest.raises(Unanswered):  # and gives up once the folder counts as stuck
        opening.result(SOON)
    assert not closing.done()

    drive.answer()
    closing.result(SOON)
    again = projects.get(alpha.project_id)
    assert again is not alpha and again.owner


def test_a_close_closes_what_is_opened_while_it_runs(
    projects: Projects, work: Path, drive: Drive
) -> None:
    """``close`` returns with nothing held, and not before the open that was under way."""
    number = projects.create("alpha", work).project_id
    projects.close()
    drive.hang(work / "alpha", "connect")
    opening = begin(lambda: projects.get(number))
    assert drive.reached.wait(SOON)
    closing = begin(projects.close)
    time.sleep(0.3)
    assert not closing.done()
    drive.answer()
    closing.result(SOON)
    assert opening.result(SOON).store.closed and projects.held() == []


def test_what_a_stuck_open_opens_after_the_stop_is_closed_again(
    projects: Projects, work: Path, drive: Drive, data_dir: Path
) -> None:
    number = projects.create("alpha", work).project_id
    projects.close()
    drive.hang(work / "alpha", "connect")
    stuck = begin(lambda: projects.get(number))
    assert drive.reached.wait(SOON)
    timed(lambda: projects.shutdown(time.monotonic() + 0.5))
    drive.answer()
    with pytest.raises(ProjectError) as refused:
        stuck.result(SOON)
    assert refused.value.code == "studio_closing" and projects.held() == []
    again = Projects(data_dir, detector=no_hazard)
    try:
        assert again.get(number).owner  # the lock of the folder was given back
    finally:
        again.close()


# What goes on beside the requests -----------------------------------------------------


class _NoSessions:
    """What the upkeep asks of the sessions, the settings, the commands and the jobs:
    nothing has ended and nothing waits. ``kept`` is told of each project that was looked
    after."""

    def __init__(self) -> None:
        self.kept: list[str] = []
        self.closed: list[str] = []
        self.tokens = self

    def askers(self) -> set[tuple[str, str]]:
        return set()

    def keep(self, project: object) -> None:
        pass

    def standing_externals(self, project: str) -> list[str]:
        self.kept.append(project)
        return []

    def close_project(self, project: str) -> None:
        self.closed.append(project)


def test_the_upkeep_of_one_project_is_not_held_up_by_another(
    projects: Projects, work: Path, drive: Drive, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(project_routes, "_WAIT", 0.5)
    alpha = projects.create("alpha", work)
    beta = projects.create("beta", work)
    nothing = _NoSessions()
    upkeep = project_routes._Upkeep(projects, *[nothing] * 4)  # type: ignore[arg-type]
    drive.hang(alpha.folder)
    timed(upkeep.look)
    timed(upkeep.look)
    assert nothing.kept == [beta.uuid, beta.uuid]
    assert drive.waiting == 1  # one is out for the stuck project, and no second

    drive.answer()
    until(lambda: alpha.uuid in nothing.kept)


def test_the_upkeep_does_not_take_a_project_that_is_opened_anew_for_let_go(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Its external sessions would find their token files closed."""
    alpha = projects.create("alpha", work)
    nothing = _NoSessions()
    upkeep = project_routes._Upkeep(projects, *[nothing] * 4)  # type: ignore[arg-type]
    timed(upkeep.look)
    between, go = threading.Event(), threading.Event()
    reopen = Projects._open

    def held_up(self: Projects, *args: Any, **kwargs: Any) -> Any:
        between.set()
        assert go.wait(60)
        return reopen(self, *args, **kwargs)

    monkeypatch.setattr(Projects, "_open", held_up)
    monkeypatch.setattr(Projects, "_locks_in_place", staticmethod(lambda live: False))
    anew = begin(lambda: projects.get(alpha.project_id))
    assert between.wait(SOON)
    assert projects.held() == []  # closed, and not yet opened again
    timed(upkeep.look)
    go.set()
    assert anew.result(SOON) is not alpha
    timed(upkeep.look)
    assert nothing.closed == []

    projects.close()  # and one that is let go for good is told
    timed(upkeep.look)
    assert nothing.closed == [alpha.uuid]


@pytest.mark.usefixtures("quick")
def test_the_trust_of_a_folder_that_does_not_answer_is_not_known(
    projects: Projects, work: Path, drive: Drive
) -> None:
    alpha = projects.create("alpha", work)
    settings = SettingsStore(projects.registry)
    drive.hang(alpha.folder)
    trust = timed(lambda: settings.trust(alpha.uuid))
    assert trust.files is None and not trust.trusted
    assert trust.unreadable == alpha.folder


@pytest.mark.usefixtures("previews", "quick")
def test_a_preview_starts_past_a_listed_folder_that_does_not_answer(
    drive: Drive, request: pytest.FixtureRequest
) -> None:
    """It is held against the account's own folders when it is first opened."""
    data, _ = preview.check()
    own = request.getfixturevalue("own_folders") / "Projects"
    mine = own / "alpha"
    mine.mkdir(parents=True)
    listing = Projects(data, detector=no_hazard)
    number = listing.open(mine).project_id  # listed, as a list copied from elsewhere is
    listing.close()

    assert paths.default_projects_directory() == own
    drive.hang(mine)
    started = timed(partial(preview.open_projects, None))
    drive.answer()
    try:
        with pytest.raises(ProjectError) as refused:
            started.get(number)
        assert refused.value.code == "preview_own_data"
        assert started.held() == []
    finally:
        started.close()


# A comparison with no answer changes nothing ------------------------------------------


@pytest.mark.usefixtures("quick")
def test_no_copy_is_made_of_a_folder_that_does_not_answer(
    projects: Projects, work: Path, drive: Drive
) -> None:
    """Saying which project a copy is rewrites its ``project.json``."""
    alpha = projects.create("alpha", work)
    projects.close()
    copy = work / "elsewhere"
    shutil.copytree(alpha.folder, copy)
    drive.hang(copy, looks=True)
    with pytest.raises(Unanswered):
        timed(lambda: projects.open(copy))
    info = read_info(copy)
    assert info is not None and info.uuid == alpha.uuid
    assert [entry.folder for entry in projects.entries()] == [alpha.folder]
    drive.answer()
    assert projects.open(copy).uuid != alpha.uuid


@pytest.mark.usefixtures("quick")
def test_a_held_project_is_not_closed_for_want_of_an_answer(
    projects: Projects, work: Path, drive: Drive
) -> None:
    alpha = projects.create("alpha", work)
    (work / "elsewhere").mkdir()
    projects.registry.relocate(alpha.project_id, work / "elsewhere")  # another service
    drive.hang(alpha.folder, looks=True)
    with pytest.raises(Unanswered):
        timed(lambda: projects.get(alpha.project_id))
    assert projects.live(alpha.project_id) is alpha and not alpha.store.closed


def test_folders_spelled_a_case_apart_are_waited_for(
    work: Path, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One drive, so one folder or two, and which of the two says what is written."""
    there, other = work / "Proj", work / "proj"
    there.mkdir()
    if not other.exists():  # a disk that tells the two apart
        other.symlink_to(there)
    registry = Registry(data_dir)
    registry.new_project("a", str(uuid4()), there, "k7m2q9xd")
    monkeypatch.setattr(
        registry_module, "looks", lambda paths, look, **kinds: [None] * len(paths)
    )
    assert same_folder(there, other)
    assert registry.by_folder(other) is not None
    assert not same_folder(there, work / "another")  # spelled differently: two
    with pytest.raises(Unanswered):
        same_folder(there, work / "another", answer_from=(there,))


@pytest.mark.usefixtures("quick")
def test_the_wait_for_folders_spelled_a_case_apart_turns_others_away(
    work: Path, drive: Drive
) -> None:
    there, other = work / "Proj", work / "proj"
    there.mkdir()
    if not other.exists():
        other.symlink_to(there)
    drive.hang(there)
    drive.hang(other)
    waiting = begin(lambda: same_folder(there, other))
    time.sleep(answering.LOOK + answering.STUCK * 1.5)
    for path in (there, other):
        with pytest.raises(Unanswered):
            answering.folder_of(path).refuse()
    drive.answer()
    assert waiting.result(SOON)


@pytest.mark.usefixtures("quick")
@pytest.mark.parametrize("only", [(), ("open",)], ids=["all calls", "only its reading"])
def test_a_folder_whose_old_path_hangs_is_not_made_a_copy_of_itself(
    projects: Projects, work: Path, drive: Drive, only: tuple[str, ...]
) -> None:
    """A network share that came back under another name, its old path stale. With only
    the reading hung, the old path still answers a ``stat``, as from a cache."""
    old, new = work / "share", work / "again"  # neither name inside the other
    old.mkdir()
    alpha = projects.create("alpha", old)
    projects.close()
    old.rename(new)
    there = new / alpha.folder.name
    if only:  # the path is there to look at, and what is in it cannot be read
        (alpha.folder / ".isd").mkdir(parents=True)
        shutil.copyfile(
            there / ".isd" / "project.json", alpha.folder / ".isd" / "project.json"
        )
    drive.hang(old, *only)
    with pytest.raises(Unanswered) as refused:
        timed(lambda: projects.open(there))
    assert refused.value.code == "folder_not_answering"
    info = read_info(there)
    assert info is not None and info.uuid == alpha.uuid
    assert [(entry.uuid, entry.folder) for entry in projects.entries()] == [
        (alpha.uuid, alpha.folder)
    ]
    if not only:  # the way out, while the old path goes on hanging
        timed(lambda: projects.forget(alpha.project_id))
        again = timed(lambda: projects.open(there))
        assert (again.project_id, again.uuid) == (alpha.project_id, alpha.uuid)


@pytest.mark.usefixtures("quick")
def test_a_listed_folder_slow_to_compare_is_not_taken_for_another(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Slow, not dead: what is in it can be read a moment later."""
    alpha = projects.create("alpha", work)
    projects.close()
    copy = work / "elsewhere"
    shutil.copytree(alpha.folder, copy)
    real, go = registry_module._status, threading.Event()

    def slow(path: Path) -> Any:
        if path == alpha.folder:
            go.wait(60)
        return real(path)

    monkeypatch.setattr(registry_module, "_status", slow)
    try:
        with pytest.raises(Unanswered):
            timed(lambda: projects.open(copy))
        info = read_info(copy)
        assert info is not None and info.uuid == alpha.uuid
    finally:
        go.set()


@pytest.mark.usefixtures("quick")
def test_locating_past_a_hung_old_path_says_the_project_is_still_there(
    projects: Projects, work: Path, drive: Drive
) -> None:
    alpha = projects.create("alpha", work)
    projects.close()
    copy = work / "elsewhere"
    shutil.copytree(alpha.folder, copy)
    drive.hang(alpha.folder)
    with pytest.raises(ProjectError) as refused:
        timed(lambda: projects.locate(alpha.project_id, copy))
    assert refused.value.code == "still_at_its_folder"


# Between a close and the open that follows it -----------------------------------------


def _held_up(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> tuple[threading.Event, threading.Event]:
    """``Projects.<name>`` waits: the event set when it is reached, and the one to set."""
    reached, go = threading.Event(), threading.Event()
    real = getattr(Projects, name)

    def held_up(self: Projects, *args: Any, **kwargs: Any) -> Any:
        reached.set()
        assert go.wait(60)
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Projects, name, held_up)
    return reached, go


@pytest.mark.parametrize("how", ["moved", "replaced"])
def test_an_open_keeps_the_gate_of_what_it_closes_to_open_again(
    projects: Projects,
    work: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    how: str,
) -> None:
    alpha = projects.create("alpha", work)
    folder = alpha.folder
    if how == "moved":
        folder = work / "moved"
        alpha.folder.rename(folder)
    else:
        database = folder / ".isd" / "studio.sqlite3"
        projects.close()  # which leaves the database whole in its one file
        shutil.copyfile(database, tmp_path / "copy")
        alpha = projects.get(alpha.project_id)
        os.replace(tmp_path / "copy", database)
    # paused where it next asks for a gate once it has closed the project: that is where
    # the gate was free
    between, go = threading.Event(), threading.Event()
    gate_of = Projects._gate

    def paused(self: Projects, uuid: str) -> Any:
        opening_now = threading.current_thread() is not threading.main_thread()
        if opening_now and alpha.store.closed and not between.is_set():
            between.set()
            assert go.wait(60)
        return gate_of(self, uuid)

    monkeypatch.setattr(Projects, "_gate", paused)
    opening = begin(lambda: projects.open(folder))
    assert between.wait(SOON)
    assert projects.held() == [] and not projects.let_go(alpha.uuid)
    go.set()
    anew = opening.result(SOON)
    assert anew.uuid == alpha.uuid and anew is not alpha


def test_a_forget_while_a_folder_is_being_opened_stands(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    alpha = projects.create("alpha", work)
    projects.close()
    between, go = _held_up(monkeypatch, "_settle")
    opening = begin(lambda: projects.open(alpha.folder))
    assert between.wait(SOON)
    timed(lambda: projects.forget(alpha.project_id))
    go.set()
    with pytest.raises(UnknownProject):
        opening.result(SOON)
    assert projects.entries() == [] and projects.held() == []
    again = timed(lambda: projects.open(alpha.folder))  # asked for anew, it comes back
    assert again.project_id == alpha.project_id


@pytest.mark.usefixtures("quick")
def test_much_to_do_in_a_folder_is_called_busy_and_not_gone(tmp_path: Path) -> None:
    folder = answering.folder_of(tmp_path / "busy")
    go = threading.Event()
    inside: list[bool] = []

    def one() -> None:
        with folder.call():
            inside.append(True)
            go.wait(60)

    calls = [begin(one) for _ in range(answering.CROWD)]
    until(lambda: len(inside) == answering.CROWD)
    folder.refuse()  # not slow yet
    for waited, code in (
        (answering.SLOW * 1.5, "project_busy_now"),
        (answering.STUCK, "folder_not_answering"),
    ):
        time.sleep(waited)
        with pytest.raises(Unanswered) as refused:
            folder.refuse()
        assert refused.value.code == code
    go.set()
    for call in calls:
        call.result(SOON)


def test_a_late_look_at_a_project_serves_no_token_once_it_was_let_go(
    projects: Projects, work: Path
) -> None:
    alpha = projects.create("alpha", work)

    class Asks(_NoSessions):
        closes = False

        def standing_externals(self, project: str) -> list[str]:
            if self.closes:
                projects.close()  # while the thread is on its way to serve the session
            return ["s1"]

        def serves(self, session: str) -> bool:
            return False

        def serve_external(self, session: str, project: str) -> None:
            self.kept.append(session)

    nothing = Asks()
    upkeep = project_routes._Upkeep(projects, *[nothing] * 4)  # type: ignore[arg-type]
    upkeep._keep(alpha)
    assert nothing.kept == ["s1"]
    nothing.closes = True
    upkeep._keep(alpha)
    assert nothing.kept == ["s1"]


# Over HTTP ----------------------------------------------------------------------------


@pytest.mark.usefixtures("desktop", "quick")
def test_the_routes_say_503_and_when_to_ask_again(
    drive: Drive, monkeypatch: pytest.MonkeyPatch
) -> None:
    only_the_routes_look(monkeypatch)
    with window() as studio:
        number, uuid = studio.project("alpha")
        other, _ = studio.project("beta")
        externals = f"/permissions/projects/{number}/external-sessions"
        outside = studio.person("POST", externals, {})["made"]
        folder = runtime.app.state.sessions.registry.entry(number).folder
        drive.hang(folder)
        stuck = begin(
            lambda: studio.ask(DESKTOP, "GET", f"/workspace/projects/{number}/state")
        )
        assert drive.reached.wait(SOON)
        assert timed(lambda: studio.person("GET", f"/workspace/projects/{other}"))
        time.sleep(answering.STUCK)

        headers = {"Authorization": f"Bearer {DESKTOP}"}
        sent = command("workspace.label", f"isd://{uuid}/", label="Main")
        for method, path, body in (
            ("GET", "state", None),
            ("GET", "changes?after=0", None),
            ("GET", "events?after=0&lineage=aaaaaaaa", None),
            ("GET", "resources?kind=dataset", None),
            ("POST", "commands", sent),
            ("GET", "", None),  # version 1's route
            ("POST", "datasets", {"filename": "a.csv", "text": "id,seq\na,ACGU\n"}),
        ):
            url = f"/workspace/projects/{number}/{path}".rstrip("/")
            asked = partial(
                studio.client.request, method, url, json=body, headers=headers
            )
            reply = timed(asked)
            assert reply.status_code == 503, (path, reply.text)
            assert int(reply.headers["Retry-After"]) > 0, path
            assert "does not answer" in reply.text, path
        assert not stuck.done()
        # ending a session is a way out: it opens no project and is answered
        revoke = f"/permissions/projects/{number}/sessions/{outside}"
        ended = timed(partial(studio.ask, DESKTOP, "DELETE", revoke))
        assert ended[0] == 200, ended

        drive.answer()
        assert stuck.result(SOON)[0] == 200
