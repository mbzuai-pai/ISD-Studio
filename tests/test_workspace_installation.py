"""The installation ID (ADR 0003, section 2)."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from isd_studio.workspace import installation
from isd_studio.workspace.installation import InstallationError, installation_id


def test_the_id_is_made_once_and_kept(tmp_path: Path) -> None:
    first = installation_id(tmp_path / "data")
    assert installation_id(tmp_path / "data") == first
    document = json.loads((tmp_path / "data" / installation.FILE).read_text())
    assert document == {"format": 1, "id": first}
    assert [p.name for p in (tmp_path / "data").iterdir()] == [installation.FILE]


def test_another_folder_is_another_installation(tmp_path: Path) -> None:
    assert installation_id(tmp_path / "a") != installation_id(tmp_path / "b")


def test_reading_does_not_change_the_file(tmp_path: Path) -> None:
    installation_id(tmp_path)
    path = tmp_path / installation.FILE
    before = (path.read_bytes(), path.stat().st_mtime_ns)
    installation_id(tmp_path)
    assert (path.read_bytes(), path.stat().st_mtime_ns) == before


@pytest.mark.parametrize(
    "content",
    [b"", b"not json", b"[]", b'{"id": 7}', b'{"id": "not-a-uuid"}', b"{}"],
)
def test_a_damaged_file_is_reported_and_left_alone(
    tmp_path: Path, content: bytes, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(installation, "_WAIT", 0.1)
    path = tmp_path / installation.FILE
    path.write_bytes(content)
    with pytest.raises(InstallationError, match="not a usable installation file"):
        installation_id(tmp_path)
    assert path.read_bytes() == content


def test_processes_that_start_together_get_one_id(tmp_path: Path) -> None:
    script = (
        "import sys\n"
        "from pathlib import Path\n"
        "from isd_studio.workspace.installation import installation_id\n"
        "print(installation_id(Path(sys.argv[1])))\n"
    )
    children = [
        subprocess.Popen(
            [sys.executable, "-c", script, str(tmp_path / "data")],
            stdout=subprocess.PIPE,
            text=True,
        )
        for _ in range(6)
    ]
    ids = {child.communicate(timeout=60)[0].strip() for child in children}
    assert all(child.returncode == 0 for child in children)
    assert len(ids) == 1
    assert ids == {installation_id(tmp_path / "data")}
    assert [p.name for p in (tmp_path / "data").iterdir()] == [installation.FILE]


def test_a_file_system_without_hard_links_still_gets_one_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*args: object, **kwargs: object) -> None:
        raise PermissionError("no hard links here")

    monkeypatch.setattr(os, "link", refuse)
    identifier = installation_id(tmp_path)
    assert installation_id(tmp_path) == identifier
    assert [p.name for p in tmp_path.iterdir()] == [installation.FILE]
