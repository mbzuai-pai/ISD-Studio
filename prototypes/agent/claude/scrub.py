"""Remove paths, names, e-mail addresses, identifiers and tokens from recordings.

ADR 0002, section 11, and AGENTS.md, rule 4: a recording may not carry a local path, the
name of an account, computer or host, an e-mail address, an account or organisation
identifier, or a token. Every value that is specific to this machine is derived when the
scrubber runs, never written into the code.
"""

from __future__ import annotations

import getpass
import json
import os
import platform
import re
import socket
import tempfile
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote

# Keys whose value is a person, an account or an organisation. Matched without case or
# underscores, so `account_uuid`, `accountUuid` and `AccountUUID` are one key.
IDENTIFYING_KEYS = frozenset(
    {
        "email",
        "emailaddress",
        "useremail",
        "accountuuid",
        "accountid",
        "organizationuuid",
        "organizationid",
        "organizationname",
        "organization",
        "organizationslug",
        "workspace",
        "workspaceid",
        "workspaceuuid",
        "workspacename",
        "plantype",
        "ratelimitinfo",
        "orgid",
        "orguuid",
        "orgname",
        "userid",
        "displayname",
        "fullname",
        "username",
        "hostname",
        "apikey",
        "authtoken",
        "accesstoken",
        "refreshtoken",
        "oauthtoken",
        "sessiontoken",
        "subscriptiontype",
        "billingtype",
        "ratelimittier",
        "accountcreatedat",
    }
)

# Lists that describe what the owner has installed or configured: skills, plugins, agents,
# slash commands and output styles. A recording keeps how many there were, never which.
SETUP_LISTS = frozenset(
    {
        "skills",
        "plugins",
        "agents",
        "slashcommands",
        "terminalslashcommands",
        "commands",
        "availableoutputstyles",
    }
)
OMITTED = "<omitted>"
# The one MCP server a recording may name: the stand-in for Studio's own.
OWN_SERVER = "isd"

EMAIL = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
API_KEY = re.compile(r"sk-ant-[A-Za-z0-9_\-]{8,}")
BEARER = re.compile(r"(?i)bearer\s+[A-Za-z0-9._~+/\-]{8,}=*")
JWT = re.compile(r"eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}")
LONG_HEX = re.compile(r"\b[0-9a-fA-F]{40,}\b")
UUID = re.compile(
    r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b"
)
# Prefixed identifiers of records on the provider's side, such as a message, a tool call or
# a request. They name the owner's account's records. A real one has at least 16 letters
# and digits after the prefix, and at least one digit; a placeholder is 20 zeros and a
# counter, which `is_placeholder_id` tells apart.
PROVIDER_ID = re.compile(
    r"\b(msgbatch|msg|srvtoolu|mcptoolu|toolu|req|resp|file|skill|wrkspc|apikey|user|org|sesn|sess)"
    r"_(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{16,}\b"
)
# A path that starts in the home folder. Only a hidden folder, such as `~/.aws`, is generic.
HOME_PATH = re.compile(
    r"(?<![A-Za-z0-9_.~])~(?:/|%2[Ff])([^\s\"'),;<>/%]+)[^\"'\n),;<>]*"
)

# Absolute paths that name this machine or a mounted volume.
ABSOLUTE = re.compile(
    r"(?:/Volumes|/Users|/home|/private|/var/folders|/tmp|/mnt|/root)/[^\s\"'\\,;)\]}<>]*"
    r"|[A-Za-z]:\\\\?Users\\\\?[^\s\"']*"
)


# The first folder of a local path, on macOS, Linux and in a container.
LOCAL_ROOTS = "Volumes|Users|home|private|var|tmp|mnt|root"
# Claude Code names a project's folder after its path, with every character that is not a
# letter or a digit turned into a hyphen, so the slashes of an absolute path become
# hyphens and the name starts with one. The lookbehind keeps a command-line option from
# matching.
ENCODED_PATH = re.compile(r"(?<![A-Za-z0-9-])-(?:" + LOCAL_ROOTS + r")-[A-Za-z0-9._-]*")
# A path with its slashes written as `%2F`, as it would be inside a URL.
URL_PATH = re.compile(
    r"(?i)%2f(?:"
    + LOCAL_ROOTS
    + r")%2f[^\s\"'&]*|file:(?:%2f|/){2,3}(?:"
    + LOCAL_ROOTS
    + r")\b[^\s\"']*"
)


def is_placeholder_id(identifier: str) -> bool:
    """True for the stable placeholder the scrubber writes in place of a provider ID."""
    return re.fullmatch(r"[a-z]+_0{20}\d{4}", identifier) is not None


def slug(path: str | Path) -> str:
    """The folder name Claude Code gives a path: anything but a letter or digit is `-`."""
    return re.sub(r"[^A-Za-z0-9]", "-", str(path))


def _word(name: str) -> re.Pattern[str]:
    """A name as a whole word, so a short host name does not damage other words."""
    return re.compile(
        r"(?<![A-Za-z0-9])" + re.escape(name) + r"(?![A-Za-z0-9])", re.IGNORECASE
    )


def _key(name: str) -> str:
    return name.replace("_", "").replace("-", "").lower()


def machine_values() -> list[str]:
    """User, computer and host names of this machine, found now."""
    names = {
        getpass.getuser(),
        socket.gethostname(),
        platform.node(),
        os.environ.get("USER", ""),
    }
    names |= {name.split(".")[0] for name in list(names)}
    names |= {slug(name) for name in list(names)}
    return sorted((n for n in names if len(n) >= 3), key=len, reverse=True)


def environment_identifiers() -> list[str]:
    """Values of variables that name an account, an organisation or a secret, if set."""
    found: list[str] = []
    for name, value in os.environ.items():
        upper = name.upper()
        looks_private = any(
            part in upper
            for part in (
                "EMAIL",
                "ACCOUNT",
                "ORGANIZATION",
                "TOKEN",
                "API_KEY",
                "SECRET",
            )
        )
        if looks_private and len(value) >= 8:
            found.append(value)
    return sorted(set(found), key=len, reverse=True)


class Scrubber:
    """One scrubber per recording session: it knows the folders it must hide."""

    def __init__(
        self,
        roots: Mapping[str, Path] | None = None,
        extra_values: Iterable[str] = (),
    ) -> None:
        # Longest first, so a folder is replaced before the folder it lies in. Each folder
        # is hidden in four forms: as written, with its links followed, with its slashes
        # as `%2F`, and as the folder name Claude Code builds from it.
        needles: dict[str, str] = {}

        def add(path: Path, plain: str, encoded: str) -> None:
            for form in {str(path), str(path.resolve())}:
                if len(form) < 8:
                    continue  # `/tmp` is hidden by the pattern below, not by name
                needles[form] = plain
                needles[quote(form, safe="")] = plain
                if slug(form).count("-") >= 2:
                    needles[slug(form)] = encoded

        for label, path in (roots or {}).items():
            add(path, f"<{label}>", f"<{label}-slug>")
        add(Path(tempfile.gettempdir()), "<tmp>", "<tmp-slug>")
        add(Path.home(), "~", "<home-slug>")
        self.roots = sorted(
            needles.items(), key=lambda item: len(item[0]), reverse=True
        )
        self.home = str(Path.home())
        self.names = machine_values()
        self.values = sorted(
            set(extra_values) | set(environment_identifiers()), key=len, reverse=True
        )
        self._uuids: dict[str, str] = {}
        self._provider_ids: dict[str, str] = {}

    def _uuid(self, found: re.Match[str]) -> str:
        text = found.group(0).lower()
        if text.startswith("00000000-0000-4000-8000-"):
            return text  # already a placeholder: scrubbing twice changes nothing
        if text not in self._uuids:
            self._uuids[text] = f"00000000-0000-4000-8000-{len(self._uuids) + 1:012d}"
        return self._uuids[text]

    def paths(self, value: str) -> str:
        """Only the folder names of this machine, in each of their forms."""
        for path, label in self.roots:
            value = value.replace(path, label)
        value = value.replace(self.home, "~")
        value = URL_PATH.sub("<path>", value)
        value = ENCODED_PATH.sub("<path-slug>", value)
        return HOME_PATH.sub(self._home_path, value)

    @staticmethod
    def _home_path(found: re.Match[str]) -> str:
        return found.group(0) if found.group(1).startswith(".") else "~/<path>"

    def _provider_id(self, found: re.Match[str]) -> str:
        text = found.group(0)
        if is_placeholder_id(text):
            return text
        if text not in self._provider_ids:
            number = len(self._provider_ids) + 1
            self._provider_ids[text] = f"{found.group(1)}_{'0' * 20}{number:04d}"
        return self._provider_ids[text]

    def text(self, value: str) -> str:
        value = self.paths(value)
        for secret in self.values:
            value = value.replace(secret, "<redacted>")
        value = JWT.sub("<token>", value)
        value = API_KEY.sub("<api-key>", value)
        value = BEARER.sub("Bearer <token>", value)
        value = EMAIL.sub("<email>", value)
        value = LONG_HEX.sub("<token>", value)
        value = ABSOLUTE.sub("<path>", value)
        for name in self.names:
            value = _word(name).sub("<host-or-user>", value)
        value = PROVIDER_ID.sub(self._provider_id, value)
        return UUID.sub(self._uuid, value)

    def data(self, value: Any) -> Any:
        if isinstance(value, str):
            return self.text(value)
        if isinstance(value, list):
            return [self.data(item) for item in value]
        if isinstance(value, dict):
            out: dict[str, Any] = {}
            for key, item in value.items():
                name = _key(str(key))
                if name in IDENTIFYING_KEYS and item not in (None, False, True, ""):
                    out[self.text(str(key))] = "<redacted>"
                elif name in SETUP_LISTS and isinstance(item, list | dict):
                    count = len(item) if isinstance(item, list) else 1
                    out[self.text(str(key))] = [OMITTED] * count
                elif name == "requestid" and isinstance(item, str):
                    out[self.text(str(key))] = self._request_id(item)
                elif name == "tools" and isinstance(item, list):
                    out[self.text(str(key))] = [self._tool(entry) for entry in item]
                elif name == "mcpservers" and isinstance(item, list):
                    out[self.text(str(key))] = [self._server(entry) for entry in item]
                else:
                    out[self.text(str(key))] = self.data(item)
            return out
        return value

    def _request_id(self, value: str) -> str:
        """Every `request_id` is a stable placeholder, so a reply still joins its request."""
        if is_placeholder_id(value):
            return value
        if value not in self._provider_ids:
            number = len(self._provider_ids) + 1
            self._provider_ids[value] = f"req_{'0' * 20}{number:04d}"
        return self._provider_ids[value]

    def _tool(self, entry: Any) -> Any:
        """A tool of another MCP server names what the owner has installed."""
        if isinstance(entry, str) and entry.startswith("mcp__"):
            if entry.startswith(f"mcp__{OWN_SERVER}__"):
                return entry
            return "mcp__<omitted>"
        return self.data(entry)

    def _server(self, entry: Any) -> Any:
        if isinstance(entry, dict) and entry.get("name") != OWN_SERVER:
            return {"name": OMITTED, "status": self.data(entry.get("status"))}
        return self.data(entry)

    def line(self, line: str) -> str:
        """Scrub one JSONL line; text that is not JSON is scrubbed as text."""
        try:
            parsed = json.loads(line)
        except json.JSONDecodeError:
            return self.text(line)
        return json.dumps(self.data(parsed), separators=(",", ":"), ensure_ascii=False)


def forbidden_paths() -> list[Path]:
    """Folders of this machine that no recording may name, in any form."""
    paths = [Path.home(), Path(tempfile.gettempdir()), Path.cwd()]
    paths.append(Path(__file__).resolve().parents[3])  # the repository
    for variable in ("ISD_A03_TEST_HOME", "ISD_A03_SCRATCH", "ISD_A03_CLAUDE"):
        if os.environ.get(variable):
            paths.append(Path(os.environ[variable]))
    return paths


def forbidden_values() -> list[str]:
    """What no fixture may contain, derived from this machine and this environment."""
    values = [*environment_identifiers()]
    for path in forbidden_paths():
        for form in {str(path), str(path.resolve())}:
            values.append(form)
            values.append(quote(form, safe=""))
            if slug(form).count("-") >= 2:
                values.append(slug(form))
    return sorted({v for v in values if len(v) >= 8}, key=len, reverse=True)


def _forms(text: str) -> list[str]:
    """The text as written, and with escaped slashes, `%`-escapes and backslashes undone."""
    return [
        text,
        text.replace("\\/", "/"),
        unquote(text),
        re.sub(r"\\+", "/", text),  # single or doubled backslashes read as slashes
    ]


def find_leaks(text: str) -> list[str]:
    """Reasons a recording is not clean; empty when it is."""
    problems: list[str] = []

    def note(reason: str) -> None:
        if reason not in problems:
            problems.append(reason)

    for form in _forms(text):
        lowered = form.lower()
        for value in forbidden_values():
            if value.lower() in lowered:
                note(
                    "a value of this machine or account ("
                    + str(len(value))
                    + " characters)"
                )
        for name in machine_values():
            if _word(name).search(form):
                note(
                    "a user, computer or host name (" + str(len(name)) + " characters)"
                )
        if "/Volumes/" in form:
            note("a /Volumes/ path")
        if ENCODED_PATH.search(form):
            note("a path written the way Claude Code names its project folders")
        if URL_PATH.search(form):
            note("a path inside a URL")
        for found in PROVIDER_ID.finditer(form):
            if not is_placeholder_id(found.group(0)):
                note("an identifier of a record on the provider's side")
        for found in HOME_PATH.finditer(form):
            if not found.group(1).startswith("."):
                note("a path under the home folder")
        for label, pattern in (
            ("an e-mail address", EMAIL),
            ("an API key", API_KEY),
            ("a bearer token", BEARER),
            ("a JWT", JWT),
            ("a long hex token", LONG_HEX),
            ("an absolute local path", ABSOLUTE),
        ):
            if pattern.search(form):
                note(label)
    return problems


def setup_leaks(document: Any, where: str = "") -> list[str]:
    """Places where a parsed recording names what the owner has installed or configured."""
    problems: list[str] = []
    if isinstance(document, list):
        for number, item in enumerate(document):
            problems += setup_leaks(item, f"{where}[{number}]")
    elif isinstance(document, dict):
        for key, item in document.items():
            name = _key(str(key))
            here = f"{where}.{key}"
            if name in SETUP_LISTS and isinstance(item, list):
                problems += [f"{here}: {entry!r}" for entry in item if entry != OMITTED]
            elif name == "tools" and isinstance(item, list):
                problems += [
                    f"{here}: {entry!r}"
                    for entry in item
                    if isinstance(entry, str)
                    and entry.startswith("mcp__")
                    and not entry.startswith((f"mcp__{OWN_SERVER}__", "mcp__<omitted>"))
                ]
            elif name == "mcpservers" and isinstance(item, list):
                problems += [
                    f"{here}: a server other than the stand-in"
                    for entry in item
                    if isinstance(entry, dict)
                    and entry.get("name") not in (OWN_SERVER, OMITTED)
                ]
            else:
                problems += setup_leaks(item, here)
    return problems


def identifying_leaks(document: Any, where: str = "") -> list[str]:
    """Keys that name an account or organisation and still hold a value."""
    problems: list[str] = []
    if isinstance(document, list):
        for number, item in enumerate(document):
            problems += identifying_leaks(item, f"{where}[{number}]")
    elif isinstance(document, dict):
        for key, item in document.items():
            here = f"{where}.{key}"
            name = _key(str(key))
            if name in IDENTIFYING_KEYS:
                if item not in (None, True, False, "", "<redacted>"):
                    problems.append(f"{here}: holds a value")
            elif name == "requestid":
                if not (isinstance(item, str) and is_placeholder_id(item)):
                    problems.append(f"{here}: a request ID that is not a placeholder")
            else:
                problems += identifying_leaks(item, here)
    return problems


def structure_problems(document: Any) -> list[str]:
    """What a parsed recording holds that the text patterns cannot see by shape."""
    return identifying_leaks(document) + setup_leaks(document)


def file_problems(path: Path) -> list[str]:
    """Everything wrong with one recording: text leaks, then leaks found by structure.

    The user, host and home checks use values read from the machine that runs them, so
    they can only catch the recording machine's own names when run on that machine.
    """
    text = path.read_text(encoding="utf-8")
    problems = find_leaks(text)
    documents: list[Any] = []
    try:
        if path.suffix == ".json":
            documents = [json.loads(text)]
        elif path.suffix == ".jsonl":
            documents = [json.loads(line) for line in text.splitlines() if line.strip()]
    except json.JSONDecodeError:
        problems.append("not valid JSON")
    for document in documents:
        problems += structure_problems(document)
    return problems


def folder_problems(folder: Path) -> dict[str, list[str]]:
    """`file_problems` for every file of a folder of recordings; empty when all are clean."""
    found = {
        path.name: file_problems(path)
        for path in sorted(folder.iterdir())
        if path.is_file()
    }
    return {name: problems for name, problems in found.items() if problems}
