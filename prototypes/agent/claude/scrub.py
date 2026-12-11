"""Remove paths, names, e-mail addresses, identifiers and tokens from recordings.

ADR 0002, section 11, and AGENTS.md, rule 4: a recording may not carry a local path, the
name of an account, computer or host, an e-mail address, an account or organisation
identifier, or a token. Every value that is specific to this machine is derived when the
scrubber runs, never written into the code.

A recording also may not say which programs run on the machine, which apps are installed,
which login shell, time zone or locale it has, or how many servers, skills or processes
the owner's own set-up starts. Text that arrives in pieces (streamed deltas, lists of text
blocks) is joined before it is scrubbed and checked, because a path cut in two passes
every check on each half.
"""

from __future__ import annotations

import contextlib
import difflib
import functools
import getpass
import json
import os
import platform
import re
import socket
import tempfile
import zoneinfo
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote

from . import machine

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
# slash commands and output styles. A recording keeps neither which nor how many: a
# non-empty list becomes one `<omitted>` entry, because a count is also a description.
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
# Keys that hold a count of such things, or of the servers and processes that the owner's
# own set-up starts. A recording does not carry a number under any of them.
COUNTED_THINGS = SETUP_LISTS | {
    "mcpservers",
    "servers",
    "processes",
    "children",
    "childprocesses",
    "groupmembers",
    "members",
}
OMITTED = "<omitted>"
# The one MCP server a recording may name: the stand-in for Studio's own.
OWN_SERVER = "isd"

# What a recording may call a process, a server, a client or a tool. Anything else names
# something of the recording machine. A name from the machine is replaced where it is
# recorded (`harness.process_labels`), and `naming_problems` fails on any other.
PROCESS_NAME = re.compile(r"claude|isd|child-\d+")
SERVER_NAMES = frozenset({OWN_SERVER, "project-server", OMITTED})
SERVER_INFO_NAMES = frozenset({"isd-standin"})
CLIENT_NAMES = frozenset({"claude", "claude-code"})
# Tools of the CLI itself, by the names its documentation gives. A tool of a plugin or
# another MCP server is not here, and neither is one of unknown origin.
KNOWN_TOOLS = frozenset(
    {
        "Agent", "AskUserQuestion", "Bash", "CronCreate", "CronDelete", "CronList",
        "DesignSync", "Edit", "EnterPlanMode", "EnterWorktree", "ExitPlanMode",
        "ExitWorktree", "Glob", "Grep", "ListAgents", "ListMcpResourcesTool", "Monitor",
        "NotebookEdit", "Read", "ReadMcpResourceDirTool", "ReadMcpResourceTool",
        "ReportFindings", "ScheduleWakeup", "SendMessage", "Skill", "Task", "TaskStop",
        "TodoWrite", "ToolSearch", "WebFetch", "WebSearch", "Workflow", "Write",
    }
)  # fmt: skip
# Words that name a program or an app of the machine and are still fine in a recording:
# the CLI's own tools and the two processes a recording may name.
PROGRAM_OK = KNOWN_TOOLS | {"claude", OWN_SERVER}
# The tools of the stand-in for Studio's own MCP server, as it names them without the
# `mcp__isd__` prefix (a test checks that this is what `isd_standin_server.py` offers).
OWN_TOOLS = frozenset(
    {"workspace_state", "workspace.get", "workspace_slow", "permission_prompt"}
)
# Names of variables that `claude` itself sets for a server it starts, plus the few the
# harness sets. Another name is a variable of the recording machine.
ENVIRONMENT_NAMES = re.compile(
    r"CLAUDE_[A-Z_]+|CLAUDECODE|AI_AGENT|COREPACK_ENABLE_AUTO_PIN"
    r"|NoDefaultCurrentDirectoryInExePath|HOME|PATH|LANG|TZ|TMPDIR|ISD_[A-Z_]+"
)
# Recordings that are the CLI's own fixed text: no machine name can be in them.
STATIC_RECORDINGS = frozenset({"signed-out-help.txt"})
# Every key under which a recording names a process, a server, a client, an app, a plugin,
# a tool or a variable, and what it names. `naming_problems` checks each of them against
# the allow-lists above; `Scrubber.data` replaces what they do not allow.
NAMING_KEYS = {
    "comm": "process",
    "process": "process",
    "processes": "process",
    "childprocesses": "process",
    "groupmembers": "process",
    "members": "process",
    "parentprocess": "process",
    "helper": "process",
    "helpers": "process",
    "mcpservers": "server",
    "servers": "server",
    "server": "server",
    "servername": "server",
    "serverinfo": "serverinfo",
    "clientinfo": "clientinfo",
    "client": "clientinfo",
    "clients": "clientinfo",
    "app": "app",
    "apps": "app",
    "application": "app",
    "applications": "app",
    "appname": "app",
    "tool": "tool",
    "tools": "tool",
    "toolname": "tool",
    "mcptools": "tool",
    "allowedtools": "tool",
    "disallowedtools": "tool",
    "environmentnames": "env",
    # Only in a server's configuration, the dict that also has `args`: a tool's `command`
    # input is what a model asked a shell to run, not a name.
    "command": "command",
}
TOOL_USE_TYPES = frozenset({"tool_use", "server_tool_use", "mcp_tool_use"})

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


# A date and time as ISO 8601 writes them, with `T` or a space, and `:` or `_` (a file
# name), and an optional zone. Only UTC may be kept.
DATETIME = re.compile(
    r"\d{4}-\d{2}-\d{2}[T _]\d{2}[:_-]\d{2}(?:[:_-]\d{2}(?:[.,_]\d+)?)?"
    r"(?P<zone> ?(?:Z|UTC|GMT|[+-]\d{2}(?::?\d{2})?))?(?![A-Za-z0-9])"
)
# `Fri, 02 Jan 2026 03:04:05 +0530` and `Fri Jan  2 03:04:05 +05 2026`.
WEEKDAY_TIME = re.compile(
    r"\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,? +"
    r"(?:\d{1,2} +[A-Za-z]{3}|[A-Za-z]{3} +\d{1,2}) +(?:\d{4} +)?\d{2}:\d{2}(?::\d{2})?"
    r"(?: +[A-Za-z+-][\w:+-]*)?(?: +\d{4})?"
)
# A locale name such as `zh_CN.UTF-8`.
LOCALE_SHAPE = re.compile(r"(?<![A-Za-z0-9_])[a-z]{2,3}_[A-Z]{2}(?:\.[A-Za-z0-9-]+)?\b")
# `SHELL=/bin/…`, as an environment listing or a command line writes the login shell.
SHELL_ASSIGNMENT = re.compile(r"\bSHELL=(?!<shell>)\S+")
# A shell started as a login shell, as `/bin/zsh -l -c …` writes it.
SHELL_COMMAND = re.compile(
    r"/(?:usr/)?(?:local/)?bin/(?:ba|z|fi|da|k|tc|c|a)?sh(?=\s+-[A-Za-z]*l)"
)
# Something that may be a zone of the time zone database: `Area/City`, `Etc/GMT-4`.
ZONE_CANDIDATE = re.compile(
    r"(?<![A-Za-z0-9_/.+-])[A-Za-z][A-Za-z0-9_+-]*(?:/[A-Za-z0-9_+-]+)+"
)
_UTC_ZONES = frozenset({"UTC", "GMT", "UCT", "Zulu", "Universal", "Greenwich", "GMT0"})


@functools.cache
def zone_database() -> frozenset[str]:
    """The names of the time zone database that tell a place or an offset.

    It is the same on every machine (this is the list of zones, not the machine's own),
    and it is empty where the system has no database, which switches the check off.
    """
    try:
        names = zoneinfo.available_timezones()
    except (OSError, ValueError):  # an unreadable database: the check is switched off
        return frozenset()
    return frozenset(
        name
        for name in names
        if "/" in name
        and name.rsplit("/", 1)[-1] not in _UTC_ZONES | {"GMT+0", "GMT-0"}
        and not name.startswith(("posix/", "right/", "SystemV/"))
    )


def _zone(found: re.Match[str]) -> str:
    return "<time-zone>" if found.group(0) in zone_database() else found.group(0)


def _locale(found: re.Match[str]) -> str:
    return found.group(0) if found.group(0) in machine.GENERIC_LOCALES else "<locale>"


def _is_utc(time_text: str) -> bool:
    """True if a time as written is in UTC (or carries no hour of the day to be local)."""
    match = DATETIME.fullmatch(time_text)
    if match:
        zone = (match.group("zone") or "").strip()
        return (
            zone in {"Z", "UTC", "GMT"}
            or re.fullmatch(r"[+-]00(?::?00)?", zone) is not None
        )
    return bool(re.search(r"\b(?:UTC|GMT|Z)\b|[+-]0{2}:?0{2}\b", time_text))


def _time(found: re.Match[str]) -> str:
    return found.group(0) if _is_utc(found.group(0)) else "<time>"


PLACEHOLDER_UUID_PREFIX = "00000000-0000-4000-8000-"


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


# The checks that ask the machine (its programs, apps, login shell, time zone, locale and
# the names a person gave it) mean something only on the machine that made a recording.
# Anywhere else they would depend on who runs the test: a developer whose login shell is
# `bash` would fail a README that has `bash` code fences. So they are off unless the
# recording machine switches them on: `probe_signed_out`, `rescrub`, the `--record` of the
# check scripts call `enable_machine_checks()` and `save_fixture` and `save_json` use `machine_checks()`. Everywhere else only the
# checks by shape run (`SHELL=…`, `/bin/zsh -l`, a local time, a locale name, a zone name).
MACHINE_CHECKS_VAR = "ISD_A03_RECORDING_MACHINE"


def enable_machine_checks() -> None:
    """Switch the machine-derived checks on for the rest of this process.

    For the scripts that are the recording machine's `main` (`probe_signed_out`,
    `rescrub`). A function that other code, tests included, may call uses `machine_checks`
    below, which puts the setting back."""
    os.environ[MACHINE_CHECKS_VAR] = "1"


@contextlib.contextmanager
def machine_checks() -> Iterator[None]:
    """Switch the machine-derived checks on for the length of a call, then restore them.

    `save_fixture` and `save_json` use it, so a test that calls one cannot leave the
    checks on for the tests that run after it."""
    previous = os.environ.get(MACHINE_CHECKS_VAR)
    os.environ[MACHINE_CHECKS_VAR] = "1"
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop(MACHINE_CHECKS_VAR, None)
        else:
            os.environ[MACHINE_CHECKS_VAR] = previous


def machine_checks_enabled() -> bool:
    return os.environ.get(MACHINE_CHECKS_VAR) == "1"


@dataclass(frozen=True)
class MachineNames:
    """What the machine says about its owner, found when asked and kept for one run."""

    programs: frozenset[str] = frozenset()
    apps: frozenset[str] = frozenset()
    shells: frozenset[str] = frozenset()
    zones: frozenset[str] = frozenset()
    locales: frozenset[str] = frozenset()
    personal: frozenset[str] = frozenset()  # computer name, local host name, full name

    def distinctive(self) -> frozenset[str]:
        """Program and app names that cannot be a word of ordinary text: they are found
        inside a sentence too. `login` or `server` is a program here and a word of the
        CLI's own text, so a plain name is checked as a whole string only.
        """
        return frozenset(
            name
            for name in self.programs | self.apps
            if len(name) >= 6
            and re.search(r"[ ._()\d-]|[a-z][A-Z]", name)
            and name not in PROGRAM_OK
        )

    @classmethod
    def now(cls) -> MachineNames:
        """Ask this machine, whoever runs this: use it only to make or check a recording."""
        return cls(
            programs=frozenset(machine.running_programs()),
            apps=frozenset(machine.installed_apps()),
            shells=frozenset(machine.login_shells()),
            zones=frozenset(machine.time_zone_names()),
            locales=frozenset(machine.locales()),
            personal=frozenset(machine.personal_names()),
        )

    @classmethod
    def default(cls) -> MachineNames:
        """The machine's names on the recording machine; nothing anywhere else."""
        return cls.now() if machine_checks_enabled() else cls()


def _person(name: str) -> re.Pattern[str]:
    """A person's name as a whole word; a straight apostrophe also matches a curly one."""
    plain = name.replace("\u2019", "'")
    pattern = re.escape(plain).replace("'", "['\u2019]")
    return re.compile(r"(?<![A-Za-z0-9])" + pattern + r"(?![A-Za-z0-9])", re.IGNORECASE)


def _names(names: Iterable[str], *, minimum: int = 1) -> re.Pattern[str] | None:
    """The names as whole words, case-sensitively (a program `Dock` is not the word dock)."""
    wanted = sorted({n for n in names if len(n) >= minimum}, key=len, reverse=True)
    if not wanted:
        return None
    return re.compile(
        r"(?<![A-Za-z0-9_.+-])(?:"
        + "|".join(map(re.escape, wanted))
        + r")(?![A-Za-z0-9_-])"
    )


def _cut(pieces: list[str], scrubbed: str) -> list[str]:
    """Cut `scrubbed`, the scrubbed join of `pieces`, back into as many pieces.

    A boundary inside a replaced stretch moves to the end of the replacement, so a
    placeholder is never split and the leak that it hides is in no piece.
    """
    joined = "".join(pieces)
    if scrubbed == joined or len(pieces) < 2:
        return [scrubbed] if len(pieces) == 1 else list(pieces)
    if len(joined) > 100_000 or len(scrubbed) > 100_000:
        return [scrubbed] + [""] * (len(pieces) - 1)  # too long to align: keep it clean
    ops = difflib.SequenceMatcher(None, joined, scrubbed, autojunk=False).get_opcodes()

    def where(offset: int) -> int:
        for tag, i1, i2, j1, j2 in ops:
            if i1 <= offset < i2 or (offset == i2 == len(joined)):
                if tag == "equal":
                    return j1 + (offset - i1)
                return j1 if offset == i1 else j2
        return len(scrubbed)

    out: list[str] = []
    start = 0
    consumed = 0
    for piece in pieces[:-1]:
        consumed += len(piece)
        end = max(start, where(consumed))
        out.append(scrubbed[start:end])
        start = end
    out.append(scrubbed[start:])
    return out


def _text_runs(items: list[Any]) -> list[tuple[int, int]]:
    """Stretches of two or more consecutive `{"type": "text", "text": …}` blocks."""
    runs: list[tuple[int, int]] = []
    start: int | None = None
    for number, item in enumerate([*items, None]):
        is_text = (
            isinstance(item, dict)
            and item.get("type") == "text"
            and isinstance(item.get("text"), str)
        )
        if is_text and start is None:
            start = number
        elif not is_text and start is not None:
            if number - start >= 2:
                runs.append((start, number))
            start = None
    return runs


DELTA_FIELDS = {
    "text_delta": "text",
    "thinking_delta": "thinking",
    "input_json_delta": "partial_json",
}


def delta_groups(messages: list[Any]) -> list[list[int]]:
    """Indexes of the stream events that carry one streamed text, grouped per stream.

    One group is the text, the thinking or the partial tool input of one content block of
    one message (and one sub-agent). A new `message_start` or `content_block_start` ends
    the group, so two blocks are never joined.
    """
    groups: dict[tuple[Any, ...], list[int]] = {}
    epoch = 0
    blocks: dict[tuple[Any, Any], int] = {}
    for number, message in enumerate(messages):
        if not isinstance(message, dict) or message.get("type") != "stream_event":
            continue
        event = message.get("event")
        if not isinstance(event, dict):
            continue
        parent = message.get("parent_tool_use_id")
        kind = event.get("type")
        if kind == "message_start":
            epoch += 1
        elif kind == "content_block_start":
            blocks[(parent, event.get("index"))] = (
                blocks.get((parent, event.get("index")), 0) + 1
            )
        elif kind == "content_block_delta" and isinstance(event.get("delta"), dict):
            delta = event["delta"]
            field = DELTA_FIELDS.get(str(delta.get("type")))
            if field and isinstance(delta.get(field), str):
                index = event.get("index")
                key = (parent, epoch, blocks.get((parent, index), 0), index, field)
                groups.setdefault(key, []).append(number)
    return [numbers for numbers in groups.values() if len(numbers) >= 2]


def joined_texts(messages: list[Any]) -> list[str]:
    """Every text that arrives in pieces, joined: streamed deltas and runs of text blocks."""
    joined: list[str] = []
    for numbers in delta_groups(messages):
        pieces = []
        for number in numbers:
            delta = messages[number]["event"]["delta"]
            pieces.append(delta[DELTA_FIELDS[str(delta["type"])]])
        joined.append("".join(pieces))

    def walk(value: Any) -> None:
        if isinstance(value, list):
            for start, stop in _text_runs(value):
                joined.append("".join(value[i]["text"] for i in range(start, stop)))
            for item in value:
                walk(item)
        elif isinstance(value, dict):
            for item in value.values():
                walk(item)

    walk(messages)
    return joined


class Scrubber:
    """One scrubber per recording session: it knows the folders it must hide."""

    def __init__(
        self,
        roots: Mapping[str, Path] | None = None,
        extra_values: Iterable[str] = (),
        machine_names: MachineNames | None = None,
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
        self._children: dict[str, str] = {}
        self.machine = (
            machine_names if machine_names is not None else MachineNames.default()
        )
        self._zones = _names(self.machine.zones)
        self._locales = _names(self.machine.locales)
        self._shells = _names(self.machine.shells)
        self._people = [_person(name) for name in sorted(self.machine.personal)]
        self._distinctive = _names(self.machine.distinctive())
        self._programs = (
            frozenset(
                n for n in self.machine.programs | self.machine.apps if len(n) >= 3
            )
            - PROGRAM_OK
        )

    def _uuid(self, found: re.Match[str]) -> str:
        text = found.group(0).lower()
        if text.startswith(PLACEHOLDER_UUID_PREFIX):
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
        for person in self._people:
            value = person.sub("<host-or-user>", value)
        value = PROVIDER_ID.sub(self._provider_id, value)
        value = DATETIME.sub(_time, value)
        value = WEEKDAY_TIME.sub(_time, value)
        value = ZONE_CANDIDATE.sub(_zone, value)
        value = LOCALE_SHAPE.sub(_locale, value)
        value = SHELL_ASSIGNMENT.sub("SHELL=<shell>", value)
        value = SHELL_COMMAND.sub("<shell>", value)
        if self._distinctive is not None:
            value = self._distinctive.sub("<program>", value)
        for pattern, label in (
            (self._zones, "<time-zone>"),
            (self._locales, "<locale>"),
            (self._shells, "<shell>"),
        ):
            if pattern is not None:
                value = pattern.sub(label, value)
        return UUID.sub(self._uuid, value)

    def data(self, value: Any) -> Any:
        if isinstance(value, str):
            if value.strip() in self._programs:
                return "<program>"
            return self.text(value)
        if isinstance(value, list):
            out = [self.data(item) for item in value]
            # A text in pieces is scrubbed as one text, then cut back into its pieces.
            for start, stop in _text_runs(value):
                pieces = [value[number]["text"] for number in range(start, stop)]
                cut = _cut(pieces, self.text("".join(pieces)))
                for number, piece in zip(range(start, stop), cut, strict=True):
                    out[number]["text"] = piece
            return out
        if isinstance(value, dict):
            out_dict: dict[str, Any] = {}
            is_tool_use = value.get("type") in TOOL_USE_TYPES
            for key, item in value.items():
                name = _key(str(key))
                category = NAMING_KEYS.get(name)
                if category == "command" and "args" not in value:
                    category = None
                if name in IDENTIFYING_KEYS and item not in (None, False, True, ""):
                    out_dict[self.text(str(key))] = "<redacted>"
                elif name in SETUP_LISTS and isinstance(item, list | dict):
                    out_dict[self.text(str(key))] = [OMITTED] if item else []
                elif name in COUNTED_THINGS and _is_number(item):
                    out_dict[self.text(str(key))] = None
                elif name == "requestid" and isinstance(item, str):
                    out_dict[self.text(str(key))] = self._request_id(item)
                elif is_tool_use and name == "name" and isinstance(item, str):
                    out_dict[self.text(str(key))] = self._tool(item)
                elif category is not None and item not in (None, "", [], {}):
                    out_dict[self.text(str(key))] = self._named(category, item)
                else:
                    out_dict[self.text(str(key))] = self.data(item)
            return out_dict
        return value

    def messages(self, messages: list[Any]) -> list[Any]:
        """Scrub parsed stream messages, joining each streamed text before scrubbing it.

        A model's text arrives in pieces, and a path cut as `(/`, `Volumes`, `/V` passes
        every check made on one piece. Each stream is scrubbed as the text it spells and
        then cut back at the same places, so the pieces still add up to the stream.
        """
        cleaned = [self.data(message) for message in messages]
        for numbers in delta_groups(messages):
            pieces = []
            for number in numbers:
                delta = messages[number]["event"]["delta"]
                pieces.append(delta[DELTA_FIELDS[str(delta["type"])]])
            for number, piece in zip(
                numbers, _cut(pieces, self.text("".join(pieces))), strict=True
            ):
                delta = cleaned[number]["event"]["delta"]
                delta[DELTA_FIELDS[str(delta["type"])]] = piece
        return cleaned

    def lines(self, lines: list[str]) -> list[str]:
        """Scrub the lines of one JSONL stream; a line that is not JSON is scrubbed as text."""
        parsed: list[Any] = []
        for line in lines:
            try:
                parsed.append(json.loads(line))
            except json.JSONDecodeError:
                parsed.append(line)
        indexes = [n for n, item in enumerate(parsed) if not isinstance(item, str)]
        cleaned = self.messages([parsed[n] for n in indexes])
        done = dict(zip(indexes, cleaned, strict=True))
        return [
            json.dumps(done[n], separators=(",", ":"), ensure_ascii=False)
            if n in done
            else self.text(str(parsed[n]))
            for n in range(len(parsed))
        ]

    def _request_id(self, value: str) -> str:
        """Every `request_id` is a stable placeholder, so a reply still joins its request."""
        if is_placeholder_id(value):
            return value
        if value not in self._provider_ids:
            number = len(self._provider_ids) + 1
            self._provider_ids[value] = f"req_{'0' * 20}{number:04d}"
        return self._provider_ids[value]

    def _label(self, name: str) -> str:
        """A process by what it is to the recording: `claude`, `isd`, or `child-N`."""
        if PROCESS_NAME.fullmatch(name):
            return name
        if name not in self._children:
            self._children[name] = f"child-{len(self._children) + 1}"
        return self._children[name]

    def _tool(self, entry: Any) -> Any:
        """A tool of the CLI keeps its name; any other names what the owner has installed."""
        if isinstance(entry, dict) and isinstance(entry.get("name"), str):
            fixed = self.data({k: v for k, v in entry.items() if k != "name"})
            return {"name": self._tool(entry["name"]), **fixed}
        if not isinstance(entry, str):
            return self.data(entry)
        if _tool_allowed(entry):
            return entry
        return "mcp__<omitted>" if entry.startswith("mcp__") else OMITTED

    def _named(self, category: str, item: Any) -> Any:
        """Replace what a naming key may not say, and collapse repeats into one entry."""
        if category == "process":
            if isinstance(item, str):
                return self._label(item)
            if isinstance(item, list):
                return [
                    self._label(x) if isinstance(x, str) else self.data(x) for x in item
                ]
            return self.data(item)
        if category == "server":
            entries = item if isinstance(item, list) else [item]
            kept: list[Any] = []
            omitted: Any = None
            for entry in entries:
                name = entry.get("name") if isinstance(entry, dict) else entry
                if name in SERVER_NAMES and name != OMITTED:
                    kept.append(self.data(entry))
                elif omitted is None:
                    status = entry.get("status") if isinstance(entry, dict) else None
                    omitted = {"name": OMITTED, "status": self.data(status)}
                    if not isinstance(entry, dict):
                        omitted = OMITTED
                    kept.append(omitted)
            return kept if isinstance(item, list) else (kept[0] if kept else item)
        if category in {"serverinfo", "clientinfo"}:
            allowed = SERVER_INFO_NAMES if category == "serverinfo" else CLIENT_NAMES
            entries = item if isinstance(item, list) else [item]
            fixed = []
            for entry in entries:
                cleaned = self.data(entry)
                if isinstance(cleaned, dict) and cleaned.get("name") not in allowed:
                    cleaned["name"] = OMITTED
                fixed.append(cleaned)
            return fixed if isinstance(item, list) else fixed[0]
        if category == "command":
            if isinstance(item, str) and not _name_allowed("command", item):
                return "<path>"
            return self.data(item)
        if category == "app":
            return [OMITTED] if isinstance(item, list | dict) else OMITTED
        if category == "tool":
            if isinstance(item, list):
                seen: list[Any] = []
                for entry in item:
                    entry = self._tool(entry)
                    if entry in (OMITTED, "mcp__<omitted>") and entry in seen:
                        continue  # how many tools another server brings is no business of ours
                    seen.append(entry)
                return seen
            return self._tool(item)
        if category == "env":
            items = item if isinstance(item, list) else [item]
            names = [
                x
                if isinstance(x, str) and ENVIRONMENT_NAMES.fullmatch(x)
                else "<variable>"
                for x in items
            ]
            names = list(dict.fromkeys(names))
            return names if isinstance(item, list) else names[0]
        return self.data(item)

    def line(self, line: str) -> str:
        """Scrub one JSONL line; text that is not JSON is scrubbed as text."""
        return self.lines([line])[0]


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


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


@dataclass(frozen=True)
class Asked:
    """What this machine and its environment forbid, read once for one whole check.

    Reading it walks the environment, the working folder and five paths, so a check that
    looks at thousands of strings must not do it for each one: `content_problems` and
    `folder_problems` read it once and hand it down. It is a local value of one call,
    never kept by this module (a test asserts that nothing here keeps a list of names).
    """

    forbidden: list[str]
    people: list[str]

    @classmethod
    def now(cls) -> Asked:
        return cls(forbidden_values(), machine_values())


def _forms(text: str) -> list[str]:
    """The text as written, and with escaped slashes, `%`-escapes and backslashes undone."""
    return [
        text,
        text.replace("\\/", "/"),
        unquote(text),
        re.sub(r"\\+", "/", text),  # single or doubled backslashes read as slashes
    ]


def find_leaks(
    text: str, names: MachineNames | None = None, asked: Asked | None = None
) -> list[str]:
    """Reasons a text is not clean; empty when it is.

    With `names` (what `MachineNames.now()` found), the text may also not name this
    machine's login shell, time zone or locale. Programs and apps are checked by
    `machine_name_problems`, which looks at whole names only: a program called `login`
    or `server` is also an ordinary word of the CLI's own text.

    `asked` is what this machine forbids; a caller that checks many texts reads it once
    (`Asked.now()`) and passes it to each call.
    """
    asked = asked if asked is not None else Asked.now()
    problems: list[str] = []

    def note(reason: str) -> None:
        if reason not in problems:
            problems.append(reason)

    for form in _forms(text):
        lowered = form.lower()
        for value in asked.forbidden:
            if value.lower() in lowered:
                note(
                    "a value of this machine or account ("
                    + str(len(value))
                    + " characters)"
                )
        for name in asked.people:
            if _word(name).search(form):
                note(
                    "a user, computer or host name (" + str(len(name)) + " characters)"
                )
        if "/Volumes/" in form:
            note("a /Volumes/ path")
        for found in [*DATETIME.finditer(form), *WEEKDAY_TIME.finditer(form)]:
            if not _is_utc(found.group(0)):
                note("a time that is not in UTC")
        for found in LOCALE_SHAPE.finditer(form):
            if found.group(0) not in machine.GENERIC_LOCALES:
                note("a locale")
        if any(
            found.group(0) in zone_database() for found in ZONE_CANDIDATE.finditer(form)
        ):
            note("a time zone name")
        if SHELL_ASSIGNMENT.search(form) or SHELL_COMMAND.search(form):
            note("a login shell")
        for found in UUID.finditer(form):
            if not found.group(0).lower().startswith(PLACEHOLDER_UUID_PREFIX):
                note("a UUID that is not a placeholder")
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
        if names is not None:
            for name in names.personal:
                if _person(name).search(form):
                    note("the name a person gave this computer, or their full name")
            for label, found_names in (
                ("this machine's login shell", names.shells),
                ("this machine's time zone", names.zones),
                ("this machine's locale", names.locales),
            ):
                shown = _names(found_names)
                if shown is not None and shown.search(form):
                    note(label)
            named = _names(names.distinctive())
            if named is not None and named.search(form):
                note("a program that runs here or an app that is installed here")
    return problems


def _strings(document: Any) -> list[str]:
    """Every string of a parsed document: values, keys, and the items of lists."""
    if isinstance(document, str):
        return [document]
    if isinstance(document, list):
        return [text for item in document for text in _strings(item)]
    if isinstance(document, dict):
        return [
            text
            for key, item in document.items()
            for text in [*_strings(key), *_strings(item)]
        ]
    return []


def machine_name_problems(strings: Iterable[str], names: MachineNames) -> list[str]:
    """Strings that are, as a whole, the name of a program running here or an app installed.

    A string such as `Slack` or `python` in a recording names the recording machine's
    programs. Whole strings only: `login` inside a sentence is a word of the CLI's text.
    """
    wanted = {n for n in names.programs | names.apps if len(n) >= 3} - PROGRAM_OK
    return [
        f"{text!r} is a program that runs here or an app that is installed here"
        for text in sorted({t.strip() for t in strings} & wanted)
    ]


def setup_leaks(document: Any, where: str = "") -> list[str]:
    """Places where a parsed recording names or counts what the owner has set up."""
    problems: list[str] = []
    if isinstance(document, list):
        for number, item in enumerate(document):
            problems += setup_leaks(item, f"{where}[{number}]")
    elif isinstance(document, dict):
        for key, item in document.items():
            name = _key(str(key))
            here = f"{where}.{key}"
            if name in COUNTED_THINGS and _is_number(item):
                problems.append(f"{here}: a count of the owner's set-up")
            elif name in SETUP_LISTS and isinstance(item, list):
                problems += [f"{here}: {entry!r}" for entry in item if entry != OMITTED]
                if len(item) > 1:
                    problems.append(
                        f"{here}: {len(item)} entries say how many there are"
                    )
            elif name == "tools" and isinstance(item, list):
                problems += [
                    f"{here}: {entry!r}"
                    for entry in item
                    if isinstance(entry, str)
                    and entry.startswith("mcp__")
                    and not entry.startswith((f"mcp__{OWN_SERVER}__", "mcp__<omitted>"))
                ]
                for placeholder in ("mcp__<omitted>", OMITTED):
                    if item.count(placeholder) > 1:
                        problems.append(f"{here}: {placeholder} repeated: a count")
            elif name == "mcpservers" and isinstance(item, list):
                problems += [
                    f"{here}: a server other than the stand-in"
                    for entry in item
                    if isinstance(entry, dict)
                    and entry.get("name") not in (OWN_SERVER, OMITTED)
                ]
                others = [
                    entry
                    for entry in item
                    if isinstance(entry, dict) and entry.get("name") == OMITTED
                ]
                if len(others) > 1:
                    problems.append(f"{here}: {len(others)} other servers: a count")
            else:
                problems += setup_leaks(item, here)
    return problems


def naming_problems(document: Any, where: str = "") -> list[str]:
    """Every place a recording names a process, server, client, app, plugin or tool.

    What it may say is on a short allow-list. A name that is not on it came from the
    recording machine, and the way to fix it is to record it as `claude`, `isd` or
    `child-N` (or leave it out) where it is recorded, not to add it to the list.
    """
    problems: list[str] = []
    if isinstance(document, list):
        for number, item in enumerate(document):
            problems += naming_problems(item, f"{where}[{number}]")
    elif isinstance(document, dict):
        is_tool_use = document.get("type") in TOOL_USE_TYPES
        for key, item in document.items():
            name = _key(str(key))
            here = f"{where}.{key}"
            category = NAMING_KEYS.get(name)
            if category == "command" and "args" not in document:
                category = None
            if is_tool_use and name == "name":
                category = "tool"
            if category is None or item in (None, "", [], {}):
                problems += naming_problems(item, here)
                continue
            entries = item if isinstance(item, list) else [item]
            for entry in entries:
                if category in {"serverinfo", "clientinfo"}:
                    given = entry.get("name") if isinstance(entry, dict) else entry
                else:
                    given = entry.get("name") if isinstance(entry, dict) else entry
                if not isinstance(given, str):
                    if isinstance(entry, dict | list):
                        problems += naming_problems(entry, here)
                    continue
                if not _name_allowed(category, given):
                    problems.append(
                        f"{here}: {given!r} names a {category} of the machine"
                    )
    return problems


def _tool_allowed(name: str) -> bool:
    """A tool the CLI has, one of the stand-in's, or a pattern that names one of them.

    `Bash(git status:*)` and `mcp__isd__*` are patterns of `--allowedTools`.
    """
    base = re.split(r"[(*]", name, maxsplit=1)[0]
    return (
        name in KNOWN_TOOLS
        or base in KNOWN_TOOLS
        or name in OWN_TOOLS
        or name.startswith(f"mcp__{OWN_SERVER}__")
        or name in {"mcp__<omitted>", OMITTED}
    )


def _name_allowed(category: str, name: str) -> bool:
    if category == "process":
        return PROCESS_NAME.fullmatch(name) is not None
    if category == "server":
        return name in SERVER_NAMES
    if category == "serverinfo":
        return name in SERVER_INFO_NAMES | {OMITTED}
    if category == "clientinfo":
        return name in CLIENT_NAMES | {OMITTED}
    if category == "command":
        return name == "<path>" or PROCESS_NAME.fullmatch(name) is not None
    if category == "app":
        return name == OMITTED
    if category == "env":
        return ENVIRONMENT_NAMES.fullmatch(name) is not None or name == "<variable>"
    if category == "tool":
        return _tool_allowed(name)
    return False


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


def structure_problems(document: Any, names: MachineNames | None = None) -> list[str]:
    """What a parsed recording holds that the text patterns cannot see by shape."""
    problems = (
        identifying_leaks(document) + setup_leaks(document) + naming_problems(document)
    )
    if names is not None:
        problems += machine_name_problems(_strings(document), names)
    return problems


def stream_problems(
    messages: list[Any],
    names: MachineNames | None = None,
    asked: Asked | None = None,
) -> list[str]:
    """Leaks that only show once the pieces of a stream are joined.

    Checking each line passes a path that a model's text spells over several deltas.
    """
    problems: list[str] = []
    for text in joined_texts(messages):
        problems += [
            f"in a text that arrives in pieces: {reason}"
            for reason in find_leaks(text, names, asked)
        ]
    return problems


def content_problems(
    name: str,
    text: str,
    names: MachineNames | None = None,
    asked: Asked | None = None,
) -> list[str]:
    """Everything wrong with the content of one recording: text leaks, then structure.

    The user, host and home checks use values read from the machine that runs them. The
    program, app, shell, time zone, locale and person's-name checks run only on the
    recording machine (`enable_machine_checks`) or when `names` is given: elsewhere the
    result must not depend on who runs it.
    """
    names = names if names is not None else MachineNames.default()
    asked = asked if asked is not None else Asked.now()  # once for the whole file
    suffix = Path(name).suffix
    problems = find_leaks(text, names, asked)
    documents: list[Any] = []
    try:
        if suffix == ".json":
            documents = [json.loads(text)]
        elif suffix == ".jsonl":
            documents = [json.loads(line) for line in text.splitlines() if line.strip()]
    except json.JSONDecodeError:
        problems.append("not valid JSON")
    for document in documents:
        problems += structure_problems(document, names)
        # What the file spells in escapes (`\u002f` for a slash) is read as the string it
        # is: the text above saw the escapes, not the strings.
        for string in _strings(document):
            problems += find_leaks(string, names, asked)
    if suffix == ".txt" and name not in STATIC_RECORDINGS:
        problems += machine_name_problems(text.splitlines(), names)
    if suffix == ".jsonl":
        problems += stream_problems(documents, names, asked)
    return list(dict.fromkeys(problems))


def file_problems(
    path: Path, names: MachineNames | None = None, asked: Asked | None = None
) -> list[str]:
    """`content_problems` for one file."""
    return content_problems(path.name, path.read_text(encoding="utf-8"), names, asked)


def folder_problems(
    folder: Path, names: MachineNames | None = None
) -> dict[str, list[str]]:
    """`file_problems` for every file of a folder of recordings; empty when all are clean."""
    names = names if names is not None else MachineNames.default()
    asked = Asked.now()  # once for the whole folder, not once per string
    found = {
        path.name: file_problems(path, names, asked)
        for path in sorted(folder.iterdir())
        if path.is_file()
    }
    return {name: problems for name, problems in found.items() if problems}
