"""Who is running on the data folder, as the service records say (for migration)."""

import json
import os
import secrets
import sys
from pathlib import Path

import pytest

from isd_studio import service_secret
from isd_studio.service_secret import RecordedService, running_services

POSIX = sys.platform != "win32"
posix_only = pytest.mark.skipif(not POSIX, reason="the records are written by hand")


def write_record(data: Path, port: int, **fields: object) -> Path:
    """A record as an earlier or later service writes it: private to the user."""
    run = data / "run"
    run.mkdir(mode=0o700, exist_ok=True)
    document = {"port": port, "pid": os.getpid(), "secret": "0" * 64, **fields}
    path = run / f"service-{port}.json"
    path.write_text(json.dumps(document))
    path.chmod(0o600)
    return path


def test_no_record_folder_means_no_service(private_data_directory: Path) -> None:
    assert running_services() == []


def test_a_service_that_still_writes_version_1s_tables_says_no_generation(
    private_data_directory: Path,
) -> None:
    """Until the service serves its routes from the project store, its record has no
    ``workspace`` field, so a migration refuses to run beside it."""
    with service_secret.service_record(43101, secrets.token_hex(32)):
        assert running_services() == [
            RecordedService("service-43101.json", os.getpid(), None)
        ]
    assert running_services() == []  # removed when it stops


@posix_only
def test_a_record_of_version_1_has_no_generation(private_data_directory: Path) -> None:
    write_record(private_data_directory, 43102)
    assert running_services() == [
        RecordedService("service-43102.json", os.getpid(), None)
    ]


@posix_only
def test_a_record_of_a_process_that_is_gone_is_not_listed(
    private_data_directory: Path,
) -> None:
    write_record(private_data_directory, 43103, pid=2**22 - 3)
    assert running_services() == []


@posix_only
@pytest.mark.parametrize(
    "content",
    [
        b"not json",
        b"[]",
        b'{"pid": "7"}',
        b'{"port": 1}',
        b'{"pid": 1, "workspace": "2"}',
    ],
)
def test_a_record_that_cannot_be_understood_is_listed_without_a_process(
    private_data_directory: Path, content: bytes
) -> None:
    path = write_record(private_data_directory, 43104)
    path.write_bytes(content)
    assert running_services() == [RecordedService("service-43104.json", None, None)]


@posix_only
def test_a_record_the_user_does_not_own_privately_is_listed_without_a_process(
    private_data_directory: Path,
) -> None:
    path = write_record(private_data_directory, 43105)
    path.chmod(0o644)
    assert running_services() == [RecordedService("service-43105.json", None, None)]


@posix_only
def test_nothing_is_changed_or_removed_by_asking(private_data_directory: Path) -> None:
    gone = write_record(private_data_directory, 43106, pid=2**22 - 3)
    odd = write_record(private_data_directory, 43107)
    odd.write_bytes(b"not json")
    before = {
        p.name: p.read_bytes() for p in (private_data_directory / "run").iterdir()
    }
    running_services()
    after = {p.name: p.read_bytes() for p in (private_data_directory / "run").iterdir()}
    assert before == after and gone.exists()


def test_other_files_in_the_record_folder_are_not_records(
    private_data_directory: Path,
) -> None:
    run = private_data_directory / "run"
    run.mkdir(mode=0o700)
    (run / "notes.txt").write_text("x")
    (run / "service-abc.json").write_text("{}")
    assert running_services() == []
