"""No test of the Codex adapter can start a program of the runner's, or use its home.

The review of pull request 174 broke the adapter on purpose and a test found and ran the
real ``codex``, because the fake was started with the runner's own ``PATH`` and ``HOME``.
Three things stop that now (see ``agent_bridge_codex_support``): the fake gets a ``PATH`` that
holds nothing and a ``HOME`` and ``CODEX_HOME`` of the test; the test process's own ``HOME`` is
a folder of the tests for the whole run, not for each test; and every route by which this
interpreter starts a program (``subprocess.Popen``, with ``executable=`` too, ``os.posix_spawn``
and ``posix_spawnp``, ``os.system``, the ``os.spawn*`` and ``os.exec*`` families) refuses
every program but the test interpreter, a file under the tests' folder, and the process
layer's ``ps`` and ``sysctl``, to whatever belongs to a test of the adapter, its wider
fixtures, left-behind threads and work handed to a pool included. A child of the test interpreter is not guarded (a
test below says what it has instead). These tests keep each of the three from being taken out without a
test failing (review round 2, S13).
"""

import asyncio
import os
import subprocess
import sys
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import (
    FakeCodex,
    environment_is_isolated,
    running_a_codex_test,
    start_is_allowed,
    thread_answers,
)
from agent_bridge_process_support import ON_WINDOWS

from isd_agent_bridge import RuntimeStatus
from isd_agent_bridge.codex import CodexAdapter, discovery
from isd_agent_bridge.process import RuntimeProcess
from isd_agent_bridge.process import runtime as process_runtime


def program(path: Path) -> Path:
    """A file that would start as a program: on POSIX a shebang script, executable."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\nexit 0\n")
    path.chmod(0o755)
    return path


# a name that no PATH holds: were a guard taken out, the call that uses it would find nothing to run
NO_SUCH = "isd-test-no-such-program"


def elsewhere() -> Path:
    """A program of the runner's: not the interpreter, not under the tests' folder."""
    return Path(Path(sys.executable).anchor) / "elsewhere" / "codex"


def test_the_fake_gets_a_path_and_a_home_inside_the_test_folder(tmp_path: Path) -> None:
    fake = FakeCodex(tmp_path)
    env = fake.environment
    assert environment_is_isolated(env, tmp_path)
    assert os.environ["PATH"] not in env["PATH"] or env["PATH"] == str(
        tmp_path / "empty-path"
    )
    assert list((tmp_path / "empty-path").iterdir()) == []  # nothing on its PATH
    assert env["HOME"] == str(tmp_path / "home") == env["USERPROFILE"]
    assert env["CODEX_HOME"] == str(tmp_path / "codex-home")
    # what the adapter hands to every program it starts is this environment, not the runner's
    assert fake.adapter.host.child_environment()["HOME"] == str(tmp_path / "home")


def test_the_process_itself_has_its_home_in_a_folder_of_the_tests(
    tmp_path_factory: pytest.TempPathFactory,
) -> None:
    base = tmp_path_factory.getbasetemp().resolve()
    for name in ("HOME", "USERPROFILE", "CODEX_HOME"):
        assert base in Path(os.environ[name]).resolve().parents, name
    assert (
        base in Path.home().resolve().parents
    )  # where discovery looks for ~/.local/bin


def test_a_program_outside_the_tests_is_not_allowed_to_start(
    tmp_path_factory: pytest.TempPathFactory,
) -> None:
    base = tmp_path_factory.getbasetemp()
    assert start_is_allowed(sys.executable, base)
    assert start_is_allowed(str(base / "somewhere" / "codex"), base)
    for tool in ("/bin/ps", "/usr/bin/ps", "/usr/sbin/sysctl"):
        assert start_is_allowed(tool, base), tool
    for refused in (
        elsewhere(),
        elsewhere().parent.parent / "home" / "someone" / ".local" / "bin" / "codex",
        Path("codex"),  # a name for the PATH to resolve
        Path("ps"),
        Path("sysctl"),
        Path("/opt/homebrew/bin/codex"),
        Path("/usr/local/bin/codex"),
    ):
        assert not start_is_allowed(str(refused), base), refused


def test_popen_refuses_a_program_of_the_runner_and_starts_the_interpreter() -> None:
    with pytest.raises(AssertionError, match="tried to start"):
        subprocess.Popen([str(elsewhere())])
    with pytest.raises(AssertionError, match="tried to start"):
        subprocess.run([NO_SUCH, "--version"], check=False)
    done = subprocess.run([sys.executable, "-c", "pass"], check=False)
    assert done.returncode == 0


def test_the_process_layer_cannot_start_a_program_of_the_runner(tmp_path: Path) -> None:
    async def attempt() -> None:
        await RuntimeProcess.start([str(elsewhere())], cwd=tmp_path, env={})

    with pytest.raises(AssertionError, match="tried to start"):
        asyncio.run(attempt())


@pytest.mark.skipif(ON_WINDOWS, reason="POSIX shebang programs")
def test_a_codex_found_by_any_route_of_the_search_is_not_run(tmp_path: Path) -> None:
    # The break the reviewer made: a program named codex that the search finds on the PATH, in
    # a login shell's PATH, or in a folder the installers use. Each is found (the search does
    # not start it) and none is run (reading its version does).
    on_path = program(tmp_path / "bin" / "codex")
    found = discovery.find_codex(None, {"PATH": str(on_path.parent)}, home=tmp_path)
    assert found is not None and found.how == "PATH"
    with pytest.raises(AssertionError):
        discovery.read_version(
            Path("/usr/bin/true"), {}
        )  # the system's, not the tests'
    outside = Path(sys.executable).parent.parent / "no-such-folder" / "codex"
    with pytest.raises(AssertionError):
        discovery.read_version(outside, {})


@pytest.mark.skipif(ON_WINDOWS, reason="POSIX shebang programs")
def test_an_adapter_with_no_path_set_finds_nothing_it_may_run(tmp_path: Path) -> None:
    fake = FakeCodex(tmp_path)
    adapter = CodexAdapter(
        fake.adapter.host
    )  # the product's way: nothing set in Studio

    async def status() -> RuntimeStatus:
        return await adapter.discover()

    # its PATH holds nothing, its home is empty and there is no SHELL in its environment: not
    # found; and if a codex at an absolute well-known path were found, reading its version
    # would be refused above, which fails the test rather than runs it
    result = asyncio.run(status())
    assert result.installed is False


# -- every route that starts a program (S13)

REFUSED = "tried to start"


def test_popen_refuses_a_program_given_as_executable_too() -> None:
    # Popen([interpreter, ...], executable=<program>) runs the program
    for call in (
        lambda: subprocess.Popen(
            [sys.executable, "-c", "pass"], executable=str(elsewhere())
        ),
        lambda: subprocess.Popen([sys.executable], -1, str(elsewhere())),  # positional
        lambda: subprocess.run(
            [sys.executable, "-c", "pass"], executable=str(elsewhere()), check=False
        ),
    ):
        with pytest.raises(AssertionError, match=REFUSED):
            call()
    done = subprocess.run(
        [sys.executable, "-c", "pass"], executable=sys.executable, check=False
    )
    assert done.returncode == 0


@pytest.mark.skipif(ON_WINDOWS, reason="POSIX spawn calls")
def test_posix_spawn_and_the_spawn_family_refuse_a_program_of_the_runner() -> None:
    other = str(elsewhere())
    calls: list[Callable[[], object]] = [
        lambda: os.posix_spawn(other, [other], {}),
        lambda: os.posix_spawnp(NO_SUCH, [NO_SUCH], {}),  # a name for the PATH
        lambda: os.spawnv(os.P_NOWAIT, other, [other]),
        lambda: os.spawnve(os.P_NOWAIT, other, [other], {}),
        lambda: os.spawnvp(os.P_NOWAIT, NO_SUCH, [NO_SUCH]),
        lambda: os.spawnl(os.P_NOWAIT, other, other),  # through spawnv
    ]
    for call in calls:
        with pytest.raises(AssertionError, match=REFUSED):
            call()
    argv = [sys.executable, "-c", "pass"]
    pid = os.posix_spawn(sys.executable, argv, dict(os.environ))
    assert os.waitpid(pid, 0)[1] == 0
    assert os.spawnv(os.P_WAIT, sys.executable, argv) == 0


def test_os_system_is_refused() -> None:
    with pytest.raises(AssertionError, match=REFUSED):
        os.system(f"{NO_SUCH} --version")


@pytest.mark.skipif(ON_WINDOWS, reason="fork is POSIX")
def test_a_forked_child_cannot_exec_a_program_of_the_runner() -> None:
    # in the child an exception would go on running the test there, so the guard ends it
    pid = os.fork()
    if pid == 0:  # pragma: no cover - the child
        try:
            os.execv(str(elsewhere()), [str(elsewhere())])
        finally:
            os._exit(
                1
            )  # only reached if the guard let it through and the program is absent
    _, status = os.waitpid(pid, 0)
    assert os.WIFEXITED(status) and os.WEXITSTATUS(status) == 126
    with pytest.raises(AssertionError, match=REFUSED):
        os.execv(
            str(elsewhere()), [str(elsewhere())]
        )  # in this process: an error, not a replacement


@pytest.fixture(scope="module")
def home_when_the_module_began() -> dict[str, str]:
    return {
        name: os.environ.get(name, "") for name in ("HOME", "USERPROFILE", "CODEX_HOME")
    }


def test_a_fixture_of_a_wider_scope_had_the_stand_in_home(
    home_when_the_module_began: dict[str, str],
    tmp_path_factory: pytest.TempPathFactory,
) -> None:
    base = tmp_path_factory.getbasetemp().resolve()
    for name, value in home_when_the_module_began.items():
        assert value and base in Path(value).resolve().parents, name


LEFT_BEHIND: dict[str, Any] = {}


def test_a_thread_left_by_a_test_starts_with_the_stand_in_home_for_the_next() -> None:
    release = threading.Event()
    LEFT_BEHIND["release"] = release
    LEFT_BEHIND["seen"] = seen = {}

    def later() -> None:
        release.wait(10)
        seen.update({name: os.environ.get(name) for name in ("HOME", "CODEX_HOME")})

    LEFT_BEHIND["thread"] = thread = threading.Thread(target=later, daemon=True)
    thread.start()


def test_what_the_left_thread_saw_after_its_test_was_over(
    tmp_path_factory: pytest.TempPathFactory,
) -> None:
    # runs after the test that left the thread: that test's own settings are undone by now
    LEFT_BEHIND["release"].set()
    LEFT_BEHIND["thread"].join(10)
    base = tmp_path_factory.getbasetemp().resolve()
    for name, value in LEFT_BEHIND["seen"].items():
        assert value and base in Path(value).resolve().parents, name


def test_a_child_of_the_test_interpreter_is_not_guarded_and_has_the_stand_in_home(
    tmp_path_factory: pytest.TempPathFactory,
) -> None:
    # what is left unguarded, stated so that nobody takes it for covered: the child
    # runs any code, and what it inherits is the stand-in home and nothing else
    code = (
        "import os, subprocess, sys;"
        "print(os.environ['HOME']);"
        "subprocess.run(['/usr/bin/true'], check=False); print('started')"
    )
    done = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, check=False
    )
    home, started = (
        done.stdout.split()[:2] if len(done.stdout.split()) >= 2 else ("", "")
    )
    base = tmp_path_factory.getbasetemp().resolve()
    assert base in Path(home).resolve().parents
    assert (
        started == "started" or ON_WINDOWS
    )  # the child's own subprocess call is not refused


def test_a_bare_name_is_refused_even_when_the_working_folder_is_the_tests(
    tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    # a bare name is looked up on the PATH, not in the working folder: read as a path
    # against a working folder under the tests' folder it would pass, and start the runner's
    base = tmp_path_factory.getbasetemp()
    monkeypatch.chdir(base)
    assert not start_is_allowed("codex", base)
    assert not start_is_allowed("claude", base)
    assert not start_is_allowed("ps", base)


def what_a_start_gets() -> str:
    """What the guard says to a start of a program that no PATH holds."""
    try:
        subprocess.Popen([NO_SUCH])
    except AssertionError:
        return "refused"
    except OSError:
        return "let through"  # to the system, which has no such program
    return "started"


@pytest.fixture(scope="module")
def what_a_wider_fixture_was_told() -> str:
    return what_a_start_gets()


def test_a_fixture_of_a_wider_scope_is_refused(
    what_a_wider_fixture_was_told: str,
) -> None:
    assert what_a_wider_fixture_was_told == "refused"


def left_behind_thread(release: threading.Event, seen: list[str]) -> threading.Thread:
    def later() -> None:
        release.wait(10)
        seen.append(what_a_start_gets())

    thread = threading.Thread(target=later, daemon=True)
    thread.start()
    return thread


def test_a_thread_left_by_a_test_is_refused_while_another_modules_test_runs() -> None:
    release = threading.Event()
    seen: list[str] = []
    thread = left_behind_thread(release, seen)
    with running_a_codex_test(False):  # as the hook has it for another module's test
        release.set()
        thread.join(10)
    assert seen == ["refused"]


def test_what_is_not_a_codex_tests_is_not_refused() -> None:
    # the rest of the run starts programs of its own, and so do the threads it starts
    release = threading.Event()
    seen: list[str] = []
    with running_a_codex_test(False):
        assert what_a_start_gets() == "let through"
        assert os.system(f"{NO_SUCH} 2>{os.devnull}") != 0  # the shell looked for it
        if not ON_WINDOWS:
            with pytest.raises(OSError):
                os.posix_spawn(NO_SUCH, [NO_SUCH], os.environ)
        # arguments that can be read once reach Popen whole
        words: Any = iter([sys.executable, "-c", "pass"])
        assert subprocess.run(words, check=False).returncode == 0
        thread = left_behind_thread(release, seen)
    release.set()
    thread.join(10)
    assert seen == ["let through"]


def test_a_thread_of_the_event_loop_is_refused_as_its_test_is() -> None:
    async def from_a_thread() -> str:
        return await asyncio.to_thread(what_a_start_gets)

    assert asyncio.run(from_a_thread()) == "refused"


# The process layer starts every runtime from one thread of one pool, which lives as long as
# the run: whichever test starts a runtime first makes it (the review of pull request 174)
ASKERS = pytest.mark.parametrize(
    ("made_by_codex", "asked_by_codex", "expected"),
    [(False, True, "refused"), (True, False, "let through")],
    ids=["made-by-another-test", "made-by-a-codex-test"],
)


@ASKERS
def test_the_spawner_answers_for_whoever_asked_not_for_who_made_it(
    monkeypatch: pytest.MonkeyPatch,
    made_by_codex: bool,
    asked_by_codex: bool,
    expected: str,
) -> None:
    monkeypatch.setattr(process_runtime, "_spawn_pool", None)  # this test's own
    pool = process_runtime._spawner()

    async def ask() -> str:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(pool, what_a_start_gets)

    try:
        with running_a_codex_test(made_by_codex):
            worker = pool.submit(threading.current_thread).result(10)  # made now
        with running_a_codex_test(asked_by_codex):
            assert asyncio.run(ask()) == expected
        assert thread_answers(worker) is made_by_codex  # its own answer is back
    finally:
        pool.shutdown()


@ASKERS
def test_a_thread_of_the_loop_answers_for_whoever_asked(
    made_by_codex: bool, asked_by_codex: bool, expected: str
) -> None:
    # one loop, whose default pool has one thread: made by one side, asked by the other
    pool = ThreadPoolExecutor(max_workers=1)

    async def both() -> str:
        asyncio.get_running_loop().set_default_executor(pool)
        with running_a_codex_test(made_by_codex):
            await asyncio.to_thread(int)
        with running_a_codex_test(asked_by_codex):
            return await asyncio.to_thread(what_a_start_gets)

    assert asyncio.run(both()) == expected
