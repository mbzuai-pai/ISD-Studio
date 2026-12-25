"""Who is running on the data folder, as the service records say (for migration)."""

import http.client
import http.server
import json
import os
import secrets
import socket
import sys
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest

from isd_studio import service_secret
from isd_studio.service_secret import RecordedService, studio_answers
from isd_studio.service_secret import running_services as listed


def running_services() -> list[RecordedService]:
    """Whoever's records have a live process, as if a Studio answered on every port: the
    tests of the port itself are at the end."""
    return listed(lambda port: True)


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


# A record whose process ID was reused is stale: the port is asked -------------------------


class _Answer(http.server.BaseHTTPRequestHandler):
    body = b""
    status = 200

    def do_GET(self) -> None:
        self.send_response(self.status)
        self.send_header("Content-Length", str(len(self.body)))
        self.end_headers()
        self.wfile.write(self.body)

    def log_message(self, format: str, *args: object) -> None:
        pass


@contextmanager
def listening(body: bytes, status: int = 200) -> Iterator[int]:
    """A server on a free port of this computer that answers every GET as told."""
    handler = type("Answer", (_Answer,), {"body": body, "status": status})
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(
        target=lambda: server.serve_forever(poll_interval=0.01), daemon=True
    )
    thread.start()
    try:
        yield server.server_address[1]
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def a_free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


STUDIO = json.dumps({"status": "ok", "service": "isd-studio"}).encode()


@posix_only
def test_a_record_whose_process_id_was_reused_but_nobody_listens_is_stale(
    private_data_directory: Path,
) -> None:
    """The process ID is this test's own (alive, as a reused one is), nothing is on the
    port: a service killed by a crash or a power cut left its record. Before, every
    project of version 1.0 was refused until someone deleted the file."""
    port = a_free_port()
    write_record(private_data_directory, port)
    assert listed() == []  # the real probe: connection refused
    assert not studio_answers(port)


@posix_only
@pytest.mark.parametrize(
    "body, status",
    [
        (b"<html>a web server</html>", 200),
        (b'{"status": "ok", "service": "another"}', 200),
        (b"[1, 2]", 200),
        (STUDIO, 404),
        (STUDIO, 500),
        (b" " * 5000 + STUDIO, 200),
    ],
)
def test_a_record_whose_port_answers_something_that_is_not_studio_is_stale(
    private_data_directory: Path, body: bytes, status: int
) -> None:
    with listening(body, status) as port:
        write_record(private_data_directory, port)
        assert listed() == []
        assert not studio_answers(port)


@posix_only
def test_a_record_whose_port_answers_as_studio_is_a_running_service(
    private_data_directory: Path,
) -> None:
    with listening(STUDIO) as port:
        write_record(private_data_directory, port)
        assert listed() == [RecordedService(f"service-{port}.json", os.getpid(), None)]
        write_record(private_data_directory, port, workspace=2)
        assert listed() == [RecordedService(f"service-{port}.json", os.getpid(), 2)]
        assert studio_answers(port)


@posix_only
def test_a_busy_service_that_does_not_answer_in_time_still_counts_as_one(
    private_data_directory: Path,
) -> None:
    with socket.socket() as busy:  # accepts connections (the backlog) and never replies
        busy.bind(("127.0.0.1", 0))
        busy.listen(1)
        port = int(busy.getsockname()[1])
        write_record(private_data_directory, port)
        assert studio_answers(port, timeout=0.2)
        assert listed(lambda p: studio_answers(p, timeout=0.2)) == [
            RecordedService(f"service-{port}.json", os.getpid(), None)
        ]


@posix_only
def test_a_record_that_cannot_be_read_is_listed_only_where_something_answers(
    private_data_directory: Path,
) -> None:
    gone = a_free_port()
    write_record(private_data_directory, gone).write_bytes(b"not json")
    assert listed() == []  # nothing listens: stale
    with listening(STUDIO) as port:
        write_record(private_data_directory, port).write_bytes(b"not json")
        assert listed() == [RecordedService(f"service-{port}.json", None, None)]


def test_a_record_named_for_a_port_that_does_not_exist_is_stale(
    private_data_directory: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*args: object, **kwargs: object) -> None:
        raise AssertionError("no connection is made to a port that cannot exist")

    monkeypatch.setattr(http.client, "HTTPConnection", refuse)
    assert not studio_answers(0) and not studio_answers(99999)
    run = private_data_directory / "run"
    run.mkdir(mode=0o700)
    (run / "service-99999.json").write_bytes(b"not json")
    assert listed() == []
