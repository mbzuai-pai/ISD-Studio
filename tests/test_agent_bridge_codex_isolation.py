"""No test of the Codex adapter can start a program of the runner's, or use its home.

The review of pull request 174 broke the adapter on purpose and a test found and ran the
real ``codex``, because the fake was started with the runner's own ``PATH`` and ``HOME``.
Three things stop that now (see ``agent_bridge_codex_support``): the fake gets a ``PATH`` that
holds nothing and a ``HOME`` and ``CODEX_HOME`` of the test; the test process's own ``HOME`` is
a folder of the tests; and ``subprocess.Popen`` refuses every program but the test
interpreter, a file under the tests' folder, and the process layer's ``ps`` and ``sysctl``.
These tests keep each of the three from being taken out without a test failing.
"""

import asyncio
import os
import subprocess
import sys
from pathlib import Path

import pytest
from agent_bridge_codex_support import (
    FakeCodex,
    environment_is_isolated,
    start_is_allowed,
)
from agent_bridge_process_support import ON_WINDOWS

from isd_agent_bridge import RuntimeStatus
from isd_agent_bridge.codex import CodexAdapter, discovery
from isd_agent_bridge.process import RuntimeProcess


def program(path: Path) -> Path:
    """A file that would start as a program: on POSIX a shebang script, executable."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\nexit 0\n")
    path.chmod(0o755)
    return path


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
    assert start_is_allowed("ps", base) and start_is_allowed("sysctl", base)
    for refused in (
        elsewhere(),
        elsewhere().parent.parent / "home" / "someone" / ".local" / "bin" / "codex",
        Path("codex"),  # a name for the PATH to resolve
        Path("/opt/homebrew/bin/codex"),
        Path("/usr/local/bin/codex"),
    ):
        assert not start_is_allowed(str(refused), base), refused


def test_popen_refuses_a_program_of_the_runner_and_starts_the_interpreter() -> None:
    with pytest.raises(AssertionError, match="tried to start"):
        subprocess.Popen([str(elsewhere())])
    with pytest.raises(AssertionError, match="tried to start"):
        subprocess.run(["codex", "--version"], check=False)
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
