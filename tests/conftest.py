import os
import secrets
import shutil
import sys
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, NoReturn

import pytest

_PROJECTS = "ISD_STUDIO_PROJECTS_DIR"
_DATA = "ISD_STUDIO_DATA_DIR"


@dataclass
class _Saved:
    """What the process had before ``pytest_configure``, to put back in ``pytest_unconfigure``."""

    variable: str
    environment: str | None
    folder: str
    refused: tuple[Callable[[], Path], str] | None = None


_SAVED: list[_Saved] = []
# the variable and the function, as they were before the tests
_STORE_SAVED: list[tuple[str | None, Any]] = []


def refuse_the_default_projects_folder() -> Path:
    raise AssertionError(
        "A test reached the account's own projects folder: it unset "
        "ISD_STUDIO_PROJECTS_DIR or asked for the default. Give the test a temporary "
        "folder."
    )


def refuse_the_default_data_folder() -> Path:
    raise AssertionError(
        "A test reached the real data folder: it unset ISD_STUDIO_DATA_DIR or "
        "asked for the default. Give the test a temporary folder."
    )


def refuse_the_platform_store() -> NoReturn:
    raise AssertionError(
        "A test reached the system's credential store. Give it a MemoryStore."
    )


BINDINGS = (
    "isd_studio.credentials._security",
    "isd_studio.credentials._advapi32",
    "secretstorage",
)
"""What reaches a system's store. No test here may load one."""


def pytest_sessionfinish(session: pytest.Session) -> None:
    if loaded := [name for name in BINDINGS if sys.modules.get(name) is not None]:
        print(f"\nA test loaded what reaches the system's store: {', '.join(loaded)}")
        session.exitstatus = pytest.ExitCode.TESTS_FAILED


def keep_from_the_credential_store() -> None:
    """No test reaches the system's store of credentials. The function that opens it
    raises in this process; a service that a test starts has a copy of its own, so the
    variable that makes it store nothing is set for every child (ADR 0006, section 9)."""
    from isd_studio.credentials import store

    for name in BINDINGS:
        sys.modules[name] = None  # type: ignore[assignment]  # importing it raises
    _STORE_SAVED.append((os.environ.get(store.VARIABLE), store.open_platform_store))
    os.environ[store.VARIABLE] = "none"
    store.open_platform_store = refuse_the_platform_store


def pytest_configure(config: pytest.Config) -> None:
    """Keep the whole pytest process out of the account's own folders, from its start.

    The fixture below makes a data folder and a projects folder for each test, but a fixture
    of a wider scope is made before it: ``service`` in ``test_service_secret.py`` is
    module-scoped, so the service it started inherited no ``ISD_STUDIO_PROJECTS_DIR`` and
    made its projects in the home folder, on every run. The data folder had the same gap
    in-process: a module-scoped fixture that asked for ``data_directory()`` got the real one,
    and a service it started without passing the folder would have used it.

    This hook runs before any fixture of any scope. Each variable names a folder for the whole
    process, which each test's fixture replaces for the length of the test, so a service, a
    child or a module-scoped fixture that starts first inherits it. The default projects
    folder is refused in this process from here on. A child that is given an environment built
    from scratch, not this one's, has to be given the variables too: the home folder is not
    something a test can move for a child.
    """
    from isd_studio import paths

    keep_from_the_credential_store()
    for variable, prefix in ((_PROJECTS, "projects"), (_DATA, "data")):
        folder = tempfile.mkdtemp(prefix=f"isd-studio-{prefix}-")
        _SAVED.append(_Saved(variable, os.environ.get(variable), folder))
        os.environ[variable] = folder
    # Only the projects folder's default is refused for the whole process. A module that
    # imported ``default_data_directory`` by name, as ``service_secret`` does to word an
    # error, binds whatever function is there when it is imported, and that happens after
    # this hook: it would hold the refusal for good and raise where it only names the folder.
    _SAVED[0].refused = (paths.default_projects_directory, "default_projects_directory")
    paths.default_projects_directory = refuse_the_default_projects_folder


def pytest_unconfigure(config: pytest.Config) -> None:
    from isd_studio import paths
    from isd_studio.credentials import store

    while _STORE_SAVED:
        variable, opener = _STORE_SAVED.pop()
        store.open_platform_store = opener
        if variable is None:
            os.environ.pop(store.VARIABLE, None)
        else:
            os.environ[store.VARIABLE] = variable

    while _SAVED:
        saved = _SAVED.pop()
        if saved.refused is not None:
            function, name = saved.refused
            setattr(paths, name, function)
        if saved.environment is None:
            os.environ.pop(saved.variable, None)
        else:
            os.environ[saved.variable] = saved.environment
        shutil.rmtree(saved.folder, ignore_errors=True)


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

    # A test that removes the variable fails here instead of using the account's own
    # data. Only the function in isd_studio.paths is replaced.
    monkeypatch.setattr(
        "isd_studio.paths.default_data_directory", refuse_the_default_data_folder
    )

    monkeypatch.setattr(
        "isd_studio.paths.default_projects_directory",
        refuse_the_default_projects_folder,
    )
    # Projects a test makes, or migrates, go into a folder of its own, and so do those of a
    # service the test starts, which inherits the variable. The registry's own choice, if a
    # test makes one, comes first. ``pytest_configure`` set one for the process, which a
    # fixture of a wider scope sees.
    monkeypatch.setenv(
        "ISD_STUDIO_PROJECTS_DIR", str(tmp_path_factory.mktemp("studio-projects"))
    )
    return data


@pytest.fixture
def launch_secret() -> str:
    """A secret for a service a test starts, as the desktop shell would send it."""
    return secrets.token_hex(32)


CODEX_TEST_MODULES = "test_agent_bridge_codex"


def _is_codex_module(name: str) -> bool:
    return name.startswith(CODEX_TEST_MODULES)


def _module_name(item: pytest.Item) -> str:
    return str(getattr(getattr(item, "module", None), "__name__", ""))


def _has_codex_tests(session: pytest.Session) -> bool:
    return any(_is_codex_module(_module_name(item)) for item in session.items)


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

    if not _has_codex_tests(request.session):
        yield
        return
    home = tmp_path_factory.mktemp("process-home")
    with pytest.MonkeyPatch.context() as patch:
        for name in HOME_VARIABLES:
            patch.setenv(name, str(home))
        yield


@pytest.fixture(scope="session", autouse=True)
def codex_tests_start_only_the_fake(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> Iterator[None]:
    """The tests of the Codex adapter can neither find nor start a program of the runner's.

    Every route by which this interpreter starts a program checks it first
    (``refuse_other_starts``, which lists the routes): the test interpreter, a file under the
    tests' temporary folder, or one of the two system tools the process layer reads the
    process table with. The real ``codex`` on a developer's ``PATH`` or in an installer's
    folder is none of those, so a test that would run it fails instead. It is in place for the
    whole of a run that includes such a test, and applies to what belongs to one (the hook
    below): a fixture of a wider scope and a thread that a test left behind are refused too,
    which the review of pull request 174 found they were not. Two corners stay open, which the
    support module lists: a done-callback on work in a pool whose thread other code made, and
    the teardown of a session-scoped or package-scoped fixture of a Codex module when the last
    test of the run is another module's. A child of the test interpreter
    is not checked; it has the stand-in home of ``codex_run_has_a_home_of_its_own`` and
    nothing more. The review also saw a test run the real ``codex`` under a deliberate break,
    writing into the home it was given.

    The tests of the Codex adapter are the modules whose names begin
    ``test_agent_bridge_codex``.
    """
    if not _has_codex_tests(request.session):
        yield
        return
    from agent_bridge_codex_support import refuse_other_starts

    with pytest.MonkeyPatch.context() as patch:
        refuse_other_starts(patch, tmp_path_factory.getbasetemp())
        yield


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_protocol(
    item: pytest.Item, nextitem: pytest.Item | None
) -> Iterator[None]:
    """Say that what runs for a test of the Codex adapter is that test's.

    Its setup, body and teardown, with the fixtures of every scope that are built or torn
    down there.
    """
    if not _is_codex_module(_module_name(item)):
        yield
        return
    from agent_bridge_codex_support import running_a_codex_test

    with running_a_codex_test():
        yield


@pytest.fixture(autouse=True)
def bridge_events_are_typed(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> Iterator[None]:
    """In the bridge's tests, every event made carries what its kind's model names.

    Each adapter's events pass ``payloads.check_event`` as they are made, and so does
    each the core publishes, whatever the test looks at.
    """
    if not request.module.__name__.startswith("test_agent_bridge"):
        yield
        return
    from isd_agent_bridge.codex.session import CodexSession
    from isd_agent_bridge.core import _Session as CoreSession
    from isd_agent_bridge.fake import FakeAdapter
    from isd_agent_bridge.payloads import check_event

    wrong: list[str] = []

    def checked(emit: Callable[..., Any]) -> Callable[..., Any]:
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            event = emit(*args, **kwargs)
            try:
                check_event(event)
            except ValueError as error:
                wrong.append(f"{event.kind}: {error}")
            return event

        return wrapper

    for owner, name in (
        (CodexSession, "_emit"),
        (FakeAdapter, "_emit"),
        (CoreSession, "publish"),
    ):
        monkeypatch.setattr(owner, name, checked(getattr(owner, name)))
    yield
    assert not wrong, "events that do not fit their model:\n" + "\n".join(wrong[:5])
