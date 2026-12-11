"""A test never reaches the data folder of the account that runs it."""

import os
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
