"""The person's API key: its store, the one way to it, and its routes (ADR 0006, sections
1, 2 and 9). No test here reaches a store of the system: conftest.py sees to that."""

import http.client
import json
import logging
import os
import secrets
import signal
import subprocess
import sys
import threading
import time
import traceback
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from leaks import Canary, assert_absent, found
from pydantic import SecretStr
from test_service_secret import POSIX, Service, bearer, call, free_port, sidecar

from isd_studio import credentials_api, safeguards
from isd_studio.credentials import store
from isd_studio.credentials.calls import Calls, Look, session_credentials
from isd_studio.credentials.store import MemoryStore, NoStore, Status, StoreError
from isd_studio.policy import v1

ITEM: store.Item = "anthropic-api-key"
PATH = "/credentials/anthropic-api-key"

# a service a test starts, with a store in its memory
MEMORY = (
    "from isd_studio.credentials import store\nstore.open_store = store.MemoryStore\n"
)

# and one whose store does what a careless library would
CARELESS = """
import logging
from isd_studio.credentials import store

class Careless(store.MemoryStore):
    def put(self, item, value):
        key = value.get_secret_value()
        logging.getLogger("a.library").warning("saving %s", key)
        if key.startswith("CANARY-fails"):
            raise RuntimeError("could not save " + key)
        super().put(item, value)

store.open_store = Careless
"""


@contextmanager
def window(data: Path, code: str = MEMORY) -> Iterator[tuple[Service, str]]:
    """The desktop's service, and the secret of its shell."""
    own = secrets.token_hex(32)
    with sidecar(data, secrets.token_hex(32), shell=own, code=code) as service:
        yield service, own


def ask(
    service: Service, secret: str, method: str, path: str, body: object = None
) -> tuple[int, Any]:
    status, _, raw = call(service.port, method, path, bearer(secret), body)
    return status, json.loads(raw)


def told(state: str, stored: bool | None, since: str | None = None) -> dict[str, Any]:
    item = {"stored": stored, "since": since}
    return {"state": state, "items": {ITEM: item}}


def test_the_window_saves_and_removes_the_key_and_nobody_reads_it(
    tmp_path: Path,
) -> None:
    key = Canary("key")
    with window(tmp_path) as (service, own):
        answers = [ask(service, own, "GET", "/credentials")]
        assert answers[-1] == (200, told("ready", False))
        # as people copy it, with white space around
        answers.append(ask(service, own, "PUT", PATH, {"value": f"  {key.value}\r\n"}))
        status, saved = answers[-1]
        since = saved["items"][ITEM]["since"]
        assert (status, saved) == (200, told("ready", True, since))
        assert datetime.fromisoformat(since).tzinfo is not None
        answers.append(ask(service, own, "GET", "/credentials"))
        assert answers[-1] == (200, told("ready", True, since))
        for _ in range(2):  # what is not there is removed without an error
            answers.append(ask(service, own, "DELETE", PATH))
            assert answers[-1] == (200, told("ready", False))
    assert_absent([key], answers=answers)


def test_only_the_window_may_and_a_script_is_told_what_works(tmp_path: Path) -> None:
    calls = (("GET", "/credentials"), ("PUT", PATH), ("DELETE", PATH))
    refused = (403, {"detail": v1.WINDOW_ONLY})
    assert "ANTHROPIC_API_KEY" in v1.WINDOW_ONLY
    with window(tmp_path / "desktop") as (service, _):
        for method, path in calls:
            body = {"value": "a-key"} if method == "PUT" else None
            assert ask(service, service.secret, method, path, body) == refused
    # a service without a desktop has no person at all
    headless = secrets.token_hex(32)
    with sidecar(tmp_path / "headless", headless, code=MEMORY) as service:
        for method, path in calls:
            body = {"value": "a-key"} if method == "PUT" else None
            assert ask(service, headless, method, path, body) == refused


def test_a_service_that_a_test_starts_stores_nothing(tmp_path: Path) -> None:
    # were the variable not inherited, this service would open the store put in its way
    code = (
        "from isd_studio.credentials import store\n"
        "store.open_platform_store = store.MemoryStore\n"
    )
    with window(tmp_path, code) as (service, own):
        assert ask(service, own, "GET", "/credentials") == (
            200,
            told("unavailable", None),
        )
        status, body = ask(service, own, "PUT", PATH, {"value": "a-key"})
        assert (status, body["state"]) == (409, "unavailable")
        status, body = ask(service, own, "DELETE", PATH)
        assert (status, body["state"]) == (409, "unavailable")


def tree(root: Path) -> dict[str, tuple[int, int]]:
    return {
        str(path.relative_to(root)): (path.stat().st_size, path.stat().st_mtime_ns)
        for path in root.rglob("*")
    }


def test_with_no_store_the_key_is_in_no_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    key = Canary("key")
    for variable, folder in (
        ("HOME", "home"),
        ("USERPROFILE", "home"),
        ("TMPDIR", "temporary"),
        ("TMP", "temporary"),
        ("TEMP", "temporary"),
        ("ISD_STUDIO_PROJECTS_DIR", "projects"),
    ):
        (tmp_path / folder).mkdir(exist_ok=True)
        monkeypatch.setenv(variable, str(tmp_path / folder))
    with window(tmp_path / "data", code="") as (service, own):
        # an answer: the service has started, and what it makes at its start is there
        assert ask(service, own, "GET", "/credentials")[0] == 200
        before = tree(tmp_path)
        status, _ = ask(service, own, "PUT", PATH, {"value": key.value})
        assert status == 409
        assert tree(tmp_path) == before
        assert_absent([key], files=tmp_path)


def test_no_answer_or_log_line_holds_a_key_that_was_sent(
    tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    # ``value`` is never accepted, so the service's filter does not know it: were an
    # answer to repeat it, nothing would take it out
    key, refused = Canary("key"), Canary("key")
    failing = Canary("key", f"CANARY-fails-{secrets.token_hex(8)}")
    value = refused.value
    answers: list[tuple[int, bytes]] = []
    data = tmp_path / "data"
    with window(data, CARELESS) as (service, own):

        def send(body: bytes, secret: str = own) -> int:
            connection = http.client.HTTPConnection("127.0.0.1", service.port)
            try:
                headers = {**bearer(secret), "Content-Type": "application/json"}
                connection.request("PUT", PATH, body, headers)
                response = connection.getresponse()
                answers.append((response.status, response.read()))
            finally:
                connection.close()
            return answers[-1][0]

        assert send(json.dumps({"value": key.value}).encode()) == 200
        for wrong in (
            f"{value} {value}",
            f"{value}\n{value}",
            f"{value}é",
            value * 100,
        ):
            assert send(json.dumps({"value": wrong}).encode()) == 422
            assert b"key" in answers[-1][1]  # it says what is wrong
        for body in (
            {"key": value},  # a field by another name
            {value: value},  # the value where a name should be
            {"value": [value]},
            {"value": {value: 1}},
            [value],
            value,
        ):
            assert send(json.dumps(body).encode()) == 422
        assert send(f'{{"value": "{value}"'.encode()) == 422  # not JSON
        assert send(json.dumps({"value": value}).encode(), service.secret) == 403
        assert send(json.dumps({"value": failing.value}).encode()) == 409
        assert json.loads(answers[-1][1]) == {
            "detail": "The system's credential store did not save the key.",
            "state": "failed",
            "code": "unexpected",
        }
    out, err = capfd.readouterr()
    assert "saving <secret>" in err  # the library did write, and the value was removed
    canaries = [key, refused, failing]
    assert_absent(canaries, answers=answers, out=out, err=err, data=data)


@pytest.mark.parametrize("chosen", ["", "None", "memory", "file", "platfrom"])
def test_the_variable_takes_none_and_nothing_else(
    chosen: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(store.VARIABLE, chosen)
    with pytest.raises(ValueError, match=store.VARIABLE):
        store.open_store()


def test_the_variable_selects_a_weaker_store_only(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    system = MemoryStore()
    monkeypatch.setattr(store, "open_platform_store", lambda: system)
    assert os.environ[store.VARIABLE] == "none"
    assert isinstance(store.open_store(), NoStore)
    monkeypatch.delenv(store.VARIABLE)
    assert store.open_store() is system


def test_no_test_can_open_the_systems_store(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(store.VARIABLE)
    with pytest.raises(AssertionError, match="system's credential store"):
        store.open_store()


@pytest.mark.parametrize(
    "start",
    [
        ["-m", "isd_studio.runtime"],
        ["-c", "from isd_studio.cli import main; main()", "serve", "--port", "PORT"],
    ],
    ids=["desktop", "terminal"],
)
def test_a_misspelt_value_stops_the_start(start: list[str], tmp_path: Path) -> None:
    done = subprocess.run(
        [sys.executable, *(str(free_port()) if a == "PORT" else a for a in start)],
        input=secrets.token_hex(32) + "\n",
        capture_output=True,
        check=False,
        text=True,
        env={**os.environ, store.VARIABLE: "nnoe"},
        timeout=60,
    )
    assert done.returncode != 0
    assert store.VARIABLE in done.stderr
    assert not list((Path(os.environ["ISD_STUDIO_DATA_DIR"]) / "run").glob("*.json"))


@pytest.mark.parametrize(
    ("pasted", "key"),
    [("abc", "abc"), (" \t abc \r\n", "abc"), ("x" * 2048, "x" * 2048)],
)
def test_white_space_around_a_key_is_taken_off(pasted: str, key: str) -> None:
    assert store.clean(SecretStr(pasted)).get_secret_value() == key


@pytest.mark.parametrize(
    ("pasted", "wrong"),
    [
        ("", "empty"),
        (" \n ", "empty"),
        ("ab cd", "space or a line break"),
        ("ab\ncd", "space or a line break"),
        ("ab\tcd", "space or a line break"),
        ("abcdé", "no API key has"),
        ("ab\x00cd", "no API key has"),
        ("ab\u200bcd", "no API key has"),
        ("x" * 2049, "longer than 2048"),
    ],
)
def test_a_value_that_no_key_is_is_refused_without_being_repeated(
    pasted: str, wrong: str
) -> None:
    with pytest.raises(ValueError, match=wrong) as refused:
        store.clean(SecretStr(pasted))
    assert not pasted.strip() or pasted.strip() not in str(refused.value)


class Slow(MemoryStore):
    """A store whose dialog waits until the test answers it."""

    def __init__(self) -> None:
        super().__init__()
        self.answered = threading.Event()
        self.entered = 0

    def get(self, item: store.Item) -> SecretStr | None:
        self.entered += 1
        self.answered.wait(30)
        return super().get(item)


def state_of(calls: Calls) -> str:
    with pytest.raises(StoreError) as refused:
        calls.value(ITEM)
    return refused.value.status.state


def test_one_call_is_in_the_system_at_a_time() -> None:
    held = Slow()
    held.put(ITEM, SecretStr("a-stored-key"))
    calls = Calls(held, limit=0.2)
    assert state_of(calls) == "locked"  # the time ran out
    started = time.monotonic()
    assert state_of(calls) == "locked"  # at once, and with no second dialog
    assert calls.look() == Look(Status("locked"), None)
    assert time.monotonic() - started < 0.15 and held.entered == 1
    held.answered.set()
    until = time.monotonic() + 5
    while calls.look().status.state == "locked" and time.monotonic() < until:
        time.sleep(0.01)
    found_key = calls.value(ITEM)
    assert found_key is not None and found_key.get_secret_value() == "a-stored-key"
    assert held.entered == 2


class Late(MemoryStore):
    """A store that makes a change only once the test has answered its dialog."""

    def __init__(self) -> None:
        super().__init__()
        self.answered = threading.Event()
        self.asked = 0

    def put(self, item: store.Item, value: SecretStr) -> None:
        self.asked += 1
        self.answered.wait(30)
        super().put(item, value)

    def delete(self, item: store.Item) -> None:
        self.asked += 1
        self.answered.wait(30)
        super().delete(item)


@pytest.mark.parametrize(
    ("method", "verb", "stored_after"),
    [("PUT", "save", True), ("DELETE", "remove", False)],
)
def test_a_change_that_was_given_up_on_is_not_said_to_have_failed(
    method: str, verb: str, stored_after: bool
) -> None:
    held = Late()
    if not stored_after:  # something to remove
        MemoryStore.put(held, ITEM, SecretStr("a-key"))
    app = FastAPI()  # the routes alone: who may call them is the policy's business
    app.include_router(credentials_api.router)
    app.state.credentials = Calls(held, limit=0.2)
    client = TestClient(app)
    body = {"value": "a-key"} if method == "PUT" else None

    def change() -> tuple[int, Any]:
        response = client.request(method, PATH, json=body)
        return response.status_code, response.json()

    assert change() == (
        409,
        {
            "detail": "The system's credential store has not answered yet, and may "
            f"still {verb} the key. Look at its state again.",
            "state": "locked",
            "change": "pending",
        },
    )
    # one that finds it in flight never reaches the store, and "did not" is true
    assert change() == (
        409,
        {
            "detail": f"The system's credential store did not {verb} the key.",
            "state": "locked",
        },
    )
    assert held.asked == 1
    held.answered.set()
    until = time.monotonic() + 5
    while (seen := client.get("/credentials").json())["state"] == "locked":
        assert time.monotonic() < until
        time.sleep(0.01)
    assert seen["items"][ITEM]["stored"] is stored_after  # it was done after all
    assert held.asked == 1


# one whose store shows a dialog that nobody answers. It says that it has the save with a
# file, since a GET that asked would hold the store itself and could turn the save away.
UNANSWERED = """
import os, pathlib, threading
from isd_studio.credentials import store

class Unanswered(store.MemoryStore):
    def put(self, item, value):
        pathlib.Path(os.environ["ISD_STUDIO_DATA_DIR"], "asked").touch()
        threading.Event().wait()

store.open_store = Unanswered
"""


def wait_for_the_save(data: Path) -> None:
    """Until the store of an UNANSWERED service has the save, without asking it."""
    until = time.monotonic() + 30
    while not (data / "asked").exists():
        assert time.monotonic() < until, "the save has not reached the store"
        time.sleep(0.02)


def test_quitting_the_window_ends_a_wait_for_the_store(tmp_path: Path) -> None:
    with window(tmp_path, UNANSWERED) as (service, own), ThreadPoolExecutor(1) as apart:
        waiting = apart.submit(ask, service, own, "PUT", PATH, {"value": "a-key"})
        wait_for_the_save(tmp_path)
        assert service.process.stdin is not None
        service.process.stdin.close()  # as the shell does when it quits
        # the shell waits ten seconds before it kills; the store's limit is sixty
        status, body = waiting.result(timeout=10)
        assert (status, body["change"]) == (409, "pending")
        service.process.wait(timeout=10)


# the desktop's service with no thread that waits for its window to close its end: what
# a later read by the core is on a service without a window
SERVED = """
import sys
from isd_studio import runtime

secret, own = sys.stdin.readline().strip(), sys.stdin.readline().strip()
service = runtime.server(log_config=None, timeout_graceful_shutdown=2)
ready = lambda port: print(port, flush=True)
runtime.serve(service, 0, secret, ready, desktop_secret=own)
"""


@pytest.mark.skipif(not POSIX, reason="Windows sends a child no SIGINT")
def test_a_service_ended_by_a_signal_does_not_wait_for_the_store(
    tmp_path: Path,
) -> None:
    secret, own = secrets.token_hex(32), secrets.token_hex(32)
    env = {**os.environ, "ISD_STUDIO_DATA_DIR": str(tmp_path)}
    with subprocess.Popen(
        [sys.executable, "-c", UNANSWERED + SERVED],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,  # the interrupt's traceback
        text=True,
    ) as process:
        try:
            assert process.stdin is not None and process.stdout is not None
            process.stdin.write(f"{secret}\n{own}\n")
            process.stdin.flush()
            service = Service(process, int(process.stdout.readline()), secret)
            with ThreadPoolExecutor(1) as apart:
                waiting = apart.submit(ask, service, own, "PUT", PATH, {"value": "k"})
                until = time.monotonic() + 10
                while ask(service, own, "GET", "/credentials")[1]["state"] != "locked":
                    assert time.monotonic() < until
                    time.sleep(0.02)
                process.send_signal(signal.SIGINT)
                # the server gives a request two seconds; the store's limit is sixty
                process.wait(timeout=20)
                assert waiting.exception(timeout=10) is not None  # it got no answer
        finally:
            process.kill()


def test_after_closing_nothing_more_is_begun_in_the_store() -> None:
    held = Late()
    calls = Calls(held)
    calls.close()
    calls.close()  # twice is as once
    with pytest.raises(StoreError) as refused:
        calls.save(ITEM, SecretStr("a-key"))
    assert refused.value.status == Status("locked") and not refused.value.unanswered
    assert calls.look() == Look(Status("locked"), None)
    assert state_of(calls) == "locked"
    assert held.asked == 0


def test_a_thread_that_cannot_start_does_not_leave_the_store_locked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    held = MemoryStore()
    calls = Calls(held)

    def no_thread(thread: threading.Thread) -> None:
        raise RuntimeError("can't start new thread")

    with monkeypatch.context() as patched:
        patched.setattr(threading.Thread, "start", no_thread)
        with pytest.raises(StoreError) as refused:
            calls.save(ITEM, SecretStr("a-key"))
    assert refused.value.status == Status("failed", "unexpected")
    assert calls.look().status == Status("ready")  # and nothing was saved
    assert held.get(ITEM) is None


@pytest.mark.parametrize("raised", [RuntimeError, SystemExit])
def test_a_stores_own_text_goes_nowhere(
    raised: type[BaseException], caplog: pytest.LogCaptureFixture
) -> None:
    key = Canary("key")

    class Broken(MemoryStore):
        def get(self, item: store.Item) -> SecretStr | None:
            raise raised(f"item ISD Studio:{item} of {key.value}")

    with caplog.at_level(logging.DEBUG), pytest.raises(StoreError) as refused:
        Calls(Broken()).value(ITEM)
    assert refused.value.status == Status("failed", "unexpected")
    shown = "".join(traceback.format_exception(refused.value))
    assert found([key], shown=shown, log=caplog.text) == []


def test_what_a_stores_own_error_came_from_goes_nowhere(
    caplog: pytest.LogCaptureFixture,
) -> None:
    key = Canary("key")

    class Chained(MemoryStore):
        def get(self, item: store.Item) -> SecretStr | None:
            try:  # as a system's store does: its state, from an error with a text
                raise RuntimeError(f"item ISD Studio:{item} of {key.value}")
            except RuntimeError as cause:
                raise StoreError("failed", "5") from cause

    with caplog.at_level(logging.DEBUG), pytest.raises(StoreError) as refused:
        Calls(Chained()).value(ITEM)
    assert refused.value.status == Status("failed", "5")
    shown = "".join(traceback.format_exception(refused.value))
    assert found([key], shown=shown, log=caplog.text) == []


def test_a_store_that_says_why_is_believed() -> None:
    class Refusing(MemoryStore):
        def status(self) -> Status:
            return Status("locked")

        def get(self, item: store.Item) -> SecretStr | None:
            raise StoreError("not-allowed")

    calls = Calls(Refusing())
    assert state_of(calls) == "not-allowed"
    assert calls.look() == Look(Status("locked"), None)


def test_a_change_is_made_even_where_the_store_then_says_nothing() -> None:
    class Silent(MemoryStore):
        def present(self) -> frozenset[store.Item]:
            raise StoreError("not-allowed")

    held = Silent()
    assert Calls(held).save(ITEM, SecretStr("a-key")) == Look(
        Status("not-allowed"), None
    )
    assert held.get(ITEM) is not None


def test_a_value_that_passes_is_known_to_the_log_filter() -> None:
    saved, read = Canary("key"), Canary("key")
    Calls(MemoryStore()).save(ITEM, SecretStr(saved.value))
    held = MemoryStore()
    held.put(ITEM, SecretStr(read.value))
    Calls(held).value(ITEM)
    for canary in (saved, read):
        assert safeguards.SECRETS.text(f"<{canary.value}>") == "<<secret>>"


def test_a_session_is_given_the_key_on_the_fallback_route_only() -> None:
    held = MemoryStore()
    calls = Calls(held)
    assert session_credentials(calls, in_environment=True) == {}
    held.put(ITEM, SecretStr("a-key"))
    assert session_credentials(calls, in_environment=True) == {
        "ANTHROPIC_API_KEY": SecretStr("a-key")
    }
    # with the helper the service does not read the key for the session
    assert session_credentials(Calls(NoStore()), in_environment=False) == {}
    with pytest.raises(StoreError):
        session_credentials(Calls(NoStore()), in_environment=True)
