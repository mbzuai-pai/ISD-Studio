"""When the tests of the real stores may run (packaging/os_keychain_guard.py). Nothing
here runs them or asks the system anything."""

import sys
from pathlib import Path
from typing import Any

import pytest

PACKAGING = Path(__file__).resolve().parent.parent / "packaging"
sys.path.insert(0, str(PACKAGING))
try:
    import check_credential_store
    import os_keychain_guard as guard
finally:
    sys.path.remove(str(PACKAGING))


class Security:
    """Stands in for /usr/bin/security: the keychains it names."""

    def __init__(self, default: str, searched: list[str]) -> None:
        self.answers = {"default-keychain": [default], "list-keychains": searched}
        self.asked: list[str] = []

    def __call__(self, question: str) -> str:
        self.asked.append(question)
        return "".join(f'    "{path}"\n' for path in self.answers[question])


def job(tmp_path: Path, *lines: str) -> dict[str, str]:
    (tmp_path / guard.MARKER).write_text("\n".join(lines or ["77"]) + "\n")
    return {
        guard.SWITCH: "77",
        "GITHUB_RUN_ID": "77",
        "GITHUB_ACTIONS": "true",
        "RUNNER_ENVIRONMENT": "github-hosted",
        "RUNNER_TEMP": str(tmp_path),
    }


def inside(tmp_path: Path) -> Security:
    keychain = str(tmp_path / "temporary.keychain-db")
    return Security(keychain, [keychain])


@pytest.mark.parametrize("platform", ["darwin", "win32", "linux"])
def test_the_jobs_own_run_may(tmp_path: Path, platform: str) -> None:
    assert guard.refusal(job(tmp_path), platform, inside(tmp_path)) is None


@pytest.mark.parametrize(
    "wrong",
    [
        {guard.SWITCH: None},
        {guard.SWITCH: "1"},
        {guard.SWITCH: "76"},
        {"GITHUB_RUN_ID": None},
        {guard.SWITCH: "", "GITHUB_RUN_ID": ""},
        {"GITHUB_ACTIONS": None},
        {"RUNNER_ENVIRONMENT": None},
        {"RUNNER_ENVIRONMENT": "self-hosted"},
        {"RUNNER_TEMP": None},
    ],
)
def test_any_other_run_may_not_and_the_system_is_asked_nothing(
    tmp_path: Path, wrong: dict[str, str | None]
) -> None:
    env = {k: v for k, v in {**job(tmp_path), **wrong}.items() if v is not None}
    security = inside(tmp_path)
    assert guard.refusal(env, "darwin", security) is not None
    assert security.asked == []


def test_the_jobs_marker_is_asked_for(tmp_path: Path) -> None:
    env = job(tmp_path, "76")
    security = inside(tmp_path)
    assert "another run" in str(guard.refusal(env, "darwin", security))
    (tmp_path / guard.MARKER).unlink()
    assert "not in RUNNER_TEMP" in str(guard.refusal(env, "darwin", security))
    assert security.asked == []


@pytest.mark.parametrize(
    "keychains",
    [
        ("login", ["temporary"]),
        ("temporary", ["temporary", "login"]),
        ("temporary", []),
        ("temporary", ["..", "temporary"]),
    ],
)
def test_on_macos_every_keychain_in_use_is_the_temporary_one(
    tmp_path: Path, keychains: tuple[str, list[str]]
) -> None:
    temporary = tmp_path / "temp"
    temporary.mkdir()
    paths = {
        "temporary": str(temporary / "temporary.keychain-db"),
        "login": str(tmp_path / "login.keychain-db"),  # outside RUNNER_TEMP
        "..": str(temporary / ".." / "login.keychain-db"),
    }
    default, searched = keychains
    security = Security(paths[default], [paths[name] for name in searched])
    assert "RUNNER_TEMP" in str(guard.refusal(job(temporary), "darwin", security))


def test_on_linux_only_the_jobs_own_bus(tmp_path: Path) -> None:
    env = job(tmp_path, "77", "unix:path=/the/jobs")
    env["DBUS_SESSION_BUS_ADDRESS"] = "unix:path=/the/jobs"
    assert guard.refusal(env, "linux") is None
    env["DBUS_SESSION_BUS_ADDRESS"] = "unix:path=/the/persons"
    assert "bus" in str(guard.refusal(env, "linux"))
    env = job(tmp_path)  # no bus was started, so any bus is another's
    env["DBUS_SESSION_BUS_ADDRESS"] = "unix:path=/the/persons"
    assert "bus" in str(guard.refusal(env, "linux"))


def test_a_run_that_shows_nothing_fails() -> None:
    assert guard.proven(passed=4, skipped=0)
    assert not guard.proven(passed=0, skipped=0)
    assert not guard.proven(passed=4, skipped=1)


def test_the_frozen_check_starts_nothing_outside_the_job(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def started(*_: Any) -> None:
        raise AssertionError("the check started a service")

    monkeypatch.setattr(check_credential_store, "ask", started)
    monkeypatch.delenv(guard.SWITCH, raising=False)
    with pytest.raises(SystemExit, match=guard.SWITCH):
        check_credential_store.main(["isd-runtime", "ready"])


def test_the_frozen_check_reads_a_services_answer(tmp_path: Path) -> None:
    """With the service from the source tree, which the variable keeps from a store."""
    import os

    env = {**os.environ, "ISD_STUDIO_DATA_DIR": str(tmp_path), "ISD_STUDIO_PORT": "0"}
    assert env["ISD_STUDIO_CREDENTIAL_STORE"] == "none"
    told = check_credential_store.ask([sys.executable, "-m", "isd_studio.runtime"], env)
    assert told["state"] == "unavailable"
