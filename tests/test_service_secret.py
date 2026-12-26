"""Only the person who started the local service, and the clients they run, can use it.

Every test talks to a real service process over loopback HTTP, as the desktop shell,
SDK, CLI and MCP server do. Secrets are generated at test time.
"""

import contextlib
import http.client
import http.server
import importlib
import json
import os
import re
import secrets
import shutil
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from typer.testing import CliRunner

from isd_studio import service_secret
from isd_studio.cli.app import app as cli_app
from isd_studio.client import StudioClient, StudioError
from isd_studio.runtime import DESKTOP_ARGUMENT, OPEN_ROUTES, REFUSED
from isd_studio.runtime import app as runtime_app

POSIX = os.name != "nt"
REFUSAL = json.dumps({"detail": REFUSED}, separators=(",", ":")).encode()


@dataclass
class Service:
    process: "subprocess.Popen[str]"
    port: int
    secret: str = field(repr=False)  # test secrets stay out of failure reports too
    data: Path = field(default=Path())

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"


@contextmanager
def sidecar(
    data: Path, secret: str, *, port: int = 0, code: str = "", shell: str = ""
) -> Iterator[Service]:
    """The desktop's service, started as the shell starts it. ``shell`` is the shell's own
    secret; without one the service is started as before the shell had one."""
    env = {**os.environ, "ISD_STUDIO_DATA_DIR": str(data), "ISD_STUDIO_PORT": str(port)}
    argv = (
        ["-c", f"{code}\nfrom isd_studio import runtime\nruntime.main({bool(shell)})"]
        if code
        else ["-m", "isd_studio.runtime", *([DESKTOP_ARGUMENT] if shell else [])]
    )
    with subprocess.Popen(
        [sys.executable, *argv],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as process:
        assert process.stdin is not None and process.stdout is not None
        try:
            process.stdin.write(secret + "\n" + (shell + "\n" if shell else ""))
            process.stdin.flush()
            yield Service(process, int(process.stdout.readline()), secret, data)
        finally:
            if process.poll() is None:
                process.stdin.close()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def call(
    port: int,
    method: str,
    path: str,
    headers: dict[str, str] | list[tuple[str, str]] | None = None,
    body: object = None,
) -> tuple[int, dict[str, str], bytes]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    try:
        conn.putrequest(method, path)
        data = None if body is None else json.dumps(body).encode()
        pairs = list(headers.items()) if isinstance(headers, dict) else headers or []
        if data is not None:
            pairs += [("Content-Type", "application/json")]
            pairs += [("Content-Length", str(len(data)))]
        for name, value in pairs:
            conn.putheader(name, value)
        conn.endheaders(data)
        response = conn.getresponse()
        return response.status, dict(response.getheaders()), response.read()
    finally:
        conn.close()


def bearer(secret: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {secret}"}


@pytest.fixture(scope="module")
def service(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Service]:
    with sidecar(tmp_path_factory.mktemp("data"), secrets.token_hex(32)) as running:
        yield running


# Every route family, with the status the service gives an authorized request.
# "exports" are the routes clients save results from: stored job results, report
# files and the registration of exported files as experiment artifacts.
FAMILIES = [
    ("workspace", "GET", "/workspace/projects", None, 200),
    ("workspace", "POST", "/workspace/projects", {"name": "Secret test"}, 201),
    ("workspace", "GET", "/workspace/projects/999", None, 404),
    (
        "workspace",
        "POST",
        "/workspace/projects/999/datasets",
        {"filename": "a.csv", "text": "id,sequence\na,ACGU\n"},
        404,
    ),
    ("workspace", "GET", "/workspace/projects/999/datasets/1/records", None, 404),
    ("jobs", "GET", "/jobs", None, 200),
    ("jobs", "POST", "/jobs", {"operation": "runtime.unknown"}, 422),
    ("jobs", "GET", "/jobs/999", None, 404),
    ("jobs", "POST", "/jobs/999/cancel", None, 404),
    ("jobs", "GET", "/operations", None, 200),
    ("jobs", "GET", "/devices", None, 200),
    ("models", "GET", "/models", None, 200),
    ("models", "GET", "/models/heads", None, 409),  # no catalogue in a new folder
    ("models", "GET", "/models/workflows", None, 200),
    ("models", "GET", "/providers/riboloop", None, 200),
    ("models", "POST", "/predictions", {"sequence": "ACGU"}, 503),
    ("bench", "POST", "/bench/splits", {}, 422),
    ("bench", "POST", "/bench/metrics", {}, 422),
    ("bench", "GET", "/bench/projects/999/probes/1", None, 404),
    ("atlas", "GET", "/atlas", None, 200),
    ("atlas", "GET", "/atlas/features", None, 422),
    ("reports", "GET", "/bench/projects/999/reports/1", None, 404),
    ("exports", "GET", "/jobs/999", None, 404),
    ("exports", "GET", "/bench/projects/999/reports/2", None, 404),
    (
        "exports",
        "POST",
        "/workspace/projects/999/experiments",
        {"name": "export", "dataset_id": 1},
        404,
    ),
    ("runtime", "GET", "/status", None, 200),
    ("runtime", "GET", "/openapi.json", None, 200),
]


@pytest.mark.parametrize(
    ("method", "path", "body", "authorized"),
    [case[1:] for case in FAMILIES],
    ids=[f"{case[0]}:{case[1]} {case[2]}" for case in FAMILIES],
)
def test_every_route_family_requires_the_secret(
    service: Service, method: str, path: str, body: object, authorized: int
) -> None:
    missing = call(service.port, method, path, body=body)
    wrong = call(service.port, method, path, bearer(secrets.token_hex(32)), body)
    right = call(service.port, method, path, bearer(service.secret), body)
    assert missing[0] == wrong[0] == 401
    assert missing[2] == wrong[2] == REFUSAL
    assert right[0] == authorized


def test_every_refusal_is_identical_and_reveals_nothing(service: Service) -> None:
    attempts: list[list[tuple[str, str]]] = [
        [],
        [("Authorization", "")],
        [("Authorization", "Bearer")],
        [("Authorization", f"Basic {service.secret}")],
        [("Authorization", f"Bearer {service.secret[:-1]}")],
        [("Authorization", f"Bearer {service.secret}0")],
        [("Authorization", f"Bearer {service.secret.upper()}")],
        [("Authorization", service.secret)],
        [("X-ISD-Studio-Secret", service.secret)],
        # Two credentials are ambiguous, even if one of them is right.
        [("Authorization", "Bearer 0"), ("Authorization", f"Bearer {service.secret}")],
    ]
    replies = {
        (status, headers.get("www-authenticate"), body)
        for path in ("/jobs", "/workspace/projects/1", "/no/such/route", "/docs")
        for headers_sent in attempts
        for status, headers, body in [call(service.port, "GET", path, headers_sent)]
    }
    assert replies == {(401, "Bearer", REFUSAL)}
    # The scheme name is case-insensitive, as in HTTP.
    assert (
        call(
            service.port, "GET", "/jobs", {"Authorization": "bearer " + service.secret}
        )[0]
        == 200
    )


def routes(entries: list[Any], prefix: str = "") -> Iterator[tuple[str, str]]:
    """Every (method, path) the application serves, through included routers."""
    for entry in entries:
        included = getattr(entry, "original_router", None)
        if included is not None:
            yield from routes(included.routes, prefix + entry.include_context.prefix)
        else:
            for method in sorted(getattr(entry, "methods", None) or {"GET"}):
                yield method, prefix + entry.path


def test_every_route_is_protected_except_the_liveness_probe(service: Service) -> None:
    assert OPEN_ROUTES == {"/health"}
    served = list(routes(runtime_app.routes))
    paths = {path for _, path in served}
    # The enumeration reaches every documented route, and the pages are gone.
    assert set(runtime_app.openapi()["paths"]) <= paths
    assert "/openapi.json" in paths
    assert "/docs" not in paths and "/redoc" not in paths
    for method, path in served:
        concrete = re.sub(r"\{[^}]+\}", "1", path)
        status = call(service.port, method, concrete)[0]
        if path in OPEN_ROUTES:
            assert status == 200, path
        else:
            assert status == 401, (
                f"{method} {path} answered {status} without the secret"
            )


def test_a_route_added_later_is_protected_without_further_code(tmp_path: Path) -> None:
    added = (
        "from isd_studio.runtime import app\n"
        "from isd_studio.policy import v1\n"
        "app.get('/added-later')(lambda: {'private': 'data'})\n"
        "app.get('/added-with-a-row')(lambda: {'private': 'data'})\n"
        "v1.ROUTES[('GET', '/added-with-a-row')] = 'service.status'\n"
    )
    with sidecar(tmp_path / "data", secrets.token_hex(32), code=added) as running:
        right = bearer(running.secret)
        for path in ("/added-later", "/added-with-a-row"):
            assert call(running.port, "GET", path)[0] == 401
        # the policy refuses a route until it has a row, whoever asks
        assert call(running.port, "GET", "/added-later", right)[0] == 403
        status, _, body = call(running.port, "GET", "/added-with-a-row", right)
        assert (status, json.loads(body)) == (200, {"private": "data"})


def test_health_says_only_that_a_service_is_here_and_proves_the_secret(
    service: Service,
) -> None:
    status, _, body = call(service.port, "GET", "/health")
    assert (status, json.loads(body)) == (
        200,
        {"status": "ok", "service": "isd-studio"},
    )
    challenge = service_secret.new_challenge()
    _, _, body = call(
        service.port, "GET", "/health", {service_secret.CHALLENGE_HEADER: challenge}
    )
    reply = json.loads(body)
    assert reply["proof"] == service_secret.proof(service.secret, challenge)
    assert service.secret not in body.decode()
    for invalid in ("short", "g" * 32, "0" * 129):
        _, _, body = call(
            service.port, "GET", "/health", {service_secret.CHALLENGE_HEADER: invalid}
        )
        assert "proof" not in json.loads(body)
    # Process details need the secret.
    assert call(service.port, "GET", "/status")[0] == 401
    status, _, body = call(service.port, "GET", "/status", bearer(service.secret))
    record = service.data / "run" / f"service-{service.port}.json"
    recorded = json.loads(record.read_text())
    # On Windows a virtual environment's python.exe starts the service as its child.
    assert status == 200 and json.loads(body)["pid"] == recorded["pid"]


def test_cross_origin_requests_stay_refused_with_the_secret(service: Service) -> None:
    headers = bearer(service.secret) | {"Origin": "https://example.com"}
    assert call(service.port, "GET", "/jobs", headers)[0] == 403
    assert call(service.port, "POST", "/jobs/1/cancel", headers)[0] == 403
    # The origin is looked at first: another site learns nothing of the secret's check.
    other = {"Origin": "https://example.com"}
    assert call(service.port, "GET", "/jobs", other)[0] == 403
    assert call(service.port, "GET", "/health", other)[0] == 403


def test_the_service_will_not_start_without_a_strong_secret(tmp_path: Path) -> None:
    for line in ("", "too-short", "0" * 63, "Z" * 64):
        result = subprocess.run(
            [sys.executable, "-m", "isd_studio.runtime"],
            input=line + "\n",
            check=False,
            env={
                **os.environ,
                "ISD_STUDIO_DATA_DIR": str(tmp_path),
                "ISD_STUDIO_PORT": "0",
            },
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert result.returncode != 0
        assert result.stdout.startswith("ISD_RUNTIME_ERROR ")
        assert result.stdout.count("\n") == 1 and "isd-studio serve" in result.stdout
        assert "isd-studio serve" in result.stderr
        assert not line or line not in result.stderr
    assert not (tmp_path / "run").exists() or not list((tmp_path / "run").iterdir())


# The record that clients read ---------------------------------------------------


def _windows_aces(path: Path) -> tuple[str, str, list[list[str]]]:
    sddl = service_secret.windows_security(path)  # type: ignore[attr-defined]
    found = re.fullmatch(
        r"O:(?P<owner>\S+?)D:(?P<flags>[A-Z]*)(?P<aces>(\([^)]*\))+)", sddl
    )
    assert found, sddl
    aces = [ace.split(";") for ace in re.findall(r"\(([^)]*)\)", found["aces"])]
    # SDDL abbreviates some account SIDs, such as the built-in Administrator's (LA).
    full = service_secret.full_sid  # type: ignore[attr-defined]
    return full(found["owner"]), found["flags"], [[*a[:5], full(a[5])] for a in aces]


def test_the_record_is_private_to_its_owner_and_removed_on_stop(
    private_data_directory: Path,
) -> None:
    data = private_data_directory
    with sidecar(data, secrets.token_hex(32)) as running:
        record = service_secret.record_path(running.port)
        assert record.parent == data / "run"
        recorded = json.loads(record.read_text())
        _, _, status = call(running.port, "GET", "/status", bearer(running.secret))
        assert sorted(recorded) == ["pid", "port", "secret"]
        assert recorded["port"] == running.port
        assert recorded["pid"] == json.loads(status)["pid"]
        same_secret = recorded["secret"] == running.secret
        assert same_secret
        if POSIX:
            assert stat.S_IMODE(record.stat().st_mode) == 0o600
            assert stat.S_IMODE(record.parent.stat().st_mode) == 0o700
            assert record.stat().st_uid == os.geteuid()
        else:
            user = service_secret.user_sid()  # type: ignore[attr-defined]
            for path, inherit in ((record, ""), (record.parent, "OICI")):
                owner, flags, aces = _windows_aces(path)
                assert owner == user and "P" in flags, (path, flags)
                assert [(a[0], a[1], a[5]) for a in aces] == [("A", inherit, user)]
                assert aces[0][2] in ("FA", "0x1f01ff")
        running.process.stdin.close()  # type: ignore[union-attr]
        assert running.process.wait(timeout=10) == 0
        assert not record.exists()


@pytest.mark.skipif(not POSIX, reason="file modes and umask are POSIX")
def test_the_record_is_owner_only_before_the_secret_is_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    modes: list[int] = []
    real = os.fdopen

    def watched(fd: int, *args: Any, **kwargs: Any) -> Any:
        if args[:1] == ("wb",):  # the record is about to be written
            modes.append(stat.S_IMODE(os.fstat(fd).st_mode))
        return real(fd, *args, **kwargs)

    monkeypatch.setattr(os, "fdopen", watched)
    for mask in (0o000, 0o022, 0o777):
        old = os.umask(mask)
        try:
            with service_secret.service_record(40000 + mask, secrets.token_hex(32)):
                pass
        finally:
            os.umask(old)
    assert modes == [0o600, 0o600, 0o600]


def stop_abruptly(service: Service) -> int:
    """End a service without letting it remove its record; return the recorded PID."""
    record = service.data / "run" / f"service-{service.port}.json"
    pid = int(json.loads(record.read_text())["pid"])
    # On Windows a virtual environment's python.exe runs the service as a child.
    os.kill(pid, signal.SIGKILL if POSIX else signal.SIGTERM)
    service.process.kill()
    service.process.wait()
    deadline = time.monotonic() + 20
    while service_secret.process_alive(pid):
        assert time.monotonic() < deadline, "the service process did not stop"
        time.sleep(0.05)
    return pid


def test_a_record_whose_service_has_stopped_is_never_used(
    private_data_directory: Path,
) -> None:
    data = private_data_directory
    with sidecar(data, secrets.token_hex(32)) as crashed:
        port = crashed.port
        stop_abruptly(crashed)
    record = data / "run" / f"service-{port}.json"
    assert record.exists()  # left behind

    def refused() -> None:
        with pytest.raises(StudioError, match="no longer running, so nothing was sent"):
            StudioClient(f"http://127.0.0.1:{port}").create_project("Private")
        assert CliRunner().invoke(cli_app, ["--url", sdk_url(port), "jobs"]).exit_code

    if POSIX:  # another program takes the port at once; it receives nothing
        with listener(lambda request: health(None, request), port) as other:
            refused()
        assert other.requests == []
    else:
        refused()
    # The next service to start, on any port, removes the leftover record.
    with sidecar(data, secrets.token_hex(32)) as restarted:
        assert not record.exists()
        assert StudioClient(restarted.url).create_project("Restarted")["id"] == 1


def test_a_starting_service_removes_leftover_records_and_temporary_files(
    private_data_directory: Path,
) -> None:
    run = private_data_directory / "run"
    with sidecar(private_data_directory, secrets.token_hex(32)) as first:
        dead = stop_abruptly(first)
    with service_secret.service_record(42000, secrets.token_hex(32)):
        pass  # creates the folder with its protection, then removes its own record
    old = run / ".service-42001-0123456789abcdef.tmp"
    young = run / ".service-42002-0123456789abcdef.tmp"
    for leftover in (old, young):
        leftover.write_text("{}")
    os.utime(old, (time.time() - 3600, time.time() - 3600))
    live = secrets.token_hex(32)
    with (
        service_secret.service_record(42003, live),  # this test process: running
        sidecar(private_data_directory, secrets.token_hex(32)) as second,
    ):
        names = {path.name for path in run.iterdir()}
        assert f"service-{first.port}.json" not in names, f"PID {dead} has stopped"
        assert old.name not in names  # a crash's leftover
        assert young.name in names  # may belong to a service starting right now
        assert {"service-42003.json", f"service-{second.port}.json"} <= names


def test_no_other_socket_can_bind_the_service_port(tmp_path: Path) -> None:
    with (
        sidecar(tmp_path / "data", secrets.token_hex(32)) as running,
        socket.socket() as other,
    ):
        # Windows would let a second socket share the port without exclusive use.
        other.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        with pytest.raises(OSError):
            other.bind(("127.0.0.1", running.port))


def test_auth_header_accepts_only_the_address_the_service_listens_on() -> None:
    refused = CliRunner().invoke(
        cli_app, ["--url", "http://localhost:8765", "auth-header"]
    )
    assert refused.exit_code != 0 and "Authorization" not in refused.stdout
    assert "127.0.0.1" in " ".join(refused.output.replace("│", " ").split())


@pytest.mark.skipif(not POSIX, reason="ownership and modes are POSIX")
def test_records_that_are_not_private_are_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    with pytest.raises(service_secret.RecordError, match="No ISD Studio service"):
        service_secret.read_secret(45000)
    secret = secrets.token_hex(32)
    with service_secret.service_record(45000, secret) as record:
        assert service_secret.read_secret(45000) == secret
        record.chmod(0o644)
        with pytest.raises(service_secret.RecordError, match="not private"):
            service_secret.read_secret(45000)
        record.chmod(0o600)
        record.parent.chmod(0o777)
        with pytest.raises(service_secret.RecordError, match="not private"):
            service_secret.read_secret(45000)
        record.parent.chmod(0o700)
        # A record for another port, or a link in place of the record, is not used.
        os.replace(record, record.with_name("service-45001.json"))
        record.symlink_to(record.with_name("service-45001.json"))
        with pytest.raises(service_secret.RecordError, match="not private"):
            service_secret.read_secret(45000)
        record.unlink()
        os.replace(record.with_name("service-45001.json"), record)
    with service_secret.service_record(45002, secret) as record:
        os.replace(record, record.with_name("service-45003.json"))
        with pytest.raises(service_secret.RecordError, match="not private"):
            service_secret.read_secret(45003)


# Clients find the secret without user action ------------------------------------


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


@contextmanager
def serve_command(
    port: int, log: Path, code: str = ""
) -> Iterator["subprocess.Popen[bytes]"]:
    """`isd-studio serve`, as a user starts it in a terminal."""
    with log.open("wb") as output:
        process = subprocess.Popen(
            [sys.executable, "-c", f"{code}\nfrom isd_studio.cli import main; main()"]
            + ["serve", "--port", str(port)],
            stdout=output,
            stderr=subprocess.STDOUT,
            start_new_session=POSIX,
        )
    try:
        deadline = time.monotonic() + 60
        while not service_secret.record_path(port).exists():
            assert process.poll() is None, log.read_text()
            assert time.monotonic() < deadline, log.read_text()
            time.sleep(0.05)
        yield process
    finally:
        if process.poll() is None:
            if POSIX:
                process.send_signal(signal.SIGINT)
            else:
                process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


@pytest.mark.skipif(not POSIX, reason="stopped with SIGINT, as CTRL+C in a terminal")
def test_serve_records_its_secret_and_removes_it_on_ctrl_c(tmp_path: Path) -> None:
    port = free_port()
    log = tmp_path / "serve.log"
    with serve_command(port, log) as process:
        record = service_secret.record_path(port)
        secret = service_secret.read_secret(port)
        sdk = StudioClient(f"http://127.0.0.1:{port}")
        assert sdk.create_project("Served")["id"] == 1
        assert "models.predict" in sdk.operations()
        # The CLI and the documented curl recipe find it too.
        cli = CliRunner().invoke(cli_app, ["--url", sdk_url(port), "operations"])
        assert cli.exit_code == 0 and "models.predict" in cli.stdout
        if shutil.which("curl"):
            header = subprocess.run(
                [sys.executable, "-c", "from isd_studio.cli import main; main()"]
                + ["--url", sdk_url(port), "auth-header"],
                capture_output=True,
                check=True,
            ).stdout
            fetched = subprocess.run(
                ["curl", "-s", "-H", "@-", f"{sdk_url(port)}/operations"],
                input=header,
                capture_output=True,
                check=True,
            )
            assert "models.predict" in json.loads(fetched.stdout)["operations"]
        process.send_signal(signal.SIGINT)
        assert process.wait(timeout=15) in (0, 130)  # 130: ended by CTRL+C
        assert not record.exists()
    assert secret not in log.read_text()


def sdk_url(port: int) -> str:
    return f"http://127.0.0.1:{port}"


def test_studio_client_with_defaults_finds_the_service_on_8765(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path / "data"))
    try:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 8765))
    except OSError:
        pytest.skip("port 8765 is in use on this computer")
    with sidecar(tmp_path / "data", secrets.token_hex(32), port=8765):
        assert StudioClient().create_project("Defaults")["id"] == 1


def test_a_restarted_service_is_found_again_by_a_long_lived_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = tmp_path / "data"
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(data))
    with sidecar(data, secrets.token_hex(32)) as first:
        port = first.port
        sdk = StudioClient(first.url)
        assert sdk.create_project("Before")["id"] == 1
    if not POSIX:
        return  # immediate reuse of the same port is a POSIX convenience
    with sidecar(data, secrets.token_hex(32), port=port):
        assert sdk.create_project("After")["id"] == 2


# The secret stays out of everything a user or an agent can see ------------------

PREDICT = {
    "model": "10M-Alpha",
    "workflow": "rna_classification",
    "seed": 44,
    "depth": 12,
    "records": [{"id": "trna", "sequence": "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGA"}],
}


async def _agent_session(url: str, project: int, exports: Path) -> list[str]:
    import asyncio

    from mcp import Client, StdioServerParameters

    args = ["-m", "isd_studio.mcp", "--url", url, "--project-id", str(project)]
    args += ["--workspace", str(exports), "--allow", "predict", "--allow", "export"]
    env = {"ISD_STUDIO_DATA_DIR": os.environ["ISD_STUDIO_DATA_DIR"]}
    seen: list[str] = []
    async with Client(
        StdioServerParameters(command=sys.executable, args=args, env=env)
    ) as agent:

        async def tool(name: str, arguments: dict[str, Any]) -> Any:
            reply = await agent.call_tool(name, arguments)
            seen.append(reply.model_dump_json())
            return reply

        seen.append((await agent.list_tools()).model_dump_json())
        await tool("capabilities", {})
        job = await tool("predict", {"parameters": PREDICT, "device": "cpu"})
        key = job.structured_content["id"]
        for _ in range(400):
            state = (await tool("job_status", {"job_id": key})).structured_content
            if state["status"] in {"succeeded", "failed", "cancelled"}:
                break
            await asyncio.sleep(0.05)
        assert state["status"] == "succeeded", state
        await tool("job_result", {"job_id": key})
        assert not (
            await tool("export_result", {"job_id": key, "filename": "agent.json"})
        ).is_error
        # Errors from the service reach the agent too.
        await tool("predict", {"parameters": PREDICT, "device": "tpu"})
        await tool("job_status", {"job_id": 10**6})
        await tool("export_result", {"job_id": key, "filename": "../outside.json"})
    return seen


@pytest.mark.skipif(not POSIX, reason="the provider double is a POSIX shell script")
def test_the_secret_is_absent_from_logs_records_exports_and_tool_results(
    tmp_path: Path, private_data_directory: Path
) -> None:
    import asyncio

    sys.path.insert(0, str(Path(__file__).parents[1] / "examples"))
    try:
        install_double = importlib.import_module("provider_double").install_double
    finally:
        sys.path.pop(0)
    data = private_data_directory
    install_double(data)
    exports = tmp_path / "exports"
    exports.mkdir()
    port = free_port()
    log = tmp_path / "serve.log"
    url = sdk_url(port)
    visible: list[str] = []
    with serve_command(port, log) as process:
        secret = service_secret.read_secret(port)
        # Process arguments and, where the system shows it, the environment. On Linux
        # the service forbids other processes to read it, so test_safeguards asks the
        # service itself what its environment holds.
        visible.append(
            subprocess.run(
                ["ps", "-ww", "-o", "command=", "-p", str(process.pid)],
                capture_output=True,
                check=False,
                text=True,
            ).stdout
        )
        with contextlib.suppress(OSError):
            visible.append(Path(f"/proc/{process.pid}/environ").read_bytes().decode())
        sdk = StudioClient(url)
        project = sdk.create_project("Leak check")["id"]
        fasta = tmp_path / "input.fasta"
        fasta.write_text(">trna\nGCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGA\n")
        visible.append(json.dumps(sdk.import_dataset(project, fasta)))
        job = sdk.predict(PREDICT, project_id=project, device="cpu")
        visible.append(json.dumps(sdk.wait(job["id"], timeout=120)))
        sdk.export(job["id"], exports / "sdk.json")
        cli = CliRunner()
        params = tmp_path / "predict.json"
        params.write_text(json.dumps(PREDICT))
        for command in (
            ["predict", str(params), "--project", str(project), "--device", "cpu"],
            ["jobs", "--project", str(project)],
            ["result", str(job["id"]), "--output", str(exports / "cli.json")],
            ["result", "999999"],
            ["submit", "missing.operation", str(params)],
        ):
            shown = cli.invoke(cli_app, ["--url", url, *command])
            visible.append(shown.output)
        visible += asyncio.run(_agent_session(url, project, exports))
        _, _, body = call(
            port, "POST", "/predictions", bearer(secret), {"sequence": "ACGU"}
        )
        visible.append(body.decode())
    assert {p.name for p in exports.iterdir()} == {"sdk.json", "cli.json", "agent.json"}
    for text in visible:
        assert secret not in text
    assert secret not in log.read_text()
    # The record folder is empty once the service has stopped; the job database,
    # provenance in results and every export are searched below.
    assert list((data / "run").iterdir()) == []
    assert (data / "jobs.sqlite3").is_file()
    for path in [*data.rglob("*"), *exports.rglob("*")]:
        if path.is_file():
            assert secret.encode() not in path.read_bytes(), path


# Clients check the program on the port before they send anything -----------------

Reply = tuple[int, dict[str, str], bytes]


class Listener:
    """A program on a loopback port, answering as a test tells it to.

    It records every request it receives, with its Authorization header, so a test can
    show what a client sent to it."""

    def __init__(
        self,
        answer: Callable[[http.server.BaseHTTPRequestHandler], Reply],
        port: int = 0,
    ):
        self.requests: list[tuple[str, str | None]] = []
        received = self.requests

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self) -> None:
                received.append(
                    (self.path.split("?")[0], self.headers.get("Authorization"))
                )
                status, headers, body = answer(self)
                self.send_response(status)
                for name, value in headers.items():
                    self.send_header(name, value)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_POST = do_GET

            def log_message(self, *args: object) -> None:
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
        self.server.daemon_threads = True
        self.server.block_on_close = False
        self.port = int(self.server.server_address[1])
        self.url = f"http://127.0.0.1:{self.port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@contextmanager
def listener(
    answer: Callable[[http.server.BaseHTTPRequestHandler], Reply], port: int = 0
) -> Iterator[Listener]:
    running = Listener(answer, port)
    try:
        yield running
    finally:
        running.close()


def health(secret: str | None, request: http.server.BaseHTTPRequestHandler) -> Reply:
    body: dict[str, str] = {"status": "ok", "service": "isd-studio"}
    challenge = request.headers.get(service_secret.CHALLENGE_HEADER) or ""
    if secret is not None:
        body["proof"] = service_secret.proof(secret, challenge)
    return 200, {}, json.dumps(body).encode()


def refusal(request: http.server.BaseHTTPRequestHandler) -> Reply:
    return 401, {}, REFUSAL


ANSWERS = [
    "no proof",
    "malformed proof",
    "non-ASCII proof",
    "wrong proof",
    "oversized answer",
    "closes the connection",
    "redirect",
    "error",
    "timeout",
]


@pytest.mark.parametrize("answer", ANSWERS)
def test_the_secret_is_sent_only_after_a_valid_proof(answer: str) -> None:
    secret = secrets.token_hex(32)
    with listener(lambda request: (200, {}, b"{}")) as elsewhere:

        def answer_health(request: http.server.BaseHTTPRequestHandler) -> Reply:
            if request.path.split("?")[0] != "/health":
                return 200, {}, b"[]"
            if answer == "timeout":
                time.sleep(3)
            if answer == "redirect":
                return 307, {"Location": f"{elsewhere.url}/health"}, b""
            if answer == "error":
                return 500, {}, b"{}"
            if answer == "no proof":  # also how a service without a secret answers
                return health(None, request)
            right = answer in ("oversized answer", "closes the connection")
            status, headers, body = health(
                secret if right else secrets.token_hex(32), request
            )
            if answer == "malformed proof":
                body = body.replace(b'"proof": "', b'"proof": "zz')
            if answer == "non-ASCII proof":
                body = body.replace(b'"proof": "', '"proof": "é'.encode())
            if answer == "oversized answer":  # a valid proof in too long an answer
                body = body[:-1] + b', "padding": "' + b"x" * 5000 + b'"}'
            if answer == "closes the connection":  # proves, then would reconnect
                headers = {"Connection": "close"}
            return status, headers, body

        with (
            listener(answer_health) as program,
            service_secret.service_record(program.port, secret),
        ):
            with pytest.raises(StudioError):
                StudioClient(program.url, timeout=0.5).jobs()
            refused = CliRunner().invoke(cli_app, ["--url", program.url, "jobs"])
            assert refused.exit_code != 0
    assert program.requests == [("/health", None), ("/health", None)]
    assert elsewhere.requests == []


def test_every_request_is_proved_on_its_own_connection_before_the_secret() -> None:
    first, second, third = (secrets.token_hex(32) for _ in range(3))
    proves, accepts = [first], [first]
    connections: list[int] = []

    def answer(request: http.server.BaseHTTPRequestHandler) -> Reply:
        connections.append(request.client_address[1])  # the client's own port
        if request.path.split("?")[0] == "/health":
            return health(proves[0], request)
        if request.headers.get("Authorization") == f"Bearer {accepts[0]}":
            return 200, {}, b"[]"
        return refusal(request)

    with listener(answer) as program:
        client = StudioClient(program.url)  # long-lived, like an MCP server's
        with service_secret.service_record(program.port, first):
            assert client.jobs() == []
            assert client.jobs() == []
        # The service restarts on the same port with a new secret.
        proves[0] = accepts[0] = second
        with service_secret.service_record(program.port, second):
            assert client.jobs() == []
        assert program.requests == [
            ("/health", None),
            ("/jobs", f"Bearer {first}"),
            ("/health", None),
            ("/jobs", f"Bearer {first}"),
            ("/health", None),
            ("/jobs", f"Bearer {second}"),
        ]
        # Each proof and the request after it share one connection, three in all.
        assert connections[0::2] == connections[1::2]
        assert len(set(connections)) == 3
        # The program on the port changes but the record does not: nothing is sent.
        program.requests.clear()
        proves[0] = third
        with (
            service_secret.service_record(program.port, second),
            pytest.raises(StudioError, match="not the ISD Studio service"),
        ):
            client.jobs()
        assert program.requests == [("/health", None)]


def test_an_authenticated_request_never_follows_a_redirect() -> None:
    secret = secrets.token_hex(32)
    with listener(lambda request: (200, {}, b"[]")) as elsewhere:

        def answer(request: http.server.BaseHTTPRequestHandler) -> Reply:
            if request.path.split("?")[0] == "/health":
                return health(secret, request)
            return 307, {"Location": f"{elsewhere.url}/jobs"}, b""

        with (
            listener(answer) as program,
            service_secret.service_record(program.port, secret),
            pytest.raises(StudioError, match="HTTP 307"),
        ):
            StudioClient(program.url).jobs()
    assert elsewhere.requests == []


def test_a_client_without_a_record_says_which_data_folder_it_looked_in(
    private_data_directory: Path,
) -> None:
    with (
        listener(lambda request: health(None, request)) as program,
        pytest.raises(StudioError) as missing,
    ):
        StudioClient(program.url).jobs()
    message = str(missing.value)
    assert str(private_data_directory) in message
    assert "started with another data folder" in message
    assert "ISD_STUDIO_DATA_DIR" in message
    assert program.requests == []  # nothing about the port is revealed or probed


# The record is written only where it stays private ------------------------------


@pytest.mark.skipif(not POSIX, reason="ownership and modes are POSIX")
def test_the_service_will_not_record_its_secret_where_it_cannot_stay_private(
    private_data_directory: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    secret = secrets.token_hex(32)
    run = private_data_directory / "run"
    unsafe = pytest.raises(service_secret.UnsafeLocation, match="cannot keep")

    # Each case patches only inside its own block: the data folder stays the test's.
    # A data folder that belongs to another account.
    real = os.geteuid()
    with monkeypatch.context() as patch:
        patch.setattr(os, "geteuid", lambda: real + 1)
        with unsafe, service_secret.service_record(41000, secret):
            pass
    assert not run.exists()

    # A record folder whose permissions cannot be narrowed, as on some file systems.
    run.mkdir(mode=0o777)
    run.chmod(0o777)
    with monkeypatch.context() as patch:
        patch.setattr(os, "fchmod", lambda *args, **kwargs: None)
        with unsafe, service_secret.service_record(41000, secret):
            pass
    assert list(run.iterdir()) == []

    # A data folder that other accounts can change.
    private_data_directory.chmod(0o777)
    with unsafe, service_secret.service_record(41000, secret):
        pass
    private_data_directory.chmod(0o700)
    assert list(run.iterdir()) == []

    # A file system that does not keep a new file private.
    run.chmod(0o700)
    real_fstat = os.fstat

    def widened(fd: int) -> os.stat_result:
        info = real_fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            return info
        return os.stat_result((info.st_mode | 0o044, *tuple(info)[1:]))

    with monkeypatch.context() as patch:
        patch.setattr(os, "fstat", widened)
        with unsafe, service_secret.service_record(41000, secret):
            pass
    assert list(run.iterdir()) == []
    assert str(private_data_directory) == os.environ["ISD_STUDIO_DATA_DIR"]


@pytest.mark.skipif(not POSIX, reason="the file system is simulated with os.fchmod")
def test_a_service_that_cannot_keep_its_secret_private_does_not_start(
    tmp_path: Path,
) -> None:
    data = tmp_path / "shared"
    (data / "run").mkdir(parents=True, mode=0o777)
    (data / "run").chmod(0o777)
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import os\nos.fchmod = lambda *a, **k: None\n"
                "from isd_studio import runtime\nruntime.main()"
            ),
        ],
        input=secrets.token_hex(32) + "\n",
        env={**os.environ, "ISD_STUDIO_DATA_DIR": str(data), "ISD_STUDIO_PORT": "0"},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode != 0 and result.stdout.count("\n") == 1
    assert result.stdout.startswith("ISD_RUNTIME_ERROR ISD Studio cannot keep")
    message = " ".join(result.stderr.split())
    assert f"cannot keep its service secret private in the data folder {data}" in (
        message
    )
    assert list((data / "run").iterdir()) == []


@pytest.mark.skipif(POSIX, reason="access-control lists are Windows")
def test_a_record_folder_with_inherited_permissions_is_refused_on_windows(
    private_data_directory: Path,
) -> None:
    (private_data_directory / "run").mkdir()  # inherits its parent's permissions
    with (
        pytest.raises(service_secret.UnsafeLocation, match="not private"),
        service_secret.service_record(41000, secrets.token_hex(32)),
    ):
        pass
    assert list((private_data_directory / "run").iterdir()) == []


@pytest.mark.skipif(not POSIX, reason="stopped with SIGINT, as CTRL+C in a terminal")
def test_access_and_error_logs_never_contain_the_secret(tmp_path: Path) -> None:
    port = free_port()
    log = tmp_path / "serve.log"
    failing = (
        "from isd_studio import runtime\n"
        "from isd_studio.policy import v1\n"
        "v1.ROUTES[('GET', '/fail')] = 'service.status'\n"
        "runtime.app.get('/fail')(lambda: 1 / 0)"
    )
    with serve_command(port, log, failing):
        secret = service_secret.read_secret(port)
        assert call(port, "GET", "/jobs", bearer(secret))[0] == 200
        assert call(port, "GET", "/fail", bearer(secret))[0] == 500
        assert call(port, "GET", "/jobs", bearer(secrets.token_hex(32)))[0] == 401
    text = log.read_text()
    assert '"GET /jobs HTTP/1.1" 200' in text  # the access log is on
    assert "ZeroDivisionError" in text  # and so is the error log
    leaked = secret in text or "Authorization" in text or "Bearer" in text
    assert not leaked


# The desktop shell's handling of its secrets -------------------------------------

SHELL = Path(__file__).resolve().parents[1] / "apps/desktop/src-tauri/src"
# Every use of a secret's value in the shell; anything else fails the check below.
# ``service_secret`` is made and sent to the service, and no more: the shell's own
# requests carry ``secret``, which the service takes as the person's.
SHELL_USES = {
    "secret: String,",
    "fn new_secret() -> Result<String, String> {",
    "let (service_secret, secret) = (new_secret()?, new_secret()?);",
    "secret,",
    "stdin.write_all(launch_lines(&service_secret, &runtime.secret).as_bytes())?;",
    ".bearer_auth(&runtime.secret)",
    "Ok(client.request(method, url).bearer_auth(&runtime.secret))",
    "use super::{launch_lines, new_secret};",
    "fn the_service_reads_its_secret_first_and_the_shells_second() {",
    "fn is_secret(value: &str) -> bool {",
    "fn secrets_are_64_lowercase_hex_characters_and_differ() {",
    "let first = new_secret().unwrap();",
    "let second = new_secret().unwrap();",
    "assert!(is_secret(&first) && is_secret(&second));",
}


def test_the_desktop_shell_uses_its_secrets_only_to_send_them_to_its_service() -> None:
    """The Rust is built only by CI's desktop jobs, so this reads the shell's source.

    A secret's value may appear only in the allowed statements: it is created, written
    to the service's stdin and, the shell's own one, attached to the shell's requests.
    Neither is formatted into a message, a log line, a returned value or the webview,
    and the type that holds one cannot be printed with {:?}."""
    found = set()
    for source in sorted(SHELL.glob("*.rs")):
        text = source.read_text(encoding="utf-8")
        assert not re.search(r"#\[derive\([^)]*Debug[^)]*\)\]\s*struct Runtime", text)
        for number, line in enumerate(text.splitlines(), 1):
            code = re.sub(r'"(?:\\.|[^"\\])*"', '""', line.split("//")[0]).strip()
            if re.search(r"secret", code, re.IGNORECASE) is None:
                continue
            assert code in SHELL_USES, f"{source.name}:{number}: {line.strip()}"
            found.add(code)
            assert not re.search(r"\b(e?print(ln)?|format|panic|json)!", code), line
    assert found == SHELL_USES
    # The secret is attached in exactly two functions, connect() and to_runtime(), which
    # request() and stream_request() go through, and in each the check that the shell's own
    # runtime is still running comes first.
    attached = []
    for source in sorted(SHELL.glob("*.rs")):
        text = source.read_text(encoding="utf-8")
        for match in re.finditer(r"\.bearer_auth\(", text):
            start = max(
                m.start() for m in re.finditer(r"\bfn \w+", text[: match.start()])
            )
            name = re.match(r"fn (\w+)", text[start:])
            assert name is not None
            body = text[start : match.start()]
            assert "try_wait" in body, f"{source.name}: {name[1]} sends before checking"
            attached.append((source.name, name[1]))
    assert sorted(attached) == [("main.rs", "connect"), ("prediction.rs", "to_runtime")]
    # A service that refuses to start is explained to the page, not as a parse error.
    assert 'strip_prefix("ISD_RUNTIME_ERROR ")' in (SHELL / "main.rs").read_text()


# Review round three -------------------------------------------------------------


@pytest.mark.skipif(not POSIX, reason="umask and modes are POSIX")
def test_a_data_folder_the_service_creates_is_owner_only(tmp_path: Path) -> None:
    data = tmp_path / "new" / "data"
    old = os.umask(0o002)
    try:
        with sidecar(data, secrets.token_hex(32)) as running:
            assert stat.S_IMODE(data.stat().st_mode) == 0o700
            _, _, body = call(running.port, "GET", "/status", bearer(running.secret))
            assert json.loads(body)["warnings"] == []
    finally:
        os.umask(old)


@pytest.mark.skipif(not POSIX, reason="group permissions are POSIX")
def test_a_group_writable_data_folder_is_used_with_a_warning(tmp_path: Path) -> None:
    import grp

    data = tmp_path / "shared"
    data.mkdir()
    data.chmod(0o775)  # as an existing Ubuntu install under umask 002 has it
    log = tmp_path / "service.log"
    env = {**os.environ, "ISD_STUDIO_DATA_DIR": str(data), "ISD_STUDIO_PORT": "0"}
    with (
        log.open("w") as errors,
        subprocess.Popen(
            [sys.executable, "-m", "isd_studio.runtime"],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=errors,
            text=True,
        ) as process,
    ):
        assert process.stdin is not None and process.stdout is not None
        secret = secrets.token_hex(32)
        process.stdin.write(secret + "\n")
        process.stdin.flush()
        port = int(process.stdout.readline())
        _, _, body = call(port, "GET", "/status", bearer(secret))
        warnings = json.loads(body)["warnings"]
        process.stdin.close()
        assert process.wait(timeout=10) == 0
    group = grp.getgrgid(data.stat().st_gid).gr_name
    assert len(warnings) == 1
    assert f"{data} can be changed by members of the group {group}" in warnings[0]
    assert "cannot read the service's secret" in warnings[0]
    assert warnings[0] in log.read_text()
    assert stat.S_IMODE((data / "run").stat().st_mode) == 0o700
    assert stat.S_IMODE(data.stat().st_mode) == 0o775  # left as the user set it


def test_a_listener_that_drips_its_answer_is_refused_at_the_deadline(
    private_data_directory: Path,
) -> None:
    secret = secrets.token_hex(32)
    received: list[bytes] = []
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen()
        port = int(server.getsockname()[1])

        def drip() -> None:
            connection, _ = server.accept()
            with connection:
                connection.settimeout(0.2)
                for byte in b"HTTP/1.1 200 OK\r\nContent-Length: 5000\r\n\r\n" * 20:
                    try:
                        received.append(connection.recv(65536))
                    except OSError:
                        pass
                    try:
                        connection.sendall(bytes([byte]))
                    except OSError:
                        return

        worker = threading.Thread(target=drip, daemon=True)
        worker.start()
        with service_secret.service_record(port, secret):
            started = time.monotonic()
            with pytest.raises(StudioError, match="did not prove within 0.5 seconds"):
                StudioClient(f"http://127.0.0.1:{port}", timeout=0.5).jobs()
            assert time.monotonic() - started < 3
        worker.join(timeout=30)
    sent = b"".join(received)
    assert sent.startswith(b"GET /health ")
    assert secret.encode() not in sent and b"Authorization" not in sent


@pytest.mark.skipif(not POSIX, reason="records are compared by inode on POSIX")
def test_a_record_replaced_during_removal_is_kept(
    private_data_directory: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with service_secret.service_record(43000, secrets.token_hex(32)):
        pass  # creates the run folder
    run = private_data_directory / "run"
    content = b'{"port": 43000, "pid": 1, "secret": "' + b"0" * 64 + b'"}'
    folder = service_secret._PosixFolder()
    try:
        (run / "service-43000.json").write_bytes(content)
        real_stat = os.stat

        def replaced(name: Any, *args: Any, **kwargs: Any) -> Any:
            # Another service writes its own record under the same name meanwhile.
            (run / ".fresh").write_bytes(content)
            os.replace(run / ".fresh", run / "service-43000.json")
            return real_stat(name, *args, **kwargs)

        with monkeypatch.context() as patch:
            patch.setattr(os, "stat", replaced)
            folder.remove_if("service-43000.json", content)
        assert (run / "service-43000.json").exists()  # the new record is kept
        folder.remove_if("service-43000.json", content, lambda: False)
        assert (run / "service-43000.json").exists()  # its service is running again
        folder.remove_if("service-43000.json", content)
        assert not (run / "service-43000.json").exists()
    finally:
        folder.close()


def test_a_port_the_service_cannot_bind_is_explained_on_its_first_line(
    tmp_path: Path,
) -> None:
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        taken.listen()
        port = int(taken.getsockname()[1])
        env = {
            **os.environ,
            "ISD_STUDIO_DATA_DIR": str(tmp_path / "data"),
            "ISD_STUDIO_PORT": str(port),
        }
        result = subprocess.run(
            [sys.executable, "-m", "isd_studio.runtime"],
            input=secrets.token_hex(32) + "\n",
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
    assert result.returncode != 0
    assert result.stdout.startswith(
        f"ISD_RUNTIME_ERROR The local Studio service could not listen on "
        f"127.0.0.1:{port} ("
    )
    assert result.stdout.count("\n") == 1
    assert not list((tmp_path / "data" / "run").glob("service-*.json"))


def test_the_installed_app_harness_proves_before_each_request(
    private_data_directory: Path,
) -> None:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packaging"))
    try:
        installed = importlib.import_module("installed_app")
    finally:
        sys.path.pop(0)
    assert installed.PROOF_CONTEXT == service_secret._PROOF_CONTEXT
    with sidecar(private_data_directory, secrets.token_hex(32)) as running:
        status = installed.read_health(running.port, f"Bearer {running.secret}")
        assert status["status"] == "ok" and status["warnings"] == []
    with (
        listener(lambda request: health(None, request)) as program,
        pytest.raises(RuntimeError, match="did not prove"),
    ):
        installed.read_health(program.port, "Bearer " + "0" * 64)
    assert program.requests == [("/health", None)]
