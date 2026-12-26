"""The service's secrets and the values callers send stay out of its answers and logs
(ADR 0006, section 9), tried on the service itself with planted values."""

import ast
import dataclasses
import importlib
import json
import os
import pkgutil
import re
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import typer
from leaks import Canary, assert_absent, found
from pydantic import BaseModel, SecretStr
from test_service_secret import POSIX, bearer, call, free_port, serve_command, sidecar

from isd_agent_bridge.host import MintedToken
from isd_agent_bridge.interface import SessionSecrets
from isd_studio import runtime, service_secret
from isd_studio.cli.app import app as cli_app

# Routes that fail the way careless ones would: the secret and a token that nobody
# registered in a library's log call, the secret in the text of an exception that nobody
# catches, and in a validator's message. And one that tells what only the service can.
FAULTY = """
import logging, os, sys
from pydantic import BaseModel, field_validator
from isd_studio import runtime
from isd_studio.policy import v1

for method, path in (("GET", "/test-fails"), ("POST", "/test-validates"), ("GET", "/test-limits")):
    v1.ROUTES[method, path] = "service.status"  # without a row a route is refused

if sys.platform != "win32":
    # allow core files first, so that the service is seen to forbid them
    import resource
    hard = resource.getrlimit(resource.RLIMIT_CORE)[1]
    resource.setrlimit(resource.RLIMIT_CORE, (hard, hard))

@runtime.app.get("/test-fails")
def fails():
    secret = runtime.app.state.service_secret
    logging.getLogger("a.library").warning("sent Bearer %s", secret)
    logging.getLogger("a.library").warning("and %s", "sk-" + "z" * 24)
    own = runtime.app.state.desktop_secret
    if own:
        logging.getLogger("a.library").warning("the shell holds %s", own)
    raise RuntimeError("could not use " + secret)

class Note(BaseModel):
    note: str

    @field_validator("note")
    @classmethod
    def refuse(cls, value):
        raise ValueError("refused " + value)

@runtime.app.post("/test-validates")
def validates(body: Note):
    return {}

@runtime.app.get("/test-limits")
def limits():
    reply = {"environ": dict(os.environ)}
    if sys.platform != "win32":
        import resource
        reply["core"] = list(resource.getrlimit(resource.RLIMIT_CORE))
    if sys.platform == "linux":
        import ctypes
        reply["dumpable"] = ctypes.CDLL(None).prctl(3, 0, 0, 0, 0)  # PR_GET_DUMPABLE
    return reply
"""


def test_the_desktop_service_writes_no_secret_and_answers_with_none(
    tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    secret, sent, shell = Canary("secret"), Canary("key"), Canary("secret")
    data = tmp_path / "data"
    answers: list[tuple[int, dict[str, str], bytes]] = []
    with sidecar(data, secret.value, code=FAULTY, shell=shell.value) as service:

        def ask(
            method: str,
            path: str,
            headers: dict[str, str] | None = None,
            body: object = None,
        ) -> tuple[int, dict[str, str], bytes]:
            answers.append(call(service.port, method, path, headers, body))
            return answers[-1]

        right = bearer(secret.value)
        assert ask("GET", "/status", right)[0] == 200
        assert ask("GET", "/status", bearer(shell.value))[0] == 200
        # the service has it in memory alone: its children are given neither secret
        environ = json.loads(ask("GET", "/test-limits", right)[2])["environ"]
        assert_absent([secret, shell], environ=environ)
        assert ask("GET", "/status")[0] == 401
        assert ask("GET", "/status", bearer(sent.value))[0] == 401
        for body in (
            {"sequence": "A", "api_key": sent.value},  # a field that is not there
            {"sequence": [sent.value]},  # the wrong type around it
            {"sequence": sent.value * 2000},  # too long
            {"api_key": sent.value},  # beside a missing field
        ):
            status, _, raw = ask("POST", "/predictions", right, body=body)
            assert status == 422
            for error in json.loads(raw)["detail"]:
                assert sorted(error) == ["loc", "msg", "type"]
        # the service's own secret where an error names it or quotes it
        named: tuple[tuple[str, object, str], ...] = (
            ("/predictions", {"sequence": "A", secret.value: 1}, "loc"),
            ("/test-validates", {"note": secret.value}, "msg"),
            ("/test-validates", {"note": shell.value}, "msg"),
        )
        for path, quoting, where in named:
            status, _, raw = ask("POST", path, right, body=quoting)
            assert status == 422 and "<secret>" in str(
                json.loads(raw)["detail"][0][where]
            )
        status, _, raw = ask("GET", "/test-fails", right)
        assert (status, raw) == (500, b"Internal Server Error")
    out, err = capfd.readouterr()
    bodies = [raw for _, _, raw in answers]
    headers = [sent_back for _, sent_back, _ in answers]
    canaries = [secret, sent, shell]
    assert_absent(canaries, bodies=bodies, headers=headers, out=out, err=err)
    assert "sent Bearer <secret>" in err  # the lines were written, without the value
    assert "the shell holds <secret>" in err
    # and without what only has a token's shape
    assert "and <secret>" in err and "z" * 24 not in err
    assert "RuntimeError: could not use <secret>" in err
    # the service record, the one file that holds the secret, is gone with the service
    assert_absent(canaries, data=data)


@pytest.mark.skipif(not POSIX, reason="stopped with SIGINT, as CTRL+C in a terminal")
def test_serve_in_a_terminal_writes_no_secret(tmp_path: Path) -> None:
    port, log = free_port(), tmp_path / "serve.log"
    with serve_command(port, log, code=FAULTY) as process:
        secret = Canary("secret", service_secret.read_secret(port))
        right = bearer(secret.value)
        # uvicorn's own access log writes the path as it was asked for
        assert call(port, "GET", f"/status?x={secret.value}", right)[0] == 200
        assert call(port, "GET", "/test-fails", right)[0] == 500
        limits = json.loads(call(port, "GET", "/test-limits", right)[2])
        assert limits["core"] == [0, 0] and limits.get("dumpable", 0) == 0
        # what the service's children inherit holds no secret; only it can tell on Linux
        assert_absent([secret], environ=limits["environ"])
        assert process.poll() is None
    written = log.read_text()
    assert_absent([secret], log=written)
    assert '"GET /status?x=<secret> HTTP/1.1"' in written  # still an access line
    assert "Logging error" not in written
    assert "could not use <secret>" in written


def test_the_service_leaves_no_core_file_and_cannot_be_read(tmp_path: Path) -> None:
    secret = Canary("secret")
    with sidecar(tmp_path, secret.value, code=FAULTY) as service:
        status, _, raw = call(service.port, "GET", "/test-limits", bearer(secret.value))
        if sys.platform == "linux" and os.geteuid() != 0:
            with pytest.raises(PermissionError):
                Path(f"/proc/{service.process.pid}/environ").read_bytes()
    assert status == 200
    limits = json.loads(raw)
    assert limits.get("core", [0, 0]) == [0, 0]
    assert ("core" in limits) == (os.name != "nt")
    assert limits.get("dumpable", 0) == 0
    assert ("dumpable" in limits) == (sys.platform == "linux")


CRASHING = """
import sys, typer
from isd_studio.cli.app import app

app.pretty_exceptions_show_locals = {show}

@app.command("test-crash")
def crash():
    held = sys.stdin.readline().strip()
    raise RuntimeError("it failed")

sys.argv = ["isd-studio", "test-crash"]
app()
"""


def crash(show: bool, value: str) -> str:
    done = subprocess.run(
        [sys.executable, "-c", CRASHING.format(show=show)],
        input=value + "\n",
        capture_output=True,
        check=False,
        text=True,
        env={**os.environ, "COLUMNS": "200", "FORCE_COLOR": "1"},
        timeout=60,
    )
    assert done.returncode != 0 and "it failed" in done.stderr
    return done.stdout + done.stderr


def test_a_command_that_crashes_does_not_print_its_local_values() -> None:
    assert isinstance(cli_app, typer.Typer)
    assert cli_app.pretty_exceptions_show_locals is False
    canary = Canary("key")
    assert_absent([canary], shown=crash(False, canary.value))
    # the control: with the option on, the same crash prints it, so this test can see it
    assert found([canary], shown=crash(True, canary.value))


# -- every model that has a field for a secret

NAMED = re.compile(r"(^|_)(token|secret|key|apikey|password|passwd|credential)s?($|_)")


def named_like_a_secret(name: str) -> bool:
    words = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", name)  # apiKey as api_Key
    return NAMED.search(words.lower()) is not None


NOT_A_SECRET = {
    "McpServer.secret_env": "names of environment variables, not their values",
    "BridgeHost.tokens": "the object that mints tokens",
    "UsageData.tokens": "how many tokens a model used",
}


UNLOADED = (
    "isd_studio.credentials._security",
    "isd_studio.credentials._advapi32",
)
"""What reaches a system's store, which no test loads (conftest.py). It declares calls."""


def records() -> Iterator[tuple[type, dict[str, Any]]]:
    """Every pydantic model, dataclass and NamedTuple of Studio's packages."""
    for package in ("isd_studio", "isd_agent_bridge", "isd_workspace_protocol"):
        root = importlib.import_module(package)
        for info in pkgutil.walk_packages(root.__path__, package + "."):
            if info.name.endswith("__main__") or info.name in UNLOADED:
                continue
            module = importlib.import_module(info.name)
            for value in vars(module).values():
                if not isinstance(value, type) or value.__module__ != info.name:
                    continue
                if issubclass(value, BaseModel):
                    fields = value.model_fields.items()
                    yield value, {name: f.annotation for name, f in fields}
                elif dataclasses.is_dataclass(value):
                    yield value, {f.name: f.type for f in dataclasses.fields(value)}
                elif issubclass(value, tuple) and hasattr(value, "_fields"):
                    hints = getattr(value, "__annotations__", {})
                    yield value, {name: hints.get(name) for name in value._fields}


def test_a_field_named_like_a_secret_is_a_secret_type() -> None:
    seen, plain = set(), []
    for record, fields in records():
        for name, kind in fields.items():
            where = f"{record.__name__}.{name}"
            if named_like_a_secret(name):
                seen.add(where)
                if "SecretStr" not in str(kind) and where not in NOT_A_SECRET:
                    plain.append(f"{record.__module__}.{where}: {kind}")
    assert not plain
    assert set(NOT_A_SECRET) <= seen  # no excuse for a field that is gone
    assert all(map(named_like_a_secret, ("apiKey", "sessionToken", "API_KEY", "key")))
    assert not any(map(named_like_a_secret, ("keyboard", "monkey", "tokenizer")))
    assert "isd_workspace_protocol" in {
        r.__module__.split(".")[0] for r, _ in records()
    }
    assert "SessionSecrets.session_token" in seen  # the walk does reach the models


def test_no_route_takes_a_secret_in_its_address() -> None:
    """A path and a query string reach the access logs that a server or a proxy
    writes."""
    declared = set()
    for path, methods in runtime.app.openapi()["paths"].items():
        declared |= set(re.findall(r"{(\w+)", path))
        for operation in methods.values():
            declared |= {
                parameter["name"]
                for parameter in operation.get("parameters", [])
                if parameter["in"] in ("path", "query")
            }
    assert "project_id" in declared  # the walk does reach the routes
    assert not [name for name in sorted(declared) if named_like_a_secret(name)]


def test_the_modules_the_walk_leaves_out_hold_no_record() -> None:
    source = Path(__file__).resolve().parent.parent / "src"
    for name in UNLOADED:
        path = source.joinpath(*name.split(".")).with_suffix(".py")
        tree = ast.parse(path.read_text(encoding="utf-8"))
        assert not [
            node.name for node in ast.walk(tree) if isinstance(node, ast.ClassDef)
        ]


def test_a_model_that_holds_secrets_shows_none() -> None:
    token, key, server = Canary("token"), Canary("key"), Canary("key")
    held = SessionSecrets(
        session_token=SecretStr(token.value),
        credentials={"ANTHROPIC_API_KEY": SecretStr(key.value)},
        server_secrets={"NAME": SecretStr(server.value)},
    )
    minted = MintedToken(SecretStr(token.value), Path("token-file"))
    shown: list[object] = [repr(held), str(held), repr(minted), str(minted)]
    shown += [held.model_dump(mode="json"), held.model_dump_json()]
    try:
        SessionSecrets.model_validate({"session_token": 3, "credentials": key.value})
    except ValueError as error:
        shown.append(str(error))
    assert len(shown) == 7
    assert_absent([token, key, server], shown=shown)
