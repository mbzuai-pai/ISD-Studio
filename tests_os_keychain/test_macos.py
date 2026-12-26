"""The macOS keychain itself: the temporary one that the job made the default. A call
that does not come back means the system is asking the person, which no test can answer;
each call that must not ask is given a time limit."""

import os
import subprocess
import threading
from collections.abc import Callable, Iterator
from typing import TypeVar

import pytest

from isd_studio.credentials.macos import VALUE, Constant, MacStore
from isd_studio.credentials.store import Status, StoreError

from .stores import ITEM, round_trip

pytestmark = pytest.mark.os_keychain

SOON = 20.0  # seconds
Result = TypeVar("Result")


def security(*arguments: str) -> str:
    command = ["/usr/bin/security", *arguments]
    done = subprocess.run(
        command, check=True, capture_output=True, text=True, timeout=30
    )
    return done.stdout


def answered(call: Callable[[], Result]) -> Result:
    """What ``call`` gives or raises, which has to come at once."""
    given: list[Result] = []
    raised: list[BaseException] = []

    def run() -> None:
        try:
            given.append(call())
        except BaseException as error:  # noqa: BLE001 - raised again below
            raised.append(error)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    thread.join(SOON)
    assert not thread.is_alive(), "no answer: the system is asking the person"
    if raised:
        raise raised[0]
    return given[0]


@pytest.fixture
def store(service: str) -> Iterator[MacStore]:
    yield MacStore(service)
    command = ["/usr/bin/security", "delete-generic-password", "-s", service]
    subprocess.run(command, check=False, capture_output=True, timeout=30)


def made_by_security(store: MacStore) -> None:
    """An item that this Python is not on the access list of."""
    security(
        "add-generic-password", "-s", store.service, "-a", ITEM, "-w", "made-up",
        "-T", "",
    )  # fmt: skip


def test_round_trip(store: MacStore) -> None:
    round_trip(store)


def test_looking_at_another_programs_item_asks_nothing(store: MacStore) -> None:
    made_by_security(store)
    assert answered(store.status) == Status("ready")
    assert answered(store.present) == {ITEM}
    assert answered(lambda: store.since(ITEM)) is not None


def test_looking_at_a_locked_keychain_asks_nothing(store: MacStore) -> None:
    made_by_security(store)
    keychain = security("default-keychain", "-d", "user").strip().strip('"')
    security("lock-keychain", keychain)
    try:
        assert answered(store.status).state in ("ready", "locked")
        try:
            assert answered(store.present) == {ITEM}
        except StoreError as error:  # it would have had to ask
            assert error.status == Status("locked")
    finally:
        password = os.environ["ISD_OS_KEYCHAIN_PASSWORD"]  # the temporary one's
        security("unlock-keychain", "-p", password, keychain)


def test_a_read_that_may_not_ask_fails_at_once(store: MacStore) -> None:
    """The read the helper will make (ADR 0006, section 3)."""
    from isd_studio.credentials import _security

    made_by_security(store)
    query = {
        "kSecClass": Constant("kSecClassGenericPassword"),
        "kSecAttrService": store.service,
        "kSecAttrAccount": ITEM,
        "kSecUseAuthenticationUI": Constant("kSecUseAuthenticationUIFail"),
        **VALUE,
    }
    status, found = answered(lambda: _security.find_value(query))
    assert status != 0
    assert found is None
