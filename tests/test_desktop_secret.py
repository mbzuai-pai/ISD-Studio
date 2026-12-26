"""The desktop shell's own secret, and who a request is from by the secret it carries
(ADR 0006, sections 4 and 11), tried on the service itself."""

import json
import os
import re
import secrets
import sqlite3
import subprocess
import sys
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

import pytest
from leaks import Canary, assert_absent
from test_service_secret import Service, bearer, call, sidecar

from isd_studio import runtime

SHELL = Path(__file__).parents[1] / "apps" / "desktop" / "src-tauri" / "src" / "main.rs"


@contextmanager
def desktop(data: Path) -> Iterator[tuple[Service, str]]:
    own = secrets.token_hex(32)
    with sidecar(data, secrets.token_hex(32), shell=own) as service:
        yield service, own


def status(service: Service, headers: object) -> int:
    return call(service.port, "GET", "/status", headers)[0]  # type: ignore[arg-type]


def test_the_service_takes_the_shells_secret_and_keeps_it_out_of_its_record(
    tmp_path: Path,
) -> None:
    with desktop(tmp_path) as (service, own):
        assert status(service, bearer(own)) == 200
        assert status(service, bearer(service.secret)) == 200
        assert status(service, bearer(secrets.token_hex(32))) == 401
        # two credentials are refused, even though each would do alone
        both = [*bearer(own).items(), *bearer(service.secret).items()]
        assert status(service, both) == 401
        record = tmp_path / "run" / f"service-{service.port}.json"
        written = record.read_text()
        assert service.secret in written and own not in written


def test_a_job_records_who_asked_for_it(tmp_path: Path) -> None:
    with desktop(tmp_path) as (service, own):
        asked = []
        for secret in (own, service.secret):
            code, _, raw = call(
                service.port,
                "POST",
                "/jobs",
                bearer(secret),
                {"operation": "runtime.check_device", "device": "cpu"},
            )
            assert code == 202, raw
            asked.append(json.loads(raw)["id"])
        with closing(sqlite3.connect(tmp_path / "jobs.sqlite3", timeout=10)) as db:
            recorded = dict(db.execute("SELECT job_id, kind FROM job_submitters"))
    assert [recorded[job] for job in asked] == ["person", "local"]


def test_a_service_without_a_desktop_holds_no_second_secret(tmp_path: Path) -> None:
    second = secrets.token_hex(32)
    with sidecar(tmp_path, secrets.token_hex(32)) as service:
        assert status(service, bearer(service.secret)) == 200
        assert service.process.stdin is not None
        # a second line that nothing announced is not read as a secret
        service.process.stdin.write(second + "\n")
        service.process.stdin.flush()
        assert status(service, bearer(second)) == 401


@pytest.mark.parametrize(
    "second", ["nothing", "the same secret", "something else", "an empty line"]
)
def test_the_service_does_not_start_without_the_secret_the_shell_announced(
    tmp_path: Path, second: str
) -> None:
    secret, other = Canary("secret"), Canary("key")
    lines = {
        "nothing": "",
        "the same secret": secret.value + "\n",
        "something else": other.value + "\n",
        "an empty line": "\n",
    }
    done = subprocess.run(
        [sys.executable, "-m", "isd_studio.runtime", runtime.DESKTOP_ARGUMENT],
        env={**os.environ, "ISD_STUDIO_DATA_DIR": str(tmp_path)},
        input=secret.value + "\n" + lines[second],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert done.returncode != 0
    # said where the shell reads the port, so that it can show the reason
    assert done.stdout.startswith("ISD_RUNTIME_ERROR The desktop program did not send")
    assert_absent([secret, other], out=done.stdout, err=done.stderr)


def test_the_shell_announces_its_secret_as_the_service_expects() -> None:
    declared = re.search(
        r'const DESKTOP_ARGUMENT: &str = "([^"]*)";', SHELL.read_text("utf-8")
    )
    assert declared and declared[1] == runtime.DESKTOP_ARGUMENT
