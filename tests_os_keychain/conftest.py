"""Tests of the systems' real stores of credentials. They run only in the store's own
jobs (packaging/os_keychain_guard.py says when), and are skipped everywhere else. The
folder is outside ``testpaths``, so an ordinary run does not collect them."""

import os
import secrets
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "packaging"))

import os_keychain_guard as guard

# a test of another system is not collected, so that none has to be skipped
_HERE_ARE = {
    "darwin": {"test_macos.py"},
    "win32": {"test_windows.py"},
    "linux": {
        "test_linux.py"
        if os.environ.get("DBUS_SESSION_BUS_ADDRESS")
        else "test_linux_no_bus.py"
    },
}
collect_ignore = sorted(
    path.name
    for path in HERE.glob("test_*.py")
    if path.name not in _HERE_ARE.get(sys.platform, set())
)


def pytest_configure(config: pytest.Config) -> None:
    asked = guard.SWITCH in os.environ
    if asked and (reason := guard.refusal(os.environ, sys.platform)):
        raise pytest.UsageError(reason)


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    if guard.SWITCH not in os.environ:
        skip = pytest.mark.skip(reason=f"{guard.SWITCH} is not set.")
        for item in items:
            if item.path.is_relative_to(HERE):
                item.add_marker(skip)


def pytest_sessionfinish(session: pytest.Session) -> None:
    if guard.SWITCH not in os.environ:
        return
    reporter = session.config.pluginmanager.get_plugin("terminalreporter")
    assert reporter is not None
    passed, skipped = (len(reporter.stats.get(k, [])) for k in ("passed", "skipped"))
    if not guard.proven(passed, skipped):
        session.exitstatus = pytest.ExitCode.TESTS_FAILED


@pytest.fixture
def service() -> str:
    """A name no person's item has: the tests make and remove only their own."""
    # asked again, so that no other way of running these tests reaches a store
    assert guard.SWITCH in os.environ
    assert guard.refusal(os.environ, sys.platform) is None
    return f"ISD Studio test {secrets.token_hex(8)}"
