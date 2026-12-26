"""A test never reaches the data folder of the account that runs it."""

import os
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from isd_studio import paths
from isd_studio.paths import data_directory


def test_a_test_has_a_private_data_folder(private_data_directory: Path) -> None:
    assert data_directory() == private_data_directory


def test_a_test_without_a_data_folder_fails_instead_of_using_the_real_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("ISD_STUDIO_DATA_DIR")
    with pytest.raises(AssertionError, match="real data folder"):
        data_directory()


def test_a_test_has_a_private_projects_folder(private_data_directory: Path) -> None:
    folder = paths.projects_directory()
    assert folder.is_dir() and not any(folder.iterdir())
    assert not folder.is_relative_to(Path.home() / "ISD Studio Projects")
    assert folder != private_data_directory
    # This test's own, beside its data folder, and not the one that the whole process has
    # from its start, where tests would find one another's projects.
    assert folder.parent == private_data_directory.parent


def test_a_test_without_a_projects_folder_fails_instead_of_using_the_home_folder(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("ISD_STUDIO_PROJECTS_DIR")
    with pytest.raises(AssertionError, match="projects folder"):
        paths.projects_directory()
    with pytest.raises(AssertionError, match="projects folder"):
        paths.default_projects_directory()  # called through the module, as code must


def test_the_riboloop_root_follows_the_same_guard_as_every_other_data_folder(
    private_data_directory: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_studio.providers import riboloop

    assert riboloop.data_root() == private_data_directory / "providers/riboloop"
    monkeypatch.delenv("ISD_STUDIO_DATA_DIR")
    with pytest.raises(AssertionError, match="real data folder"):
        riboloop.data_root()


@pytest.mark.skipif(
    sys.platform == "darwin",
    reason="macOS decides the default folder by HOME alone, which a test cannot move for "
    "a child without moving what the child itself needs",
)
def test_a_child_that_is_given_no_data_folder_lands_in_a_trap_not_the_real_one() -> (
    None
):
    """The guard replaces a function of this process; a child of a test has its own copy."""
    environment = {k: v for k, v in os.environ.items() if k != "ISD_STUDIO_DATA_DIR"}
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from isd_studio.paths import data_directory; print(data_directory())",
        ],
        env=environment,
        capture_output=True,
        text=True,
        check=True,
    )
    trap = os.environ["LOCALAPPDATA" if sys.platform == "win32" else "XDG_DATA_HOME"]
    assert Path(result.stdout.strip()).is_relative_to(trap)


def test_the_variables_that_decide_a_childs_default_folder_point_at_an_empty_trap(
    private_data_directory: Path,
) -> None:
    for name in ("XDG_DATA_HOME", "LOCALAPPDATA"):
        trap = Path(os.environ[name])
        assert trap.is_dir() and not any(trap.iterdir())
        assert trap != private_data_directory
        assert not trap.is_relative_to(Path.home())


# What a fixture of a wider scope sees --------------------------------------------------------

# A module that a pytest session of its own runs, with this project's conftest beside it, and a
# stand-in home folder. The fixture is module-scoped, as ``service`` in test_service_secret.py
# is, so the session makes it before the per-test fixture of the conftest has run.
EARLY_MODULE = """
import http.client
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path

import pytest

from isd_studio import paths

WHERE = [sys.executable, "-c", "from isd_studio.paths import data_directory, "
         "projects_directory; print(projects_directory()); print(data_directory())"]


@pytest.fixture(scope="module")
def early():
    seen = {"home": Path.home(), "here": paths.projects_directory(),
            "data": paths.data_directory()}
    try:
        paths.default_projects_directory()
    except AssertionError:
        seen["refused"] = True
    child = subprocess.run(WHERE, capture_output=True, text=True, check=True)
    seen["child"], seen["child_data"] = map(Path, child.stdout.split())
    # The service is given no data folder: it inherits the process's, as one that a
    # fixture starts without thinking of it does.
    environment = {**os.environ, "ISD_STUDIO_PORT": "0"}
    secret = secrets.token_hex(32)
    with subprocess.Popen([sys.executable, "-m", "isd_studio.runtime"], env=environment,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as service:
        try:
            service.stdin.write(secret + "\\n")
            service.stdin.flush()
            port = int(service.stdout.readline())
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
            connection.request(
                "POST", "/workspace/projects", json.dumps({"name": "Made early"}),
                {"Authorization": "Bearer " + secret, "Content-Type": "application/json"},
            )
            seen["status"] = connection.getresponse().status
            connection.close()
            yield seen
        finally:
            if service.poll() is None:
                service.stdin.close()
                try:
                    service.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    service.kill()
                    service.wait()


def test_what_a_module_scoped_fixture_sees(early):
    home = early["home"]
    assert early["status"] == 201
    assert early["refused"]  # the default projects folder is refused in this process too
    assert not early["here"].is_relative_to(home)
    assert not early["data"].is_relative_to(home)
    assert early["here"] != early["data"]
    assert early["child"] == early["here"]  # a child inherits the folders of the process
    assert early["child_data"] == early["data"]
    assert not (home / "ISD Studio Projects").exists()
    Path("folders.txt").write_text(f"{early['here']}\\n{early['data']}\\n")
"""


def test_a_service_started_before_any_test_makes_its_projects_outside_the_home_folder(
    tmp_path: Path,
) -> None:
    """The service of ``test_service_secret.py`` is started by a module-scoped fixture, which
    the session makes before the per-test fixture of ``conftest.py`` has set the folder.
    It made ``Secret test`` in the home folder of whoever ran the suite, on every run."""
    home = tmp_path / "home"
    home.mkdir()
    session = tmp_path / "session"
    session.mkdir()
    shutil.copy(Path(__file__).with_name("conftest.py"), session / "conftest.py")
    # No setting of ours: only where conftest.py imports the tests' support modules from.
    tests = shlex.quote(Path(__file__).parent.as_posix())
    (session / "pytest.ini").write_text(
        f"[pytest]\npythonpath = {tests}\n", encoding="utf-8"
    )
    (session / "test_early.py").write_text(EARLY_MODULE, encoding="utf-8")
    environment = {
        k: v
        for k, v in os.environ.items()
        if k not in ("ISD_STUDIO_DATA_DIR", "ISD_STUDIO_PROJECTS_DIR")
    }
    environment.update(HOME=str(home), USERPROFILE=str(home))  # what Path.home() reads
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-p",
            "no:cacheprovider",
            "test_early.py",
        ],
        cwd=session,
        env=environment,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert list(home.iterdir()) == []  # the stand-in home folder was not written at all
    folders = (session / "folders.txt").read_text(encoding="utf-8").split()
    assert len(folders) == 2
    assert not any(Path(f).exists() for f in folders)  # the process's own are removed
