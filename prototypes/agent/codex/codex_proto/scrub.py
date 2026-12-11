"""Turn a raw recording into a fixture that is safe to commit.

Everything personal is found at run time (home folder, user name, host name, the scratch
folder, the names of the user's own MCP servers) and replaced by a placeholder. Nothing
personal is written into this file.
"""

from __future__ import annotations

import functools
import getpass
import json
import platform
import re
import socket
import subprocess
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from . import env
from .fakeproject import DATA_FOLDER, OUTSIDE_FOLDER, TOKEN_FOLDER
from .names import PROCESS_NAMES, STUDIO_SERVERS, Labels, is_name_list

Json = dict[str, Any]

EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
PLACEHOLDER_EMAIL = "user@example.invalid"
UUID = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
)
PLACEHOLDER_UUID = re.compile(r"00000000-0000-4000-8000-\d{12}")
VOLUME = re.compile(r"/Volumes/[^\s\"'`)\]}<>,;:]+")
USERS = re.compile(r"/Users/[^/\s\"'`)\]}<>,;:]+")
PRIVATE_VAR = re.compile(
    r"/private/var/[^\s\"'`)\]}<>,;:]+|/var/folders/[^\s\"'`)\]}<>,;:]+"
)
TOKEN = re.compile(
    r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?"
    r"|sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._~+/-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}"
)
ACCOUNT_ID = re.compile(r"\b(?:user|org|acct|account|workspace)[-_][A-Za-z0-9]{12,}\b")
# Identifiers that the provider's servers give to records of the account: OpenAI response
# items (msg_, call_, rs_, fc_, resp_), workspaces (ws_), sessions (sess-).
PROVIDER_ID = re.compile(r"\b(msg|call|rs|fc|resp|ws|sess)[_-]([A-Za-z0-9]{12,})\b")
PLACEHOLDER_ID = re.compile(r"\b(?:msg|call|rs|fc|resp|ws|sess)[_-]\d{8}\b")
LONG_BLOB = re.compile(r"[A-Za-z0-9+/=_-]{1500,}")
AGENT = re.compile(r"\((?:[^()]*)\)")
# Path spellings that the plain prefixes do not catch.
PATH_SPELLINGS = (
    "-Users-",
    "-home-",
    "%2FUsers",
    "%2Fhome",
    "\\/Users\\/",
    "\\/home\\/",
    "C:\\\\",
    "C:\\",
    "~/",
    "/private/",
    "/tmp/",
    "/Volumes/",
    "/Users/",
    "/home/",
)

# Keys whose values describe the person, the account, the plan or the rate limits.
ACCOUNT_KEYS = {
    "email": "<email>",
    "chatgptAccountId": "<account-id>",
    "accountId": "<account-id>",
    "workspaceRouting": "<account-routing>",
    "organizationId": "<organization-id>",
    "organizationName": "<organization>",
    "planType": "<plan>",
    "plan_type": "<plan>",
}
RATE_KEY = re.compile(
    r"rate_?limit|credits|balance|usedPercent|used_percent|resetsAt|resets_at"
    r"|resetsInSeconds|windowDurationMins|window_minutes|limitId|limitName",
    re.IGNORECASE,
)
# Keys that list what the owner has installed or configured.
OWNER_LISTS = {
    "icons",
    "iconSmall",
    "iconLarge",
    "logoUrl",
    "logoUrlDark",
    "installUrl",
    "oauthUrl",
}
KEEP_SERVERS = STUDIO_SERVERS
# What a thread's record on disk says about when and where it was made. The record is named
# after the local time at which the thread started, and that time next to the UTC time of the
# same thread gives the time zone of the machine.
ROLLOUT_TIME = re.compile(r"(?<=rollout-)\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d(?=-)")
SESSION_DATE = re.compile(r"(?<=sessions/)\d{4}/\d\d/\d\d(?=/)")
# The shell that Codex runs a command with is the user's login shell.
SHELL = re.compile(r"(?<![\w.-])(?:/usr)?/bin/(?:zsh|bash|fish|tcsh|ksh|dash)(?![\w-])")
# Names that are on a machine and in the documents alike, and so say nothing about the machine.
GENERIC_NAMES = frozenset(
    {"chatgpt", "numbers", "server", "python", "terminal", "sleep", "touch"}
)
# Programs of the operating system; they are on every machine of that kind.
SYSTEM_PREFIXES = ("/System/", "/usr/", "/bin/", "/sbin/", "/Library/Apple/")
APP_FOLDERS = ("/Applications", "/Applications/Utilities")
CONDENSE = {
    "config/read",
    "mcpServerStatus/list",
    "model/list",
    "configRequirements/read",
    "skills/list",
    "plugin/list",
    "app/list",
}
# Notifications whose parameters describe the owner's account; only the method is kept.
CONDENSED_NOTIFICATIONS = {"account/updated"}


def identity_words() -> list[str]:
    """The user name, the host name and their short forms, from the machine that runs this."""
    words = {getpass.getuser(), socket.gethostname(), platform.node()}
    words |= {w.split(".")[0] for w in words}
    return sorted((w for w in words if len(w) >= 3), key=len, reverse=True)


@functools.cache
def machine_names() -> frozenset[str]:
    """Names of the programs and apps of this machine that are not part of the operating system.

    A safety net for free text: a result that was written by hand or by a script that does not
    label what it lists still cannot carry the name of an app that is running or installed here.
    """
    found: set[str] = set()
    listing = subprocess.run(
        ["ps", "-axo", "comm="], capture_output=True, text=True, check=False
    ).stdout
    for line in listing.splitlines():
        path = line.strip()
        # A name without a folder is a kernel thread or a login shell, not a program of the user's.
        if path.startswith("/") and not path.startswith(SYSTEM_PREFIXES):
            found.add(Path(path).name)
    for folder in (*APP_FOLDERS, str(Path.home() / "Applications")):
        found.update(app.stem for app in Path(folder).glob("*.app"))
    return frozenset(
        name
        for name in found
        if len(name) >= 5
        and name.lower() not in GENERIC_NAMES
        and name not in PROCESS_NAMES
    )


def identity_problems(text: str) -> list[str]:
    """What is still in ``text`` that must not be committed. An empty list means clean."""
    problems: list[str] = []
    for name in sorted(machine_names()):
        if re.search(rf"(?<![\w-]){re.escape(name)}(?![\w-])", text, re.IGNORECASE):
            problems.append("the name of a program or an app on this machine")
            break
    if ROLLOUT_TIME.search(text) or SESSION_DATE.search(text):
        problems.append("the local time of a thread's record")
    if SHELL.search(text):
        problems.append("the name of the user's shell")
    home = str(Path.home())
    if home in text:
        problems.append("the home folder")
    lowered = text.lower()
    for word in identity_words():
        if word.lower() in lowered:
            problems.append("the user name or host name")
            break
    for spelling in PATH_SPELLINGS:
        if spelling in text:
            problems.append(f"a path spelling {spelling!r}")
    for email in EMAIL.findall(text):
        if email != PLACEHOLDER_EMAIL:
            problems.append("an e-mail address")
            break
    if TOKEN.search(text):
        problems.append("something that looks like a token")
    if ACCOUNT_ID.search(text):
        problems.append("an account or organisation identifier")
    if any(
        not PLACEHOLDER_ID.fullmatch(m.group(0)) for m in PROVIDER_ID.finditer(text)
    ):
        problems.append("a provider-side identifier")
    if any(not PLACEHOLDER_UUID.fullmatch(u) for u in UUID.findall(text)):
        problems.append("an identifier that is not a placeholder")
    return problems


class Scrubber:
    """One scrubber per fixture, so placeholders are stable inside it."""

    def __init__(self, known_servers: Iterable[str] = ()) -> None:
        home = str(Path.home())
        self.literals: list[tuple[str, str]] = []
        scratch = str(env.scratch())
        test_home = str(env.test_home_path()) if env.test_home_set() else ""
        for value, placeholder in (
            (scratch, "<scratch>"),
            (test_home, "<test-codex-home>"),
            (home, "<home>"),
        ):
            if value:
                self.literals.append((value, placeholder))
        self.words: list[tuple[str, str]] = [
            (word, "<host>" if word == socket.gethostname() else "<user>")
            for word in identity_words()
        ]
        self.literals.sort(key=lambda item: -len(item[0]))
        self.uuids: dict[str, str] = {}
        self.ids: dict[str, str] = {}
        self.counts: dict[str, int] = {}
        self.servers: dict[str, str] = {}
        self.processes = Labels("child-", PROCESS_NAMES)
        # The folders next to the projects each get a placeholder of their own, and they are
        # replaced before the generic project pattern so that "outside" stays outside.
        base = re.escape("<scratch>/projects/")
        self.siblings: list[tuple[re.Pattern[str], str]] = [
            (re.compile(base + re.escape(folder) + r"(?![A-Za-z0-9_-])"), placeholder)
            for folder, placeholder in (
                (TOKEN_FOLDER, "<token-dir>"),
                (DATA_FOLDER, "<studio-data>"),
                (OUTSIDE_FOLDER, "<outside>"),
            )
        ]
        self.project = re.compile(base + r"[^/\s\"']+")
        for name in sorted(known_servers):
            self.server_name(name)

    # ----- strings -------------------------------------------------------------------------
    def uuid(self, match: re.Match[str]) -> str:
        key = match.group(0).lower()
        if key not in self.uuids:
            self.uuids[key] = f"00000000-0000-4000-8000-{len(self.uuids) + 1:012d}"
        return self.uuids[key]

    def provider_id(self, match: re.Match[str]) -> str:
        whole = match.group(0)
        if PLACEHOLDER_ID.fullmatch(whole):
            return whole
        if whole not in self.ids:
            prefix, separator = match.group(1), whole[len(match.group(1))]
            self.counts[prefix] = self.counts.get(prefix, 0) + 1
            self.ids[whole] = f"{prefix}{separator}{self.counts[prefix]:08d}"
        return self.ids[whole]

    def text(self, value: str) -> str:
        for literal, placeholder in self.literals:
            value = value.replace(literal, placeholder)
        for pattern, placeholder in self.siblings:
            value = pattern.sub(placeholder, value)
        value = self.project.sub("<project>", value)
        value = ROLLOUT_TIME.sub("<time>", value)
        value = SESSION_DATE.sub("YYYY/MM/DD", value)
        value = SHELL.sub("<shell>", value)
        value = VOLUME.sub("<volume-path>", value)
        value = USERS.sub("<home>", value)
        value = PRIVATE_VAR.sub("<temp-path>", value)
        value = TOKEN.sub("<token>", value)
        value = ACCOUNT_ID.sub("<account-id>", value)
        value = EMAIL.sub(PLACEHOLDER_EMAIL, value)
        value = UUID.sub(self.uuid, value)
        value = PROVIDER_ID.sub(self.provider_id, value)
        for word, placeholder in self.words:
            value = re.sub(re.escape(word), placeholder, value, flags=re.IGNORECASE)
        for name in list(self.servers):
            value = re.sub(
                rf"(?<![\w-]){re.escape(name)}(?![\w-])", self.servers[name], value
            )
        if LONG_BLOB.search(value):
            value = LONG_BLOB.sub("<blob>", value)
        return value

    def passes(self) -> list[tuple[re.Pattern[str], Any]]:
        """The replacements of ``text``, in order, for the streams that ``text_owned`` handles."""

        def fixed(placeholder: str) -> Any:
            return lambda _match: placeholder

        rules: list[tuple[re.Pattern[str], Any]] = [
            (re.compile(re.escape(literal)), fixed(placeholder))
            for literal, placeholder in self.literals
        ]
        rules += [
            (pattern, fixed(placeholder)) for pattern, placeholder in self.siblings
        ]
        rules += [
            (self.project, fixed("<project>")),
            (ROLLOUT_TIME, fixed("<time>")),
            (SESSION_DATE, fixed("YYYY/MM/DD")),
            (SHELL, fixed("<shell>")),
            (VOLUME, fixed("<volume-path>")),
            (USERS, fixed("<home>")),
            (PRIVATE_VAR, fixed("<temp-path>")),
            (TOKEN, fixed("<token>")),
            (ACCOUNT_ID, fixed("<account-id>")),
            (EMAIL, fixed(PLACEHOLDER_EMAIL)),
            (UUID, self.uuid),
            (PROVIDER_ID, self.provider_id),
        ]
        rules += [
            (re.compile(re.escape(word), re.IGNORECASE), fixed(placeholder))
            for word, placeholder in self.words
        ]
        rules += [
            (
                re.compile(rf"(?<![\w-]){re.escape(name)}(?![\w-])"),
                fixed(self.servers[name]),
            )
            for name in list(self.servers)
        ]
        rules.append((LONG_BLOB, fixed("<blob>")))
        return rules

    def text_owned(self, parts: list[str]) -> list[str]:
        """Scrub the pieces of one text that arrived in parts (the deltas of a streamed message).

        A path or a name can be split across two parts, and then neither part holds it. The
        parts are joined, scrubbed like any text, and cut again: a replacement belongs to the
        part in which the replaced text began, and the rest of the replaced text is removed
        from the parts that held it, so the number of parts stays the same.
        """
        text = "".join(parts)
        owners = [i for i, part in enumerate(parts) for _ in part]
        for pattern, repl in self.passes():
            out: list[str] = []
            out_owners: list[int] = []
            position = 0
            for match in pattern.finditer(text):
                start, end = match.span()
                if end == start:
                    continue
                out.append(text[position:start])
                out_owners.extend(owners[position:start])
                replacement = repl(match)
                out.append(replacement)
                out_owners.extend([owners[start]] * len(replacement))
                position = end
            out.append(text[position:])
            out_owners.extend(owners[position:])
            text, owners = "".join(out), out_owners
        scrubbed = [""] * len(parts)
        for char, owner in zip(text, owners, strict=True):
            scrubbed[owner] += char
        return scrubbed

    # ----- structure -----------------------------------------------------------------------
    def server_name(self, name: str) -> str:
        if name in KEEP_SERVERS or name.startswith("<"):
            return name
        if name not in self.servers:
            self.servers[name] = f"user-server-{len(self.servers) + 1}"
        return self.servers[name]

    def learn(self, value: Any, key: str = "") -> None:
        """Find the user's server names first, so they are replaced in free text too."""
        if isinstance(value, dict):
            if key == "mcp_servers":
                for name in value:
                    self.server_name(str(name))
            if value.get("method") == "mcpServer/startupStatus/updated":
                self.server_name(str(value.get("params", {}).get("name", "")))
            for k, v in value.items():
                self.learn(v, str(k))
        elif isinstance(value, list):
            for v in value:
                self.learn(v, key)

    def value(self, value: Any, key: str = "") -> Any:
        if key in ACCOUNT_KEYS:
            return ACCOUNT_KEYS[key]
        if RATE_KEY.search(key):
            return "<plan-details>"
        if key in OWNER_LISTS:
            return "<blob>"
        if isinstance(value, dict) and key == "mcp_servers":
            return {self.server_name(k): self.value(v, k) for k, v in value.items()}
        if isinstance(value, dict):
            return {self.text(k): self.value(v, k) for k, v in value.items()}
        if isinstance(value, list):
            return [self.value(v, key) for v in value]
        if isinstance(value, str):
            if key == "userAgent":
                return AGENT.sub("(<platform>)", self.text(value))
            return self.text(value)
        return value

    def label_processes(self, value: Any) -> Any:
        """Replace the name in every list of ``[name, number]`` pairs (a process list)."""
        if is_name_list(value):
            return [
                [self.processes(x) if isinstance(x, str) else x for x in item]
                for item in value
            ]
        if isinstance(value, dict):
            return {k: self.label_processes(v) for k, v in value.items()}
        if isinstance(value, list):
            return [self.label_processes(v) for v in value]
        return value

    def message(self, msg: Json) -> Json:
        method = msg.get("method")
        params = msg.get("params")
        if method in CONDENSED_NOTIFICATIONS:
            return {**msg, "params": {"condensed": "the account's state"}}
        if method == "mcpServer/startupStatus/updated" and isinstance(params, dict):
            params = {**params, "name": self.server_name(str(params.get("name", "")))}
            msg = {**msg, "params": params}
        return self.value(msg)  # type: ignore[no-any-return]


def condensed(entry: Json, requests: dict[Any, str]) -> Json:
    """Replace the result of a large listing by its size; its content is the owner's setup."""
    msg = entry["msg"]
    if (
        entry["dir"] == "in"
        and "result" in msg
        and requests.get(msg.get("id")) in CONDENSE
    ):
        size = len(json.dumps(msg["result"]))
        return {
            **entry,
            "msg": {
                "id": msg["id"],
                "result": {
                    "condensed": f"{requests[msg['id']]} result, {size} characters"
                },
            },
        }
    return entry


def server_names(raw_files: Iterable[Path]) -> list[str]:
    """Every MCP server name that the recordings show, so one numbering serves all files."""
    finder = Scrubber()
    for raw in raw_files:
        for line in raw.read_text().splitlines():
            finder.learn(json.loads(line)["msg"])
    return [name for name in finder.servers]


STREAM_METHODS = {"item/agentMessage/delta", "item/commandExecution/outputDelta"}


def scrub_streams(entries: list[Json], scrubber: Scrubber) -> None:
    """Scrub each streamed text as a whole, so that nothing hides between two deltas."""
    streams: dict[tuple[Any, ...], list[Json]] = {}
    for entry in entries:
        msg = entry["msg"]
        if entry["dir"] == "in" and msg.get("method") in STREAM_METHODS:
            params = msg.get("params") or {}
            if isinstance(params.get("delta"), str):
                key = (msg["method"], params.get("threadId"), params.get("itemId"))
                streams.setdefault(key, []).append(msg)
    for messages in streams.values():
        parts = [m["params"]["delta"] for m in messages]
        for msg, text in zip(messages, scrubber.text_owned(parts), strict=True):
            msg["params"]["delta"] = text


def joined_streams(entries: list[Json]) -> list[str]:
    """The text of each streamed message, its deltas joined, to look for what hides between them."""
    streams: dict[tuple[Any, ...], list[str]] = {}
    for entry in entries:
        msg = entry["msg"]
        if entry["dir"] == "in" and msg.get("method") in STREAM_METHODS:
            params = msg.get("params") or {}
            if isinstance(params.get("delta"), str):
                key = (msg["method"], params.get("threadId"), params.get("itemId"))
                streams.setdefault(key, []).append(params["delta"])
    return ["".join(parts) for parts in streams.values()]


def scrub_file(
    raw: Path,
    fixture: Path,
    scenario: str,
    note: str,
    versions: Json,
    known_servers: Iterable[str] = (),
) -> int:
    scrubber = Scrubber(known_servers)
    entries = [json.loads(line) for line in raw.read_text().splitlines()]
    for entry in entries:
        scrubber.learn(entry["msg"])
    scrub_streams(entries, scrubber)
    requests: dict[Any, str] = {}
    lines: list[str] = [
        json.dumps({"meta": {"scenario": scenario, "note": note, **versions}})
    ]
    for entry in entries:
        msg = entry["msg"]
        if entry["dir"] == "out" and "method" in msg and "id" in msg:
            requests[msg["id"]] = msg["method"]
        entry = condensed(entry, requests)
        entry = {**entry, "msg": scrubber.message(entry["msg"])}
        lines.append(json.dumps(entry, separators=(",", ":"), ensure_ascii=False))
    text = "\n".join(lines) + "\n"
    problems = identity_problems(text)
    written = [json.loads(line) for line in lines[1:]]
    for joined in joined_streams(written):
        problems += identity_problems(joined)
    if problems:
        raise SystemExit(f"{fixture.name} would still hold: {', '.join(problems)}")
    fixture.parent.mkdir(parents=True, exist_ok=True)
    fixture.write_text(text)
    return len(lines)


def scrub_results(
    source: Path, target: Path, known_servers: Iterable[str] = ()
) -> None:
    """A results file of a row, scrubbed the same way, for the claims that only a run supports."""
    scrubber = Scrubber(known_servers)
    data = json.loads(source.read_text())
    scrubber.learn(data)
    scrubbed = scrubber.label_processes(scrubber.value(data))
    text = json.dumps(scrubbed, indent=2, ensure_ascii=False) + "\n"
    problems = identity_problems(text)
    if problems:
        raise SystemExit(f"{target.name} would still hold: {', '.join(problems)}")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text)
