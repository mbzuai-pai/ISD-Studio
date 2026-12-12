import os
import secrets
from pathlib import Path
from typing import Any

import pytest


@pytest.fixture(autouse=True)
def private_data_directory(
    tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
) -> Path:
    """Keep every test, and every service it starts, out of the real data folder.

    Services started by a test inherit this folder and record their secret there, so
    the SDK, CLI and MCP server in the test find it as they would on a user's computer.

    What the guard covers: this process, through ``isd_studio.paths``. A child process has
    its own copy of that function, so the variables that decide its default folder when it
    is given no ``ISD_STUDIO_DATA_DIR`` are pointed at an empty trap too: ``XDG_DATA_HOME``
    on Linux and ``LOCALAPPDATA`` on Windows. macOS decides by ``HOME`` alone, which a test
    cannot move for a child without moving what the child itself needs, so a test that
    builds the environment of a child from scratch passes ``ISD_STUDIO_DATA_DIR`` or sets
    ``HOME``.
    """
    data = tmp_path_factory.mktemp("studio-data")
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(data))
    trap = tmp_path_factory.mktemp("trap-for-children")
    monkeypatch.setenv("XDG_DATA_HOME", str(trap))
    monkeypatch.setenv("LOCALAPPDATA", str(trap))

    def refuse() -> Path:
        raise AssertionError(
            "A test reached the real data folder: it unset ISD_STUDIO_DATA_DIR or "
            "asked for the default. Give the test a temporary folder."
        )

    # A test that removes the variable fails here instead of using the account's own
    # data. Only the function in isd_studio.paths is replaced.
    monkeypatch.setattr("isd_studio.paths.default_data_directory", refuse)
    return data


@pytest.fixture
def launch_secret() -> str:
    """A secret for a service a test starts, as the desktop shell would send it."""
    return secrets.token_hex(32)


CODEX_TEST_MODULES = "test_agent_bridge_codex"


@pytest.fixture(autouse=True)
def codex_tests_start_only_the_fake(
    request: pytest.FixtureRequest,
    tmp_path_factory: pytest.TempPathFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The tests of the Codex adapter can neither find nor start a program of the runner's.

    Every program this process starts goes through ``subprocess.Popen``, which is replaced
    here by a check (``start_is_allowed``): the test interpreter, a file under the tests'
    temporary folder, or one of the two system tools the process layer reads the process
    table with. The real ``codex`` on a developer's ``PATH`` or in an installer's folder is
    none of those, so a test that would run it fails instead. The process's own ``HOME`` is a
    folder of the tests as well. The review of pull request 174 saw a test run the real
    ``codex`` under a deliberate break, writing into the home it was given.

    It applies to the test modules whose names begin ``test_agent_bridge_codex``.
    """
    if not request.module.__name__.startswith(CODEX_TEST_MODULES):
        return
    import subprocess

    from agent_bridge_codex_support import (
        HOME_VARIABLES,
        start_is_allowed,
    )

    base = tmp_path_factory.getbasetemp()
    home = tmp_path_factory.mktemp("process-home")
    for name in HOME_VARIABLES:
        monkeypatch.setenv(name, str(home))

    real_init: Any = subprocess.Popen.__init__

    def guarded(self: Any, args: Any, *rest: Any, **options: Any) -> None:
        first = (
            args if isinstance(args, str | bytes | os.PathLike) else next(iter(args))
        )
        program = os.fsdecode(first)
        if not start_is_allowed(program, base):
            raise AssertionError(
                f"a test of the Codex adapter tried to start {program}, which is "
                "neither the test interpreter, a file under the tests' folder, "
                "nor a system tool the process layer uses"
            )
        real_init(self, args, *rest, **options)

    monkeypatch.setattr(subprocess.Popen, "__init__", guarded)
