import secrets
from collections.abc import Iterator
from pathlib import Path

import pytest


@pytest.fixture(autouse=True)
def private_data_directory(
    tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
) -> Path:
    """Keep every test, and every service it starts, out of the real data folder.

    Services started by a test inherit this folder and record their secret there, so
    the SDK, CLI and MCP server in the test find it as they would on a user's computer.
    """
    data = tmp_path_factory.mktemp("studio-data")
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(data))
    return data


@pytest.fixture
def launch_secret() -> str:
    """A secret for a service a test starts, as the desktop shell would send it."""
    return secrets.token_hex(32)


CODEX_TEST_MODULES = "test_agent_bridge_codex"


def _is_codex_module(name: str) -> bool:
    return name.startswith(CODEX_TEST_MODULES)


@pytest.fixture(scope="session", autouse=True)
def codex_run_has_a_home_of_its_own(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> Iterator[None]:
    """A test run that includes a test of the Codex adapter has a stand-in home throughout.

    ``HOME``, ``USERPROFILE`` and ``CODEX_HOME`` are folders of the tests from the run's
    first test to its last, not for the length of each Codex test: a fixture of a wider
    scope, or a thread that a test left behind and that runs after it, would otherwise have
    the runner's. The review of pull request 174 found both starting a program with the
    runner's home.
    """
    from agent_bridge_codex_support import HOME_VARIABLES

    names = {
        getattr(getattr(item, "module", None), "__name__", "")
        for item in request.session.items
    }
    if not any(_is_codex_module(name) for name in names):
        yield
        return
    home = tmp_path_factory.mktemp("process-home")
    with pytest.MonkeyPatch.context() as patch:
        for name in HOME_VARIABLES:
            patch.setenv(name, str(home))
        yield


@pytest.fixture(autouse=True)
def codex_tests_start_only_the_fake(
    request: pytest.FixtureRequest,
    tmp_path_factory: pytest.TempPathFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The tests of the Codex adapter can neither find nor start a program of the runner's.

    Every route by which this interpreter starts a program checks it first
    (``refuse_other_starts``, which lists the routes): the test interpreter, a file under the
    tests' temporary folder, or one of the two system tools the process layer reads the
    process table with. The real ``codex`` on a developer's ``PATH`` or in an installer's
    folder is none of those, so a test that would run it fails instead. A child of the test
    interpreter is not checked; it has the stand-in home of ``codex_run_has_a_home_of_its_own``
    and nothing more. The review of pull request 174 saw a test run the real ``codex`` under
    a deliberate break, writing into the home it was given.

    It applies to the test modules whose names begin ``test_agent_bridge_codex``.
    """
    if not _is_codex_module(request.module.__name__):
        return
    from agent_bridge_codex_support import refuse_other_starts

    refuse_other_starts(monkeypatch, tmp_path_factory.getbasetemp())
