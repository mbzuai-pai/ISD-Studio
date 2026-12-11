"""The installation ID (ADR 0003, section 2)."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from durable_calls import recorded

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


def identity(path: Path) -> tuple[int, int]:
    status = path.stat()
    return status.st_dev, status.st_ino


def test_the_file_and_then_its_folder_are_made_durable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = tmp_path / "data"
    with recorded(monkeypatch) as events:
        installation_id(data)
    (device, file), (_, folder) = identity(data / installation.FILE), identity(data)
    kinds = [(kind, ino) for kind, dev, ino in events if dev == device]
    assert ("file", file) in kinds and ("link", file) in kinds
    # The ID could be lost and made again after a power cut unless the folder entry is on
    # disk before anything relies on the file: sync the folder after the link.
    assert kinds.index(("folder", folder)) > kinds.index(("link", file))


def test_without_hard_links_the_file_it_writes_is_made_durable_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import errno

    def no_links(source: object, target: object) -> None:
        raise OSError(errno.ENOTSUP, "Operation not supported")

    data = tmp_path / "data"
    with recorded(monkeypatch) as events:
        monkeypatch.setattr(os, "link", no_links)
        installation_id(data)
    (device, file), (_, folder) = identity(data / installation.FILE), identity(data)
    kinds = [(kind, ino) for kind, dev, ino in events if dev == device]
    assert ("file", file) in kinds  # the file made by the exclusive create
    assert ("folder", folder) in kinds


def test_a_file_that_another_process_is_still_writing_is_waited_for(
    tmp_path: Path,
) -> None:
    import threading
    import time

    path = tmp_path / installation.FILE
    path.touch()  # created, not yet written
    uuid = "6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"

    def write() -> None:
        time.sleep(0.15)
        path.write_text(json.dumps({"format": 1, "id": uuid}))

    writer = threading.Thread(target=write)
    writer.start()
    try:
        assert installation_id(tmp_path) == uuid
    finally:
        writer.join()
