"""Check Agent Skills against the conventions in docs/agent/skills.md.

    python packaging/check_skills.py               # Studio's, src/isd_studio/skills/
    python packaging/check_skills.py FOLDER ...    # a skill, or a folder of skills

It reads the files and runs none of them. It needs the standard library only, so the front
matter is read here, as a strict subset of YAML that any YAML parser reads alike. Of
Markdown it reads no more than it needs to look after links, and roughly: a skill can name
any path in plain words anyway, so finding a link that leads out matters less than not
refusing good text.

This is a check of form. A skill is text that an agent follows, so a pass is no statement
that a skill is safe to use.
"""

import io
import json
import os
import posixpath
import re
import sys
import unicodedata
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / "src" / "isd_studio" / "skills"  # Studio's own

MAX_NAME = 64
MAX_DESCRIPTION = 1024
MAX_COMPATIBILITY = 500
MAX_LINES = 500  # SKILL.md has fewer lines than this
MAX_BINARY = 100 * 1024  # bytes

NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
VERSION = re.compile(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)")
KEYS = ("name", "description", "license", "compatibility", "metadata")
FILES_AT_THE_TOP = ("SKILL.md", "LICENSE", "LICENSE.txt")
LICENCES = ("license", "licence", "copying")  # a licence, whatever its suffix
FOLDERS = ("references", "scripts", "assets", "tests")
NAMED_FOLDERS = ("references", "scripts", "assets")  # SKILL.md names each file in these
TASKS = "tests/tasks.json"
IGNORED = (".DS_Store",)  # macOS writes it into any folder that somebody looks at

PLAIN_SUFFIXES = (".md", ".json", ".csv", ".txt")  # what nobody is asked to judge
PROGRAM_SUFFIXES = {
    *(".bash", ".bat", ".cjs", ".cmd", ".command", ".dll", ".dylib", ".exe", ".fish"),
    *(".ipynb", ".jar", ".jl", ".js", ".lua", ".mjs", ".nf", ".php", ".pl", ".ps1"),
    *(".py", ".pyc", ".pyw", ".r", ".rb", ".sh", ".smk", ".so", ".ts", ".wasm", ".zsh"),
}

# What a runtime does with the text of SKILL.md as it loads the skill, before anybody has
# approved anything. Found with Claude Code 2.1.341 (`user_config` is from its
# documentation); Codex 0.160.1 passes the text on as it is. The patterns are a little
# wider than what was seen to act. Each is tried on one line at a time.
WHEN_LOADED = (
    (re.compile(r"(?<!\S)!`"), "runs a command when the skill loads"),
    (
        re.compile(r"(?:(?<!`)```+|(?<!~)~~~+)\s*!"),
        "opens a block that is run when the skill loads",
    ),
    (
        re.compile(r"(?<!\S)@\S{1,60}"),
        "attaches the file of that name when the skill loads",
    ),
    (
        re.compile(r"\$ARGUMENTS|\$\d|\$\{(?:CLAUDE_|user_config\.)[^}\s]{0,60}\}?"),
        "is replaced when Claude Code loads the skill",
    ),
)

UNSEEN_CATEGORIES = ("Cc", "Cf", "Cn", "Co", "Zl", "Zp")
# Letters, marks and a symbol that show as nothing: Hangul and Khmer fillers, the grapheme
# joiner and the empty Braille pattern.
BLANKS = "\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0"
SELECTORS = re.compile("[\ufe00-\ufe0f\U000e0100-\U000e01ef]")

FENCE = re.compile(r"(?:\s*(?:[-*+]|\d{1,9}[.)]|>))*\s*(`{3,}|~{3,})(.*)")
CODE_SPAN = re.compile(r"(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)", re.DOTALL)
# Where a link's target stands: `](target` and `[label]: target`.
# The first one allows a pair of brackets in the name, as in `x(1).md`.
LINKS = (
    re.compile(r"\]\(\s*(<[^<>\n]*>|(?:[^\s<>()]|\([^\s<>()]{0,100}\)){1,1000})"),
    re.compile(
        r"^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(<[^<>\n]*>|\S+)"
        r"(?:[ \t]+(?:\"[^\"\n]*\"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*$",
        re.MULTILINE,
    ),
)
# How a path that leads out of the skill by itself begins.
OUTSIDE = re.compile(r"[/\\]|~/|file:|[A-Za-z]:[/\\]", re.IGNORECASE)
# A scheme has a length limit, or a long line takes a time that grows with its square.
SCHEME = re.compile(r"[A-Za-z][A-Za-z0-9+.-]{1,31}:")  # two letters or more: no drive
ADDRESS = re.compile(r"\b[a-z][a-z0-9+.-]{0,31}://[^\s<>\"'`\]\)]+", re.IGNORECASE)


@dataclass
class Report:
    """What was found in one skill."""

    name: str
    problems: list[str] = field(default_factory=list)
    files: list[str] = field(default_factory=list)
    to_read: list[str] = field(default_factory=list)
    addresses: list[str] = field(default_factory=list)
    # Characters in the other files that cannot be seen: told, not refused.
    unseen: list[str] = field(default_factory=list)


def _walk(folder: Path, report: Report, inside: str = "") -> Iterator[str]:
    """The files under ``folder``, as paths relative to the skill. A link is not followed."""
    with os.scandir(folder) as found:
        entries = sorted(found, key=lambda entry: entry.name)
    for entry in entries:
        path = inside + entry.name
        if entry.name in IGNORED:
            continue
        if entry.is_symlink():
            report.problems.append(
                f"{path}: is a symbolic link; put the file itself there"
            )
        elif not entry.is_dir() and not entry.is_file():
            report.problems.append(f"{path}: is not a file; remove it")  # a pipe waits
        elif entry.is_dir():
            if not inside and entry.name not in FOLDERS:
                report.problems.append(
                    f"{path}/: a skill has the folders {', '.join(FOLDERS)} and no other"
                )
            yield from _walk(Path(entry.path), report, path + "/")
        else:
            if not inside and entry.name not in FILES_AT_THE_TOP:
                report.problems.append(
                    f"{path}: beside SKILL.md there is only a licence; put this into "
                    "references/, scripts/ or assets/"
                )
            yield path


def _twins(paths: list[str]) -> Iterator[str]:
    """Files or folders whose names are one on a disk that ignores the case of letters or
    the way an accent is composed, and two on another."""
    seen: dict[str, str] = {}
    for path in paths:
        parts = path.split("/")
        for end in range(1, len(parts) + 1):
            name = "/".join(parts[:end])
            key = unicodedata.normalize("NFC", name).casefold()
            if seen.setdefault(key, name) != name:
                yield (
                    f"{name!a} and {seen[key]!a} are one name on some disks "
                    "and two on others; rename one"
                )
                break


def _unseen(line: str) -> Iterator[str]:
    """The characters of a line that cannot be seen, as ``U+...``. Two things that real
    text needs are let through: a joiner between two characters that are not ASCII, as in
    emoji and several scripts, and the selector that makes a sign an emoji or a plain one.
    Other selectors, a row of them or one behind a letter can hide text."""
    for at, char in enumerate(line):
        before, after = line[at - 1 : at], line[at + 1 : at + 2]  # "" past an end
        if char in "\u200c\u200d" and all(
            beside and not beside.isascii() and beside.isprintable()
            for beside in (before, after)
        ):
            continue
        if char in "\ufe0e\ufe0f" and re.match("[^\\w\\s\ufe00-\ufe0f]|[0-9]", before):
            continue
        unseen = unicodedata.category(char) in UNSEEN_CATEGORIES or char in BLANKS
        if SELECTORS.match(char) or (unseen and char != "\t"):
            yield f"U+{ord(char):04X}"


def _unseen_lines(path: str, text: str) -> Iterator[str]:
    for number, line in enumerate(text.split("\n"), 1):
        codes = sorted(set(_unseen(line)))
        if codes:
            yield f"{path} line {number}: {', '.join(codes)} cannot be seen"


def _scalar(raw: str) -> str:
    """The string that ``raw`` is in any YAML parser, or a ValueError that says why not."""
    value = raw.strip(" ")
    if not value:
        raise ValueError("has no value")
    if "\t" in value or any(_unseen(value)):
        raise ValueError("holds a tab or another character that cannot be seen")
    quote = value[0]
    if quote in "\"'":
        inner = value[1:-1]
        if len(value) < 2 or value[-1] != quote or quote in inner:
            raise ValueError(
                "is not one quoted string with no quote of its kind inside"
            )
        if quote == '"' and "\\" in inner:
            raise ValueError("has a backslash inside double quotes; use single ones")
        return inner
    words = ("true", "false", "yes", "no", "on", "off", "y", "n", "null", "<<")
    for found, why in (
        (value[0] in "-?:,[]{}#&*!|>%@`~=+.0123456789", f"begins with `{value[0]}`"),
        (": " in value, "contains `: `"),
        (value.endswith(":"), "ends with `:`"),
        (" #" in value, "contains ` #`"),
        (value.lower() in words, f"is the word `{value}`"),
    ):
        if found:
            raise ValueError(f"needs quotes, because it {why}")
    return value


def _front_matter(lines: list[str], report: Report) -> dict[str, Any]:
    """The keys between the two ``---``. ``lines`` starts after the first one."""
    found: dict[str, Any] = {}
    under_metadata = False  # the last line at the margin was `metadata:`
    for number, line in enumerate(lines, 2):
        where = f"SKILL.md line {number}"
        nested = under_metadata and line.startswith("  ")
        match = re.fullmatch(
            r"([a-z][a-z0-9_-]*):(?: (.*))?", line[2:] if nested else line
        )
        if not match:
            report.problems.append(
                f"{where}: front matter is one `key: value` on a line, with the lines "
                "under `metadata:` indented by two spaces"
            )
            continue
        key, raw = match.group(1), match.group(2) or ""
        if not nested:
            under_metadata = key == "metadata"
        target = found["metadata"] if nested else found
        if key in target:
            report.problems.append(f"{where}: `{key}` is set twice; keep one")
        if not nested and key not in KEYS:
            report.problems.append(
                f"{where}: `{key}` is not a key a skill may set ({', '.join(KEYS)}); "
                "take it out. A skill does not change what the agent may do, or which "
                "model runs"
            )
            continue
        if not nested and key == "metadata":
            if raw.strip():
                report.problems.append(f"{where}: `metadata:` stands alone on its line")
            found[key] = {}
            continue
        try:
            if nested:
                _scalar(key)  # `on: x` would have a truth value for its key
            target[key] = _scalar(raw)
        except ValueError as error:
            report.problems.append(f"{where}: `{key}` {error}")
            target[key] = None  # set, but not readable
    return found


def _check_keys(keys: dict[str, Any], folder: str, report: Report) -> None:
    name = keys.get("name")
    if "name" not in keys:
        report.problems.append(f"SKILL.md: has no `name`; add `name: {folder}`")
    elif name is not None:
        if not NAME.fullmatch(name) or len(name) > MAX_NAME:
            report.problems.append(
                f"SKILL.md: `name` is lower case letters, digits and single hyphens, at "
                f"most {MAX_NAME}; rename the folder and `name`"
            )
        if name != folder:
            report.problems.append(
                f"SKILL.md: `name` is {name!r} and the folder is {folder!r}; make them "
                "the same"
            )
    if "description" not in keys:
        report.problems.append(
            "SKILL.md: has no `description`; say what the skill does and when to use it"
        )
    for key, limit in (
        ("description", MAX_DESCRIPTION),
        ("compatibility", MAX_COMPATIBILITY),
    ):
        if len(keys.get(key) or "") > limit:
            report.problems.append(
                f"SKILL.md: `{key}` has more than {limit} characters; shorten it"
            )
    metadata = keys.get("metadata", {})
    if "version" not in metadata:
        report.problems.append(
            'SKILL.md: `metadata` has no `version`; add `version: "1.0.0"` under it'
        )
    elif metadata["version"] is not None and not VERSION.fullmatch(metadata["version"]):
        report.problems.append('SKILL.md: `version` is three numbers, as "1.0.0"')


def _check_skill_md(text: str, folder: str, report: Report) -> None:
    if text.startswith("\ufeff"):
        report.problems.append(
            "SKILL.md: begins with a byte order mark; save it as UTF-8 without one"
        )
        text = text[1:]
    lines = text.split("\n")
    if lines[-1] == "":
        lines.pop()
    if len(lines) >= MAX_LINES:
        report.problems.append(
            f"SKILL.md: has {len(lines)} lines; keep it under {MAX_LINES} and move the "
            "rest to references/"
        )
    report.problems.extend(
        f"{found}; remove it" for found in _unseen_lines("SKILL.md", text)
    )
    for number, line in enumerate(lines, 1):
        for pattern, why in WHEN_LOADED:
            if found := pattern.search(line):
                report.problems.append(
                    f'SKILL.md line {number}: "{found[0]}" {why}; move it to '
                    "references/ or scripts/"
                )
    if not lines or lines[0] != "---" or "---" not in lines[1:]:
        report.problems.append(
            "SKILL.md: begins with front matter between two lines `---`"
        )
        return
    end = lines.index("---", 1)
    _check_keys(_front_matter(lines[1:end], report), folder, report)
    if not "".join(lines[end + 1 :]).strip():
        report.problems.append("SKILL.md: says nothing after the front matter")


def _prose(text: str) -> str:
    """Markdown without its code and comments, where a link is an example or nothing.
    Rough, and leaving out too much rather than too little: an unclosed fence or comment
    hides what follows it, and a line indented by four spaces is left out wherever it
    stands."""
    head, *comments = text.split("<!--")
    text = head + "".join(part.partition("-->")[2] for part in comments)
    kept: list[str] = []
    fence = ""
    for line in text.split("\n"):
        if fence:
            end = line.strip(" \t>")  # no list marker closes a fence
            if end.startswith(fence) and set(end) == {fence[0]}:
                fence = ""
        elif (mark := FENCE.match(line)) and not (mark[1][0] == "`" and "`" in mark[2]):
            fence = mark[1]
        elif not line.startswith(("    ", "\t")):
            kept.append(line)
    paragraphs = re.split(r"\n[ \t]*\n", "\n".join(kept))
    return "\n\n".join(CODE_SPAN.sub("", paragraph) for paragraph in paragraphs)


def _check_links(source: str, text: str, there: set[str], report: Report) -> None:
    """``there`` holds the files and folders of the skill that an agent is given."""
    prose = _prose(text)
    for found in (found for pattern in LINKS for found in pattern.findall(prose)):
        target = found.strip("<>")
        if SCHEME.match(target) and not target.lower().startswith("file:"):
            if target not in report.addresses:
                report.addresses.append(target)  # `data:` and the like
            continue
        path = unquote(target.split("#")[0])
        if not path:
            continue  # a place in the same file
        to = posixpath.normpath(posixpath.join(posixpath.dirname(source), path))
        if OUTSIDE.match(path) or to.split("/")[0] == "..":
            report.problems.append(
                f"{source}: the link to {target} leads out of the skill; name such a "
                "path in plain words"
            )
        elif to != "." and to not in there:  # "." is the skill's own folder
            # `[AG](N)` is no file's name: only what looks like one is missed.
            suffix = re.search(r"\.[A-Za-z][A-Za-z0-9]{0,7}$", to)
            if suffix or to.split("/")[0] in NAMED_FOLDERS:
                test = to.startswith("tests/")
                hidden = " (an agent is not given tests/)" if test else ""
                report.problems.append(
                    f"{source}: the link to {target} finds nothing{hidden}; add the "
                    "file, mend the path, or write it in plain words"
                )


def _is_text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _task_problems(tasks: list[Any]) -> Iterator[str]:
    seen: set[str] = set()
    for number, task in enumerate(tasks, 1):
        where = f"task {number}"
        if not isinstance(task, dict):
            yield f"{where} is not an object"
            continue
        required = {"id", "prompt", "use", "expect"}
        if not required <= task.keys() <= required | {"given"}:
            yield f"{where} has `id`, `prompt`, `use`, `expect` and may have `given`"
            continue
        name = task["id"]
        if not isinstance(name, str) or not NAME.fullmatch(name):
            yield f"{where}: `id` is lower case letters, digits and single hyphens"
        elif name in seen:
            yield f"{where}: the `id` {name!r} is used twice"
        else:
            seen.add(name)
        if not _is_text(task["prompt"]):
            yield f"{where}: `prompt` is the text a person would send"
        if "given" in task and not _is_text(task["given"]):
            yield f"{where}: `given` says what the task starts from"
        if not isinstance(task["use"], bool):
            yield f"{where}: `use` is true or false"
        expect = task["expect"]
        if not (isinstance(expect, list) and expect and all(map(_is_text, expect))):
            yield f"{where}: `expect` lists what a good answer has"


def _check_tasks(text: str, report: Report) -> None:
    try:
        document = json.loads(text)
    except (ValueError, RecursionError) as error:  # the second: nested very deeply
        report.problems.append(f"{TASKS}: is not JSON that can be read: {error}")
        return
    if not (
        isinstance(document, dict)
        and document.keys() == {"tasks"}
        and isinstance(document["tasks"], list)
    ):
        report.problems.append(f'{TASKS}: holds {{"tasks": [...]}} and nothing else')
        return
    tasks = document["tasks"]
    report.problems.extend(f"{TASKS}: {problem}" for problem in _task_problems(tasks))
    for use, least, what in (
        (True, 2, "two tasks that should use the skill"),
        (False, 1, "one task that is close to it and should not use it"),
    ):
        if sum(isinstance(t, dict) and t.get("use") is use for t in tasks) < least:
            report.problems.append(f"{TASKS}: needs at least {what}")


def _program(path: str, data: bytes) -> str:
    """Why a file is clearly a program, or nothing."""
    if PurePosixPath(path).suffix.lower() in PROGRAM_SUFFIXES:
        return "has the suffix of a program"
    return "begins with `#!`" if data.startswith(b"#!") else ""


def check_skill(folder: Path) -> Report:
    folder = Path(os.path.abspath(folder))  # does not follow a link, unlike resolve()
    report = Report(folder.name)
    if folder.is_symlink():
        report.problems.append("the skill's folder is a symbolic link")
        return report
    report.files = list(_walk(folder, report))
    report.problems.extend(_twins(report.files))
    if folder.resolve().parent == SKILLS.resolve():
        report.problems.extend(  # collect_notices.py would count it as Studio's own
            f"{path}: a skill of Studio's has no licence of its own yet; remove it"
            for path in report.files
            if PurePosixPath(path).stem.lower() in LICENCES
        )
    texts: dict[str, str] = {}
    addresses: set[str] = set()
    for path in report.files:
        data = (folder / path).read_bytes()
        try:
            text = None if b"\0" in data else data.decode("utf-8")
        except UnicodeDecodeError:
            text = None
        if text is None:
            if path.endswith(".md"):
                report.problems.append(f"{path}: is not UTF-8 text")
            if len(data) > MAX_BINARY:
                report.problems.append(
                    f"{path}: a file that is not text has at most {MAX_BINARY} bytes"
                )
        else:
            texts[path] = text.replace("\r\n", "\n")
            addresses.update(found.rstrip(".,;:") for found in ADDRESS.findall(text))
        why = _program(path, data)
        if why and not path.startswith("scripts/"):
            report.problems.append(f"{path}: {why}; programs belong in scripts/")
        plain = (
            path == "LICENSE" or PurePosixPath(path).suffix.lower() in PLAIN_SUFFIXES
        )
        if why or text is None or not plain:
            report.to_read.append(path)
    report.addresses = sorted(addresses)

    skill = texts.get("SKILL.md")
    if "SKILL.md" not in report.files:
        report.problems.append("has no SKILL.md (written exactly so)")
    elif skill is not None:
        _check_skill_md(skill, folder.name, report)
        written = unquote(skill)  # a link may write `a%20b.md`
        for path in report.files:
            alone = rf"(?<![\w.-]){re.escape(path)}(?![\w-]|\.\w)"  # not part of more
            if path.split("/")[0] in NAMED_FOLDERS and not re.search(alone, written):
                report.problems.append(
                    f"{path}: SKILL.md does not name it; write its path there, or "
                    "remove the file"
                )
    given = [path.split("/") for path in report.files if not path.startswith("tests/")]
    there = {"/".join(parts[: end + 1]) for parts in given for end in range(len(parts))}
    for path, text in texts.items():
        if path != "SKILL.md":
            report.unseen.extend(_unseen_lines(path, text))
        if path.endswith(".md") and not path.startswith("tests/"):
            _check_links(path, text, there, report)

    for path in report.files:
        if path.startswith("tests/") and path != TASKS:
            report.problems.append(f"{path}: tests/ holds tasks.json and nothing else")
    if TASKS not in report.files:
        report.problems.append(f"has no test tasks ({TASKS})")
    elif TASKS in texts:
        _check_tasks(texts[TASKS], report)
    else:
        report.problems.append(f"{TASKS}: is not UTF-8 text")
    return report


def check(folder: Path) -> list[Report]:
    """``folder`` is one skill, or holds one folder for each skill."""
    if (folder / "SKILL.md").is_file():
        return [check_skill(folder)]
    reports: list[Report] = []
    loose = Report(Path(os.path.abspath(folder)).name)
    for entry in sorted(folder.iterdir()):
        if entry.name in IGNORED or entry.name == "README.md":
            continue
        if entry.is_dir() or entry.is_symlink():
            reports.append(check_skill(entry))
        else:
            loose.problems.append(f"{entry.name}: is not in a skill's folder")
    if not reports:
        loose.problems.append("holds no skill")
    return [*reports, loose] if loose.problems else reports


def _shown(text: str) -> str:
    """A name from a skill as it is safe to print: no code that a terminal would obey."""
    return text if text.isprintable() else ascii(text)


def main(arguments: list[str]) -> int:
    folders = [Path(argument) for argument in arguments] or [SKILLS]
    missing = [str(folder) for folder in folders if not folder.is_dir()]
    if missing:
        print(f"not a folder: {', '.join(missing)}", file=sys.stderr)
        return 2
    reports = [report for folder in folders for report in check(folder)]
    for report in reports:
        print(f"{_shown(report.name)}: {len(report.files)} files")
        for label, lines in (
            ("problem", report.problems),
            ("to read or judge yourself", report.to_read),
            ("address named", report.addresses),
            ("not refused", report.unseen),
        ):
            for line in lines:
                print(f"  {label}: {_shown(line)}")
    count = sum(len(report.problems) for report in reports)
    print(f"{count} problem(s)." if count else "The conventions are met.")
    print(
        "This checks the form only. It does not say that a skill is safe: read SKILL.md, "
        "every program and every address before you use one from somebody else."
    )
    return 1 if count else 0


if __name__ == "__main__":
    if isinstance(sys.stdout, io.TextIOWrapper):
        sys.stdout.reconfigure(errors="backslashreplace")  # a Windows console
    sys.exit(main(sys.argv[1:]))
