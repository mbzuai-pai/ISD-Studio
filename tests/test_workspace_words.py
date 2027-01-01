"""The sentences a person reads about a project folder."""

import ast
import pickle
import re
import string
from pathlib import Path

import pytest

import isd_studio.workspace
from isd_studio.workspace import words
from isd_studio.workspace.words import (
    LIMIT_LABELS,
    SENTENCES,
    TO_ALLOW,
    WHY_NOT_ADDED,
    Notice,
    Said,
)

FIELDS = {
    "name": "Thesis",
    "folder": "/work/Thesis",
    "old": "/old/Thesis",
    "who": "open in another Studio",
    "why": "Because.",
    "project_id": 3,
    "file": "studio.sqlite3-wal.replaced-X",
    "sync": "Dropbox",
    "data_folder": "/home/me/data",
    "path": "/data/locks/1.lock",
    "data": "/home/me/.local/share/isd-studio",
    "experiment": 2,
    "dataset": 4,
    "artifact": "Figure",
    "job": 3,
    "status": "running",
    "pid": 41,
    "needed": "3 MB",
    "free": "1 MB",
    "run_id": "01JF6M3Z0000000000000000AB",
    "operation": "workspace.label",
    "label": "Figure-2",
    "was": "Figure-1",
    "thing": "dataset 7",
    "grant": "give the session that permission",
    "files": ".mcp.json",
    "count": 12,
    "cap": 8,
    "items": 1000,
    "ranges": 5000,
    "model": "10M-Alpha (revision f45fbee7)",
    "device": "cpu",
    "feature": 7,
    "sae": "Alpha-pairing",
    "jobs": "3, 4",
    "limit": 1000,
    "command": "01JZ8XK4M2T9Q7R3V5W6Y8A0BC",
    "words": '"Use the other dataset"',
    "sequences": "1 sequence",
    "records": "120 records",
    "does": "train a probe on dataset 7 (120 records) with 10M-Alpha",
    "place": "this computer's CPU",
}


@pytest.mark.parametrize("code", sorted(SENTENCES))
def test_every_sentence_is_whole_and_has_no_machine_words(code: str) -> None:
    named = {
        field
        for _, field, _, _ in string.Formatter().parse(SENTENCES[code])
        if field is not None
    }
    assert named <= set(FIELDS), code
    text = SENTENCES[code].format(**FIELDS)
    assert text.endswith(".") and "  " not in text
    plain = text.replace("sqlite3-wal", "")
    for variable in ("ISD_STUDIO_DATA_DIR", "ISD_STUDIO_PROJECTS_DIR"):
        plain = plain.replace(variable, "")  # names a person types
    assert "Errno" not in text and "_" not in plain


def test_the_limits_of_a_session_are_named_as_the_window_labels_them() -> None:
    page = Path(__file__).parents[1] / "docs/design/workspace-interaction.md"
    row = r"^\| `(read-only|ask|project|full)` \| ([^|]+?) \|"
    labels = dict(re.findall(row, page.read_text(encoding="utf-8"), re.MULTILINE))
    assert labels == LIMIT_LABELS
    for code, presets in {
        "full_not_allowed": ["full"],
        "full_not_in_force": ["full"],
        "full_warning": ["full"],
        "default_preset_not_tighter": ["project", "ask", "read-only"],
        "unused_read_only": ["read-only"],
    }.items():
        for preset in presets:
            assert labels[preset] in SENTENCES[code], (code, preset)
    every = " ".join([*SENTENCES.values(), *filter(None, TO_ALLOW.values())])
    assert not re.search(
        r"full access|project access|permission setting\b", every, re.IGNORECASE
    )


def codes_in(source: Path) -> set[str]:
    """The literals that reach ``say`` as a code, by where they stand."""
    takes_a_code = {
        "ProjectError",
        "ProjectTooNew",
        "ProjectFileError",
        "LockFileRefused",
        "FileLockRefused",
        "RunError",
        "UnknownRun",
        "Notice",
        "say",
        "MigrationError",
        "MigrationInProgress",
        "JobStillRunning",
        "ServiceRunning",
        "ProjectsFolderMissing",
        "ParentInsideData",
        "RegistryBusy",
    }
    found: set[str] = set()

    def literals(node: ast.expr) -> set[str]:
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return {node.value}
        if isinstance(node, ast.IfExp):
            return literals(node.body) | literals(node.orelse)
        return set()

    for node in ast.walk(ast.parse(source.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Call):
            called = getattr(node.func, "id", getattr(node.func, "attr", None))
            if called in takes_a_code and node.args:
                found |= literals(node.args[0])
            if called == "StoreReadOnly" and len(node.args) > 1:
                found |= literals(node.args[1])
            for keyword in node.keywords:
                if keyword.arg == "code":
                    found |= literals(keyword.value)
        elif isinstance(node, ast.Assign):
            if any(getattr(target, "id", None) == "code" for target in node.targets):
                found |= literals(node.value)
        elif isinstance(node, ast.FunctionDef) and node.name == "_what_to_say_about":
            for inner in ast.walk(node):
                if isinstance(inner, ast.Return) and inner.value is not None:
                    found |= literals(inner.value)
    return found


def test_every_code_the_workspace_raises_has_a_sentence() -> None:
    package = Path(isd_studio.workspace.__file__).parent
    used = set()
    for source in sorted(package.glob("*.py")):
        used |= codes_in(source)
    assert used and used - set(SENTENCES) == set()


def test_why_a_folder_was_not_added_is_a_sentence_for_every_reason() -> None:
    for why in WHY_NOT_ADDED.values():
        assert why.format(**FIELDS).endswith(".")


def test_a_process_number_is_told_only_for_this_computer() -> None:
    here = words.this_computer()
    assert words.who(41, here) == "open in another Studio on this computer (process 41)"
    assert words.who(41, "lab-server") == (
        "open in Studio on another computer (lab-server)"
    )
    assert words.who(None, None) == "open in another Studio"
    assert words.who(None, here) == "open in another Studio on this computer"


def test_an_error_carries_what_a_window_needs(tmp_path: Path) -> None:
    error = Said("folder_gone", folder=tmp_path / "Thesis", detail="ENOENT")
    assert (error.code, error.name, error.folder) == (
        "folder_gone",
        "Thesis",
        tmp_path / "Thesis",
    )
    assert error.detail == "ENOENT" and "ENOENT" not in str(error)


def test_a_warning_is_its_sentence_and_still_has_its_code(tmp_path: Path) -> None:
    notice = Notice("synced", folder=tmp_path, sync="Dropbox")
    assert notice.code == "synced" and notice.name == tmp_path.name
    assert isinstance(notice, str) and "Dropbox" in notice
    assert pickle.loads(pickle.dumps(notice)) == str(notice)


def test_the_warning_of_a_kept_log_sends_nobody_to_a_page_that_has_no_steps() -> None:
    """The steps are in the developer page, marked as the text for the Troubleshooting page,
    until the two things they ask for, opening a folder and removing a project from the
    list, are offered. The warning may name the section once it is on that page; until then
    it says what a person can do without it, and never to rename the file back."""
    heading = "Getting back what a close set aside"
    sentence = SENTENCES["log_kept"]
    user_page = Path(__file__).parents[1] / "docs/user/troubleshooting.md"
    if heading in sentence or "Troubleshooting" in sentence:
        assert f"### {heading}\n" in user_page.read_text(encoding="utf-8")
    assert "copy its whole folder" in sentence and "Do not rename it" in sentence
    page = Path(__file__).parents[1] / "docs/development/project-store.md"
    text = page.read_text(encoding="utf-8").split(f"### {heading}\n", 1)[1]
    steps = text.split("\n## ", 1)[0].split(
        "**Text for the Troubleshooting page.**", 1
    )[1]
    before_the_first_step = steps.split("\n1. ", 1)[0]
    assert "nothing was done since that time" in before_the_first_step
    assert "never to put in the project's place" in before_the_first_step
    assert "Command-Shift-period" in before_the_first_step
