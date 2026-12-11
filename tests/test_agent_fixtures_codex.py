"""The recordings of Codex app-server (A02) are safe to publish and still say what A02 found.

The fixtures are scrubbed copies of real conversations with ``codex app-server``. Nothing
personal is written into this file: the home folder, user name and host name are read from
the machine that runs the test, and account details are recognised by their key names and
their shapes.
"""

import ast
import getpass
import importlib.util
import json
import os
import platform
import re
import shutil
import socket
import subprocess
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "agent" / "codex"
PROTOTYPE = ROOT / "prototypes" / "agent" / "codex"
ADR = ROOT / "docs" / "adr" / "0002-agent-adapter-interface.md"

Entry = dict[str, Any]

EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
PLACEHOLDER_EMAIL = "user@example.invalid"
UUID = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
)
PLACEHOLDER_UUID = re.compile(r"00000000-0000-4000-8000-\d{12}")
TOKENS = re.compile(
    r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"  # a JWT
    r"|sk-[A-Za-z0-9_-]{16,}"  # an API key
    r"|Bearer\s+[A-Za-z0-9._~+/-]{12,}"
    r"|gh[pousr]_[A-Za-z0-9]{20,}"
    r"|AKIA[0-9A-Z]{16}"
)
ACCOUNT_IDS = re.compile(r"\b(?:user|org|acct|account|workspace)[-_][A-Za-z0-9]{12,}\b")
# Identifiers that the provider's servers give to records of the account.
PROVIDER_IDS = re.compile(r"\b(?:msg|call|rs|fc|resp|ws|sess)[_-][A-Za-z0-9]{12,}\b")
PLACEHOLDER_IDS = re.compile(r"\b(?:msg|call|rs|fc|resp|ws|sess)[_-]\d{8}\b")
# Spellings of a path that a plain "/Users/" check would miss.
PATH_SPELLINGS = (
    "-Users-",
    "-home-",
    "%2FUsers",
    "%2Fhome",
    "\\/Users\\/",
    "\\/home\\/",
    "C:\\",
    "~/",
    "/private/",
    "/tmp/",
    "/Volumes/",
    "/Users/",
    "/home/",
)
# Key names that describe a person, an account, a plan or a rate limit.
SENSITIVE_KEYS = re.compile(
    r"email|account_?id|accountid|organi[sz]ation|workspaceRouting|plan_?type|rate_?limit|credits|balance"
    r"|usedPercent|resetsAt|resetsInSeconds|windowDurationMins|limitId|limitName",
    re.IGNORECASE,
)


def fixture_paths() -> list[Path]:
    return sorted(FIXTURES.glob("*.jsonl"))


def results_paths() -> list[Path]:
    return sorted((FIXTURES / "results").glob("*.json"))


def result(name: str) -> dict[str, Any]:
    """A row's results file: claim by claim what the script saw, plus its data."""
    data: dict[str, Any] = json.loads(
        (FIXTURES / "results" / f"{name}.json").read_text()
    )
    return data


def claim(name: str, text: str) -> dict[str, Any]:
    found = [c for c in result(name)["claims"] if c["claim"].startswith(text)]
    assert len(found) == 1, (name, text, len(found))
    entry: dict[str, Any] = found[0]
    return entry


def load(name: str) -> list[Entry]:
    lines = (FIXTURES / f"{name}.jsonl").read_text().splitlines()
    entries = [json.loads(line) for line in lines]
    assert "meta" in entries[0], "the first line of a fixture describes it"
    return entries[1:]


def messages(name: str, direction: str) -> list[Entry]:
    return [e["msg"] for e in load(name) if e["dir"] == direction]


def methods(name: str, direction: str = "in") -> list[str]:
    return [str(m["method"]) for m in messages(name, direction) if "method" in m]


def completed_items(name: str, kind: str) -> list[Entry]:
    return [
        m["params"]["item"]
        for m in messages(name, "in")
        if m.get("method") == "item/completed" and m["params"]["item"]["type"] == kind
    ]


def turn_status(name: str) -> list[str]:
    return [
        str(m["params"]["turn"]["status"])
        for m in messages(name, "in")
        if m.get("method") == "turn/completed"
    ]


def walk(value: Any, key: str = "") -> list[tuple[str, Any]]:
    """Every (key, scalar value) pair in a JSON value."""
    found: list[tuple[str, Any]] = []
    if isinstance(value, dict):
        for k, v in value.items():
            found.extend(walk(v, str(k)))
    elif isinstance(value, list):
        for v in value:
            found.extend(walk(v, key))
    else:
        found.append((key, value))
    return found


def walk_dicts(
    value: Any, wanted: str, key: str = ""
) -> list[tuple[str, dict[str, Any]]]:
    """Every dict that sits under the key ``wanted``, wherever it is."""
    found: list[tuple[str, dict[str, Any]]] = []
    if isinstance(value, dict):
        if key == wanted:
            found.append((key, value))
        for k, v in value.items():
            found.extend(walk_dicts(v, wanted, str(k)))
    elif isinstance(value, list):
        for v in value:
            found.extend(walk_dicts(v, wanted, key))
    return found


def load_module(name: str, path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def adr_event_kinds() -> set[str]:
    block = re.search(r"EventKind = Literal\[(.*?)\]", ADR.read_text(), re.DOTALL)
    assert block is not None, "ADR 0002 lists the event kinds"
    return set(re.findall(r'"([a-z.]+)"', block.group(1)))


# ---- the fixtures are safe to publish --------------------------------------------------------


def test_fixtures_exist_and_are_json_lines() -> None:
    paths = fixture_paths()
    assert len(paths) >= 30
    for path in paths:
        lines = path.read_text().splitlines()
        first = json.loads(lines[0])
        assert set(first) == {"meta"}, path.name
        assert first["meta"]["scenario"] == path.stem
        assert first["meta"]["codex"] == "0.160.1"
        for line in lines[1:]:
            entry = json.loads(line)
            assert entry["dir"] in {"in", "out"}, path.name
            assert isinstance(entry["msg"], dict), path.name


def test_no_personal_values_in_fixtures() -> None:
    home = str(Path.home())
    words = {getpass.getuser(), socket.gethostname(), platform.node()}
    words |= {w.split(".")[0] for w in words}
    words = {w for w in words if len(w) >= 3}
    assert results_paths(), "the results files that back the page are committed"
    for path in [*fixture_paths(), *results_paths()]:
        text = path.read_text()
        lowered = text.lower()
        assert home not in text, path.name
        for word in words:
            assert word.lower() not in lowered, (
                f"{path.name} contains a user or host name"
            )
        for spelling in PATH_SPELLINGS:
            assert spelling not in text, f"{path.name} has the path form {spelling!r}"
        for email in EMAIL.findall(text):
            assert email == PLACEHOLDER_EMAIL, f"{path.name}: {email}"
        assert not TOKENS.findall(text), (
            f"{path.name} contains something that looks like a token"
        )
        assert not ACCOUNT_IDS.findall(text), (
            f"{path.name} contains an account or organisation identifier"
        )
        assert not PROVIDER_IDS.findall(text), (
            f"{path.name} contains a provider-side identifier"
        )
        for uuid in UUID.findall(text):
            assert PLACEHOLDER_UUID.fullmatch(uuid), (
                f"{path.name} has an identifier that was not replaced"
            )


def streamed_texts(name: str) -> list[str]:
    """The text of each streamed message or command output, its deltas joined."""
    streams: dict[tuple[Any, ...], list[str]] = {}
    for msg in messages(name, "in"):
        if msg.get("method") in {
            "item/agentMessage/delta",
            "item/commandExecution/outputDelta",
        }:
            params = msg["params"]
            key = (msg["method"], params["threadId"], params["itemId"])
            streams.setdefault(key, []).append(params["delta"])
    return ["".join(parts) for parts in streams.values()]


def test_nothing_personal_hides_between_the_deltas_of_a_stream() -> None:
    """A path or a name that a model streams in several pieces is in no single piece."""
    home = str(Path.home())
    words = {getpass.getuser(), socket.gethostname(), platform.node()}
    words |= {w.split(".")[0] for w in words}
    words = {w.lower() for w in words if len(w) >= 3}
    joined = 0
    for path in fixture_paths():
        for text in streamed_texts(path.stem):
            joined += 1
            lowered = text.lower()
            assert home not in text, path.name
            for word in words:
                assert word not in lowered, f"{path.name}: {word}"
            for spelling in PATH_SPELLINGS:
                assert spelling not in text, f"{path.name}: {spelling!r}"
            for email in EMAIL.findall(text):
                assert email == PLACEHOLDER_EMAIL, path.name
            assert not PROVIDER_IDS.findall(text), path.name
    assert joined > 30, "the fixtures hold streamed messages"


def test_a_path_split_across_deltas_is_scrubbed_as_a_whole(
    proto: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("A02_SCRATCH", str(tmp_path))
    monkeypatch.delenv("A02_TEST_CODEX_HOME", raising=False)
    scrub = proto("scrub")
    scrubber = scrub.Scrubber()
    whole = f"Created [a.txt]({tmp_path}/projects/appr-file/a.txt) in {Path.home()}/x"
    cut = [4, 20, len(str(tmp_path)) + 8, len(str(tmp_path)) + 15, len(whole) - 3]
    parts = [whole[a:b] for a, b in zip([0, *cut], [*cut, len(whole)], strict=True)]
    assert "".join(parts) == whole
    scrubbed = scrubber.text_owned(parts)
    assert len(scrubbed) == len(parts), "the number of deltas is kept"
    joined = "".join(scrubbed)
    assert (
        joined == scrubber.text(whole) == "Created [a.txt](<project>/a.txt) in <home>/x"
    )
    assert str(tmp_path) not in joined and str(Path.home()) not in joined
    assert not scrub.identity_problems(joined)


def test_provider_ids_are_stable_placeholders() -> None:
    seen = 0
    for path in fixture_paths():
        for found in PLACEHOLDER_IDS.findall(path.read_text()):
            assert re.fullmatch(r"(?:msg|call|rs|fc|resp|ws|sess)[_-]\d{8}", found)
            seen += 1
    assert seen > 100, "the fixtures carry response item identifiers (msg_...)"


def test_account_plan_and_rate_limit_values_are_placeholders() -> None:
    checked = 0
    for path in fixture_paths():
        for line in path.read_text().splitlines()[1:]:
            for key, value in walk(json.loads(line)):
                if SENSITIVE_KEYS.search(key):
                    checked += 1
                    assert isinstance(value, str) and re.fullmatch(
                        r"<[a-z -]+>", value
                    ), f"{path.name}: {key}"
    assert checked > 0, "the fixtures include account/read or rate-limit messages"


def test_user_configured_servers_are_not_named() -> None:
    allowed = re.compile(r"isd|bad|required|ok|stub|codex_apps|user-server-\d+")
    for path in fixture_paths():
        for entry in load(path.stem):
            msg = entry["msg"]
            names: list[str] = []
            if msg.get("method") == "mcpServer/startupStatus/updated":
                names.append(str(msg["params"]["name"]))
            for _key, value in walk_dicts(msg, "mcp_servers"):
                names.extend(str(name) for name in value)
            for name in names:
                assert allowed.fullmatch(name), f"{path.name}: {name}"


@pytest.fixture
def proto(monkeypatch: pytest.MonkeyPatch) -> Any:
    """Import a module of the prototype package, with the scratch folder set to a temporary one."""
    monkeypatch.syspath_prepend(str(PROTOTYPE))

    def load_proto(name: str) -> ModuleType:
        return importlib.import_module(f"codex_proto.{name}")

    return load_proto


def test_sibling_folders_have_their_own_placeholders(
    proto: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("A02_SCRATCH", str(tmp_path))
    monkeypatch.delenv("A02_TEST_CODEX_HOME", raising=False)
    scrub = proto("scrub")
    scrubber = scrub.Scrubber()
    base = f"{tmp_path}/projects"
    assert scrubber.text(f"{base}/outside/w.txt") == "<outside>/w.txt"
    assert (
        scrubber.text(f"{base}/studio-data/service.json")
        == "<studio-data>/service.json"
    )
    assert (
        scrubber.text(f"{base}/studio-data/run/sessions/session-1.token")
        == "<token-dir>/session-1.token"
    )
    assert scrubber.text(f"{base}/a-project/file.txt") == "<project>/file.txt"
    # a folder that only starts like a sibling's name is a project
    assert scrubber.text(f"{base}/outside-notes/x") == "<project>/x"


def test_scrubber_replaces_provider_ids_paths_and_names(
    proto: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("A02_SCRATCH", str(tmp_path))
    monkeypatch.delenv("A02_TEST_CODEX_HOME", raising=False)
    scrub = proto("scrub")
    scrubber = scrub.Scrubber(known_servers=["my-private-server"])
    ids = [
        "msg_0a1b2c3d4e5f60718293",
        "call_AbCdEf0123456789xyz",
        "rs_0a1b2c3d4e5f60718293",
        "fc_0a1b2c3d4e5f60718293",
        "resp_0a1b2c3d4e5f60718293",
        "ws_0a1b2c3d4e5f60718293",
        "sess-0a1b2c3d4e5f60718293",
    ]
    out = scrubber.text(" ".join(ids))
    assert not PROVIDER_IDS.findall(out)
    assert out.split()[0] == "msg_00000001"
    assert scrubber.text(ids[0]) == "msg_00000001", "the same id keeps its placeholder"
    text = scrubber.text("server my-private-server failed to start")
    assert "my-private-server" not in text and "user-server-1" in text
    assert "<home>" in scrubber.text(f"{Path.home()}/x")
    assert scrub.identity_problems(f"opened ~/notes and {Path.home()}/x")
    assert not scrub.identity_problems('{"a": "<project>/x", "id": "msg_00000001"}')


def test_the_sandbox_fixture_keeps_the_folders_apart() -> None:
    execs = [
        m["params"]
        for m in messages("policy-sandbox", "out")
        if m.get("method") == "command/exec"
    ]
    assert len(execs) >= 21
    commands = [" ".join(p["command"]) for p in execs]
    assert any("<outside>/w.txt" in c for c in commands)
    assert any("<studio-data>/service.json" in c for c in commands)
    assert any("<token-dir>/session-1.token" in c for c in commands)
    for params in execs:
        # the project is the working folder; it is never what a policy lists as extra
        assert "<project>" not in json.dumps(params["sandboxPolicy"])
    grants = [p["sandboxPolicy"].get("writableRoots") for p in execs]
    assert ["<outside>"] in grants and [] in grants


def test_the_mention_fixtures_say_where_the_file_was() -> None:
    def paths(name: str) -> set[str]:
        return {
            part["path"]
            for m in messages(name, "out")
            if m.get("method") == "turn/start"
            for part in m["params"]["input"]
            if part.get("type") == "mention"
        }

    assert paths("context-mention") == {"<outside>/target.txt"}
    assert paths("context-mention-inside") == {"<project>/target.txt"}


def test_every_recorded_item_type_is_in_the_item_table() -> None:
    events = load_module("codex_events", PROTOTYPE / "codex_proto" / "events.py")
    seen: set[str] = set()
    for path in fixture_paths():
        for msg in messages(path.stem, "in"):
            if msg.get("method") in {"item/started", "item/completed"}:
                seen.add(str(msg["params"]["item"]["type"]))
    assert {"commandExecution", "agentMessage", "userMessage"} <= seen
    assert seen <= set(events.ITEM_KINDS), seen - set(events.ITEM_KINDS)


def test_notifications_the_core_makes_itself_are_not_mapped_to_its_kinds() -> None:
    events = load_module("codex_events", PROTOTYPE / "codex_proto" / "events.py")

    def kind(method: str, **params: Any) -> str:
        return str(events.classify({"method": method, "params": params}))

    # the core emits input.sent and session.configured itself (ADR 0002, section 9)
    assert kind("item/started", item={"type": "userMessage"}) == "provider"
    assert kind("item/completed", item={"type": "userMessage"}) == "provider"
    assert kind("thread/settings/updated") == "provider"
    # notifications that the client cannot answer must not look like approvals
    for method in (
        "item/autoApprovalReview/started",
        "item/autoApprovalReview/completed",
        "autoApprovalReview/strictReviewRequired",
    ):
        assert kind(method) == "notice", method
    # a delta is not stored; file.changed is
    assert kind("item/fileChange/outputDelta") == "tool.updated"
    assert kind("item/fileChange/patchUpdated") == "file.changed"


def test_every_message_the_prototype_sent_is_an_allowed_method(proto: Any) -> None:
    rpc = proto("rpc")
    sent: set[str] = set()
    count = 0
    for path in fixture_paths():
        for msg in messages(path.stem, "out"):
            if (
                "method" in msg and "id" in msg
            ):  # requests; "initialized" is a notification
                sent.add(str(msg["method"]))
                count += 1
    assert count > 100
    assert sent <= set(rpc.ALLOWED_METHODS), sent - set(rpc.ALLOWED_METHODS)
    assert not sent & set(rpc.AUTH_METHODS - {"account/login/start"}), (
        "no recording of the owner's home holds a sign-in or sign-out call"
    )


def test_one_helper_puts_the_trust_entry_on_start_resume_and_fork(proto: Any) -> None:
    session = proto("session")
    project = Path("/not/a/real/project")
    start = session.thread_params(project, model="m")
    resume = session.resume_params(project, "thread-1", model="m")
    fork = session.fork_params(project, "thread-1", model="m")
    for params in (start, resume, fork):
        assert params["config"]["projects"] == {
            str(project): {"trust_level": "untrusted"}
        }
        assert params["sandbox"] == "workspace-write"
        assert params["approvalsReviewer"] == "user"
    assert resume["threadId"] == fork["threadId"] == "thread-1"
    # a caller's own config is added to it, nested tables merge
    merged = session.thread_params(
        project, model="m", config={"projects": {"/x": {"trust_level": "trusted"}}}
    )
    assert set(merged["config"]["projects"]) == {str(project), "/x"}
    assert (
        session.thread_params(project, model="m", trust=None)["config"].get("projects")
        is None
    )


def test_the_test_home_is_refused_unless_it_is_empty_or_marked(
    proto: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    env = proto("env")
    rpc = proto("rpc")
    home = tmp_path / "test-home"
    monkeypatch.setenv("A02_TEST_CODEX_HOME", str(home))
    assert env.refusal(home) is None, "a folder that does not exist yet"
    assert not home.exists(), "the check itself writes nothing"
    assert not rpc._is_test_home(home)
    path = env.test_home()
    assert (path / env.MARKER).read_text() == env.MARKER_TEXT
    assert env.refusal(home) is None and rpc._is_test_home(home)
    (home / "debris").write_text("Codex wrote this")
    assert env.refusal(home) is None, "a marked folder may hold what Codex wrote"
    # not empty and not marked
    other = tmp_path / "other"
    other.mkdir()
    (other / "config.toml").write_text("x")
    assert "marker" in env.refusal(other)
    monkeypatch.setenv("A02_TEST_CODEX_HOME", str(other))
    with pytest.raises(SystemExit):
        env.test_home()
    assert not (other / env.MARKER).exists(), "a refused folder is left alone"
    # the default Codex home, the home the shell started with, and folders around them
    assert env.refusal(Path.home() / ".codex")
    assert env.refusal(Path.home() / ".codex" / "sub")
    assert env.refusal(Path.home())
    shell_home = tmp_path / "shell-home"
    monkeypatch.setattr(env, "_STARTED_WITH", str(shell_home))
    assert env.refusal(shell_home)
    # a symbolic link to the default home resolves to it
    link = tmp_path / "link"
    link.symlink_to(Path.home() / ".codex")
    assert env.refusal(link)
    monkeypatch.setenv("A02_TEST_CODEX_HOME", str(link))
    assert not rpc._is_test_home(link)


def test_the_model_is_one_constant(proto: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    env = proto("env")
    monkeypatch.delenv("A02_MODEL", raising=False)
    assert env.model() == env.MODEL
    monkeypatch.setenv("A02_MODEL", env.MODEL)
    assert env.model() == env.MODEL
    monkeypatch.setenv("A02_MODEL", "another-model")
    with pytest.raises(SystemExit):
        env.model()
    assert not re.search(r"gpt-\d", (PROTOTYPE / "row_05_context.py").read_text())
    versions = (PROTOTYPE / "scrub_recordings.py").read_text()
    assert "env.MODEL" in versions and '"gpt-' not in versions


def test_a_marker_scan_never_opens_a_credential_file(
    proto: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    proto("env")  # puts the prototype on the import path
    row = load_module("row_04_mcp_for_test", PROTOTYPE / "row_04_mcp.py")
    (tmp_path / "state.txt").write_text("has FAKE-MARKER inside")
    (tmp_path / "plain.txt").write_text("nothing")
    (tmp_path / "auth.json").write_text("FAKE-MARKER")
    (tmp_path / "sub").mkdir()
    (tmp_path / "sub" / "oauth_token.bin").write_text("FAKE-MARKER")
    opened: list[str] = []
    original = Path.read_bytes

    def spy(self: Path) -> bytes:
        opened.append(self.name)
        return original(self)

    monkeypatch.setattr(Path, "read_bytes", spy)
    hits, files, skipped = row.scan_for_marker(tmp_path, "FAKE-MARKER")
    assert hits == ["state.txt"]
    assert (files, skipped) == (4, 2)
    assert sorted(opened) == ["plain.txt", "state.txt"], "credential files stay closed"
    assert "grep" not in (PROTOTYPE / "row_04_mcp.py").read_text()


# ---- results of the checks that no recording shows -------------------------------------------


def test_trust_results_back_the_claims_about_the_trust_entry() -> None:
    start = claim("trust", "thread/start with workspace-write writes a trust entry")
    assert start["result"] == "Works"
    assert "after None" in start["evidence"] and "after trusted" in start["evidence"]
    for method in ("resume", "fork"):
        found = claim("trust", f"thread/{method} writes no trust entry")
        assert found["result"] == "Works"
    layer = claim("trust", "with Studio's untrusted entry, the project's own")
    assert layer["result"] == "Works"
    applies = result("trust")["data"]["project_config_applies"]
    untrusted = [
        v for k, v in applies.items() if "untrusted entry; project preset" in k
    ]
    assert untrusted and not untrusted[0], "the project layer is not loaded"
    already = [v for k, v in applies.items() if "already trusted" in k]
    assert already and already[0], "a folder the user already trusts keeps its layer"
    assert claim("trust", "hooks and execution policies")["result"] == "Not tested"


def test_killing_the_app_server_leaves_a_command_running() -> None:
    cases = result("killgroup")["data"]["cases"]
    assert set(cases) == {
        "sigkill-group",
        "sigkill-app-server",
        "stdin-closed",
        "sigterm-group",
    }
    for case in ("sigkill-group", "sigkill-app-server"):
        info = cases[case]
        assert info["command_survived"] is True, case
        assert info["command_in_app_server_group"] is False, case
        assert info["command_in_app_server_session"] is False, case
        assert info["command_descends_from_app_server"] is True, case
        assert info["timeline"][-1]["command_parent"] == 1, "it was adopted by init"
        assert info["command"]["pgid"] == info["command"]["pid"], "its own group"
    for case in ("stdin-closed", "sigterm-group"):
        assert cases[case]["command_survived"] is False, case
    # a command that a model turn started (one turn, SIGKILL of the group)
    turn = result("killgroup")["data"]["turn_case"]
    assert turn["command_survived"] is True
    assert turn["command_in_app_server_group"] is False
    assert turn["command_in_app_server_session"] is False
    assert turn["command_descends_from_app_server"] is True
    assert turn["command"]["pgid"] == turn["command"]["pid"]
    assert [link["role"] for link in turn["ancestry"]] == ["command", "app-server"]
    assert turn["timeline"][-1]["command_parent"] == 1
    assert methods("kill-turn")[-1] != "turn/completed", (
        "the recording ends at the kill"
    )


# ---- every recorded message maps to an ADR 0002 event kind -----------------------------------


def test_every_recorded_notification_maps_to_a_kind_or_provider() -> None:
    events = load_module("codex_events", PROTOTYPE / "codex_proto" / "events.py")
    valid = adr_event_kinds() | {"provider"}
    assert "provider" in valid and "approval.requested" in valid
    for table_kind in set(events.NOTIFICATION_KINDS.values()) - {"item"}:
        assert table_kind in valid, table_kind
    for kind, _detail in events.REQUEST_KINDS.values():
        assert kind in valid, kind
    for started, completed in events.ITEM_KINDS.values():
        assert started in valid and completed in valid
    seen: set[str] = set()
    for path in fixture_paths():
        for msg in messages(path.stem, "in"):
            if "method" not in msg:
                continue
            method = str(msg["method"])
            assert (
                method in events.NOTIFICATION_KINDS or method in events.REQUEST_KINDS
            ), f"{path.name}: {method}"
            kind = events.classify(msg)
            assert kind in valid, f"{path.name}: {method} -> {kind}"
            seen.add(kind)
    assert {
        "turn.started",
        "turn.ended",
        "message.delta",
        "command.started",
        "approval.requested",
    } <= seen


def test_prototype_sources_parse_on_python_3_11() -> None:
    sources = sorted(PROTOTYPE.rglob("*.py"))
    assert len(sources) > 10
    for path in sources:
        ast.parse(path.read_text(), filename=path.name, feature_version=(3, 11))


# ---- what the recordings show ----------------------------------------------------------------


def test_command_approval_is_a_server_request_with_decisions() -> None:
    requests = [
        m
        for m in messages("approval-command", "in")
        if m.get("method") == "item/commandExecution/requestApproval"
    ]
    assert len(requests) == 2
    for request in requests:
        decisions = request["params"]["availableDecisions"]
        assert "accept" in decisions and "cancel" in decisions
        assert (
            "decline" not in decisions
        )  # yet a decline reply is accepted: see the next fixture lines
        assert request["params"]["kind"] == "command"
    assert [
        m["method"]
        for m in messages("approval-command", "in")
        if m.get("method") == "serverRequest/resolved"
    ] == ["serverRequest/resolved"] * 2
    assert [
        i["status"] for i in completed_items("approval-command", "commandExecution")
    ] == ["completed", "declined"]


def test_cancel_ends_the_turn_as_interrupted() -> None:
    assert turn_status("approval-command-cancel") == ["interrupted"]
    assert [
        i["status"]
        for i in completed_items("approval-command-cancel", "commandExecution")
    ] == ["declined"]
    assert turn_status("approval-file-cancel") == ["interrupted"]


def test_accept_for_session_asks_once_for_two_identical_commands() -> None:
    requests = [
        m
        for m in messages("approval-command-for-session", "in")
        if m.get("method") == "item/commandExecution/requestApproval"
    ]
    assert len(requests) == 1
    assert [
        i["status"]
        for i in completed_items("approval-command-for-session", "commandExecution")
    ] == ["completed", "completed"]


def test_interrupt_does_not_stop_the_command() -> None:
    assert turn_status("interrupt-command") == ["interrupted"]
    assert completed_items("interrupt-command", "commandExecution") == []


def test_codex_clears_a_pending_request_itself_right_after_an_interrupted_turn_ends() -> (
    None
):
    entries = load("approval-interrupt-pending")
    ended = next(
        i for i, e in enumerate(entries) if e["msg"].get("method") == "turn/completed"
    )
    resolved = next(
        i
        for i, e in enumerate(entries)
        if e["msg"].get("method") == "serverRequest/resolved"
    )
    answered = next(
        i
        for i, e in enumerate(entries)
        if e["dir"] == "out" and "method" not in e["msg"]
    )
    assert (
        ended < resolved < answered
    )  # the answer was held back until after the notification
    assert entries[answered]["t_ms"] - entries[resolved]["t_ms"] > 1000
    assert turn_status("approval-interrupt-pending") == ["interrupted"]


def test_steer_names_the_turn_it_changes() -> None:
    steers = [
        m for m in messages("interrupt-steer", "out") if m.get("method") == "turn/steer"
    ]
    assert len(steers) == 3
    answers = [
        m for m in messages("interrupt-steer", "in") if "id" in m and "method" not in m
    ]
    ok = [m for m in answers if "result" in m and "turnId" in m["result"]]
    refused = [m for m in answers if "error" in m]
    assert len(ok) >= 1 and len(refused) >= 2


def test_mcp_write_tool_asks_only_without_the_approval_mode() -> None:
    asks = [
        m
        for m in messages("mcp-no-approval-mode", "in")
        if m.get("method") == "mcpServer/elicitation/request"
    ]
    assert len(asks) == 1
    assert asks[0]["params"]["_meta"]["codex_approval_kind"] == "mcp_tool_call"
    assert not [
        m
        for m in messages("mcp-approve-ask", "in")
        if m.get("method") == "mcpServer/elicitation/request"
    ]
    tools = [i["tool"] for i in completed_items("mcp-approve-ask", "mcpToolCall")]
    assert "workspace_command" in tools


def test_dotted_tool_names_work() -> None:
    tools = {
        i["tool"]: i["status"]
        for i in completed_items("mcp-dotted-tool", "mcpToolCall")
    }
    assert tools.get("workspace.get") == "completed"
    assert tools.get("workspace_get") == "completed"


def test_explicit_tool_timeout_is_enforced() -> None:
    errors = [
        m["error"]["message"] for m in messages("mcp-timeout-30", "in") if "error" in m
    ]
    assert any("timed out" in e and "30s" in e for e in errors)
    tool_calls = [i for i in completed_items("mcp-sleepy-default", "mcpToolCall")]
    assert tool_calls and all(i["status"] == "completed" for i in tool_calls)


def test_text_elements_use_utf_8_byte_ranges() -> None:
    message = completed_items("context-references", "userMessage")[0]
    first = message["content"][0]
    assert first["text"].startswith("Vérifie")
    start = first["text_elements"][0]["byteRange"]["start"]
    assert first["text"][8:16] == "@RNA-001"  # characters
    assert start == 9  # bytes: the accented letter takes two


def test_an_invalid_model_ends_with_a_failed_turn_and_an_error_notification() -> None:
    assert "error" in methods("events-error")
    assert turn_status("events-error") == ["failed"]


def test_command_output_and_diff_arrive_as_notifications() -> None:
    seen = set(methods("events-command"))
    assert {"item/commandExecution/outputDelta", "turn/diff/updated"} <= seen


def test_reviewer_is_echoed_only_when_sent() -> None:
    def reviewer(name: str) -> str:
        for msg in messages(name, "in"):
            if "result" in msg and "approvalsReviewer" in msg["result"]:
                return str(msg["result"]["approvalsReviewer"])
        raise AssertionError(name)

    assert reviewer("policy-reviewer-sent") == "user"
    assert reviewer("policy-reviewer-unsent") != "user"


def test_no_experimental_capability_was_sent() -> None:
    for path in fixture_paths():
        for msg in messages(path.stem, "out"):
            if msg.get("method") == "initialize":
                assert msg["params"]["clientInfo"]["name"] == "isd_studio"
                assert "capabilities" not in msg["params"], path.name


@pytest.mark.parametrize("name", ["kill-mid-turn", "kill-resume"])
def test_kill_recordings_exist(name: str) -> None:
    assert load(name)


# ---- names of programs, apps, plugins and servers ------------------------------------------
# The only names that a committed file may carry: Codex, the prototype's stand-in server and
# its variants, and the labels that the prototype's own inputs use. Every other name of a
# process, a server, an app or a plugin is replaced by a placeholder when a file is scrubbed.
ALLOWED_NAMES = {
    "codex",
    "codex_apps",
    "isd",
    "isd_studio",
    "isd-bad",
    "bad",
    "required",
    "ok",
    "stub",
    "target",  # the label of a mention input
    "command",  # the label of an input of a command
}
# The tools of the stand-in server.
ALLOWED_TOOLS = {
    "workspace_get",
    "workspace_command",
    "workspace.get",
    "sleepy",
    "ask_person",
    "whoami",
}
PLACEHOLDER_NAME = re.compile(r"<[^<>]+>|user-server-\d+|child-\d+")
NAME_KEYS = {
    "name",
    "serverName",
    "server",
    "pluginId",
    "appId",
    "displayName",
    "display_name",
    "comm",
    "process",
}
# Words made of two or more capitalised parts: the way an app or a product is spelled
# (ChatGPT, SomeHelperClient). The ones that the documents use themselves are listed.
PRODUCT_LIKE = re.compile(r"\b[A-Z][a-z]+(?:[A-Z][a-z0-9]*)+\b")
KNOWN_PRODUCT_LIKE = {"ChatGPT", "MiB", "KiB", "GiB"}


def names_in(value: Any, key: str = "") -> list[tuple[str, str]]:
    """(kind, name) for each place a file names a server, a process, an app, a plugin or a tool."""
    found: list[tuple[str, str]] = []
    if isinstance(value, dict):
        if key == "mcp_servers":
            found += [("server", str(name)) for name in value]
        for k, v in value.items():
            if k in NAME_KEYS and isinstance(v, str):
                found.append((k, v))
            elif k == "tool" and isinstance(v, str):
                found.append(("tool", v))
            else:
                found += names_in(v, str(k))
    elif isinstance(value, list):
        if value and all(
            isinstance(i, list)
            and len(i) == 2
            and sorted(type(x).__name__ for x in i)
            in (["float", "str"], ["int", "str"])
            for i in value
        ):
            found += [("process", x) for i in value for x in i if isinstance(x, str)]
        else:
            for v in value:
                found += names_in(v, key)
    return found


def committed_documents() -> list[tuple[str, Any]]:
    """Every fixture message and every results file, parsed."""
    documents: list[tuple[str, Any]] = []
    for path in fixture_paths():
        documents += [
            (path.name, json.loads(line)["msg"])
            for line in path.read_text().splitlines()[1:]
        ]
    documents += [(path.name, json.loads(path.read_text())) for path in results_paths()]
    return documents


def test_every_name_in_the_files_is_on_the_allow_list() -> None:
    seen = 0
    for name, document in committed_documents():
        for kind, value in names_in(document):
            seen += 1
            allowed = ALLOWED_TOOLS if kind == "tool" else ALLOWED_NAMES
            assert value in allowed or PLACEHOLDER_NAME.fullmatch(value), (
                f"{name}: {kind} {value!r} is not on the allow-list"
            )
    assert seen > 500, "the files name servers, tools and processes"


def test_no_product_like_word_outside_the_known_ones_in_any_text() -> None:
    for name, document in committed_documents():
        for _, value in walk(document):
            if isinstance(value, str):
                for word in PRODUCT_LIKE.findall(value):
                    assert word in KNOWN_PRODUCT_LIKE, f"{name}: {word!r}"


def test_the_allow_list_covers_what_the_scrubber_keeps(proto: Any) -> None:
    names = proto("names")
    assert names.PROCESS_NAMES <= ALLOWED_NAMES
    assert names.STUDIO_SERVERS <= ALLOWED_NAMES


def test_no_shell_name_or_local_time_in_the_files() -> None:
    shell = re.compile(r"/bin/(?:zsh|bash|fish|tcsh|ksh|dash)\b")
    local_time = re.compile(r"rollout-\d{4}-\d\d-\d\dT|sessions/\d{4}/\d\d/\d\d/")
    for path in [*fixture_paths(), *results_paths()]:
        text = path.read_text()
        assert not shell.search(text), f"{path.name} names the user's shell"
        assert not local_time.search(text), (
            f"{path.name} has the local time of a thread's record"
        )


def test_the_size_of_the_users_own_configuration_has_no_process_count() -> None:
    memory = result("timing")["data"]["memory"]
    own = [v for k, v in memory.items() if k.startswith("the user")]
    assert own, "the memory of the user's own configuration is recorded"
    for table in own:
        for kind in table.values():
            assert kind["processes"] is None, "a count of the user's servers"


def test_a_process_list_is_labelled_by_the_scrubber(
    proto: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("A02_SCRATCH", str(tmp_path))
    monkeypatch.delenv("A02_TEST_CODEX_HOME", raising=False)
    scrub = proto("scrub")
    scrubber = scrub.Scrubber()
    data = {
        "rss": [["codex", 10], ["SomeApp", 3], ["other-helper", 5], ["SomeApp", 4]],
        "tree": [[12, "SomeApp"]],
        "keys": ["not", "a", "process", "list"],
    }
    out = scrubber.label_processes(data)
    assert out["rss"] == [["codex", 10], ["child-1", 3], ["child-2", 5], ["child-1", 4]]
    assert out["tree"] == [[12, "child-1"]]
    assert out["keys"] == ["not", "a", "process", "list"]


def test_the_scrubber_hides_the_time_zone_and_the_shell(
    proto: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("A02_SCRATCH", str(tmp_path))
    monkeypatch.delenv("A02_TEST_CODEX_HOME", raising=False)
    scrub = proto("scrub")
    scrubber = scrub.Scrubber()
    path = "x/.codex/sessions/2026/12/11/rollout-2026-12-11T07-02-59-abc.jsonl"
    assert (
        scrubber.text(path) == "x/.codex/sessions/YYYY/MM/DD/rollout-<time>-abc.jsonl"
    )
    assert scrubber.text("/bin/zsh -lc 'ls'") == "<shell> -lc 'ls'"
    assert scrubber.text("/bin/sh -c ls") == "/bin/sh -c ls"
    assert scrub.identity_problems(path)
    assert scrub.identity_problems("/bin/zsh -lc ls")


def test_the_scrubber_stops_on_the_name_of_an_app_on_the_machine(
    proto: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    scrub = proto("scrub")
    monkeypatch.setattr(scrub, "machine_names", lambda: frozenset({"SomeEditor"}))
    assert scrub.identity_problems("the model opened someeditor.")
    assert not scrub.identity_problems("the model opened an editor.")


@pytest.mark.skipif(shutil.which("ps") is None, reason="needs ps")
def test_the_process_tree_names_no_program(
    proto: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("A02_SCRATCH", str(tmp_path))
    rpc = proto("rpc")
    child = subprocess.Popen(["sleep", "30"])
    try:
        names = [name for _, _, name in rpc.tree_processes(os.getpid())]
    finally:
        child.kill()
        child.wait()
    assert len(names) >= 2, "the test process and its child"
    assert all(n in {"codex", "isd"} or PLACEHOLDER_NAME.fullmatch(n) for n in names)
    assert "sleep" not in names
