"""The skills of this repository and the validator that holds them to docs/agent/skills.md."""

import importlib
import json
import os
import re
import signal
import sqlite3
import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest

from isd_studio.workspace import datafiles, projectfile
from isd_studio.workspace.content import Content
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.registry import Registry
from isd_workspace_protocol import Actor

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / "src" / "isd_studio" / "skills"
TOUR = SKILLS / "isd-find-project-data-and-results"


def _load() -> Any:
    sys.path.insert(0, str(ROOT / "packaging"))
    try:
        return importlib.import_module("check_skills")
    finally:
        sys.path.remove(str(ROOT / "packaging"))


checker = _load()

FRONT = [
    "name: demo",
    "description: Does a small thing. Use when somebody asks for the small thing.",
    "metadata:",
    '  version: "1.0.0"',
]
BODY = "# Demo\n\nDo the small thing.\n"


def task(name: str, should: bool, /, **changes: Any) -> dict[str, Any]:
    usual = {"id": name, "prompt": "Please.", "use": should, "expect": ["It is done"]}
    return {**usual, **changes}


TASKS = [task("one", True), task("two", True), task("three", False)]


def skill_md(front: list[str] = FRONT, body: str = BODY) -> str:
    return "\n".join(["---", *front, "---", "", body])


def make(
    folder: Path,
    text: str | bytes | None = None,
    files: dict[str, str | bytes] | None = None,
    tasks: Any = None,
) -> Path:
    """A skill that meets the conventions, except for what is asked otherwise."""
    contents: dict[str, str | bytes] = {
        "SKILL.md": skill_md() if text is None else text,
        "tests/tasks.json": json.dumps({"tasks": TASKS})
        if tasks is None
        else tasks
        if isinstance(tasks, str)
        else json.dumps({"tasks": tasks}),
        **(files or {}),
    }
    for name, content in contents.items():
        path = folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        data = content if isinstance(content, bytes) else content.encode("utf-8")
        path.write_bytes(data)
    return folder


def problems(folder: Path) -> list[str]:
    found: list[str] = checker.check_skill(folder).problems
    return found


def assert_found(folder: Path, expected: str) -> None:
    found = problems(folder)
    assert any(expected in problem for problem in found), found


# The repository's skills ----------------------------------------------------------------


def test_the_skills_of_the_repository_meet_the_conventions() -> None:
    reports = checker.check(SKILLS)
    names = [report.name for report in reports]
    assert TOUR.name in names
    assert all(name.startswith("isd-") for name in names)  # Studio's own
    assert {report.name: report.problems for report in reports if report.problems} == {}


# What is allowed ------------------------------------------------------------------------


def test_the_skill_that_the_other_tests_start_from_passes(tmp_path: Path) -> None:
    assert problems(make(tmp_path / "demo")) == []


@pytest.mark.parametrize(
    "body",
    [
        "Write `@name` for a reference, or mail a.person@example.org.\n",
        "Use `!=` in the test, wow! It costs $ 5 and `$HOME` stays.\n",
        "```sh\ngrep -c '>' file.fasta\n```\n",
        "See [a page](https://example.org/a) and [below](#demo).\n",
        "An example: `[x](missing.md)`\n\n```md\n[y](also-missing.md)\n```\n",
        "~~~\n[y](missing.md)\n~~~\n",
        "1. ```sh\n   echo '[y](missing.md)'\n   ```\n\n2. Done.\n",
        "> ```\n> [y](../out.md)\n> ```\n",
        "```md\n- ```\n[y](missing.md)\n```\n",
        "````md\n```\n[y](missing.md)\n```\n````\n",
        "Known[^1].\n\n[^1]: Smith J. (2020). A study.\n",
        "[Note]: this is a remark.\n\n[1]: J.Smith et al. wrote it.\n",
        "<!-- [x](old.md) -->\n\n<!-- not closed [x](older.md)\n",
        "Text.\n\n    [x](missing.md)\n",
        "The motif [AG](N), [Mg2+](mM/min), [AUG](start codon), [RNA](~10 nM).\n",
        "[a ref](isd://abc/dataset/1) and <isd://abc/dataset/1>.\n",
        "\U0001f469\u200d\U0001f52c \u2764\ufe0f\u200d\U0001f525 \u2714\ufe0f 1\ufe0f\u20e3\n",
        "\u0645\u06cc\u200c\u0631\u0648\u0645 \u0915\u094d\u200d\u0937\n",
        "```python\nx = a @ b\n```\n",
    ],
)
def test_ordinary_text_is_allowed(tmp_path: Path, body: str) -> None:
    assert problems(make(tmp_path / "demo", skill_md(body="# Demo\n\n" + body))) == []


def test_files_that_are_named_are_allowed(tmp_path: Path) -> None:
    body = (
        "[a](references/a%20b.md#part) [picture](<assets/p.png> 'small')\n\n"
        "[more]: references/more.md\n\nSee [the scripts](scripts/) and run one:\n\n"
        "```sh\npython scripts/run.py x\n```\n\nThen `./scripts/two.py`.\n"
    )
    folder = make(
        tmp_path / "demo",
        skill_md(body=body),
        {
            "references/a b.md": "See [the script](../scripts/run.py).\n",
            "references/more.md": "More.\n",
            "scripts/run.py": "#!/usr/bin/env python3\nprint(1)\n",
            "scripts/two.py": "print(2)\n",
            "assets/p.png": b"\x89PNG\0" + b"1" * 100,
            "LICENSE": "Words.\n",
            ".DS_Store": b"\0",
        },
    )
    assert problems(folder) == []


def test_windows_line_endings_and_quoted_values_are_read(tmp_path: Path) -> None:
    front = [
        "name: 'demo'",
        'description: "Does this: the thing \U0001f469\u200d\U0001f52c. Use when asked."',
        "license: Apache-2.0",
        "compatibility: Needs nothing.",
        "metadata:",
        "  version: '1.20.3'",
        "  author: somebody",
    ]
    text = skill_md(front).replace("\n", "\r\n")
    assert problems(make(tmp_path / "demo", text)) == []


# Front matter ---------------------------------------------------------------------------


def front(*replaced: str, drop: str = "") -> list[str]:
    kept = [line for line in FRONT if not (drop and line.startswith(drop))]
    return [*kept, *replaced]


def renamed(name: str) -> list[str]:
    return [f"name: {name}", *FRONT[1:]]


def described(value: str) -> list[str]:
    return [FRONT[0], f"description: {value}", *FRONT[2:]]


@pytest.mark.parametrize(
    ("lines", "expected"),
    [
        (front(drop="name"), "has no `name`"),
        (front(drop="description"), "has no `description`"),
        (renamed("other"), "`name` is 'other' and the folder is 'demo'"),
        (renamed("Demo"), "lower case letters"),
        (renamed("de--mo"), "lower case letters"),
        (renamed("demo-"), "lower case letters"),
        (described("x" * 1025), "`description` has more than 1024"),
        (front("compatibility: " + "x" * 501), "`compatibility` has more than 500"),
        (described(""), "`description` has no value"),
        (described("Does this: that."), "needs quotes, because it contains `: `"),
        (described("Does this #1."), "needs quotes, because it contains ` #`"),
        (described("Ends with:"), "needs quotes, because it ends with `:`"),
        (described("[a list]"), "needs quotes, because it begins with `[`"),
        (described(">"), "needs quotes, because it begins with `>`"),
        (described("|"), "needs quotes, because it begins with `|`"),
        (described("&a text"), "needs quotes, because it begins with `&`"),
        (described("*a"), "needs quotes, because it begins with `*`"),
        (described("true"), "needs quotes, because it is the word `true`"),
        (described("12"), "needs quotes, because it begins with `1`"),
        (described("<<"), "needs quotes, because it is the word `<<`"),
        (described('"open'), "one quoted string"),
        (described('"a" b "c"'), "one quoted string"),
        (described("'it's'"), "one quoted string"),
        (described('"a\\n"'), "backslash"),
        (described("a\tb"), "cannot be seen"),
        (described("a\u2028b"), "cannot be seen"),
        (front(drop="  version"), "has no `version`"),
        (front(drop="metadata")[:-1], "has no `version`"),
        ([*FRONT[:3], '  version: "1.0"'], "three numbers"),
        ([*FRONT[:3], "  version: 1.0.0"], "needs quotes, because it begins with `1`"),
        ([*FRONT, "  on: something"], "`on` needs quotes, because it is the word"),
        ([*FRONT[:2], "metadata: {}"], "stands alone"),
        (front("name: demo"), "`name` is set twice"),
        (front('  version: "1.0.1"'), "`version` is set twice"),
        (front("# a comment"), "one `key: value`"),
        (front(""), "one `key: value`"),
        (front("description:no space"), "one `key: value`"),
        (front("  - item"), "one `key: value`"),
        (front("    deeper: x"), "one `key: value`"),
        (front("license: MIT", "  owner: me"), "one `key: value`"),
    ],
)
def test_front_matter_that_is_refused(
    tmp_path: Path, lines: list[str], expected: str
) -> None:
    assert_found(make(tmp_path / "demo", skill_md(lines)), expected)


def test_a_name_has_at_most_64_characters(tmp_path: Path) -> None:
    for length, expected in ((64, False), (65, True)):
        name = "a" * length
        folder = make(tmp_path / name, skill_md(renamed(name)))
        assert bool(problems(folder)) is expected


@pytest.mark.parametrize(
    "key",
    [
        "allowed-tools",
        "disallowed-tools",
        "hooks",
        "model",
        "context",
        "agent",
        "user-invocable",
        "disable-model-invocation",
        "arguments",
        "shell",
        "anything-else",
    ],
)
def test_a_key_that_is_not_listed_is_refused(tmp_path: Path, key: str) -> None:
    folder = make(tmp_path / "demo", skill_md(front(f"{key}: Bash")))
    assert_found(folder, f"`{key}` is not a key a skill may set")


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (BODY, "between two lines"),
        ("---\nname: demo\n", "between two lines"),
        ("\n" + skill_md(), "between two lines"),
        ("\ufeff" + skill_md(), "byte order mark"),
        (skill_md(body=""), "says nothing"),
        (skill_md(body="a\rb\n"), "U+000D cannot be seen"),
        (skill_md(body="x\n" * 494), "has 501 lines"),
        (b"---\n\xff\n", "SKILL.md: is not UTF-8 text"),
        (b"---\n\0\n", "SKILL.md: is not UTF-8 text"),
    ],
)
def test_a_file_that_is_refused(
    tmp_path: Path, text: str | bytes, expected: str
) -> None:
    assert_found(make(tmp_path / "demo", text), expected)


def test_a_skill_of_studios_has_no_licence_of_its_own(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    files: dict[str, str | bytes] = {"LICENSE": "Words.\n"}
    folder = make(tmp_path / "demo", files=files)
    assert problems(folder) == []  # another's skill may have one
    monkeypatch.setattr(checker, "SKILLS", tmp_path)
    assert_found(folder, "LICENSE: a skill of Studio's has no licence of its own")


def test_skill_md_has_fewer_than_500_lines(tmp_path: Path) -> None:
    around = len(skill_md(body="").splitlines())
    for lines, expected in ((499, False), (500, True)):
        text = skill_md(body="x\n" * (lines - around))
        assert len(text.splitlines()) == lines
        folder = make(tmp_path / str(lines) / "demo", text)
        assert bool(problems(folder)) is expected


# What a runtime would do at load --------------------------------------------------------


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ("!`id`", '"!`" runs a command'),
        ("Now: !`id`", "runs a command"),
        ("```sh\necho !`id`\n```", "runs a command"),
        ("```!\nid\n```", '"```!" opens a block that is run'),
        ("  ````!\nid\n````", "opens a block that is run"),
        ("~~~ !\nid\n~~~", "opens a block that is run"),
        ("```\u00a0!\nid\n```", "opens a block that is run"),
        ("~```!\nid\n```", "opens a block that is run"),
        ("@/etc/hosts", '"@/etc/hosts" attaches the file'),
        ("Read @~/notes.txt first.", "attaches the file"),
        ('```sh\ncat @"a file"\n```', "attaches the file"),
        ("<!-- @notes.txt -->", "attaches the file"),
        (
            "@SQ\tSN:chr1",
            (
                '"@SQ" attaches the file of that name when the skill loads; '
                "move it to references/ or scripts/"
            ),
        ),
        ("Look at $ARGUMENTS.", '"$ARGUMENTS" is replaced'),
        (
            "awk '{print $1}'",
            (
                '"$1" is replaced when Claude Code loads the skill; '
                "move it to references/ or scripts/"
            ),
        ),
        ("Look at ${CLAUDE_SKILL_DIR}/x.", '"${CLAUDE_SKILL_DIR}" is replaced'),
        ("Look at ${user_config.KEY}.", '"${user_config.KEY}" is replaced'),
    ],
)
def test_text_that_acts_when_the_skill_loads_is_refused(
    tmp_path: Path, body: str, expected: str
) -> None:
    assert_found(make(tmp_path / "demo", skill_md(body=body + "\n")), expected)


def test_the_line_of_such_text_is_named(tmp_path: Path) -> None:
    folder = make(tmp_path / "demo", skill_md(body="one\n\n@two\n"))
    expected = (
        'SKILL.md line 10: "@two" attaches the file of that name when the skill loads; '
        "move it to references/ or scripts/"
    )
    assert problems(folder) == [expected]


def test_the_front_matter_is_searched_too(tmp_path: Path) -> None:
    folder = make(tmp_path / "demo", skill_md(described("Runs !`id` for you.")))
    assert_found(folder, "runs a command")


# Characters that cannot be seen ---------------------------------------------------------


@pytest.mark.parametrize(
    ("body", "code"),
    [
        ("\ufeff!`id`", "U+FEFF"),  # JavaScript counts it as a space, Python does not
        ("see \ufeff@/etc/hosts", "U+FEFF"),
        ("a\u200bb", "U+200B"),
        ("a\u200db", "U+200D"),  # a joiner between ASCII letters
        ("\u00e9\u200d!`id`", "U+200D"),
        ("\u00e9\u200d", "U+200D"),
        ("\u00e9\u200d\u00a0", "U+200D"),
        ("a \u202e b", "U+202E"),  # a direction override
        ("tag \U000e0041", "U+E0041"),
        ("own \ue000", "U+E000"),  # private use
        ("none \u0378", "U+0378"),  # unassigned
        ("bell \x07", "U+0007"),
        ("line \u2028 end", "U+2028"),
        ("page \u2029 end", "U+2029"),
        ("\u2714\ufe0f\ufe0f", "U+FE0F"),  # a row of variation selectors
        ("x\ufe0f", "U+FE0F"),  # one behind each letter can hide text
        ("\u4e2d\ufe0e", "U+FE0E"),
        ("\u2714\ufe01", "U+FE01"),
        ("\u4e2d\U000e0100", "U+E0100"),
        ("a \u3164 b", "U+3164"),  # a letter that shows as nothing
        ("a \u2800 b", "U+2800"),
    ],
)
def test_a_character_that_cannot_be_seen_is_refused(
    tmp_path: Path, body: str, code: str
) -> None:
    folder = make(tmp_path / "demo", skill_md(body=body + "\n"))
    assert_found(folder, f"SKILL.md line 8: {code} cannot be seen; remove it")


def test_in_other_files_such_characters_are_told_not_refused(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = make(
        tmp_path / "demo",
        skill_md(body="[a](references/a.md)\n"),
        {"references/a.md": "one\ntwo \u200b\u202e\n"},
    )
    report = checker.check_skill(folder)
    assert report.problems == []
    assert report.unseen == ["references/a.md line 2: U+200B, U+202E cannot be seen"]
    assert checker.main([str(folder)]) == 0
    assert "not refused: references/a.md line 2" in capsys.readouterr().out


# Files and links ------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("body", "files", "expected"),
    [
        ("[a](references/a.md)", {}, "finds nothing"),
        ("[a](references/A.md)", {"references/a.md": "a"}, "finds nothing"),
        ("[a](nowhere.md)", {}, "the link to nowhere.md finds nothing; add the file"),
        ("[a](references/nowhere)", {}, "finds nothing"),
        ("[a]: nowhere.md", {}, "finds nothing"),
        ('[a]: nowhere.md "Title"', {}, "finds nothing"),
        ("``` not `a` fence\n\n[a](nowhere.md)", {}, "finds nothing"),
        ("[t](tests/tasks.json)", {}, "finds nothing (an agent is not given tests/)"),
        ("[a](../other/SKILL.md)", {}, "leads out of the skill"),
        ("[a](references/../../x)", {}, "leads out of the skill"),
        ("[a](../x(1).md)", {}, "the link to ../x(1).md leads out"),
        ("[a](../x (t))", {}, "the link to ../x leads out"),
        ("[a](<../x y>)", {}, "leads out"),
        ("[a](%2e%2e/x.md)", {}, "leads out"),
        ("[a](file:///etc/hosts)", {}, "leads out"),
        ("[a](file:hosts)", {}, "leads out"),
        ("[a](/etc/hosts)", {}, "leads out"),
        ("[a](~/notes)", {}, "leads out"),
        ("[a](C:/notes)", {}, "leads out"),
        ("[a](\\\\server\\share)", {}, "leads out"),
        ("[x](a.md)[y](../z)", {}, "the link to ../z leads out"),
        ("1. ```sh\n   ls\n   ```\n\n[a](../x.md)", {}, "leads out"),
        ("- ~~~\n  ls\n  ~~~\n\n[a](../x.md)", {}, "leads out"),
        ("> ```\n> ls\n> ```\n\n[a](../x.md)", {}, "leads out"),
        ("x", {"references/a.md": "a"}, "references/a.md: SKILL.md does not name it"),
        ("x", {"scripts/a.py": "a"}, "scripts/a.py: SKILL.md does not name it"),
        ("x", {"assets/a.csv": "a"}, "assets/a.csv: SKILL.md does not name it"),
        ("scripts/a.py", {"scripts/a": "a", "scripts/a.py": "a"}, "scripts/a: SKILL"),
        ("myscripts/a.py", {"scripts/a.py": "a"}, "scripts/a.py: SKILL.md does not"),
        (
            "[a](references/a.md)",
            {"references/a.md": "[b](b.md)", "references/b.md": "b"},
            "references/b.md: SKILL.md does not name it",
        ),
        (
            "[a](references/a.md)",
            {"references/a.md": "[b](b.md)"},
            "references/a.md: the link to b.md finds nothing",
        ),
        ("x", {"notes.md": "a"}, "beside SKILL.md there is only a licence"),
        ("x", {"agents/openai.yaml": "a"}, "agents/: a skill has the folders"),
        ("x", {"tests/more.md": "a"}, "tests/ holds tasks.json and nothing else"),
        (
            "assets/big.bin",
            {"assets/big.bin": b"\0" * (100 * 1024 + 1)},
            "at most 102400 bytes",
        ),
        (
            "references/a.md",
            {"references/a.md": b"\xff"},
            "references/a.md: is not UTF-8 text",
        ),
    ],
)
def test_files_and_links_that_are_refused(
    tmp_path: Path, body: str, files: dict[str, str | bytes], expected: str
) -> None:
    folder = make(tmp_path / "demo", skill_md(body=body + "\n"), files)
    assert_found(folder, expected)


# Programs and names ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "content", "why"),
    [
        *[
            (f"assets/a{suffix}", "x\n", "has the suffix of a program")
            for suffix in (".py", ".R", ".jl", ".lua", ".php", ".pyw", ".nf", ".smk")
        ],
        ("references/a.ipynb", "{}", "has the suffix of a program"),
        ("assets/run", "#!/bin/sh\n", "begins with `#!`"),
        ("assets/run.txt", "#!/bin/sh\n", "begins with `#!`"),
    ],
)
def test_what_is_clearly_a_program_belongs_in_scripts(
    tmp_path: Path, name: str, content: str | bytes, why: str
) -> None:
    there = make(tmp_path / "a" / "demo", skill_md(body=name + "\n"), {name: content})
    assert_found(there, f"{name}: {why}; programs belong in scripts/")
    assert name in checker.check_skill(there).to_read
    moved = "scripts/" + name.split("/")[1]
    right = make(tmp_path / "b" / "demo", skill_md(body=moved + "\n"), {moved: content})
    assert problems(right) == []


def test_a_link_to_what_is_no_page_is_listed_as_well(tmp_path: Path) -> None:
    body = "[a](data:text/html,x) [b](https://a.org/x) [c](data:text/html,x)\n"
    report = checker.check_skill(make(tmp_path / "demo", skill_md(body=body)))
    assert report.problems == []
    assert report.addresses == ["https://a.org/x", "data:text/html,x"]


def test_what_is_no_plain_data_is_listed_to_be_read(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    files: dict[str, str | bytes] = {
        "assets/p.png": b"\x89PNG\0",
        "assets/style.css": "a {}\n",
        "assets/elf": b"\x7fELF\x02\0",
        "assets/broken.csv": b"a\0b",
        "assets/notes.txt": "n\n",
        "LICENSE": "Words.\n",
    }
    named = " ".join(name for name in files if name != "LICENSE")
    folder = make(tmp_path / "demo", skill_md(body=named + "\n"), files)
    report = checker.check_skill(folder)
    assert report.problems == []
    assert report.to_read == [
        "assets/broken.csv",
        "assets/elf",
        "assets/p.png",
        "assets/style.css",
    ]
    assert checker.main([str(folder)]) == 0
    assert "to read or judge yourself: assets/p.png" in capsys.readouterr().out


@pytest.mark.parametrize(
    "paths",
    [
        ["references/a.md", "references/A.md"],
        ["references/x/a.md", "references/X/b.md"],
        ["assets/\u00e9.csv", "assets/e\u0301.csv"],
    ],
)
def test_names_that_are_one_on_some_disks(paths: list[str]) -> None:
    [found] = checker._twins(["SKILL.md", *paths])
    assert "are one name on some disks and two on others" in found
    assert list(checker._twins(["SKILL.md", paths[0]])) == []


def test_a_skill_with_such_names_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Both names are written, and the walk is made to say both, so that the test is the
    # same on a disk that holds two files and on one that holds one.
    folder = make(
        tmp_path / "demo",
        skill_md(body="references/a.md references/A.md\n"),
        {"references/a.md": "a", "references/A.md": "a"},
    )
    said = ["SKILL.md", "references/A.md", "references/a.md", "tests/tasks.json"]
    monkeypatch.setattr(checker, "_walk", lambda *_: iter(said))
    [found] = problems(folder)
    assert "are one name on some disks" in found


def test_a_folder_without_skill_md(tmp_path: Path) -> None:
    folder = make(tmp_path / "demo")
    (folder / "SKILL.md").rename(folder / "skill.md")
    assert_found(folder, "has no SKILL.md")


def symlink(link: Path, target: Path) -> None:
    try:
        link.symlink_to(target, target_is_directory=target.is_dir())
    except OSError:
        pytest.skip("this system or account cannot make symbolic links")


def test_a_symbolic_link_is_refused(tmp_path: Path) -> None:
    folder = make(tmp_path / "demo")
    outside = tmp_path / "outside.md"
    outside.write_text("secret\n", encoding="utf-8")
    (folder / "references").mkdir()
    symlink(folder / "references" / "a.md", outside)
    assert_found(folder, "references/a.md: is a symbolic link")
    assert "references/a.md" not in checker.check_skill(folder).files


def test_a_skill_that_is_a_symbolic_link_is_refused(tmp_path: Path) -> None:
    make(tmp_path / "elsewhere" / "demo")
    symlink(tmp_path / "demo", tmp_path / "elsewhere" / "demo")
    assert problems(tmp_path / "demo") == ["the skill's folder is a symbolic link"]


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no named pipes")
def test_what_is_not_a_file_is_not_read(tmp_path: Path) -> None:
    if sys.platform != "win32":  # for mypy, which knows no such functions there
        folder = make(tmp_path / "demo")
        os.mkfifo(folder / "pipe")

        def waited(*_: object) -> None:
            raise AssertionError("the check waits for somebody to write into a pipe")

        before = signal.signal(signal.SIGALRM, waited)
        signal.alarm(20)
        try:
            assert_found(folder, "pipe: is not a file")
        finally:
            signal.alarm(0)
            signal.signal(signal.SIGALRM, before)


# Test tasks -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("tasks", "expected"),
    [
        ("{", "is not JSON that can be read"),
        # Refused for its depth or for what it is: some Pythons can read it.
        ("[" * 100_000 + "]" * 100_000, "tests/tasks.json: "),
        ("[]", "and nothing else"),
        ('{"tasks": [], "note": ""}', "and nothing else"),
        ('{"tasks": {}}', "and nothing else"),
        (TASKS[1:], "two tasks that should use the skill"),
        (TASKS[:2], "should not use it"),
        ([*TASKS, "text"], "task 4 is not an object"),
        ([*TASKS, {"id": "four"}], "task 4 has `id`"),
        ([*TASKS, task("four", True, extra=1)], "task 4 has `id`"),
        ([*TASKS, task("Four!", True)], "task 4: `id` is lower case"),
        ([*TASKS, task("one", True)], "'one' is used twice"),
        ([*TASKS, task("four", True, prompt=" ")], "`prompt` is the text"),
        ([*TASKS, task("four", True, given=3)], "`given` says"),
        ([*TASKS, task("four", True, use="yes")], "`use` is true or false"),
        ([*TASKS, task("four", True, expect=[])], "`expect` lists"),
        ([*TASKS, task("four", True, expect="done")], "`expect` lists"),
        ([*TASKS, task("four", True, expect=[""])], "`expect` lists"),
    ],
)
def test_test_tasks_that_are_refused(tmp_path: Path, tasks: Any, expected: str) -> None:
    assert_found(make(tmp_path / "demo", tasks=tasks), expected)


def test_a_skill_without_test_tasks(tmp_path: Path) -> None:
    folder = make(tmp_path / "demo")
    (folder / "tests" / "tasks.json").unlink()
    assert_found(folder, "has no test tasks")


def test_test_tasks_that_are_not_text(tmp_path: Path) -> None:
    folder = make(tmp_path / "demo")
    (folder / "tests" / "tasks.json").write_bytes(b"\xff")
    assert_found(folder, "tests/tasks.json: is not UTF-8 text")


# The command ----------------------------------------------------------------------------


def test_the_command_lists_what_to_read_and_does_not_say_safe(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    make(
        tmp_path / "all" / "demo",
        skill_md(body="[run](scripts/run.sh)\n\nAsk https://example.org/api.\n"),
        {"scripts/run.sh": "curl http://example.net/x\n"},
    )
    assert checker.main([str(tmp_path / "all")]) == 0
    out = capsys.readouterr().out
    assert "to read or judge yourself: scripts/run.sh" in out
    assert "address named: https://example.org/api\n" in out
    assert "address named: http://example.net/x\n" in out
    assert "does not say that a skill is safe" in out


def test_the_command_fails_on_a_problem_and_still_warns(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = make(tmp_path / "demo", skill_md(front("hooks: x")))
    assert checker.main([str(folder)]) == 1
    out = capsys.readouterr().out
    assert "problem: SKILL.md line 6: `hooks` is not a key" in out
    assert "does not say that a skill is safe" in out


def test_the_command_over_folders_that_hold_no_skill(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert checker.main([str(tmp_path / "missing")]) == 2
    empty = tmp_path / "empty"
    empty.mkdir()
    assert checker.main([str(empty)]) == 1
    assert "holds no skill" in capsys.readouterr().out
    (empty / "README.md").write_text("About.\n", encoding="utf-8")
    (empty / "stray.md").write_text("x\n", encoding="utf-8")
    assert checker.main([str(empty)]) == 1
    out = capsys.readouterr().out
    assert "stray.md: is not in a skill's folder" in out
    assert "README.md" not in out


@pytest.mark.parametrize("unit", ["a-", "a.", "`", "~", "](", "<a ", "[", "@a "])
def test_a_long_line_does_not_make_the_check_slow(tmp_path: Path, unit: str) -> None:
    folder = make(
        tmp_path / "demo", skill_md(body=unit * (200_000 // len(unit)) + "\n")
    )
    start = time.perf_counter()
    checker.check_skill(folder)
    # A pattern that grows with the square of the line takes a minute or more here.
    assert time.perf_counter() - start < 20


def test_a_name_cannot_write_codes_to_a_terminal() -> None:
    assert checker._shown("a\x1b[2Jb") == "'a\\x1b[2Jb'"
    assert checker._shown("é.md") == "é.md"


def test_the_command_as_a_program() -> None:
    done = subprocess.run(
        [sys.executable, str(ROOT / "packaging" / "check_skills.py")],
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 0, done.stdout + done.stderr


# The template says what Studio does ------------------------------------------------------


@pytest.fixture
def project(private_data_directory: Path, tmp_path: Path) -> Iterator[Path]:
    """A project folder with a dataset and an experiment, open as Studio holds it."""
    parent = tmp_path / "Projects"
    parent.mkdir()
    Registry(private_data_directory).set_migration_parent(parent)
    content = Content(Projects(private_data_directory))
    try:
        actor = Actor(kind="local")
        content.create_project("Demo", actor=actor)
        content.import_dataset(
            1,
            filename="pairs.csv",
            text="id,sequence\nr1,ACGU\n",
            actor=actor,
        )
        report = tmp_path / "report.json"
        report.write_text("{}", encoding="utf-8")
        content.save_experiment(
            1, 1, "first", [("report", "report", report)], actor=actor
        )
        yield parent / "Demo"
    finally:
        content.close()


def test_the_template_names_what_a_project_holds(project: Path) -> None:
    text = (TOUR / "SKILL.md").read_text(encoding="utf-8")
    written = json.loads((project / ".isd" / "project.json").read_text("utf-8"))
    assert {"name", "uuid", "format"} <= written.keys()
    assert f"format {projectfile.FORMAT}." in text
    [copy] = (project / "data").iterdir()
    assert re.fullmatch(r"1-.+\.csv", copy.name)
    header = copy.read_text(encoding="utf-8").splitlines()[0]
    assert header == ",".join(datafiles.COLUMNS) and f"`{header}`" in text


def test_the_template_names_the_tables_as_they_are(project: Path) -> None:
    text = (TOUR / "references" / "project-database.md").read_text(encoding="utf-8")
    tables = dict(re.findall(r"^\| `(\w+)` \| (`.+`) \|$", text, re.MULTILINE))
    assert set(tables) == {"datasets", "records", "experiments", "artifacts"}
    database = project / ".isd" / "studio.sqlite3"
    with closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as db:
        for table, columns in tables.items():
            there = [row[1] for row in db.execute(f"PRAGMA table_info({table})")]
            assert there == re.findall(r"`(\w+)`", columns), table


def test_the_template_reads_the_database_as_it_says(project: Path) -> None:
    text = (TOUR / "references" / "project-database.md").read_text(encoding="utf-8")
    [code] = re.findall(r"```python\n(.*?)```", text, re.DOTALL)
    database = project / ".isd" / "studio.sqlite3"
    before = database.stat()  # opening the file here would drop the owner's locks
    done = subprocess.run(
        [sys.executable, "-c", code],
        cwd=project,
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert "pairs.csv" in done.stdout and "report" in done.stdout
    after = database.stat()
    assert (after.st_size, after.st_mtime_ns) == (before.st_size, before.st_mtime_ns)
