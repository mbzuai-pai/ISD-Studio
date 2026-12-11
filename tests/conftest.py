import secrets
from pathlib import Path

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
