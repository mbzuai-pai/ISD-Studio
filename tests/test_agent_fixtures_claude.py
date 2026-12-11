"""Tests for the A03 prototype's recordings and its Claude Code plumbing.

The recordings in `tests/fixtures/agent/claude/` were made while the isolated Claude
Code configuration was signed out, so they hold no model output. These tests keep them
clean (no path, name, e-mail address, identifier, token or description of the owner's
setup), check that the event mapping agrees with ADR 0002 and that no message type is
unknown, and run the client against the replay stand-in, which needs no model.

Each check is also shown to fail: the tests that plant a leak of every kind in a copy of
the recordings run the very function that the real test runs, so a check that stopped
looking would stop the planted tests too. The user, host and home checks use values read
from the machine that runs them, so they catch the recording machine's own names only on
that machine; `rescrub` and the probe run the same check there, after they write.
"""

import asyncio
import importlib
import json
import os
import re
import shutil
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / "tests" / "fixtures" / "agent" / "claude"
PROTOTYPE = REPO / "prototypes" / "agent" / "claude"
ADR = REPO / "docs" / "adr" / "0002-agent-adapter-interface.md"
REPORT = REPO / "docs" / "agent" / "claude-code-prototype.md"

# The prototype is a namespace package under the repository root, not part of the wheel.
sys.path.insert(0, str(REPO))
event_map = importlib.import_module("prototypes.agent.claude.event_map")
scrub = importlib.import_module("prototypes.agent.claude.scrub")
runtime = importlib.import_module("prototypes.agent.claude.runtime")
stream_client = importlib.import_module("prototypes.agent.claude.stream_client")
session_files = importlib.import_module("prototypes.agent.claude.session_files")
harness_module = importlib.import_module("prototypes.agent.claude.harness")

Json = dict[str, Any]


def fixture_files() -> list[Path]:
    return sorted(path for path in FIXTURES.iterdir() if path.is_file())


def prototype_files() -> list[Path]:
    """The rest of what this task adds to the public repository: code, scenarios, notes.

    `scrub.py` and this file are left out, because they hold the patterns that the scan
    looks for.
    """
    found = [
        path
        for path in PROTOTYPE.rglob("*")
        if path.is_file()
        and path.suffix in {".py", ".md", ".jsonl"}
        and path.name != "scrub.py"
    ]
    return sorted([*found, REPORT])


def stream_lines(files: list[Path]) -> Iterator[tuple[str, Json]]:
    for path in files:
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            parsed = json.loads(line)
            assert isinstance(parsed, dict), f"{path.name}:{number}"
            yield f"{path.name}:{number}", parsed


def adr_section(number: int) -> str:
    """One numbered section (`### 9. …`) of ADR 0002."""
    text = ADR.read_text(encoding="utf-8")
    found = re.search(
        rf"^### {number}\. .*?(?=^### \d+\. |^## )", text, re.DOTALL | re.MULTILINE
    )
    assert found is not None, f"ADR 0002 has no section {number}"
    return found.group(0)


def adr_core_emitted() -> set[str]:
    """Section 9: the kinds the core emits itself, from its table and its text."""
    section = adr_section(9)
    table = section[section.index("The core adds events of its own") :]
    kinds = set(re.findall(r"^\| `([a-z.]+)`", table, re.MULTILINE))
    kinds |= set(re.findall(r"\(`(input\.withdrawn)`\)", table))
    return kinds


def adr_not_stored() -> set[str]:
    """Section 11: the deltas that the event log leaves out."""
    found = re.search(r"every event except deltas \(([^)]*)\)", adr_section(11))
    assert found is not None, "ADR 0002 section 11 no longer lists the deltas"
    return set(re.findall(r"`([a-z.]+)`", found.group(1)))


def adr_event_kinds() -> set[str]:
    """The kinds ADR 0002 lists, read from the ADR itself."""
    text = ADR.read_text(encoding="utf-8")
    block = re.search(r"EventKind = Literal\[(.*?)\]", text, re.DOTALL)
    assert block is not None, "ADR 0002 no longer has the EventKind block"
    return set(re.findall(r'"([a-z.]+)"', block.group(1)))


# -- the recordings are clean ----------------------------------------------------------


def test_there_are_recordings() -> None:
    names = {path.name for path in fixture_files()}
    assert "signed-out-auth-status.json" in names
    assert "signed-out-print.stream.jsonl" in names
    # The measurements and observations that the report cites by file name.
    for name in ("signed-out-results.json", "signed-out-help.txt"):
        assert name in names


def test_every_recording_the_report_cites_exists() -> None:
    """A row's evidence is a file in the repository, not a run that nobody can see."""
    report = REPORT.read_text(encoding="utf-8")
    cited = set(
        re.findall(
            r"`((?:signed-out|replay|standin|discovery)[\w.*-]*\.(?:json|jsonl|txt))`",
            report,
        )
    )
    assert cited
    names = {path.name for path in fixture_files()}
    for name in cited:
        if "*" in name:
            pattern = re.compile(re.escape(name).replace(r"\*", r"[\w.-]*") + "$")
            assert any(pattern.match(n) for n in names), name
        else:
            assert name in names, f"the report cites `{name}`, which is not recorded"


@pytest.mark.parametrize("path", fixture_files(), ids=lambda path: path.name)
def test_recording_holds_nothing_private(path: Path) -> None:
    """No local path, user, computer or host name, e-mail address, identifier or token.

    The check is `scrub.file_problems`, the one the planted-leak tests below run on a
    copy. The values come from this machine and this environment when the test runs,
    and are never written into the test.
    """
    assert scrub.file_problems(path) == []
    text = path.read_text(encoding="utf-8")
    assert "/Volumes/" not in text
    assert str(Path.home()) not in text


@pytest.mark.parametrize(
    "path", prototype_files(), ids=lambda path: path.relative_to(REPO).as_posix()
)
def test_code_and_notes_hold_nothing_private(path: Path) -> None:
    """The prototype, its notes and this test name no local path, person or host."""
    text = path.read_text(encoding="utf-8")
    assert scrub.find_leaks(text) == []
    assert "/Volumes/" not in text
    assert str(Path.home()) not in text
    if path.suffix != ".py":  # the code names no address; this test file holds a sample
        assert not re.search(r"[\w.+-]+@[\w-]+\.[\w.-]+", text)
    assert not re.search(r"sk-ant-|Bearer\s+\w|eyJ[\w-]{8,}\.", text)


def _encoded_folder_names() -> list[str]:
    """The folder name Claude Code would give each folder of this machine."""
    names = []
    for folder in scrub.forbidden_paths():
        for form in {str(folder), str(folder.resolve())}:
            encoded = scrub.slug(form)
            if encoded.count("-") >= 2:
                names.append(encoded)
    return names


@pytest.mark.parametrize(
    "path",
    [*fixture_files(), *prototype_files()],
    ids=lambda path: path.relative_to(REPO).as_posix(),
)
def test_no_path_is_written_as_a_project_folder_name(path: Path) -> None:
    """Claude Code names a project's folder after its path, `/` turned into `-`.

    A recording of `memory_paths` therefore carries the machine's folders in a form the
    path patterns do not see. Neither the general shape nor this machine's own folders,
    in that form, may appear in a recording, the prototype or the report.
    """
    text = path.read_text(encoding="utf-8")
    assert scrub.ENCODED_PATH.search(text) is None
    for encoded in _encoded_folder_names():
        assert encoded not in text


def _local_root_forms(folder: Path) -> list[str]:
    """One folder written in each way a recording might carry it."""
    plain = str(folder)
    return [
        plain,
        plain.replace("/", "\\/"),  # a slash escaped in JSON
        plain.replace("/", "%2F"),
        plain.replace("/", "%2f"),
        "file://" + plain,
        scrub.slug(plain),
        plain.replace("/", "\\\\"),  # doubled backslashes
    ]


def test_find_leaks_sees_every_form_of_a_folder_of_this_machine() -> None:
    for folder in (Path.home(), Path.cwd()):
        for form in _local_root_forms(folder):
            assert scrub.find_leaks(f"memory at {form}/memory/ here"), form
    for root in ("Volumes", "Users", "home", "private", "var", "tmp"):
        assert scrub.find_leaks(f"in -{root}-demo-folder here")
        assert scrub.find_leaks(f"in %2F{root}%2Fdemo here")
    assert scrub.find_leaks("C:\\\\Users\\\\someone\\\\work")
    # An option that only looks like one must not be reported.
    options = "pass --allow-" + "tmp" + "-files and --no-" + "home" + "-dir"
    assert scrub.find_leaks(options) == []


def test_scrubber_hides_a_folder_in_each_of_its_forms(tmp_path: Path) -> None:
    project = tmp_path / "my project"  # a space becomes `%20`, and a hyphen in the name
    project.mkdir()
    scratch = tmp_path / "scratch"
    scratch.mkdir()
    scrubber = scrub.Scrubber({"project": project, "scratch": scratch})
    resolved = project.resolve()
    samples = {
        "plain": str(project),
        "resolved": str(resolved),
        "quoted": quote(str(project), safe=""),
        "file url": "file://" + str(project),
        "named like a project folder": scrub.slug(project),
        "named like a project folder, resolved": scrub.slug(resolved),
        "scratch": scrub.slug(scratch.resolve()) + "-projects-demo",
        "home": scrub.slug(Path.home()),
    }
    for name, sample in samples.items():
        cleaned = scrubber.text(f"x {sample}/memory/ y")
        assert scrub.find_leaks(cleaned) == [], f"{name}: {cleaned}"
        assert sample not in cleaned, name
    assert scrubber.text(scrub.slug(project)) == "<project-slug>"
    assert scrubber.text(scrub.slug(Path.home())) == "<home-slug>"
    assert scrubber.text(scrub.slug(scratch) + "-projects-demo") == (
        "<scratch-slug>-projects-demo"
    )
    # The longer folder wins: the project lies inside its parent folder.
    nested = tmp_path / "scratch" / "projects" / "demo"
    nested.mkdir(parents=True)
    inner = scrub.Scrubber({"scratch": scratch, "project": nested})
    assert inner.text(scrub.slug(nested)) == "<project-slug>"
    assert inner.text(str(nested)) == "<project>"
    option = "pass --allow-" + "tmp" + "-files"
    assert inner.text(option) == option


def _walk(value: Any, where: str) -> Iterator[tuple[str, str, Any]]:
    if isinstance(value, dict):
        for key, item in value.items():
            yield where, str(key), item
            yield from _walk(item, f"{where}.{key}")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _walk(item, f"{where}[{index}]")


@pytest.mark.parametrize(
    "path",
    [p for p in fixture_files() if p.suffix in {".json", ".jsonl"}],
    ids=lambda path: path.name,
)
def test_identifying_keys_are_redacted(path: Path) -> None:
    """A key that names an account or organisation holds a placeholder, never a value."""
    if path.suffix == ".json":
        documents = [json.loads(path.read_text(encoding="utf-8"))]
    else:
        documents = [json.loads(x) for x in path.read_text("utf-8").splitlines()]
    for document in documents:
        for where, key, item in _walk(document, path.name):
            if key.replace("_", "").lower() in scrub.IDENTIFYING_KEYS:
                assert item in (None, True, False, "", "<redacted>"), f"{where}.{key}"


def test_scrubber_removes_what_it_is_told_to(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    scrubber = scrub.Scrubber({"project": project}, extra_values=["a-test-secret"])
    secret = "sk-ant-" + "x" * 30
    line = json.dumps(
        {
            "cwd": str(project),
            "home": str(Path.home()) + "/notes",
            "mail": "someone@example.org",
            "email": "someone@example.org",
            "account_uuid": "12345678-1234-1234-1234-123456789abc",
            "key": secret,
            "header": "Authorization: Bearer abcdefghijklmnop",
            "note": "a-test-secret",
            "ids": ["8f14e45f-ceea-467a-9575-bf5d9f6a1a0b"] * 2,
        }
    )
    cleaned = scrubber.line(line)
    assert scrub.find_leaks(cleaned) == []
    parsed = json.loads(cleaned)
    assert parsed["cwd"] == "<project>"
    assert parsed["home"] == "~/<path>"  # only a hidden folder such as ~/.aws is kept
    assert parsed["account_uuid"] == "<redacted>"
    assert parsed["note"] == "<redacted>"
    # One session ID stays one placeholder, so recordings still correlate.
    assert parsed["ids"][0] == parsed["ids"][1]
    assert parsed["ids"][0].startswith("00000000-0000-4000-8000-")


# -- planted leaks: each check is shown to fail ------------------------------------------

SUFFIXED = (
    "01ABCDEFGHIJKLMNOPQRSTUV"  # what follows the prefix of a provider's identifier
)


def planted_leaks() -> dict[str, tuple[str, str]]:
    """One leak of each kind, as name -> (file suffix, content).

    The values of this machine (its home folder, user and host names) come from the
    machine that runs the test, as in the real check.
    """
    home = str(Path.home())
    names = [name for name in scrub.machine_values() if len(name) >= 3]
    plants: dict[str, tuple[str, str]] = {
        # a path, in each way a recording may carry it
        "path, plain": (".txt", f"cwd {home}/work/app"),
        "path, plain, in JSON": (".json", json.dumps({"cwd": f"{home}/work/app"})),
        "path, dash-encoded": (".txt", f"memory at {scrub.slug(home + '/work/app')}/m"),
        "path, dash-encoded, not this machine": (
            ".txt",
            "memory at " + scrub.slug("/private/tmp/demo-app"),
        ),
        "path, URL-encoded": (".txt", f"see {quote(home, safe='')}%2Fwork"),
        "path, URL-encoded, not this machine": (".txt", "see %2Fprivate%2Ftmp%2Fdemo"),
        "path, in a file URL": (".txt", f"opened file://{home}/work/app"),
        "path, JSON-escaped": (
            ".json",
            json.dumps({"cwd": f"{home}/work"}).replace("/", "\\/"),
        ),
        "path, JSON-escaped, not this machine": (
            ".json",
            '{"cwd": "\\/private\\/tmp\\/demo"}',
        ),
        "path, Windows style": (".txt", "opened C:\\Users\\someone\\work\\app"),
        "path, Windows style, JSON-escaped": (
            ".json",
            json.dumps({"cwd": "C:\\Users\\someone\\work"}),
        ),
        "path, home-relative": (".txt", "config in ~/work/notes.md"),
        "path, under /private/tmp": (".txt", "wrote /private/tmp/claude-501/cache/x"),
        "path, under /var/folders": (".txt", "temp /var/folders/ab/cd/T/x"),
        "path, under /Volumes": (".txt", "data /Volumes/Disk/ISD/x"),
        # a person, a machine, an account
        "e-mail address": (".txt", "from someone@example.org"),
        "api key": (".txt", "key sk-ant-" + "api03-" + "x" * 40),
        "bearer token": (".txt", "Authorization: Bearer " + "abcdefghij" * 3),
        "JWT": (".txt", "token eyJ" + "a" * 12 + "." + "b" * 12 + "." + "c" * 12),
        "long hex token": (".txt", "id " + "0123456789abcdef" * 3),
        # identifiers of records on the provider's side, as text and as JSON
        "message id": (".txt", f"id msg_{SUFFIXED}"),
        "tool call id": (".txt", f"id toolu_{SUFFIXED}"),
        "server tool call id": (".txt", f"id srvtoolu_{SUFFIXED}"),
        "MCP tool call id": (".txt", f"id mcptoolu_{SUFFIXED}"),
        "request id, prefixed": (".txt", f"id req_{SUFFIXED}"),
        "message id, in JSON": (".json", json.dumps({"id": f"msg_{SUFFIXED}"})),
        "request_id, any value": (".json", json.dumps({"request_id": "not-prefixed"})),
        "requestId, any value": (".json", json.dumps({"data": {"requestId": "x1"}})),
        "organization": (".json", json.dumps({"organization": {"name": "Some Org"}})),
        "workspace": (".json", json.dumps({"workspace": "Some Workspace"})),
        "account uuid": (".json", json.dumps({"accountUuid": "not-checked"})),
        # what the owner has installed or configured
        "a skill": (".json", json.dumps({"skills": ["my-secret-skill"]})),
        "a plugin": (".json", json.dumps({"plugins": [{"name": "my-plugin"}]})),
        "an agent": (".json", json.dumps({"agents": ["my-agent"]})),
        "a slash command": (".json", json.dumps({"slash_commands": ["my-command"]})),
        "an MCP server": (
            ".json",
            json.dumps({"mcp_servers": [{"name": "my-server", "status": "connected"}]}),
        ),
        "a tool of another MCP server": (
            ".jsonl",
            json.dumps({"tools": ["Bash", "mcp__my-server__tool"]}) + "\n",
        ),
    }
    if names:
        plants["user, computer or host name"] = (".txt", f"logged in as {names[0]}")
    return plants


def test_the_planted_leaks_are_what_they_claim_to_be() -> None:
    """A planted JSON leak must parse: a failure for bad JSON would prove nothing."""
    plants = planted_leaks()
    assert len(plants) >= 36
    for name, (suffix, content) in plants.items():
        if suffix == ".json":
            json.loads(content)
        elif suffix == ".jsonl":
            for line in content.splitlines():
                json.loads(line)
        assert content, name


def test_the_copy_of_the_recordings_is_clean_before_anything_is_planted(
    tmp_path: Path,
) -> None:
    copy = tmp_path / "recordings"
    shutil.copytree(FIXTURES, copy)
    assert scrub.folder_problems(copy) == {}
    assert scrub.folder_problems(FIXTURES) == {}


@pytest.mark.parametrize("name", sorted(planted_leaks()))
def test_a_planted_leak_fails_the_recording_check(name: str, tmp_path: Path) -> None:
    """Plant one leak in a copy of the recordings; the check that the real test runs fails."""
    copy = tmp_path / "recordings"
    shutil.copytree(FIXTURES, copy)
    suffix, content = planted_leaks()[name]
    (copy / f"planted{suffix}").write_text(content, encoding="utf-8")
    assert list(scrub.folder_problems(copy)) == [f"planted{suffix}"], name


@pytest.mark.parametrize("name", sorted(planted_leaks()))
def test_the_scrubber_hides_each_planted_leak(name: str) -> None:
    """The scrubber's own output passes the same check, whatever it was given."""
    suffix, content = planted_leaks()[name]
    scrubber = scrub.Scrubber()
    if suffix == ".txt":
        assert scrub.find_leaks(scrubber.text(content)) == [], name
        return
    documents = [json.loads(line) for line in content.splitlines() if line.strip()]
    for document in documents:
        cleaned = scrubber.data(document)
        assert scrub.find_leaks(json.dumps(cleaned)) == [], name
        assert scrub.structure_problems(cleaned) == [], name


def test_a_prototype_file_with_a_planted_leak_fails_too(tmp_path: Path) -> None:
    """The same shape check covers the code and the notes, not only the recordings."""
    path = tmp_path / "notes.md"
    path.write_text(f"The first message was msg_{SUFFIXED}.\n", encoding="utf-8")
    assert scrub.find_leaks(path.read_text(encoding="utf-8"))
    path.write_text("The first message had a placeholder.\n", encoding="utf-8")
    assert scrub.find_leaks(path.read_text(encoding="utf-8")) == []


def test_provider_identifiers_become_stable_placeholders() -> None:
    first = f"msg_{SUFFIXED}"
    second = "msg_01ZYXWVUTSRQPONMLKJIHGFE"
    tool = f"toolu_{SUFFIXED}"
    text = f"{first} {tool} {first} {second} request_id req_x9"
    scrubber = scrub.Scrubber()
    cleaned = scrubber.text(text).split()
    assert cleaned[0] == cleaned[2], "one identifier stays one placeholder"
    assert len({cleaned[0], cleaned[1], cleaned[3]}) == 3
    assert all(scrub.is_placeholder_id(c) for c in (cleaned[0], cleaned[1], cleaned[3]))
    assert cleaned[0].startswith("msg_") and cleaned[1].startswith("toolu_")
    assert scrub.find_leaks(" ".join(cleaned)) == []
    # Scrubbing what is already scrubbed changes nothing, so rescrub is safe to repeat.
    assert scrub.Scrubber().text(" ".join(cleaned)) == " ".join(cleaned)
    # A word that only looks like a prefix is left alone.
    assert (
        scrubber.text("file_contents msg_lifecycle_v1")
        == "file_contents msg_lifecycle_v1"
    )


def test_a_request_id_keeps_joining_its_reply() -> None:
    scrubber = scrub.Scrubber()
    request = scrubber.data({"request_id": "abc-1", "type": "control_request"})
    reply = scrubber.data({"response": {"request_id": "abc-1", "subtype": "success"}})
    other = scrubber.data({"request_id": "abc-2"})
    assert request["request_id"] == reply["response"]["request_id"]
    assert request["request_id"] != other["request_id"]
    assert scrub.is_placeholder_id(request["request_id"])


def test_the_owners_setup_is_reduced_to_counts() -> None:
    document = {
        "skills": ["a", "b"],
        "plugins": [{"name": "p", "path": "x"}],
        "agents": ["agent-one"],
        "slash_commands": ["c1", "c2", "c3"],
        "tools": ["Bash", "mcp__isd__permission_prompt", "mcp__other__tool"],
        "mcp_servers": [
            {"name": "isd", "status": "connected"},
            {"name": "other", "status": "failed"},
        ],
        "account": {"organization": {"name": "Some Org"}, "tokenSource": "none"},
    }
    cleaned = scrub.Scrubber().data(document)
    assert cleaned["skills"] == ["<omitted>", "<omitted>"]
    assert len(cleaned["slash_commands"]) == 3
    assert cleaned["tools"] == ["Bash", "mcp__isd__permission_prompt", "mcp__<omitted>"]
    assert [server["name"] for server in cleaned["mcp_servers"]] == ["isd", "<omitted>"]
    assert cleaned["account"]["organization"] == "<redacted>"
    assert cleaned["account"]["tokenSource"] == "none"
    assert scrub.structure_problems(cleaned) == []
    assert scrub.structure_problems(document)


# -- the event mapping table ------------------------------------------------------------


def recorded_streams() -> list[Path]:
    streams = [path for path in fixture_files() if path.name.endswith(".stream.jsonl")]
    assert streams
    return streams


def replay_streams() -> list[Path]:
    return sorted((PROTOTYPE / "replay").glob("*.jsonl"))


def messages_of(files: list[Path]) -> Iterator[tuple[str, Json]]:
    for where, message in stream_lines(files):
        if message.get("type") is not None:  # a scenario instruction is not a message
            yield where, message


def unknown_message_types(files: list[Path]) -> list[str]:
    """Where a message, block or stream event has no row in the mapping (strict mode)."""
    names: dict[str, str] = {}
    unknown = []
    for where, message in messages_of(files):
        try:
            event_map.normalise(message, names)
        except event_map.UnknownMessage as error:
            unknown.append(f"{where}: {error}")
    return unknown


def test_event_kinds_are_the_adr_kinds() -> None:
    assert set(event_map.EVENT_KINDS) == adr_event_kinds()


def test_table_values_are_adr_kinds() -> None:
    allowed = adr_event_kinds()
    for key, kinds in event_map.MESSAGE_KINDS.items():
        assert kinds, key
        assert set(kinds) <= allowed, key


def test_every_recorded_message_type_is_in_the_table() -> None:
    assert unknown_message_types([*recorded_streams(), *replay_streams()]) == []
    seen = {event_map.message_key(m) for _, m in messages_of(recorded_streams())}
    # What was recorded signed out: startup, a refusal, control answers, lifecycle.
    assert ("system", "init") in seen
    assert ("result", "success") in seen
    assert ("command_lifecycle", None) in seen


UNKNOWN_LINES: dict[str, Json] = {
    "a message type": {"type": "brand_new_type"},
    "a system subtype": {"type": "system", "subtype": "brand_new_subtype"},
    "a result subtype": {"type": "result", "subtype": "brand_new_subtype"},
    "a control request": {
        "type": "control_request",
        "request": {"subtype": "brand_new"},
    },
    "a stream event": {"type": "stream_event", "event": {"type": "brand_new_event"}},
    "a stream delta": {
        "type": "stream_event",
        "event": {
            "type": "content_block_delta",
            "index": 0,
            "delta": {"type": "brand_new_delta"},
        },
    },
    "an assistant block": {
        "type": "assistant",
        "message": {"content": [{"type": "brand_new_block"}]},
    },
}


@pytest.mark.parametrize("name", sorted(UNKNOWN_LINES))
def test_an_unknown_message_fails_and_is_not_quietly_a_provider_event(
    name: str, tmp_path: Path
) -> None:
    """Plant an unknown type in a copy of a recording: the check names it and fails.

    In the product, ADR 0002 section 9 turns such a message into a `provider` event so
    that nothing is dropped. The prototype's job is to notice a new type, so it raises.
    """
    message = UNKNOWN_LINES[name]
    copy = tmp_path / "planted.stream.jsonl"
    original = (FIXTURES / "signed-out-print.stream.jsonl").read_text(encoding="utf-8")
    copy.write_text(original + json.dumps(message) + "\n", encoding="utf-8")
    found = unknown_message_types([copy])
    assert len(found) == 1, name
    assert found[0].startswith("planted.stream.jsonl:"), found
    with pytest.raises(event_map.UnknownMessage):
        event_map.normalise(message)
    assert [kind for kind, _ in event_map.normalise(message, strict=False)] == [
        "provider"
    ]
    if event_map.message_key(message) not in event_map.MESSAGE_KINDS:
        with pytest.raises(event_map.UnknownMessage):
            event_map.table_kinds(message)  # a row is missing, not only an inner type


def test_normalised_events_stay_inside_the_row_of_their_message() -> None:
    allowed = adr_event_kinds()
    names: dict[str, str] = {}
    for where, message in messages_of([*recorded_streams(), *replay_streams()]):
        row = set(event_map.table_kinds(message))
        for kind, _data in event_map.normalise(message, names):
            assert kind in allowed, f"{where}: {kind}"
            assert kind in row, f"{where}: {kind} is not in the row {sorted(row)}"


def test_signed_out_refusal_maps_to_an_error() -> None:
    path = FIXTURES / "signed-out-print.stream.jsonl"
    kinds: list[str] = []
    for _where, message in stream_lines([path]):
        kinds += [kind for kind, _ in event_map.normalise(message, {})]
    assert "error" in kinds
    assert "turn.ended" in kinds


# -- the mapping agrees with ADR 0002 sections 9 and 11 -------------------------------------


def test_the_core_emitted_kinds_are_the_ones_section_9_lists() -> None:
    from_adr = adr_core_emitted()
    assert from_adr == {
        "notice",
        "input.sent",
        "input.held",
        "input.withdrawn",
        "approval.resolved",
        "session.configured",
    }
    assert from_adr - {"notice"} <= set(event_map.CORE_EMITTED)


def test_no_row_produces_a_kind_that_only_the_core_emits() -> None:
    for key, kinds in event_map.MESSAGE_KINDS.items():
        assert not set(kinds) & set(event_map.CORE_EMITTED), key


def test_init_is_session_state_and_not_the_runtime_config_notice() -> None:
    """Section 9: the core emits `notice` `runtime-config` at session start."""
    init = next(
        m for _, m in messages_of(recorded_streams()) if m.get("subtype") == "init"
    )
    kinds = [kind for kind, _ in event_map.normalise(init)]
    assert kinds == ["session.state"]


def test_nothing_the_client_cannot_answer_is_an_approval_request() -> None:
    """Approvals reach the bridge as calls to Studio's `permission_prompt` tool.

    A `can_use_tool` or elicitation request, a hook callback, a cancel and a denial by a
    rule are messages that the client has no answer for, so none of them is a request
    that the panel could resolve (ADR 0002 section 8).
    """
    for key, kinds in event_map.MESSAGE_KINDS.items():
        assert "approval.requested" not in kinds, key
        assert "approval.resolved" not in kinds, key
        if key[0] in {"control_request", "control_cancel_request"}:
            assert kinds == ("provider",), key
    assert event_map.MESSAGE_KINDS[("system", "permission_denied")] == ("provider",)


def test_the_deltas_are_the_kinds_section_11_does_not_store() -> None:
    assert event_map.DELTA_KINDS == adr_not_stored()
    assert adr_not_stored() == {
        "message.delta",
        "reasoning.delta",
        "command.output",
        "tool.updated",
    }


DELTA_EVENTS: dict[str, Json] = {
    "message start": {"type": "message_start", "message": {}},
    "message delta": {"type": "message_delta", "delta": {"stop_reason": "end_turn"}},
    "message stop": {"type": "message_stop"},
    "block start": {"type": "content_block_start", "index": 0, "content_block": {}},
    "block stop": {"type": "content_block_stop", "index": 0},
    "text": {
        "type": "content_block_delta",
        "index": 0,
        "delta": {"type": "text_delta", "text": "hi"},
    },
    "citations": {
        "type": "content_block_delta",
        "index": 0,
        "delta": {"type": "citations_delta", "citation": {}},
    },
    "thinking": {
        "type": "content_block_delta",
        "index": 0,
        "delta": {"type": "thinking_delta", "thinking": "hm"},
    },
    "signature": {
        "type": "content_block_delta",
        "index": 0,
        "delta": {"type": "signature_delta", "signature": "s"},
    },
    "tool input": {
        "type": "content_block_delta",
        "index": 1,
        "delta": {"type": "input_json_delta", "partial_json": "{"},
    },
}


@pytest.mark.parametrize("name", sorted(DELTA_EVENTS))
def test_a_stream_event_never_becomes_a_kind_that_section_11_stores(name: str) -> None:
    message = {"type": "stream_event", "event": DELTA_EVENTS[name]}
    kinds = [kind for kind, _ in event_map.normalise(message)]
    assert kinds
    assert set(kinds) <= event_map.DELTA_KINDS, (name, kinds)
    assert set(kinds) <= set(event_map.MESSAGE_KINDS[("stream_event", None)])


def test_progress_and_every_recorded_stream_event_stay_deltas() -> None:
    progress = {"type": "tool_progress", "tool_use_id": "t", "elapsed_time_seconds": 2}
    assert [k for k, _ in event_map.normalise(progress)] == ["tool.updated"]
    assert (
        set(event_map.MESSAGE_KINDS[("tool_progress", None)]) <= event_map.DELTA_KINDS
    )
    for _where, message in messages_of([*recorded_streams(), *replay_streams()]):
        if message["type"] == "stream_event":
            kinds = {kind for kind, _ in event_map.normalise(message)}
            assert kinds <= event_map.DELTA_KINDS


def test_turns_start_at_the_replayed_message_and_end_at_the_result() -> None:
    """Section 9: a turn starts when the message the adapter wrote comes back."""
    queued = {"type": "command_lifecycle", "state": "started", "command_uuid": "x"}
    assert [k for k, _ in event_map.normalise(queued)] == ["provider"]
    replayed = {
        "type": "user",
        "uuid": "u",
        "isReplay": True,
        "message": {"content": "x"},
    }
    assert [k for k, _ in event_map.normalise(replayed)] == ["turn.started"]
    other = {"type": "user", "uuid": "u", "message": {"content": "x"}}
    assert [k for k, _ in event_map.normalise(other)] == ["provider"]
    result = {"type": "result", "subtype": "success", "is_error": False}
    assert [k for k, _ in event_map.normalise(result)] == ["usage", "turn.ended"]


def help_entries() -> set[str]:
    text = (FIXTURES / "signed-out-help.txt").read_text(encoding="utf-8")
    return set(re.findall(r"^ {2}(?:-\w, )?(--[\w-]+)", text, re.MULTILINE))


def test_the_help_text_backs_what_the_report_says_about_flags() -> None:
    """The report's flag table says what `--help` lists and what it leaves out."""
    entries = help_entries()
    text = (FIXTURES / "signed-out-help.txt").read_text(encoding="utf-8")
    for missing in ("--permission-prompt-tool", "--max-turns"):
        assert missing not in entries, missing  # accepted, but not an entry of its own
    for listed in (
        "--permission-prompts",
        "--restricted",
        "--safe-mode",
        "--system-prompt-snapshot",
        "--exclude-dynamic-system-prompt-sections",
        "--fallback-model",
        "--forward-subagent-text",
        "--tools",
        "--name",
        "--verbose",
        "--setting-sources",
        "--strict-mcp-config",
    ):
        assert listed in entries, listed
    modes = re.search(r"--permission-mode <mode>.*?\)", text, re.DOTALL)
    assert modes is not None
    assert '"manual"' in modes.group(0)
    assert '"default"' not in modes.group(0)
    assert "ultracode" not in text


# -- the process environment and the flags -----------------------------------------------


def marked_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A test home under a made-up HOME, named by the variable and carrying its marker."""
    own = tmp_path / "shell-home"
    own.mkdir()
    monkeypatch.setenv("HOME", str(own))
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    home = tmp_path / "test-home"
    home.mkdir()
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(home))
    runtime.mark_test_home(home)
    return home


def test_child_environment_drops_every_inherited_claude_variable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = marked_home(tmp_path, monkeypatch)
    monkeypatch.setenv("CLAUDE_CODE_SIMPLE", "1")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "not-a-real-key")
    monkeypatch.setenv("CLAUDECODE", "1")
    own_home = tmp_path / "child-home"
    env = runtime.child_environment(
        home, path="/usr/bin", tmpdir=tmp_path, home=own_home
    )
    assert set(env) == {"PATH", "HOME", "LANG", "TMPDIR", "CLAUDE_CONFIG_DIR"}
    assert env["CLAUDE_CONFIG_DIR"] == str(home.resolve())
    assert env["HOME"] == str(own_home.resolve())


def test_harness_refuses_any_other_configuration_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = marked_home(tmp_path, monkeypatch)
    other = tmp_path / "other"
    other.mkdir()
    own_home = tmp_path / "child-home"
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.child_environment(
            other, path="/usr/bin", tmpdir=tmp_path, home=own_home
        )
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.child_environment(
            Path.home() / ".claude", path="/usr/bin", tmpdir=tmp_path, home=own_home
        )
    # The child never shares the shell's home, and the home is not set through `extra`.
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.child_environment(
            home, path="/usr/bin", tmpdir=tmp_path, home=Path.home()
        )
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.child_environment(
            home,
            path="/usr/bin",
            tmpdir=tmp_path,
            home=own_home,
            extra={"HOME": str(Path.home())},
        )
    with pytest.raises(runtime.UnsafeConfigDir):  # a child home inside the real folder
        runtime.child_environment(
            home,
            path="/usr/bin",
            tmpdir=tmp_path,
            home=Path.home() / ".claude" / "child",
        )
    monkeypatch.delenv(runtime.TEST_HOME_VAR)
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.child_environment(home, path="/usr/bin", tmpdir=tmp_path, home=own_home)


# -- the guard checks more than a path ---------------------------------------------------


def test_a_marked_test_home_is_accepted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = marked_home(tmp_path, monkeypatch)
    assert runtime.check_test_home(home) == home.resolve()


def test_an_unmarked_folder_is_refused_even_when_the_variable_names_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A mis-set variable must fail closed: naming a folder is not enough."""
    monkeypatch.setenv("HOME", str(tmp_path / "shell-home"))
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    folder = tmp_path / "some-folder"
    folder.mkdir()
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(folder))
    with pytest.raises(runtime.UnsafeConfigDir, match="marker"):
        runtime.check_test_home(folder)


@pytest.mark.parametrize(
    "damage",
    ["empty", "other folder", "not JSON", "a link", "a directory"],
)
def test_a_marker_that_does_not_belong_to_the_folder_is_refused(
    damage: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = marked_home(tmp_path, monkeypatch)
    marker = home / runtime.MARKER_NAME
    good = marker.read_text(encoding="utf-8")
    marker.unlink()
    if damage == "empty":
        marker.write_text("")
    elif damage == "other folder":
        marker.write_text(
            good.replace(str(home.resolve()), str(tmp_path / "elsewhere"))
        )
    elif damage == "not JSON":
        marker.write_text("marked")
    elif damage == "a link":
        real = tmp_path / "real-marker"
        real.write_text(good)
        marker.symlink_to(real)
    else:
        marker.mkdir()
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.check_test_home(home)


def write_marker_by_hand(folder: Path) -> None:
    (folder / runtime.MARKER_NAME).write_text(
        runtime.marker_text(folder) + "\n", encoding="utf-8"
    )


def test_a_real_configuration_folder_is_refused_even_with_a_marker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    shell_home = tmp_path / "shell-home"
    real = shell_home / ".claude"
    real.mkdir(parents=True)
    monkeypatch.setenv("HOME", str(shell_home))
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(real))
    write_marker_by_hand(real)
    with pytest.raises(runtime.UnsafeConfigDir, match="real configuration"):
        runtime.check_test_home(real)
    with pytest.raises(runtime.UnsafeConfigDir, match="real configuration"):
        runtime.mark_test_home(real)
    # A link that leads there is the same folder.
    link = tmp_path / "innocent-name"
    link.symlink_to(real, target_is_directory=True)
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(link))
    with pytest.raises(runtime.UnsafeConfigDir, match="real configuration"):
        runtime.check_test_home(link)
    # A folder inside it, and the folder that holds it, are refused too.
    inside = real / "projects"
    inside.mkdir()
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(inside))
    write_marker_by_hand(inside)
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.check_test_home(inside)
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(shell_home))
    write_marker_by_hand(shell_home)
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.check_test_home(shell_home)


def test_the_configuration_folder_the_shell_started_with_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path / "shell-home"))
    inherited = tmp_path / "inherited-config"
    inherited.mkdir()
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(inherited))
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(inherited))
    write_marker_by_hand(inherited)
    with pytest.raises(runtime.UnsafeConfigDir, match="real configuration"):
        runtime.check_test_home(inherited)


def test_the_home_the_shell_started_with_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    shell_home = tmp_path / "shell-home"
    shell_home.mkdir()
    monkeypatch.setenv("HOME", str(shell_home))
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(shell_home))
    write_marker_by_hand(shell_home)
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.check_test_home(shell_home)
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.check_scratch(shell_home)


def test_a_scratch_folder_inside_a_real_configuration_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    shell_home = tmp_path / "shell-home"
    (shell_home / ".claude" / "scratch").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(shell_home))
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.check_scratch(shell_home / ".claude" / "scratch")
    elsewhere = tmp_path / "scratch"
    elsewhere.mkdir()
    assert runtime.check_scratch(elsewhere) == elsewhere.resolve()


def test_an_unset_variable_refuses_to_mark_or_to_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(runtime.TEST_HOME_VAR, raising=False)
    folder = tmp_path / "folder"
    folder.mkdir()
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.mark_test_home(folder)
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.check_test_home(folder)
    assert runtime.main(["mark-test-home"]) == 2


def test_the_mark_command_writes_one_file_and_only_for_the_named_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path / "shell-home"))
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    folder = tmp_path / "test-home"
    folder.mkdir()
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(folder))
    assert runtime.main(["mark-test-home"]) == 0
    assert [path.name for path in folder.iterdir()] == [runtime.MARKER_NAME]
    assert runtime.check_test_home(folder) == folder.resolve()
    assert runtime.main(["anything-else"]) == 2
    other = tmp_path / "other"
    other.mkdir()
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.mark_test_home(other)  # not the folder the variable names


# -- the model is named once ---------------------------------------------------------------

MODEL_NAME = re.compile(
    r"claude-(?:haiku|sonnet|opus|fable)-\d|[\"'](?:haiku|sonnet|opus|fable)[\"']"
)


def test_the_model_is_named_once_and_every_session_starts_from_it(
    tmp_path: Path,
) -> None:
    named = [
        path.name
        for path in PROTOTYPE.glob("*.py")
        if MODEL_NAME.search(path.read_text(encoding="utf-8"))
    ]
    assert named == ["runtime.py"], "a model is named outside the constant"
    harness = harness_module.Harness(tmp_path, tmp_path, ["claude"], tmp_path)
    assert harness.spec().model == runtime.TEST_MODEL
    # The constant is a model ID the CLI accepts, not an alias or the default.
    assert runtime.TEST_MODEL.startswith("claude-haiku-")
    assert harness.spec(model=None).model is None
    assert runtime.TEST_MODEL not in runtime.MODEL_ALIASES


def test_argv_has_every_behaviour_flag_and_no_prompt(tmp_path: Path) -> None:
    spec = stream_client.SessionSpec(
        cwd=tmp_path,
        executable=["claude"],
        model=runtime.TEST_MODEL,
        effort="low",
        permission_mode="acceptEdits",
        settings_file=tmp_path / "settings.json",
        mcp_config=tmp_path / "mcp.json",
        allowed_tools=["mcp__isd__*"],
        permission_prompt_tool="mcp__isd__permission_prompt",
        session_id="00000000-0000-4000-8000-000000000001",
    )
    argv = stream_client.build_argv(spec)
    for flag in (
        "--input-format",
        "--output-format",
        "--verbose",
        "--include-partial-messages",
        "--replay-user-messages",
        "--session-id",
        "--model",
        "--effort",
        "--permission-mode",
        "--settings",
        "--setting-sources",
        "--mcp-config",
        "--strict-mcp-config",
        "--allowedTools",
        "--permission-prompt-tool",
    ):
        assert flag in argv, flag
    assert "--dangerously-skip-permissions" not in argv
    assert "bypassPermissions" not in argv
    assert argv[argv.index("--setting-sources") + 1] == "project,local"  # no "user"
    # Every argument after the executable is a flag or a flag's value, never a prompt.
    assert argv[1] == "-p"


def test_session_files_are_owner_only_and_the_token_stays_out_of_arguments(
    tmp_path: Path,
) -> None:
    files = session_files.mint_session_files(
        tmp_path / "run" / "sessions",
        session="s1",
        project_id="p1",
        standin_command=["python", "server.py"],
        standin_env={},
        settings={},
    )
    assert session_files.is_owner_only(files.token_file)
    assert session_files.is_owner_only(files.mcp_config)
    config = json.loads(files.mcp_config.read_text(encoding="utf-8"))
    entry = config["mcpServers"]["isd"]
    assert entry["env"]["ISD_STUDIO_SESSION_TOKEN_FILE"] == str(files.token_file)
    assert files.token not in files.mcp_config.read_text(encoding="utf-8")
    assert files.token not in " ".join(entry["args"])


# -- the client against the replay stand-in (no model) ----------------------------------


def replay_environment(base: Path, scenario: Path) -> dict[str, str]:
    return {
        "PATH": "/usr/bin:/bin",
        "HOME": os.environ.get("HOME", str(base)),
        "ISD_FAKE_SCENARIO": str(scenario),
    }


@pytest.mark.skipif(sys.platform == "win32", reason="process groups are POSIX")
def test_client_runs_a_turn_and_correlates_it_by_message_id(tmp_path: Path) -> None:
    async def run() -> tuple[str, list[Any]]:
        spec = stream_client.SessionSpec(
            cwd=tmp_path, executable=[sys.executable, str(PROTOTYPE / "fake_claude.py")]
        )
        client = stream_client.ClaudeProcess(
            stream_client.build_argv(spec),
            env=replay_environment(
                tmp_path, PROTOTYPE / "replay" / "synthetic-turn.jsonl"
            ),
            cwd=tmp_path,
        )
        await client.start()
        message_id = await client.send_user("hello")
        await client.read_until(lambda m: m.type == "result", 10)
        await client.stop(2)
        return message_id, list(client.seen)

    message_id, seen = asyncio.run(run())
    started = [
        m for m in seen if m.type == "command_lifecycle" and m.raw["state"] == "started"
    ]
    assert started[0].raw["command_uuid"] == message_id
    replayed = [m for m in seen if m.type == "user" and m.raw.get("isReplay")]
    assert replayed[0].raw["uuid"] == message_id


@pytest.mark.skipif(sys.platform == "win32", reason="process groups are POSIX")
def test_interrupt_ends_the_turn_and_the_group_is_cleaned_up(tmp_path: Path) -> None:
    async def run() -> tuple[Json, Json, bool]:
        spec = stream_client.SessionSpec(
            cwd=tmp_path, executable=[sys.executable, str(PROTOTYPE / "fake_claude.py")]
        )
        client = stream_client.ClaudeProcess(
            stream_client.build_argv(spec),
            env=replay_environment(
                tmp_path, PROTOTYPE / "replay" / "synthetic-long-tool.jsonl"
            ),
            cwd=tmp_path,
        )
        await client.start()
        await client.send_user("run a long command")
        await client.read_until(lambda m: m.type == "assistant", 10)
        receipt = await client.interrupt()
        tail = await client.read_until(lambda m: m.type == "result", 10)
        group = client.pid
        await client.stop(2)
        return receipt, tail[-1].raw, stream_client.group_alive(group)

    receipt, result, group_left = asyncio.run(run())
    assert "still_queued" in receipt
    assert result["terminal_reason"] == "aborted_streaming"
    assert not group_left
