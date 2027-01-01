"""The pure parts of the Codex adapter: finding ``codex``, its version range, its settings, its scrubbing."""

import asyncio
import os
import stat
import sys
from pathlib import Path

import pytest
from agent_bridge_codex_support import FAKE_CODEX
from agent_bridge_process_support import ON_WINDOWS, runtime_environment, scenario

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
from isd_agent_bridge.codex.events import item_data
from isd_agent_bridge.codex.rpc import AppServer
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
    # the version that a person is told to install is one that is in it
    assert discovery.is_supported(discovery.parse_version(discovery.TESTED_VERSION))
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


@pytest.mark.skipif(ON_WINDOWS, reason="POSIX shebang programs")
def test_a_relative_folder_on_the_path_is_never_searched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A `codex` in the folder the service happens to run in, or in a relative PATH entry,
    # is a program the person did not choose: it may be the project's own.
    here = tmp_path / "here"
    program(here / "codex")
    program(here / "bin" / "codex")
    monkeypatch.chdir(here)
    for path_value in (".", "bin", f".{os.pathsep}bin", ""):
        assert find_codex(None, {"PATH": path_value}, home=tmp_path / "x") is None
    # an absolute entry after a relative one is still searched
    absolute = program(tmp_path / "abs" / "codex")
    found = find_codex(None, {"PATH": f".{os.pathsep}{absolute.parent}"}, home=tmp_path)
    assert found is not None and found.path == absolute


@pytest.mark.skipif(ON_WINDOWS, reason="POSIX symbolic links")
def test_the_answer_is_the_resolved_path_so_that_a_later_search_cannot_swap_it(
    tmp_path: Path,
) -> None:
    real = program(tmp_path / "real" / "codex")
    link = tmp_path / "bin" / "codex"
    link.parent.mkdir()
    link.symlink_to(real)
    found = find_codex(None, {"PATH": str(link.parent)}, home=tmp_path / "x")
    assert found is not None and found.path == real.resolve()
    assert found.path.is_absolute()


@pytest.mark.skipif(ON_WINDOWS, reason="POSIX shebang programs")
def test_a_program_inside_the_project_folder_is_refused(tmp_path: Path) -> None:
    project = tmp_path / "project"
    inside = program(project / "node_modules" / ".bin" / "codex")
    outside = program(tmp_path / "tools" / "codex")
    path_value = f"{inside.parent}{os.pathsep}{outside.parent}"
    taken = find_codex(
        None, {"PATH": path_value}, home=tmp_path / "x", refuse_under=project
    )
    assert (
        taken is not None and taken.path == outside
    )  # the project's own is passed over
    assert (
        find_codex(
            None,
            {"PATH": str(inside.parent)},
            home=tmp_path / "x",
            refuse_under=project,
        )
        is None
    )
    # a path the person set in Studio is theirs, wherever it is
    chosen = find_codex(inside, {}, home=tmp_path / "x", refuse_under=project)
    assert chosen is not None and chosen.path == inside


@pytest.mark.parametrize(
    ("machine", "wanted"),
    [
        ("AMD64", "x86_64"),
        ("x86_64", "x86_64"),
        ("ARM64", "aarch64"),
        ("arm64", "aarch64"),
    ],
)
def test_the_native_program_for_this_machine_is_the_one_taken(
    tmp_path: Path, machine: str, wanted: str
) -> None:
    shim = tmp_path / "npm" / "codex.cmd"
    shim.parent.mkdir()
    shim.write_text("@echo off\n")
    for triple in ("aarch64-pc-windows-msvc", "x86_64-pc-windows-msvc"):
        build = (
            shim.parent
            / "node_modules"
            / "@openai"
            / f"codex-win32-{triple}"
            / "codex.exe"
        )
        build.parent.mkdir(parents=True)
        build.write_bytes(b"MZ")
    found = discovery.native_beside_shim(shim, machine=machine)
    assert found is not None and wanted in str(found)
    # none for an architecture the package has no build for
    assert discovery.native_beside_shim(shim, machine="riscv64") is None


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
    assert entries["isd"]["enabled"] is True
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


def test_the_shapes_tokens_have_are_removed_without_the_session_knowing_the_value() -> (
    None
):
    scrub = Scrubber([])
    jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdEFGH1234"
    said = (
        "bad key sk-proj-AbCdEf0123456789AbCdEf01234567 and "
        "Authorization: Bearer abc123.def456_ghi789 and "
        f"a token {jwt} too"
    )
    out = scrub(said)
    assert "AbCdEf0123456789" not in out
    assert "abc123.def456_ghi789" not in out
    assert jwt not in out and "eyJhbGci" not in out
    # what is not a secret stays: a word that only begins like one, a short value
    kept = "the task-force had risk-free ideas; a bearer of news; sk-short"
    assert scrub(kept) == kept


def test_codexs_own_interrupt_grace_is_the_adapters_and_the_layers_default_is_a_guess() -> (
    None
):
    # A04 measured 11 to 30 ms for turn/interrupt on Codex; that number belongs to the Codex
    # adapter. The process layer's default is not a measurement and is not 1 s.
    from isd_agent_bridge.codex import adapter as adapter_module
    from isd_agent_bridge.process import runtime as runtime_module

    assert adapter_module.INTERRUPT_GRACE == 1.0
    assert runtime_module.INTERRUPT_GRACE == 5.0


def test_the_fake_codex_script_exists_where_the_tests_expect_it() -> None:
    assert FAKE_CODEX.is_file() and os.path.isabs(FAKE_CODEX)


def test_a_change_that_moves_a_file_says_where_to() -> None:
    update = {"type": "update", "move_path": "/work/b.txt"}
    item = {
        "type": "fileChange",
        "id": "item-1",
        "status": "inProgress",
        "changes": [
            {"path": "/work/a.txt", "kind": update, "diff": ""},
            {"path": "/work/c.txt", "kind": {"type": "add"}, "diff": "hi\n"},
        ],
    }
    moved, added = item_data("item/started", item)["changes"]
    assert (moved["path"], moved["kind"], moved["move_to"]) == (
        "/work/a.txt",
        "update",
        "/work/b.txt",
    )
    assert "move_to" not in added


@pytest.mark.parametrize(
    ("kind", "sent", "said"),
    [
        ("add", "hi\n", "+hi\n"),
        ("add", "+1 to that\n-2\n\n", "++1 to that\n+-2\n+\n"),
        ("add", "one\ntwo", "+one\n+two"),  # no break at its end
        ("add", "a\r\nb\r\n", "+a\r\n+b\r\n"),
        ("add", "", ""),
        ("delete", "-gone\nand this", "--gone\n-and this"),
        ("update", "@@ -1 +1 @@\n-a\n+b\n", "@@ -1 +1 @@\n-a\n+b\n"),
    ],
)
def test_an_added_or_deleted_file_is_said_as_lines_of_a_difference(
    kind: str, sent: str, said: str
) -> None:
    change = {"path": "/work/a.txt", "kind": {"type": kind}, "diff": sent}
    item = {
        "type": "fileChange",
        "id": "i",
        "status": "inProgress",
        "changes": [change],
    }
    (mapped,) = item_data("item/started", item)["changes"]
    assert mapped["diff"] == said


# What the app-server says, held back while an answer is told -------------------------


class _Output:
    """The lines of a runtime that is no process: None ends them."""

    def __init__(self) -> None:
        self.lines_given: asyncio.Queue[bytes | None] = asyncio.Queue()

    def lines(self) -> "_Output":
        return self

    def __aiter__(self) -> "_Output":
        return self

    async def __anext__(self) -> bytes:
        line = await self.lines_given.get()
        if line is None:
            raise StopAsyncIteration
        return line


def _reading() -> tuple[AppServer, _Output, list[bytes]]:
    output = _Output()
    taken: list[bytes] = []
    server = AppServer(
        output,  # type: ignore[arg-type]
        on_notification=lambda message: None,
        on_request=lambda message: None,
        on_problem=lambda kind, text: None,
        on_end=lambda: None,
    )
    server._dispatch = taken.append  # type: ignore[method-assign,assignment]
    return server, output, taken


async def _a_while() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


@scenario
async def test_nothing_is_taken_in_while_any_hold_lasts_or_between_two() -> None:
    server, output, taken = _reading()
    reader = asyncio.ensure_future(server._read())
    first, second = server.holding_output(), server.holding_output()
    first.__enter__()
    second.__enter__()
    output.lines_given.put_nowait(b"one")
    first.__exit__(None, None, None)
    await _a_while()
    assert taken == []  # the other still holds
    second.__exit__(None, None, None)
    await _a_while()
    assert taken == [b"one"]
    # one after another with nothing awaited between, as the refusals at a Stop
    output.lines_given.put_nowait(b"two")
    with server.holding_output():
        await _a_while()
    with server.holding_output():
        await _a_while()
        assert taken == [b"one"]
    await _a_while()
    assert taken == [b"one", b"two"]
    output.lines_given.put_nowait(None)
    await reader


@scenario
async def test_the_end_of_the_output_is_taken_in_after_a_hold() -> None:
    server, output, _ = _reading()
    reader = asyncio.ensure_future(server._read())
    with server.holding_output():
        output.lines_given.put_nowait(None)
        await _a_while()
        assert not server.output_ended.is_set()
    await asyncio.wait_for(reader, 1)
    assert server.output_ended.is_set()
