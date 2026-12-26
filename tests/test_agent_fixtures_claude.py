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
import inspect
import json
import os
import re
import shutil
import subprocess
import sys
import time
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
machine = importlib.import_module("prototypes.agent.claude.machine")
probe = importlib.import_module("prototypes.agent.claude.probe_signed_out")
recovery = importlib.import_module("prototypes.agent.claude.recovery")

Json = dict[str, Any]

# What the unit tests give a scrubber so that they do not depend on what runs on the
# machine that runs them: nothing is a program, an app, a shell, a zone or a locale.
NO_NAMES = scrub.MachineNames()
# What a recording machine would answer, as fixed names: a test cannot know the names of
# the machine that runs it, and must not depend on them (a developer whose login shell is
# `bash` has to pass the same tests as one whose shell is `zsh`).
ASKED = scrub.MachineNames(
    programs=frozenset({"zzhelperd", "com.vendor.agent"}),
    apps=frozenset({"Zebra Notes"}),
    shells=frozenset({"oddshell"}),
    zones=frozenset({"+05:30", "Test/Place"}),
    locales=frozenset({"oddlocale"}),
    personal=frozenset({"Someone's Mac"}),
)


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
    assert scrub.find_leaks(text) == []  # by shape only: not by this machine's names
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


def pieces_of(text: str, size: int = 2) -> list[str]:
    """Cut a text into short pieces, as a model's reply streams in."""
    return [text[number : number + size] for number in range(0, len(text), size)]


def stream_event(kind: str, **fields: Any) -> Json:
    return {
        "type": "stream_event",
        "parent_tool_use_id": fields.pop("parent", None),
        "session_id": "00000000-0000-4000-8000-000000000001",
        "uuid": "00000000-0000-4000-8000-000000000002",
        "event": {"type": kind, **fields},
    }


DELTA_FIELD_OF = {
    "text_delta": "text",
    "thinking_delta": "thinking",
    "input_json_delta": "partial_json",
}


def delta_stream(
    pieces: list[str], kind: str = "text_delta", *, index: int = 0, parent: Any = None
) -> list[Json]:
    """One message of one content block, as `claude` streams it, one line per piece."""
    block = (
        {"type": "text", "text": ""} if kind == "text_delta" else {"type": "thinking"}
    )
    return [
        stream_event("message_start", message={"role": "assistant"}, parent=parent),
        stream_event(
            "content_block_start", index=index, content_block=block, parent=parent
        ),
        *[
            stream_event(
                "content_block_delta",
                index=index,
                delta={"type": kind, DELTA_FIELD_OF[kind]: piece},
                parent=parent,
            )
            for piece in pieces
        ],
        stream_event("content_block_stop", index=index, parent=parent),
        stream_event("message_stop", parent=parent),
    ]


def as_lines(messages: list[Json]) -> list[str]:
    return [json.dumps(message, separators=(",", ":")) for message in messages]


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
        # counts that describe the owner's set-up
        "a count of skills": (".json", json.dumps({"skills": 18})),
        "a count of servers": (".json", json.dumps({"mcp_servers": 4})),
        "a count of processes": (".json", json.dumps({"processes": 7})),
        "three skills, which is a count": (
            ".json",
            json.dumps({"skills": ["<omitted>"] * 3}),
        ),
        "two other servers, which is a count": (
            ".json",
            json.dumps(
                {
                    "mcp_servers": [
                        {"name": "<omitted>", "status": "connected"},
                        {"name": "<omitted>", "status": "failed"},
                    ]
                }
            ),
        ),
        "several tools of other servers, which is a count": (
            ".json",
            json.dumps({"tools": ["Bash", "mcp__<omitted>", "mcp__<omitted>"]}),
        ),
        # a name that the recording machine gave to a process, server, client, app, ...
        "a process": (
            ".json",
            json.dumps({"group_members": ["claude", "some-helper"]}),
        ),
        "a child process, spelled as a label": (
            ".json",
            json.dumps({"group_members": ["child-one"]}),
        ),
        "a client": (
            ".json",
            json.dumps({"clientInfo": {"name": "some-editor", "version": "1"}}),
        ),
        "a server's own name": (
            ".json",
            json.dumps({"serverInfo": {"name": "their-server"}}),
        ),
        "an app": (".json", json.dumps({"app": "Some App"})),
        "a variable of the environment": (
            ".json",
            json.dumps({"environment_names": ["HOME", "SOME_PRIVATE_THING"]}),
        ),
        "a tool of a plugin, in a tool call": (
            ".jsonl",
            json.dumps({"type": "tool_use", "name": "some_plugin_tool", "input": {}})
            + "\n",
        ),
        "the program that starts a server": (
            ".json",
            json.dumps({"command": "some-launcher", "args": ["--x"]}),
        ),
        # a time with an offset, without a zone, in a file name, and the zone itself
        "a local time with an offset": (".txt", "saved at 2026-01-02T03:04:05+05:30"),
        "a local time without a zone": (".txt", "saved at 2026-01-02 03:04:05"),
        "a local time in a file name": (
            ".txt",
            "rollout-2026-01-02T03-04-05-abc.jsonl",
        ),
        "a local time, written with its weekday": (
            ".txt",
            "Fri, 02 Jan 2026 03:04:05 +0530",
        ),
        "a login shell, as a variable": (".txt", "SHELL=/bin/" + "zsh"),
        "a locale": (".txt", "LANG=" + "zh_CN" + ".UTF-8"),
        # text that arrives in pieces: every piece is clean, the text is not
        "a path in text deltas": (
            ".jsonl",
            "\n".join(as_lines(delta_stream(pieces_of(f"I opened {home}/notes now")))),
        ),
        "a path in thinking deltas": (
            ".jsonl",
            "\n".join(
                as_lines(
                    delta_stream(pieces_of(f"it is {home}/notes"), "thinking_delta")
                )
            ),
        ),
        "a path in the partial input of a tool call": (
            ".jsonl",
            "\n".join(
                as_lines(
                    delta_stream(
                        pieces_of(json.dumps({"file_path": f"{home}/notes"})),
                        "input_json_delta",
                    )
                )
            ),
        ),
        "a path in the text blocks of a tool result": (
            ".jsonl",
            json.dumps(
                {
                    "type": "user",
                    "message": {
                        "role": "user",
                        "content": [
                            {
                                "type": "tool_result",
                                "tool_use_id": "toolu_" + "0" * 20 + "0001",
                                "content": [
                                    {"type": "text", "text": piece}
                                    for piece in pieces_of(f"found {home}/notes")
                                ],
                            }
                        ],
                    },
                }
            )
            + "\n",
        ),
    }
    plants.update(
        {
            "a path with unicode-escaped slashes": (
                ".json",
                '{"cwd": "' + home.replace("/", "\\u002f") + '\\u002fwork"}',
            ),
            "a UUID that is not a placeholder": (
                ".json",
                json.dumps({"session_id": "7b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e"}),
            ),
            "a UUID that is not a placeholder, in text": (
                ".txt",
                "session 7b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e ended",
            ),
            "a login shell, as a command": (".txt", "ran /bin/" + "zsh -l -c true"),
        }
    )
    if names:
        plants["user, computer or host name"] = (".txt", f"logged in as {names[0]}")
        plants["a user name in text deltas"] = (
            ".jsonl",
            "\n".join(as_lines(delta_stream(pieces_of(f"hello {names[0]} again")))),
        )
    # What the recording machine runs, has installed or is set to. Fixed names stand in
    # (`ASKED`): the real ones are looked for in `test_the_real_machine_is_asked...`.
    plants["a program that runs there"] = (".json", json.dumps({"note": "zzhelperd"}))
    plants["an app that is installed there, in a sentence"] = (
        ".txt",
        "please close Zebra Notes first",
    )
    plants["a program with a dotted name, in a sentence"] = (
        ".txt",
        "started by com.vendor.agent today",
    )
    plants["the login shell of that machine"] = (".txt", "started by oddshell")
    plants["the time zone of that machine"] = (".txt", "zone Test/Place")
    plants["the UTC offset of that machine"] = (".txt", "offset +05:30 here")
    plants["the locale of that machine"] = (".txt", "locale oddlocale")
    plants["the name a person gave the computer"] = (
        ".txt",
        "this is Someone's Mac",
    )
    plants["the name a person gave the computer, curly apostrophe"] = (
        ".txt",
        "this is Someone\u2019s Mac",
    )
    if scrub.zone_database():
        plants["a time zone name"] = (".txt", "zone " + min(scrub.zone_database()))
    return plants


def test_the_planted_leaks_are_what_they_claim_to_be() -> None:
    """A planted JSON leak must parse: a failure for bad JSON would prove nothing."""
    plants = planted_leaks()
    assert len(plants) >= 70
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
    assert scrub.folder_problems(copy, ASKED) == {}


@pytest.mark.parametrize("name", sorted(planted_leaks()))
def test_a_planted_leak_fails_the_recording_check(name: str, tmp_path: Path) -> None:
    """Plant one leak in a copy of the recordings; the check that the real test runs fails."""
    copy = tmp_path / "recordings"
    shutil.copytree(FIXTURES, copy)
    suffix, content = planted_leaks()[name]
    (copy / f"planted{suffix}").write_text(content, encoding="utf-8")
    assert list(scrub.folder_problems(copy, ASKED)) == [f"planted{suffix}"], name


@pytest.mark.parametrize("name", sorted(planted_leaks()))
def test_the_scrubber_hides_each_planted_leak(name: str) -> None:
    """The scrubber's own output passes the same check, whatever it was given."""
    suffix, content = planted_leaks()[name]
    names = ASKED
    scrubber = scrub.Scrubber(machine_names=names)
    if suffix == ".txt":
        cleaned_text = scrubber.text(content)
        assert scrub.find_leaks(cleaned_text, names) == [], name
        assert scrub.machine_name_problems(cleaned_text.splitlines(), names) == [], name
        return
    lines = [line for line in content.splitlines() if line.strip()]
    # One stream is scrubbed as a stream: a text in pieces is joined, scrubbed, cut again.
    documents = [json.loads(line) for line in scrubber.lines(lines)]
    for document in documents:
        assert scrub.find_leaks(json.dumps(document), names) == [], name
        assert scrub.structure_problems(document, names) == [], name
    assert scrub.stream_problems(documents, names) == [], name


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


def test_the_owners_setup_is_reduced_to_one_entry_and_no_count() -> None:
    document = {
        "skills": ["a", "b"],
        "plugins": [{"name": "p", "path": "x"}],
        "agents": ["agent-one"],
        "slash_commands": ["c1", "c2", "c3"],
        "commands": [],
        "tools": [
            "Bash",
            "mcp__isd__permission_prompt",
            "mcp__other__tool",
            "mcp__third__tool",
            "WebSearch",
        ],
        "mcp_servers": [
            {"name": "isd", "status": "connected"},
            {"name": "other", "status": "failed"},
            {"name": "third", "status": "connected"},
        ],
        "counts": {"skills": 18, "plugins": 5, "processes": 7, "mcp_servers": 4},
        "account": {"organization": {"name": "Some Org"}, "tokenSource": "none"},
    }
    cleaned = scrub.Scrubber(machine_names=NO_NAMES).data(document)
    for key in ("skills", "plugins", "agents", "slash_commands"):
        assert cleaned[key] == ["<omitted>"], key  # one entry, whatever the count
    assert cleaned["commands"] == []  # nothing there is not a description
    assert cleaned["tools"] == [
        "Bash",
        "mcp__isd__permission_prompt",
        "mcp__<omitted>",  # two tools of two other servers: one entry
        "WebSearch",
    ]
    assert [server["name"] for server in cleaned["mcp_servers"]] == ["isd", "<omitted>"]
    assert cleaned["counts"] == {
        "skills": None,
        "plugins": None,
        "processes": None,
        "mcp_servers": None,
    }
    assert cleaned["account"]["organization"] == "<redacted>"
    assert cleaned["account"]["tokenSource"] == "none"
    assert scrub.structure_problems(cleaned) == []
    problems = scrub.structure_problems(document)
    assert any("count" in problem or "entries" in problem for problem in problems)
    # What is already clean stays as it is.
    assert scrub.Scrubber(machine_names=NO_NAMES).data(cleaned) == cleaned


# -- text that arrives in pieces ---------------------------------------------------------


def test_a_path_cut_across_deltas_passes_every_piece_and_fails_joined() -> None:
    """The case a per-string check cannot see: `(/`, `Vo`, `lu`, … is one path."""
    path = f"{Path.home()}/notes/plan.md"
    pieces = pieces_of(f'I opened "{path}" for you', 2)
    assert len(pieces) > 6
    lines = as_lines(delta_stream(pieces))
    # Each line, and the file as the text patterns see it, pass.
    assert all(scrub.find_leaks(piece, NO_NAMES) == [] for piece in pieces)
    assert all(scrub.find_leaks(line, NO_NAMES) == [] for line in lines)
    assert scrub.find_leaks("\n".join(lines), NO_NAMES) == []
    assert path not in "\n".join(lines)
    # Joined, the text is a leak, and the check on the file says so.
    messages = [json.loads(line) for line in lines]
    assert scrub.find_leaks("".join(pieces), NO_NAMES)
    assert scrub.stream_problems(messages, NO_NAMES)
    found = scrub.content_problems("planted.jsonl", "\n".join(lines), NO_NAMES)
    assert any("pieces" in problem for problem in found)
    # The scrubber cleans the stream as one text and cuts it back into the same pieces.
    scrubber = scrub.Scrubber(machine_names=NO_NAMES)
    cleaned_lines = scrubber.lines(lines)
    cleaned = [json.loads(line) for line in cleaned_lines]
    assert len(cleaned_lines) == len(lines)
    assert scrub.stream_problems(cleaned, NO_NAMES) == []
    assert (
        scrub.content_problems("clean.jsonl", "\n".join(cleaned_lines), NO_NAMES) == []
    )
    new_pieces = [
        message["event"]["delta"]["text"]
        for message in cleaned
        if message["event"]["type"] == "content_block_delta"
    ]
    assert len(new_pieces) == len(pieces)  # as many pieces as there were
    assert "".join(new_pieces) == scrubber.text("".join(pieces))
    assert "".join(new_pieces).startswith("I opened ")
    assert "".join(new_pieces).endswith('" for you')
    # Scrubbing what is already scrubbed changes nothing.
    assert scrubber.lines(cleaned_lines) == cleaned_lines


@pytest.mark.parametrize("kind", sorted(DELTA_FIELD_OF))
def test_every_kind_of_delta_is_joined(kind: str) -> None:
    text = json.dumps({"path": f"{Path.home()}/x"})
    lines = as_lines(delta_stream(pieces_of(text), kind))
    messages = [json.loads(line) for line in lines]
    assert scrub.stream_problems(messages, NO_NAMES), kind
    cleaned = [
        json.loads(line) for line in scrub.Scrubber(machine_names=NO_NAMES).lines(lines)
    ]
    assert scrub.stream_problems(cleaned, NO_NAMES) == [], kind


def test_streams_are_joined_per_block_and_per_agent_and_never_across() -> None:
    path = f"{Path.home()}/x"
    half = len(path) // 2
    # Two sub-agents stream at once; their lines alternate. Each one spells the path.
    first = delta_stream(pieces_of(path), parent="toolu_a")
    second = delta_stream(pieces_of(path), parent="toolu_b")
    mixed = [line for pair in zip(first, second, strict=True) for line in pair]
    assert scrub.stream_problems(mixed, NO_NAMES)
    cleaned = scrub.Scrubber(machine_names=NO_NAMES).lines(as_lines(mixed))
    assert scrub.stream_problems([json.loads(line) for line in cleaned], NO_NAMES) == []
    # Half a path at the end of one block and the other half at the start of the next
    # block are two texts: nothing is joined, so nothing is found and nothing is changed.
    one = delta_stream([path[:half]], index=0)
    two = delta_stream([path[half:]], index=1)
    assert scrub.stream_problems(one + two, NO_NAMES) == []
    # Two messages in a row, the same.
    assert scrub.delta_groups(one + two) == []
    assert scrub.joined_texts(one + two) == []


def test_text_blocks_of_one_tool_result_are_joined() -> None:
    path = f"{Path.home()}/x"
    message: Json = {
        "type": "user",
        "message": {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": "toolu_" + "0" * 20 + "0001",
                    "content": [
                        {"type": "text", "text": piece} for piece in pieces_of(path)
                    ],
                }
            ],
        },
    }
    assert scrub.stream_problems([message], NO_NAMES)
    cleaned = scrub.Scrubber(machine_names=NO_NAMES).messages([message])
    blocks = cleaned[0]["message"]["content"][0]["content"]
    assert len(blocks) == len(message["message"]["content"][0]["content"])
    assert scrub.stream_problems(cleaned, NO_NAMES) == []
    assert str(Path.home()) not in json.dumps(cleaned)


def test_a_cut_inside_a_replacement_never_leaves_half_a_placeholder() -> None:
    scrubber = scrub.Scrubber(machine_names=NO_NAMES)
    pieces = ["see ", f"{Path.home()}/no", "tes/plan.md", " now"]
    cleaned = scrubber.lines(
        as_lines(delta_stream(pieces)),
    )
    texts = [
        json.loads(line)["event"]["delta"]["text"]
        for line in cleaned
        if '"content_block_delta"' in line
    ]
    assert "".join(texts) == scrubber.text("".join(pieces))
    assert not any(str(Path.home()) in text for text in texts)
    assert all(text.count("<") == text.count(">") for text in texts)
    cut = scrub._cut(
        ["abc /Vol", "umes/Disk/x def"], scrubber.text("abc /Volumes/Disk/x def")
    )
    assert "".join(cut) == "abc <path> def"
    assert sum(piece.count("<path>") for piece in cut) == 1
    assert not any("/Vol" in piece for piece in cut)


def test_utc_times_survive_and_every_other_time_goes() -> None:
    kept = [
        "2026-01-02T03:04:05Z",
        "2026-01-02T03:04:05.123456Z",
        "2026-01-02T03:04:05+00:00",
        "2026-01-02 03:04:05 UTC",
        "2026-01-02",
        "Fri, 02 Jan 2026 03:04:05 +0000",
        "LANG=en_US.UTF-8",
        "LANG=C.UTF-8",
    ]
    gone = [
        "2026-01-02T03:04:05+05:30",
        "2026-01-02T03:04:05-0800",
        "2026-01-02T03:04:05",
        "2026-01-02 03:04",
        "2026-01-02_03_04_05",
        "rollout-2026-01-02T03-04-05-x.jsonl",
        "Fri Jan  2 03:04:05 +05 2026",
        "Fri, 02 Jan 2026 03:04:05 +0530",
    ]
    scrubber = scrub.Scrubber(machine_names=NO_NAMES)
    for text in kept:
        assert scrubber.text(text) == text, text
        assert scrub.find_leaks(text, NO_NAMES) == [], text
    for text in gone:
        assert scrub.find_leaks(text, NO_NAMES), text
        assert scrub.find_leaks(scrubber.text(text), NO_NAMES) == [], text
        assert "<time>" in scrubber.text(text), text


def test_a_time_zone_name_and_a_locale_of_this_machine_are_found_when_asked() -> None:
    names = scrub.MachineNames(
        zones=frozenset({"+05:30", "Test/Place"}),
        locales=frozenset({"xx_YY.UTF-8"}),
        shells=frozenset({"oddshell"}),
    )
    scrubber = scrub.Scrubber(machine_names=names)
    for text in ("zone Test/Place", "offset +05:30", "LANG=xx_YY.UTF-8", "oddshell -l"):
        assert scrub.find_leaks(text, names), text
        assert scrub.find_leaks(scrubber.text(text), names) == [], text
    # Without the machine's names, nothing of the sort is invented.
    assert scrub.find_leaks("zone Test/Place", NO_NAMES) == []


def test_the_child_gets_a_fixed_locale_and_utc_whatever_this_machine_has(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = marked_home(tmp_path, monkeypatch)
    monkeypatch.setenv("LANG", "xx_YY.UTF-8")
    monkeypatch.setenv("LC_ALL", "xx_YY.UTF-8")
    monkeypatch.setenv("TZ", "Test/Place")
    env = runtime.child_environment(
        home, path="/usr/bin", tmpdir=tmp_path, home=tmp_path / "h"
    )
    assert env["LANG"] == "en_US.UTF-8"
    assert env["TZ"] == "UTC"
    assert "LC_ALL" not in env
    assert "xx_YY" not in json.dumps(env)


# -- names from the machine ------------------------------------------------------------


def test_a_process_is_named_by_what_it_is_to_the_recording(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rows = [
        {"pid": 100, "ppid": 1, "pgid": 100, "rss_kb": 1, "comm": "claude"},
        {"pid": 101, "ppid": 100, "pgid": 100, "rss_kb": 1, "comm": "python3.11"},
        {
            "pid": 102,
            "ppid": 100,
            "pgid": 100,
            "rss_kb": 1,
            "comm": "SomeVendor Helper",
        },
        {
            "pid": 103,
            "ppid": 100,
            "pgid": 100,
            "rss_kb": 1,
            "comm": "their-plugin-server",
        },
        {"pid": 200, "ppid": 1, "pgid": 200, "rss_kb": 1, "comm": "another group"},
    ]
    arguments = {
        100: "/some/where/claude -p",
        101: "/some/where/python3.11 /repo/prototypes/agent/claude/isd_standin_server.py",
        102: "/Applications/SomeVendor.app/Contents/Helper",
        103: "node /home/someone/.plugins/their-plugin-server/index.js",
        200: "/usr/bin/other",
    }
    monkeypatch.setattr(harness_module, "process_table", lambda: rows)
    monkeypatch.setattr(harness_module, "_arguments_by_pid", lambda: arguments)
    labels = harness_module.process_labels(100, 100)
    assert labels == ["claude", "isd", "child-1", "child-2"]
    assert all(re.fullmatch(scrub.PROCESS_NAME, label) for label in labels)
    shown = json.dumps(labels)
    for real in ("python", "SomeVendor", "their-plugin"):
        assert real not in shown


def test_a_process_that_is_not_claude_or_isd_is_a_child_in_any_recording() -> None:
    scrubber = scrub.Scrubber(machine_names=NO_NAMES)
    cleaned = scrubber.data(
        {"group_members": ["claude", "isd", "node", "node", "Helper"]}
    )
    assert cleaned["group_members"] == [
        "claude",
        "isd",
        "child-1",
        "child-1",
        "child-2",
    ]
    assert scrub.naming_problems(cleaned) == []
    assert scrub.naming_problems({"group_members": ["node"]})


def test_the_names_of_servers_clients_apps_and_tools_are_replaced_at_scrub_time() -> (
    None
):
    document = {
        "mcp_servers": [{"name": "isd"}, {"name": "their-server"}],
        "serverInfo": {"name": "their-server", "version": "1"},
        "clientInfo": {"name": "some-editor", "version": "1"},
        "app": "Some App",
        "environment_names": ["HOME", "SOME_PRIVATE_THING", "SOME_PRIVATE_THING"],
        "message": {
            "content": [
                {"type": "tool_use", "name": "plugin_tool", "input": {"command": "ls"}}
            ]
        },
        "config": {"command": "some-launcher", "args": ["--x"]},
    }
    cleaned = scrub.Scrubber(machine_names=NO_NAMES).data(document)
    assert cleaned["mcp_servers"] == [
        {"name": "isd"},
        {"name": "<omitted>", "status": None},
    ]
    assert cleaned["serverInfo"]["name"] == "<omitted>"
    assert cleaned["clientInfo"]["name"] == "<omitted>"
    assert cleaned["app"] == "<omitted>"
    assert cleaned["environment_names"] == ["HOME", "<variable>"]
    tool_use = cleaned["message"]["content"][0]
    assert tool_use["name"] == "<omitted>"
    assert tool_use["input"] == {
        "command": "ls"
    }  # what a model asked a shell is not a name
    assert cleaned["config"]["command"] == "<path>"
    assert scrub.naming_problems(cleaned) == []
    assert scrub.naming_problems(document)


def test_a_program_or_app_of_the_machine_fails_the_check_and_is_replaced() -> None:
    names = scrub.MachineNames(
        programs=frozenset({"zzhelperd", "com.vendor.agent", "login"}),
        apps=frozenset({"Zebra Notes"}),
    )
    scrubber = scrub.Scrubber(machine_names=names)
    document = {
        "note": "zzhelperd",
        "list": ["Zebra Notes"],
        "ok": "login",
        "text": "login",
    }
    problems = scrub.structure_problems(document, names)
    assert (
        len(problems) == 3
    )  # `login` is also a word of the CLI's text, but not as a whole
    assert scrub.structure_problems(scrubber.data(document), names) == []
    # A name that cannot be a word of a sentence is found inside one too.
    assert scrub.find_leaks("run com.vendor.agent and Zebra Notes", names)
    assert scrub.find_leaks("run login and zzhelperd", names) == []
    assert "<program>" in scrubber.text("run com.vendor.agent now")
    # Whole names only: the CLI's own words are left alone.
    assert scrubber.text("please login") == "please login"


def test_the_machine_is_asked_when_the_check_runs_and_nothing_is_kept() -> None:
    first = scrub.MachineNames.now()
    second = scrub.MachineNames.now()
    assert first is not second
    # The module holds functions and one list of locales that every machine has; no name
    # of a program, an app, a shell, a zone or a locale of this machine is stored in it.
    stored = {
        name
        for name, value in vars(machine).items()
        if isinstance(value, set | frozenset | list | dict | tuple)
        and not name.startswith("__")
    }
    assert stored == {"GENERIC_LOCALES"}
    assert machine.GENERIC_LOCALES == {"C", "C.UTF-8", "POSIX", "en_US.UTF-8"}


def test_the_standin_offers_the_tools_the_allow_list_names() -> None:
    source = (PROTOTYPE / "isd_standin_server.py").read_text(encoding="utf-8")
    offered = set(re.findall(r'@server\.tool\(name="([^"]+)"', source))
    assert offered == set(scrub.OWN_TOOLS)


# Keys of the recordings that look as if they could name something. Each one was read and
# is either a place the scrubber and `naming_problems` check (`NAMING_KEYS`), a list or
# value that has its own rule, or says nothing about the machine. A key of a new recording
# that is not on either list fails the test below until somebody classifies it.
REVIEWED_KEYS = {
    "agent_session", "agents", "any_plugins", "any_skills", "any_slash_commands",
    "builtin_tools", "claude_argv_has_mcp_config_path", "claude_command_line",
    "command_survived", "command_uuid", "commands", "displayName",
    "hook_on_failure_supported", "hooks_when_unanswered_kept", "mcp_standin",
    "mcp_standin-simple", "mcp_status", "mcp_status_after_seconds", "name",
    "not-strict-user-sources", "other_hook_ask_outranks_host", "parent_tool_use_id",
    "pending_user_dialog_requests", "plugins", "server_tool_use", "skills",
    "slash_commands", "spawned_by_subagents", "strict_mcp", "subagent_stats",
    "terminal_slash_commands", "token_in_environment", "user", "user_message_uuid",
    "user_message_uuids", "user_output_styles_dir",
}  # fmt: skip
NAMING_WORDS = re.compile(
    r"process|server|client|app|plugin|tool|command|helper|child|member|extension|mcp"
    r"|agent|skill|hook|name|program|shell|user|host|machine|env|zone|locale|lang"
)


def recorded_documents() -> Iterator[tuple[str, Any]]:
    for path in sorted(FIXTURES.iterdir()):
        text = path.read_text(encoding="utf-8")
        if path.suffix == ".json":
            yield path.name, json.loads(text)
        elif path.suffix == ".jsonl":
            for line in text.splitlines():
                if line.strip():
                    yield path.name, json.loads(line)


def _all_keys(value: Any) -> Iterator[str]:
    if isinstance(value, dict):
        for key, item in value.items():
            yield str(key)
            yield from _all_keys(item)
    elif isinstance(value, list):
        for item in value:
            yield from _all_keys(item)


def test_every_key_that_could_name_something_has_been_classified() -> None:
    seen = {key for _, document in recorded_documents() for key in _all_keys(document)}
    unclassified = sorted(
        key
        for key in seen
        if NAMING_WORDS.search(key.lower())
        and scrub._key(key) not in scrub.NAMING_KEYS
        and key not in REVIEWED_KEYS
    )
    assert unclassified == []


def named_places(file: str, value: Any) -> int:
    """How many places of a document name something; fails on a `name` off every list."""
    places = 0
    if isinstance(value, dict):
        for key, item in value.items():
            category = scrub.NAMING_KEYS.get(scrub._key(str(key)))
            if category and item not in (None, "", [], {}):
                places += 1
            # `name` of a tool, a server, a signal or a check, and nothing else
            if key == "name" and isinstance(item, str):
                assert (
                    scrub._tool_allowed(item)
                    or item in scrub.SERVER_NAMES | scrub.SERVER_INFO_NAMES
                    or re.fullmatch(r"SIG[A-Z0-9]+", item)
                    or "passed" in value  # the title of a check
                ), (file, item)
            places += named_places(file, item)
    elif isinstance(value, list):
        places += sum(named_places(file, item) for item in value)
    return places


def test_every_name_a_recording_gives_is_on_an_allow_list() -> None:
    """Each place a recording names a process, server, client, app, plugin or tool."""
    places = 0
    for file, document in recorded_documents():
        assert scrub.naming_problems(document) == [], file
        places += named_places(file, document)
    assert places > 20  # the check found the places; it did not skip them


def own_program_name() -> str | None:
    """The name `ps` gives the process that runs this test: a program that is running."""
    if sys.platform == "win32":
        return None
    out = subprocess.run(
        ["ps", "-p", str(os.getpid()), "-o", "comm="],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.strip()
    return Path(out).name or None


def test_the_checks_do_not_depend_on_the_machine_that_runs_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A developer whose login shell is `bash` passes what one whose shell is `zsh` passes.

    This is what failed on the first Linux run: the README has `bash` code fences, the
    runner's login shell is `bash`, and the machine's shell was looked for everywhere.
    """
    monkeypatch.setenv(scrub.MACHINE_CHECKS_VAR, "")
    for shell in ("/bin/bash", "/bin/sh", "/bin/zsh", "/usr/bin/fish", "/bin/dash"):
        monkeypatch.setenv("SHELL", shell)
        assert scrub.MachineNames.default() == scrub.MachineNames(), shell
        assert scrub.folder_problems(FIXTURES) == {}, shell
        for path in prototype_files():
            text = path.read_text(encoding="utf-8")
            assert scrub.find_leaks(text) == [], (shell, path.name)
    # The words `sh` and `bash` are ordinary words of notes and of code fences.
    assert scrub.find_leaks("```bash\nuv run pytest\n```\nrun sh to start it") == []
    # By shape, a login shell is still found anywhere.
    assert scrub.find_leaks("SHELL=" + "/bin/bash")
    assert scrub.find_leaks("ran /bin/" + "bash -l -c true")


def test_the_real_machine_is_asked_only_where_the_recording_machine_says_so(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(scrub.MACHINE_CHECKS_VAR, "")
    assert not scrub.machine_checks_enabled()
    assert scrub.MachineNames.default() == scrub.MachineNames()
    scrub.enable_machine_checks()  # the probe, `rescrub` and `save_fixture` do this
    assert scrub.machine_checks_enabled()
    program = own_program_name()
    if program is None or program in scrub.PROGRAM_OK:
        pytest.skip("this platform has no `ps`")
    asked = scrub.MachineNames.default()
    assert program in asked.programs
    # Where it asks, the program that runs this test is a name no recording may carry.
    assert scrub.machine_name_problems([program], asked)
    monkeypatch.setenv("SHELL", "/bin/bash")
    monkeypatch.setenv(scrub.MACHINE_CHECKS_VAR, "1")
    assert "bash" in scrub.MachineNames.default().shells
    assert scrub.find_leaks("started by bash", scrub.MachineNames.default())
    assert scrub.find_leaks("started by bash") == []


@pytest.mark.parametrize(
    ("module", "function"),
    [
        ("prototypes.agent.claude.probe_signed_out", "main"),
        ("prototypes.agent.claude.rescrub", "main"),
        ("prototypes.agent.claude.harness", "save_fixture"),
        ("prototypes.agent.claude.harness", "save_json"),
    ],
)
def test_the_scripts_that_make_recordings_switch_the_machine_checks_on(
    module: str, function: str
) -> None:
    import inspect

    source = inspect.getsource(getattr(importlib.import_module(module), function))
    # The scripts switch it on for the process; the functions other code calls, for the
    # length of the call (`machine_checks()` puts the setting back).
    assert "enable_machine_checks()" in source or "machine_checks()" in source


def test_saving_a_recording_leaves_the_machine_checks_as_it_found_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A test that calls `save_fixture` or `save_json` must not switch the machine's own
    checks on for the tests that run after it."""
    monkeypatch.setattr(harness_module, "FIXTURES", tmp_path)
    monkeypatch.delenv(scrub.MACHINE_CHECKS_VAR, raising=False)
    harness_module.save_json("one.json", {"group_members": ["claude", "isd"]})
    assert not scrub.machine_checks_enabled()
    assert scrub.MACHINE_CHECKS_VAR not in os.environ
    monkeypatch.setenv(scrub.MACHINE_CHECKS_VAR, "")
    harness_module.save_fixture("two.txt", "clean\n")
    assert os.environ[scrub.MACHINE_CHECKS_VAR] == ""  # exactly as it was
    monkeypatch.setenv(scrub.MACHINE_CHECKS_VAR, "1")
    harness_module.save_fixture("three.txt", "clean\n")
    assert scrub.machine_checks_enabled()
    with pytest.raises(harness_module.LeakInRecording), scrub.machine_checks():
        raise harness_module.LeakInRecording("x")
    assert os.environ[scrub.MACHINE_CHECKS_VAR] == "1"  # restored after an error too


def test_a_recording_that_names_a_process_by_its_real_name_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`save_fixture` runs the tests' check first, so a leak is never written."""
    monkeypatch.setenv(scrub.MACHINE_CHECKS_VAR, "")
    monkeypatch.setattr(harness_module, "FIXTURES", tmp_path)
    leaking = json.dumps({"group_members": ["claude", "SomeVendor Helper"]})
    with pytest.raises(harness_module.LeakInRecording):
        harness_module.save_fixture("planted.json", leaking)
    assert list(tmp_path.iterdir()) == []
    path = harness_module.save_fixture(
        "clean.json", json.dumps({"group_members": ["claude", "child-1"]})
    )
    assert path.read_text(encoding="utf-8").endswith("\n")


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
        "turn.ended",
        "session.configured",
    }
    # The adapter emits `notice` and `turn.ended` as well. The core adds the
    # `runtime-config` notice, and closes a turn that a stop or a crash left open.
    shared_with_the_adapter = {"notice", "turn.ended"}
    assert from_adr - shared_with_the_adapter <= set(event_map.CORE_EMITTED)
    assert not shared_with_the_adapter & set(event_map.CORE_EMITTED)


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
    assert set(env) == {"PATH", "HOME", "LANG", "TZ", "TMPDIR", "CLAUDE_CONFIG_DIR"}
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


# -- every start of `claude` is guarded, including the ones that only ask a question -------


def fake_claude(folder: Path, log: Path) -> Path:
    """A `claude` that answers `--version` and `auth status`, reads stdin otherwise, and
    writes down how it was started: the configuration folder, the home folder, how many
    variables of an inherited kind it was given, and its arguments. It sends nothing."""
    folder.mkdir(parents=True, exist_ok=True)
    script = folder / "claude"
    script.write_text(
        "#!/bin/sh\n"
        "decoys=$(env | grep -c -E '^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE|DECOY_)')\n"
        f"printf 'config=%s home=%s decoys=%s args=%s\\n' "
        f'"$CLAUDE_CONFIG_DIR" "$HOME" "$decoys" "$*" >> "{log}"\n'
        'case "$1" in\n'
        '  --version) echo "2.1.341 (Claude Code)";;\n'
        f'  auth) if [ -e "{folder}/signed-in" ]; then\n'
        '      echo \'{"loggedIn": true, "authMethod": "claude.ai"}\'; exit 0\n'
        '    else echo \'{"loggedIn": false, "authMethod": "none"}\'; exit 1; fi;;\n'
        "  *) cat > /dev/null;;\n"
        "esac\n",
        encoding="utf-8",
    )
    script.chmod(0o755)
    return script


class GuardedWorld:
    """A marked test home, a scratch folder and a made-up shell home, with decoy variables
    in the calling process of exactly the kinds the harness must never pass on."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.test_home = marked_home(tmp_path, monkeypatch)
        self.shell_home = tmp_path / "shell-home"
        self.scratch = tmp_path / "scratch"
        (self.scratch / "projects" / "demo").mkdir(parents=True)
        self.log = tmp_path / "starts.log"
        self.script = fake_claude(tmp_path / "bin", self.log)
        monkeypatch.setenv("ISD_A03_SCRATCH", str(self.scratch))
        monkeypatch.setenv("ISD_A03_CLAUDE", str(self.script))
        for name, value in {
            "ANTHROPIC_API_KEY": "not-a-real-key",
            "CLAUDE_CODE_OAUTH_TOKEN": "not-a-real-token",
            "CLAUDE_CODE_SIMPLE": "1",
            "CLAUDECODE": "1",
            "DECOY_SECRET": "not-a-secret",
        }.items():
            monkeypatch.setenv(name, value)
        # This machine's login shell and install folders are not what is being tested.
        monkeypatch.setattr(runtime, "login_shell_path", lambda timeout=5.0: None)
        monkeypatch.setattr(runtime, "_known_locations", list)
        monkeypatch.setattr(probe, "save_json", lambda *args, **kwargs: None)

    def starts(self) -> list[dict[str, str]]:
        if not self.log.exists():
            return []
        rows = []
        for line in self.log.read_text(encoding="utf-8").splitlines():
            rows.append(dict(part.split("=", 1) for part in line.split(" ", 3)))
        return rows

    def assert_every_start_was_guarded(self) -> None:
        starts = self.starts()
        assert starts, "nothing started"
        for row in starts:
            assert row["config"] == str(self.test_home.resolve()), row
            assert row["home"] == str((self.scratch / "home").resolve()), row
            assert row["decoys"] == "0", row


def test_discover_has_no_default_environment() -> None:
    """A start without an environment would give the child the caller's: the real
    `HOME`, no `CLAUDE_CONFIG_DIR`, and whatever key is set."""
    parameter = inspect.signature(runtime.discover).parameters["env"]
    assert parameter.default is inspect.Parameter.empty
    assert parameter.kind is inspect.Parameter.KEYWORD_ONLY
    with pytest.raises(TypeError):
        runtime.discover(None)


def test_every_start_of_claude_gets_the_guarded_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The harness and the probe's own helpers, one start of each kind, seen from inside
    the child: `claude --version`, `auth status`, a run, a client, and the probe's
    discovery cases and sign-in check. Every one has the test home and its own home, and
    none has an inherited key, token or `CLAUDE*` variable."""
    world = GuardedWorld(tmp_path, monkeypatch)
    before = runtime.claude_starts
    harness = harness_module.Harness.from_environment()  # starts `--version`
    runtime.auth_status(Path(harness.claude[0]), harness.env())
    harness.run_text(["-p"], stdin="x\n")
    probe.record_discovery(harness, {})
    probe.ensure_signed_out(harness, "a test")

    async def one_client() -> None:
        before = len(world.starts())
        client = await harness_module.start_client(harness, harness.spec())
        # The stand-in writes its row when it runs, which a loaded machine can put past
        # the grace of the stop below: one that is ended before that leaves no row.
        async with asyncio.timeout(60):
            while len(world.starts()) == before:
                await asyncio.sleep(0.01)
        await client.close_stdin()
        await client.stop(2)

    asyncio.run(one_client())
    world.assert_every_start_was_guarded()
    starts = world.starts()
    assert len(starts) >= 7
    assert {row["args"].split(" ")[0] for row in starts} >= {"--version", "auth", "-p"}
    # The counter in the probe's results is the number of starts, not a guess.
    assert runtime.claude_starts - before == len(starts)
    # The model is named on every session the client started.
    assert any(f"--model {runtime.TEST_MODEL}" in row["args"] for row in starts)


def test_a_signed_in_test_home_stops_the_probe_before_it_sends_anything(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = GuardedWorld(tmp_path, monkeypatch)
    harness = harness_module.Harness.from_environment()
    probe.ensure_signed_out(harness, "the first phase")  # signed out: carries on
    (world.script.parent / "signed-in").write_text("")
    with pytest.raises(SystemExit, match="signed-in"):
        probe.ensure_signed_out(harness, "the next phase")
    sent = [row for row in world.starts() if row["args"].startswith("-p")]
    assert not sent, "a message was sent although the state was signed in"
    # Every phase of the probe's `main` asks first.
    source = inspect.getsource(probe.main)
    assert source.count("ensure_signed_out(") >= 2
    assert "for name, run in phases:" in source


def test_the_service_stand_in_starts_its_runtime_in_the_guarded_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = GuardedWorld(tmp_path, monkeypatch)
    registry = tmp_path / "registry.json"
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(world.shell_home),
        runtime.TEST_HOME_VAR: str(world.test_home),
        "ISD_A03_SCRATCH": str(world.scratch),
        "ISD_FAKE_SCENARIO": "kept",
        "ANTHROPIC_API_KEY": "not-a-real-key",
        "CLAUDE_CODE_OAUTH_TOKEN": "not-a-real-token",
        "CLAUDE_CODE_SIMPLE": "1",
        "DECOY_SECRET": "not-a-secret",
    }
    service = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "prototypes.agent.claude.service_standin",
            "--registry",
            str(registry),
            "--project",
            str(world.scratch / "projects" / "demo"),
            "--executable",
            str(world.script),
        ],
        cwd=REPO,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    try:
        assert service.stdout is not None
        assert service.stderr is not None
        assert service.stdout.readline().strip() == "ready", service.stderr.read()
        deadline = time.monotonic() + 10  # "ready" comes when the child is spawned
        while not world.starts() and time.monotonic() < deadline:
            time.sleep(0.05)
        world.assert_every_start_was_guarded()
        (row,) = world.starts()
        assert f"--model {runtime.TEST_MODEL}" in row["args"]  # not the CLI's default
        assert "ISD_FAKE_SCENARIO" not in row  # replay settings only; none are secrets
    finally:
        service.kill()
        service.wait(timeout=10)
        recovery.reap_orphans(registry, grace=1.0)


def test_the_service_stand_in_refuses_to_start_without_the_guard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = GuardedWorld(tmp_path, monkeypatch)
    for left_out in (runtime.TEST_HOME_VAR, "ISD_A03_SCRATCH"):
        env = {
            "PATH": "/usr/bin:/bin",
            "HOME": str(world.shell_home),
            runtime.TEST_HOME_VAR: str(world.test_home),
            "ISD_A03_SCRATCH": str(world.scratch),
        }
        del env[left_out]
        done = subprocess.run(
            [
                sys.executable,
                "-m",
                "prototypes.agent.claude.service_standin",
                "--registry",
                str(tmp_path / "registry.json"),
                "--project",
                str(world.scratch / "projects" / "demo"),
                "--executable",
                str(world.script),
            ],
            cwd=REPO,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        assert done.returncode != 0
        assert left_out in done.stderr
    assert not world.starts(), "the stand-in started a runtime without the guard"


def test_the_login_shell_lookup_runs_one_shell_and_no_claude(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`login_shell_path` is the one start that does not use the harness's environment, on
    purpose, and the report says exactly what it does: this is that, as a test."""
    if sys.platform == "win32":
        pytest.skip("no login shell")
    monkeypatch.setenv("HOME", str(tmp_path))
    seen: list[tuple[list[str], dict[str, str]]] = []

    def spy(argv: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        seen.append((list(argv), dict(kwargs["env"])))
        return subprocess.CompletedProcess(argv, 0, stdout="/usr/bin\n", stderr="")

    monkeypatch.setattr(runtime.subprocess, "run", spy)
    assert runtime.login_shell_path() == "/usr/bin"
    ((argv, env),) = seen
    assert argv[1:3] == ["-l", "-c"]  # a login shell, never an interactive one
    assert "claude" not in argv[0]
    assert set(env) == {"HOME", "PATH"}
    assert env["PATH"] == runtime.FINDER_PATH


def test_the_known_locations_are_only_looked_at(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Where an installer puts `claude`: listed and checked with `stat`, never started."""
    monkeypatch.setenv("HOME", str(tmp_path))
    started: list[object] = []

    def refuse(*args: Any, **kwargs: Any) -> None:
        started.append(args)
        raise AssertionError("a process was started")

    monkeypatch.setattr(runtime.subprocess, "run", refuse)
    monkeypatch.setattr(runtime.subprocess, "Popen", refuse)
    places = runtime._known_locations()
    assert places
    assert not any(
        runtime._usable(place) for place in places if tmp_path in place.parents
    )
    assert started == []


def test_a_process_start_time_does_not_depend_on_the_asker_s_time_zone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The service writes the start time and another process compares it later. With
    each in its own time zone the same runtime looked like a reused process number and
    was never ended (found when the replay results were recorded again)."""
    seen = {}
    for zone in ("UTC", "Asia/Kolkata", "America/Los_Angeles"):
        monkeypatch.setenv("TZ", zone)
        seen[zone] = recovery.process_start_time(os.getpid())
    assert seen["UTC"] is not None
    assert len(set(seen.values())) == 1, seen


# -- the guard holds in the holes the review found ------------------------------------------


def test_the_configuration_folder_cannot_be_set_through_extra(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = marked_home(tmp_path, monkeypatch)
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.child_environment(
            home,
            path="/usr/bin",
            tmpdir=tmp_path,
            home=tmp_path / "child-home",
            extra={"CLAUDE_CONFIG_DIR": str(tmp_path / "elsewhere")},
        )


def test_a_folder_at_the_xdg_location_and_one_that_does_not_exist_are_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    shell_home = tmp_path / "shell-home"
    xdg = shell_home / ".config" / "claude"
    xdg.mkdir(parents=True)
    monkeypatch.setenv("HOME", str(shell_home))
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(xdg))
    write_marker_by_hand(xdg)
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.check_test_home(xdg)
    missing = tmp_path / "does-not-exist"
    monkeypatch.setenv(runtime.TEST_HOME_VAR, str(missing))
    with pytest.raises(runtime.UnsafeConfigDir):
        runtime.check_test_home(missing)


def test_a_scratch_folder_that_holds_a_real_configuration_is_refused_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The check is symmetric: a scratch folder that contains a real configuration is
    as bad as one inside it, because the harness writes under it."""
    shell_home = tmp_path / "world" / "shell-home"
    (shell_home / ".claude").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(shell_home))
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    for holder in (shell_home, shell_home.parent, tmp_path):
        with pytest.raises(runtime.UnsafeConfigDir):
            runtime.check_scratch(holder)
    sibling = tmp_path / "scratch"
    sibling.mkdir()
    assert runtime.check_scratch(sibling) == sibling.resolve()


def test_the_guard_is_asked_about_every_environment_a_script_builds() -> None:
    """No script builds a child environment by hand, and none starts `claude` with the
    caller's own environment: the only place that does either is the replay stand-in's."""
    allowed = {"check_plumbing.py", "fake_claude.py"}
    for path in sorted(PROTOTYPE.glob("*.py")):
        text = path.read_text(encoding="utf-8")
        if path.name in allowed:
            continue
        assert "env=dict(os.environ)" not in text, path.name
        assert "env=os.environ" not in text, path.name


# -- the flag matrix names the test model ---------------------------------------------------


def test_every_case_of_the_flag_matrix_names_the_test_model_unless_it_is_a_model_case(
    tmp_path: Path,
) -> None:
    cases = probe.matrix_cases(tmp_path)
    assert len(cases) >= 20
    model_cases = 0
    for label, extra in cases:
        argv = probe.matrix_arguments(extra)
        assert "--model" in argv, label
        if "--model" in extra:
            model_cases += 1
            assert argv.count("--model") == 1, label
        else:
            assert argv[argv.index("--model") + 1] == runtime.TEST_MODEL, label
    assert model_cases >= 1, "the model flag itself is no longer tried"


def test_no_script_runs_a_message_on_the_clis_own_default_model() -> None:
    for name in ("probe_signed_out.py", "service_standin.py", "check_plumbing.py"):
        text = (PROTOTYPE / name).read_text(encoding="utf-8")
        assert "model=None" not in text, name


# -- the version range is what the report proposes ---------------------------------------------


@pytest.mark.parametrize(
    ("version", "refused", "notice"),
    [
        ("2.1.341", False, False),
        ("2.1.400", False, False),
        ("2.1.340", False, True),  # accepted, but older than any version tested
        ("2.1.292", False, True),
        ("2.2.0", False, True),
        ("2.9.1", False, True),
        ("2.1.291", True, False),
        ("1.9.0", True, False),
        ("3.0.0", True, False),
        ("garbage", True, False),
    ],
)
def test_the_version_range_refuses_what_the_report_says_it_refuses(
    version: str, refused: bool, notice: bool
) -> None:
    parsed = runtime.parse_version(f"{version} (Claude Code)")
    assert bool(runtime.version_problems(parsed)) is refused
    assert bool(runtime.version_notice(parsed)) is notice


def test_discovery_does_not_call_a_refused_version_supported(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = GuardedWorld(tmp_path, monkeypatch)
    for number, supported in (("2.1.341", True), ("3.0.0", False), ("2.1.100", False)):
        script = world.script
        text = script.read_text(encoding="utf-8").replace(
            'echo "2.1.341 (Claude Code)"', f'echo "{number} (Claude Code)"'
        )
        script.write_text(text, encoding="utf-8")
        status = runtime.discover(
            script, env=harness_module.Harness.from_environment().env()
        )
        assert status.supported is supported, number
        script.write_text(text.replace(number, "2.1.341"), encoding="utf-8")


# -- starts are counted when they happen, and nothing is deleted before it is checked ------------


def test_a_start_that_failed_is_not_counted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = GuardedWorld(tmp_path, monkeypatch)
    harness = harness_module.Harness.from_environment()
    before = runtime.claude_starts
    broken = harness_module.Harness(
        harness.test_home,
        harness.scratch,
        harness.claude,
        tmp_path / "no-such-project-folder",  # the spawn fails: no such working folder
    )
    with pytest.raises(OSError):
        broken.run_text(["-p"], stdin="x\n")
    missing = harness_module.Harness(
        harness.test_home,
        harness.scratch,
        [str(tmp_path / "no-claude")],
        harness.project,
    )
    with pytest.raises(OSError):
        missing.run_text(["-p"], stdin="x\n")
    assert runtime.claude_starts == before, "a start that never ran was counted"
    harness.run_text(["-p"], stdin="x\n")
    assert runtime.claude_starts == before + 1
    assert len(world.starts()) >= 2


def test_a_folder_is_checked_before_it_is_deleted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`fresh_harness` removes the folder it is about to remake. Whether that folder is
    somewhere the harness may write comes first."""
    shell_home = tmp_path / "shell-home"
    inside_real = shell_home / ".claude" / "scratch"
    sentinel = inside_real / "fresh" / "notice" / "keep-me.txt"
    sentinel.parent.mkdir(parents=True)
    sentinel.write_text("a real configuration's file")
    monkeypatch.setenv("HOME", str(shell_home))
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    base = harness_module.Harness(
        tmp_path / "home", inside_real, ["claude"], inside_real / "projects"
    )
    with pytest.raises(runtime.UnsafeConfigDir):
        harness_module.fresh_harness(base, "notice")
    assert sentinel.read_text() == "a real configuration's file"
    source = inspect.getsource(probe.record_home_writes)
    assert source.index("check_scratch(base)") < source.index("shutil.rmtree(base)")


# -- the session spec names every flag the report lists ------------------------------------------


def test_the_session_spec_has_a_field_for_every_flag_the_report_lists(
    tmp_path: Path,
) -> None:
    spec = stream_client.SessionSpec(
        cwd=tmp_path,
        executable=["claude"],
        permission_prompts="none",
        include_hook_events=True,
        system_prompt_snapshot="off",
    )
    argv = stream_client.build_argv(spec)
    assert argv[argv.index("--permission-prompts") + 1] == "none"
    assert "--include-hook-events" in argv
    assert argv[argv.index("--system-prompt-snapshot") + 1] == "off"
    plain = stream_client.build_argv(
        stream_client.SessionSpec(cwd=tmp_path, executable=["claude"])
    )
    for flag in (
        "--permission-prompts",
        "--include-hook-events",
        "--system-prompt-snapshot",
    ):
        assert flag not in plain, "off unless asked for"
    assert "--dangerously-skip-permissions" not in argv


def page_flag_rows() -> list[tuple[list[str], str]]:
    """The flag list of the report: each row's flags and its "Why" cell."""
    text = REPORT.read_text(encoding="utf-8")
    section = text[
        text.index("## Flags Studio would pass") : text.index("## What phase 2 needs")
    ]
    rows = []
    for line in section.splitlines():
        if not line.startswith("| `"):
            continue
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        flags = re.findall(r"`(--?[A-Za-z][A-Za-z-]*)", cells[0].split(" (")[0])
        rows.append((flags, cells[1]))
    return rows


def test_every_flag_the_report_would_pass_is_built_by_the_session_spec(
    tmp_path: Path,
) -> None:
    """The row "Every behaviour-relevant flag explicit" is read from the report itself:
    each flag in its list that is not marked "Not used" is in the argument list that a
    spec with every field set builds."""
    common: dict[str, Any] = {
        "cwd": tmp_path,
        "executable": ["claude"],
        "model": runtime.TEST_MODEL,
        "effort": "low",
        "permission_mode": "acceptEdits",
        "settings_file": tmp_path / "settings.json",
        "mcp_config": tmp_path / "mcp.json",
        "allowed_tools": ["mcp__isd__*"],
        "disallowed_tools": ["Bash"],
        "permission_prompt_tool": "mcp__isd__permission_prompt",
        "permission_prompts": "host",
        "include_hook_events": True,
        "system_prompt_snapshot": "off",
        "append_system_prompt": "text",
        "add_dirs": [tmp_path],
    }
    fresh = stream_client.SessionSpec(
        **common, session_id="00000000-0000-4000-8000-000000000001"
    )
    resumed = stream_client.SessionSpec(
        **common, resume="00000000-0000-4000-8000-000000000001", fork_session=True
    )
    argv = [*stream_client.build_argv(fresh), *stream_client.build_argv(resumed)]
    rows = page_flag_rows()
    assert len(rows) >= 15
    listed = {flag for flags, why in rows if "Not used" not in why for flag in flags}
    assert {"--permission-prompts", "--include-hook-events", "--fork-session"} <= listed
    for flag in sorted(listed):
        assert flag in argv, f"the report lists {flag} and the spec never builds it"
    # The three the report marks "Not used" are not fields; `extra` carries them.
    unused = {flag for flags, why in rows if "Not used" in why for flag in flags}
    assert unused == {"--no-session-persistence", "--max-budget-usd", "--max-turns"}
    assert not unused & set(argv)
    assert "--max-turns" in stream_client.build_argv(
        stream_client.SessionSpec(
            cwd=tmp_path, executable=["claude"], extra=["--max-turns", "1"]
        )
    )


def test_the_figures_on_the_page_are_the_recorded_ones() -> None:
    """Every number in the measurement rows is copied from `signed-out-results.json`;
    a rerun of the probe that changes one fails here until the page is updated."""
    results = json.loads(
        (FIXTURES / "signed-out-results.json").read_text(encoding="utf-8")
    )
    page = REPORT.read_text(encoding="utf-8")
    start = results["start_time"]
    seconds = start["initialize_seconds"]
    memory = start["idle_group_rss_sum_mb"]
    signals = results["signals_idle"]

    def row(label: str) -> str:
        found = [line for line in page.splitlines() if line.startswith(f"| {label}")]
        assert len(found) == 1, label
        return found[0]

    expected = {
        "Spawn to the `initialize` response": [
            f"median {seconds['median']:.3f} s",
            f"p95 {seconds['p95_nearest_rank']:.3f} s (nearest rank)",
            f"max {seconds['max']:.3f} s",
            f"| {start['runs']} |",
        ],
        "`claude -p` signed out: one message to exit 1": [
            f"{results['print_attempt']['seconds']:.2f} s"
        ],
        "Memory of an idle `claude` group": [
            f"median {memory['median']:.1f} MB",
            f"max {memory['max']:.1f} MB",
            f"| {start['runs']} |",
        ],
        "`claude` plus the Python stand-in MCP server": [
            f"{results['mcp_standin']['group_rss_sum_mb']:.1f} MB"
        ],
        "MCP server connected": [
            f"after {results['mcp_standin']['mcp_status_after_seconds']:.2f} s",
            f"{results['mcp_standin-simple']['mcp_status_after_seconds']:.1f} s",
        ],
        "Exit after stdin closed": [f"{signals['stdin-closed']['seconds']:.2f} s"],
    }
    # The page words the connect time as "the second request, after 0.25 s of waiting",
    # so only the two figures are looked for, in the row's own wording.
    expected["MCP server connected"] = [
        f"{results['mcp_standin']['mcp_status_after_seconds']:.2f} s",
        f"{results['mcp_standin-simple']['mcp_status_after_seconds']:.1f} s",
    ]
    for label, figures in expected.items():
        for figure in figures:
            assert figure in row(label), f"{label}: {figure}"
    assert f"p95 {seconds['p95_nearest_rank']:.3f} s, N={start['runs']}" in page
    sigint = signals["SIGINT"]
    assert f"exit {sigint['exit']} in {sigint['seconds']:.1f} s" in page
    assert signals["SIGTERM"]["exit"] == 143 and "SIGTERM gives exit 143" in page
    assert signals["SIGHUP"]["exit"] == 129 and "SIGHUP 129" in page
    # The probe says how many times it started `claude`, and the README says where.
    assert results["claude_starts"] > 50

    # The replay figures are on the page twice (the relay row and the measurement rows).
    replay = json.loads(
        (FIXTURES / "replay-plumbing-results.json").read_text(encoding="utf-8")
    )["measurements"]
    relay = replay["relay_replay_uvicorn_sse"]
    relay_row = row("Pipes under uvicorn on macOS")
    for figure in (
        f"{relay['lines']} lines",
        f"median {relay['median_ms']:.1f} ms",
        f"p95 {relay['p95_ms']:.1f} ms",
        f"p99 {relay['p99_ms']:.1f} ms",
        f"max {relay['max_ms']:.1f} ms",
    ):
        assert figure in relay_row, figure
    assert f"| {relay['p95_ms']:.1f} ms | {relay['lines']} |" in row("Relay delay, p95")
    interrupt_ms = round(replay["interrupt_seconds"] * 1000)
    assert f"| {interrupt_ms} ms |" in row("Interrupt request to the end")


# -- the event map: failures, control answers and session state -------------------------------


def test_init_does_not_claim_the_session_is_idle() -> None:
    init = next(
        m for _, m in messages_of(recorded_streams()) if m.get("subtype") == "init"
    )
    ((kind, data),) = event_map.normalise(init)
    assert kind == "session.state"
    assert "state" not in data, "`init` arrives with a turn; it does not say idle"


def test_a_session_state_change_and_an_initialize_answer_carry_the_state() -> None:
    changed = {"type": "system", "subtype": "session_state_changed", "state": "running"}
    assert event_map.normalise(changed) == [("session.state", {"state": "running"})]
    answered = {
        "type": "control_response",
        "response": {
            "subtype": "success",
            "request_id": "r1",
            "response": {"session_state": "idle"},
        },
    }
    kinds = [kind for kind, _ in event_map.normalise(answered)]
    assert kinds == ["provider", "session.state"]


def test_a_failed_request_is_one_error_and_no_agent_text() -> None:
    """The signed-out failure: the CLI's own message (`<synthetic>`), then a `result` with
    `is_error`. One `error` in all, no `message.completed`, and the turn still ends."""
    kinds: list[str] = []
    names: dict[str, str] = {}
    turn_errors: list[str] = []  # what the caller keeps for the turn in progress
    path = FIXTURES / "signed-out-print.stream.jsonl"
    for _, message in stream_lines([path]):
        mapped = event_map.normalise(message, names, turn_errors=turn_errors)
        kinds += [kind for kind, _ in mapped]
    assert kinds.count("error") == 1, kinds
    assert "message.completed" not in kinds
    assert kinds.count("turn.ended") == 1


def test_a_result_gives_its_error_unless_the_turn_already_gave_one() -> None:
    """The result's error is dropped because this turn already showed one, not because
    of its `terminal_reason`: an API error that came with no message of its own is still
    an error, and the next turn starts with nothing shown."""
    path = FIXTURES / "signed-out-print.stream.jsonl"
    messages = [message for _, message in stream_lines([path])]
    result = next(m for m in messages if m.get("type") == "result")
    assert result["terminal_reason"] == "api_error" and result["is_error"]
    # An `api_error` result and nothing before it: the error is not lost.
    alone = [kind for kind, _ in event_map.normalise(result, turn_errors=[])]
    assert alone.count("error") == 1
    # The same turn twice with one list: each turn shows one error, not one in all.
    names: dict[str, str] = {}
    turn_errors: list[str] = []
    kinds: list[str] = []
    for message in [*messages, *messages]:
        mapped = event_map.normalise(message, names, turn_errors=turn_errors)
        kinds += [kind for kind, _ in mapped]
    assert kinds.count("error") == 2
    assert turn_errors == []  # a result ends the turn and clears it


def test_another_failed_turn_still_has_its_error() -> None:
    result = {
        "type": "result",
        "subtype": "error_max_turns",
        "is_error": True,
        "terminal_reason": "max_turns",
        "result": "Reached the maximum number of turns",
    }
    kinds = [kind for kind, _ in event_map.normalise(result)]
    assert kinds == ["usage", "turn.ended", "error"]


def test_an_error_answer_to_our_own_request_is_a_provider_event_not_an_error() -> None:
    refused = {
        "type": "control_response",
        "response": {
            "subtype": "error",
            "request_id": "r2",
            "error": "Unknown request",
        },
    }
    assert [kind for kind, _ in event_map.normalise(refused)] == ["provider"]
    assert event_map.MESSAGE_KINDS[("control_response", "error")] == ("provider",)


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
