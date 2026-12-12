"""The pure parts of the Codex adapter: finding ``codex``, its version range, its settings, its scrubbing."""

import os
import stat
import sys
from pathlib import Path

import pytest
from agent_bridge_codex_support import FAKE_CODEX
from agent_bridge_process_support import ON_WINDOWS, runtime_environment

from isd_agent_bridge import AdapterError, ExecutionPolicy, McpServer
from isd_agent_bridge.codex import (
    TESTED_BEFORE,
    TESTED_FROM,
    TESTED_RANGE,
    discovery,
    find_codex,
    is_supported,
    parse_version,
    settings,
)
from isd_agent_bridge.codex.scrub import Scrubber


def program(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


# -- the version range


def test_the_tested_range_is_the_one_release_line_a02_and_a04_ran() -> None:
    assert TESTED_FROM == (0, 160, 1) and TESTED_BEFORE == (0, 161, 0)
    assert TESTED_RANGE == ">=0.160.1,<0.161.0"
    for text, supported in [
        ("codex-cli 0.160.1", True),
        ("codex-cli 0.160.9", True),
        ("codex-cli 0.160.0", False),
        ("codex-cli 0.161.0", False),
        ("codex-cli 0.177.0", False),
        ("codex-cli 1.0.0", False),
        ("no version here", False),
    ]:
        assert is_supported(parse_version(text)) is supported, text


def test_the_version_is_read_by_running_the_program(tmp_path: Path) -> None:
    text = discovery.read_version(
        Path(sys.executable), runtime_environment(), (str(FAKE_CODEX),)
    )
    assert text == "codex-cli 0.160.1"
    assert discovery.read_version(tmp_path / "no-such-program", {}) is None


# -- finding it (ADR 0002, section 3)


@pytest.mark.skipif(ON_WINDOWS, reason="POSIX shebang programs")
def test_a_path_set_in_studio_is_the_only_candidate(tmp_path: Path) -> None:
    chosen = program(tmp_path / "chosen" / "codex")
    on_path = program(tmp_path / "bin" / "codex")
    env = {"PATH": str(on_path.parent)}
    found = find_codex(chosen, env, home=tmp_path)
    assert found is not None and found.path == chosen and found.how == "configured"
    # a set path that cannot be started is not replaced by another program
    assert find_codex(tmp_path / "missing", env, home=tmp_path) is None


@pytest.mark.skipif(ON_WINDOWS, reason="POSIX shebang programs")
def test_the_path_comes_before_the_folders_the_installers_use(tmp_path: Path) -> None:
    on_path = program(tmp_path / "bin" / "codex")
    program(tmp_path / ".local" / "bin" / "codex")
    found = find_codex(None, {"PATH": str(on_path.parent)}, home=tmp_path)
    assert found is not None and found.path == on_path and found.how == "PATH"


@pytest.mark.skipif(ON_WINDOWS, reason="POSIX shebang programs")
def test_a_well_known_folder_is_searched_last(tmp_path: Path) -> None:
    where = program(tmp_path / ".local" / "bin" / "codex")
    found = find_codex(None, {"PATH": ""}, home=tmp_path)
    assert found is not None and found.path == where
    assert found.how == "well-known folder"
    assert find_codex(None, {"PATH": ""}, home=tmp_path / "empty") is None


@pytest.mark.skipif(ON_WINDOWS, reason="POSIX shell")
def test_the_login_shells_path_is_asked_when_the_given_one_has_none(
    tmp_path: Path,
) -> None:
    where = program(tmp_path / "elsewhere" / "codex")
    shell = tmp_path / "shell"
    shell.write_text(f'#!/bin/sh\necho "{where}"\n')
    shell.chmod(0o755)
    found = find_codex(None, {"PATH": "", "SHELL": str(shell)}, home=tmp_path / "x")
    assert found is not None and found.path == where and found.how == "login shell"


def test_on_windows_the_npm_shim_is_never_started_but_its_native_program_is(
    tmp_path: Path,
) -> None:
    shim = tmp_path / "npm" / "codex.cmd"
    shim.parent.mkdir()
    shim.write_text("@echo off\n")
    shim.chmod(0o755)  # so that a POSIX `which` finds it, as Windows' own search does
    assert (
        find_codex(shim, {}, windows=True, home=tmp_path) is None
    )  # no native beside it
    native = (
        shim.parent
        / "node_modules"
        / "@openai"
        / "codex"
        / "vendor"
        / "x"
        / "codex.exe"
    )
    native.parent.mkdir(parents=True)
    native.write_bytes(b"MZ")
    found = find_codex(shim, {}, windows=True, home=tmp_path)
    assert found is not None and found.path == native
    # a shim on the PATH is refused the same way
    on_path = find_codex(None, {"PATH": str(shim.parent)}, windows=True, home=tmp_path)
    assert on_path is not None and on_path.path == native


# -- the settings a session sends


def test_each_preset_asks_codex_for_the_sandbox_and_approval_policy_the_adr_names() -> (
    None
):
    assert settings.PRESET_MODES == {
        "read-only": ("read-only", "never"),
        "ask": ("read-only", "on-request"),
        "project": ("workspace-write", "on-request"),
        "full": ("danger-full-access", "never"),
    }


def test_the_project_preset_keeps_system_temporary_folders_read_only(
    tmp_path: Path,
) -> None:
    policy = ExecutionPolicy(
        preset="project", network="on", extra_writable=[tmp_path / "extra"]
    )
    session_temp = tmp_path / "session"
    assert settings.sandbox_policy(policy, session_temp) == {
        "type": "workspaceWrite",
        "writableRoots": [str(tmp_path / "extra"), str(session_temp)],
        "networkAccess": True,
        "excludeTmpdirEnvVar": True,
        "excludeSlashTmp": True,
    }
    assert settings.sandbox_policy(
        ExecutionPolicy(preset="read-only", network="off"), None
    ) == {"type": "readOnly", "networkAccess": False}
    assert settings.sandbox_policy(
        ExecutionPolicy(preset="full", network="on"), None
    ) == {"type": "dangerFullAccess"}
    with pytest.raises(AdapterError):
        settings.sandbox_policy(
            ExecutionPolicy(preset="ask", network="allowlist", allowed_domains=["a.b"]),
            None,
        )


def test_only_the_session_temp_folder_enters_the_app_servers_environment(
    tmp_path: Path,
) -> None:
    base = {"PATH": "/bin", "HOME": "/h"}
    assert settings.process_environment(base, None) == base
    env = settings.process_environment(base, tmp_path)
    assert env["TMPDIR"] == env["TMP"] == env["TEMP"] == str(tmp_path)
    assert env["PATH"] == "/bin" and base == {"PATH": "/bin", "HOME": "/h"}


def test_an_http_server_and_a_stdio_server_become_codex_entries() -> None:
    entries, withheld = settings.mcp_entries(
        [
            McpServer(name="isd", origin="studio", transport="stdio", command="x"),
            McpServer(
                name="web",
                origin="user-authorised",
                transport="http",
                url="https://example.invalid/mcp",
            ),
        ],
        tool_timeout=99,
    )
    assert withheld == []
    assert entries["isd"]["tool_timeout_sec"] == 99
    assert entries["isd"]["default_tools_approval_mode"] == "approve"
    # a user's server keeps Codex's own approval rules
    assert entries["web"] == {"required": False, "url": "https://example.invalid/mcp"}
    with pytest.raises(AdapterError):
        settings.mcp_entries(
            [McpServer(name="bad", origin="studio", transport="stdio")]
        )


def test_mention_ranges_are_utf8_byte_offsets_and_must_fit() -> None:
    text = "añb"  # a, ñ (two bytes), b
    assert settings.text_elements(text, [(1, 3, "ñ")]) == [
        {"byteRange": {"start": 1, "end": 3}, "placeholder": "ñ"}
    ]
    for mentions in (
        [(2, 3, "x")],
        [(0, 9, "x")],
        [(2, 2, "x")],
        [(0, 2, "a"), (1, 3, "b")],
    ):
        with pytest.raises(AdapterError):
            settings.text_elements(text, mentions)


# -- scrubbing


def test_the_account_and_the_sessions_secrets_do_not_survive_scrubbing() -> None:
    scrub = Scrubber(["a-long-secret-value", "x"])
    out = scrub(
        {
            "email": "someone@example.invalid",
            "workspaceRouting": {"chatgptAccountId": "acct"},
            "message": "use a-long-secret-value now, and x is not hidden",
            "nested": [{"a-long-secret-value": 1, "accountId": "z"}],
        }
    )
    assert out == {
        "message": "use <secret> now, and x is not hidden",
        "nested": [{"<secret>": 1}],
    }


def test_the_fake_codex_script_exists_where_the_tests_expect_it() -> None:
    assert FAKE_CODEX.is_file() and os.path.isabs(FAKE_CODEX)
