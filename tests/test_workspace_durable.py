"""``sync_file`` and ``sync_folder``: what they ask of the system, and in what order."""

import fcntl
import os
import sys
from pathlib import Path

import pytest

from isd_studio.workspace import durable

pytestmark = pytest.mark.skipif(os.name == "nt", reason="needs fcntl")

FULL_FLUSH = 51  # F_FULLFSYNC on macOS; other systems have no such command


@pytest.fixture
def as_macos(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, int]]:
    """Make ``sync_file`` believe it runs on macOS, and record its calls in order.

    ``os.fsync`` and ``fcntl.fcntl`` are recorded and, on macOS itself, also made, so that
    the real ``F_FULLFSYNC`` is exercised there. Elsewhere the command is given a number
    and its call is not made.
    """
    calls: list[tuple[str, int]] = []
    real_fsync, real_fcntl = os.fsync, fcntl.fcntl
    monkeypatch.setattr(durable, "_MACOS", True)
    monkeypatch.setattr(fcntl, "F_FULLFSYNC", FULL_FLUSH, raising=False)

    def fsync(descriptor: int) -> None:
        calls.append(("fsync", descriptor))
        real_fsync(descriptor)

    def fcntl_call(descriptor: int, command: int, *rest: int) -> int:
        calls.append(("fcntl", command))
        if sys.platform == "darwin":
            return real_fcntl(descriptor, command, *rest)
        if command != FULL_FLUSH:
            return real_fcntl(descriptor, command, *rest)
        raise OSError("not on this system")

    monkeypatch.setattr(os, "fsync", fsync)
    monkeypatch.setattr(fcntl, "fcntl", fcntl_call)
    return calls


def test_on_macos_a_file_is_flushed_through_the_drives_cache_after_fsync(
    tmp_path: Path, as_macos: list[tuple[str, int]]
) -> None:
    with (tmp_path / "f").open("wb") as file:
        file.write(b"x")
        file.flush()
        durable.sync_file(file.fileno())
        number = file.fileno()
    assert as_macos == [("fsync", number), ("fcntl", FULL_FLUSH)]


def test_on_macos_a_folder_is_flushed_the_same_way(
    tmp_path: Path, as_macos: list[tuple[str, int]]
) -> None:
    durable.sync_folder(tmp_path)
    kinds = [kind for kind, _ in as_macos]
    assert kinds == ["fsync", "fcntl"]
    assert as_macos[1] == ("fcntl", FULL_FLUSH)


def test_a_file_system_that_refuses_the_full_flush_is_not_an_error(
    tmp_path: Path,
    as_macos: list[tuple[str, int]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(descriptor: int, command: int, *rest: int) -> int:
        as_macos.append(("fcntl", command))
        raise OSError(25, "Inappropriate ioctl for device")

    monkeypatch.setattr(fcntl, "fcntl", refuse)
    with (tmp_path / "f").open("wb") as file:
        durable.sync_file(file.fileno())  # a network volume, say
    assert ("fcntl", FULL_FLUSH) in as_macos


def test_elsewhere_only_fsync_is_asked_for(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[int] = []

    def record(descriptor: int, command: int, *rest: int) -> int:
        asked.append(command)
        return 0

    monkeypatch.setattr(durable, "_MACOS", False)
    monkeypatch.setattr(fcntl, "fcntl", record)
    with (tmp_path / "f").open("wb") as file:
        durable.sync_file(file.fileno())
    assert asked == []
