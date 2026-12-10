"""A release tag builds what ``packaging/signers.json`` decides, and its draft release
holds exactly the tested installers.

``signed_release`` in that file is the switch: false makes a ``v*`` tag an unsigned
release, true makes it a signed build that must carry the pinned signers. A manual run
with **sign** is signed either way. The release job's files and notes are prepared by
``packaging/release_files.py``.
"""

import hashlib
import importlib
import io
import json
import re
import sys
from collections.abc import Callable, Mapping
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[1]
PACKAGING = ROOT / "packaging"
WORKFLOW = ROOT / ".github/workflows/desktop-packaging.yml"


def load(name: str) -> ModuleType:
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module(name)
    finally:
        sys.path.remove(str(PACKAGING))


mode = load("release_mode")
check = load("check_signature")
files = load("release_files")

TAG = "refs/tags/v1.0.0"
OFF = {"signed_release": False, "apple_team_id": "", "windows_subject": ""}
ON = {**OFF, "signed_release": True}
PINNED_ON = {
    "signed_release": True,
    "apple_team_id": "ABCDE12345",
    "windows_subject": "CN=Example Org",
}

# --- The switch -------------------------------------------------------------------------


def test_the_repository_ships_unsigned_releases() -> None:
    signers = json.loads((PACKAGING / "signers.json").read_text(encoding="utf-8"))
    assert signers["signed_release"] is False
    assert mode.decide("push", TAG, False, signers) == mode.UNSIGNED_RELEASE


@pytest.mark.parametrize(
    ("event", "ref", "sign", "signers", "expected"),
    [
        ("push", TAG, False, OFF, "unsigned-release"),
        ("push", "refs/tags/v1.0.0-rc.1", False, OFF, "unsigned-release"),
        ("push", TAG, False, ON, "signed"),
        ("workflow_dispatch", "refs/heads/main", True, OFF, "signed"),
        ("workflow_dispatch", "refs/heads/main", True, ON, "signed"),
        ("workflow_dispatch", TAG, False, ON, "unsigned"),
        ("workflow_dispatch", "refs/heads/main", False, ON, "unsigned"),
        ("pull_request", "refs/pull/1/merge", False, ON, "unsigned"),
        ("pull_request", "refs/pull/1/merge", True, ON, "unsigned"),
        ("push", "refs/heads/main", False, ON, "unsigned"),
        ("push", "refs/tags/rehearsal-v1.0.0", False, ON, "unsigned"),
    ],
)
def test_the_mode_follows_the_event_and_the_switch(
    event: str, ref: str, sign: bool, signers: dict[str, object], expected: str
) -> None:
    assert mode.decide(event, ref, sign, signers) == expected


@pytest.mark.parametrize("value", ["false", 0, None])
def test_the_switch_must_be_a_boolean(value: object) -> None:
    with pytest.raises(TypeError, match="must be true or false"):
        mode.decide("push", TAG, False, {**OFF, "signed_release": value})
    with pytest.raises(TypeError, match="must be true or false"):
        mode.decide("pull_request", "refs/pull/1/merge", False, {"apple_team_id": ""})


def test_only_a_pushed_v_tag_drafts_a_release() -> None:
    assert mode.is_release("push", TAG)
    assert not mode.is_release("workflow_dispatch", TAG)
    assert not mode.is_release("push", "refs/heads/v1")
    assert not mode.is_release("push", "refs/tags/rehearsal-v1.0.0")


def test_the_decision_is_written_for_later_jobs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    output = tmp_path / "output"
    monkeypatch.setenv("GITHUB_EVENT_NAME", "push")
    monkeypatch.setenv("GITHUB_REF", TAG)
    monkeypatch.delenv("ISD_SIGN_REQUESTED", raising=False)
    assert mode.main(["--output", str(output)]) == 0
    assert output.read_text() == "mode=unsigned-release\nsign=false\nrelease=true\n"
    shown = capsys.readouterr().out
    assert "Unsigned release: v1.0.0" in shown and "signed_release: false" in shown
    monkeypatch.setenv("GITHUB_EVENT_NAME", "workflow_dispatch")
    monkeypatch.setenv("GITHUB_REF", "refs/heads/main")
    monkeypatch.setenv("ISD_SIGN_REQUESTED", "true")
    assert mode.main(["--output", str(output)]) == 0
    assert output.read_text().endswith("mode=signed\nsign=true\nrelease=false\n")


@pytest.mark.parametrize(
    ("content", "shown"),
    [
        (None, "No such file"),
        ("{not json", "Expecting property name"),
        ("[]", "must hold a JSON object"),
        ('{"signed_release": "false"}', "must be true or false"),
    ],
    ids=["missing", "malformed", "not-an-object", "not-a-boolean"],
)
def test_a_missing_or_malformed_signers_file_fails_cleanly(
    content: str | None,
    shown: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    signers = tmp_path / "signers.json"
    if content is not None:
        signers.write_text(content)
    output = tmp_path / "output"
    monkeypatch.setenv("GITHUB_EVENT_NAME", "push")
    monkeypatch.setenv("GITHUB_REF", TAG)
    assert mode.main(["--signers", str(signers), "--output", str(output)]) == 1
    printed = capsys.readouterr().out
    assert printed.startswith("::error::Cannot decide the build mode from ")
    assert shown in printed and "Traceback" not in printed
    assert not output.exists()


# --- The signature check in each mode ---------------------------------------------------

ADHOC = check.parse_codesign(
    "Format=app bundle with Mach-O thin (arm64)\n"
    "CodeDirectory v=20400 size=1 flags=0x2(adhoc) hashes=1+2 location=embedded\n"
    "Signature=adhoc\nTeamIdentifier=not set\n",
    verified=True,
)
DEVELOPER_ID = check.parse_codesign(
    "CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+2 location=embedded\n"
    "Authority=Developer ID Application: Example Org (ABCDE12345)\n"
    "TeamIdentifier=ABCDE12345\n",
    verified=True,
)
NOT_SIGNED = check.Signature(valid=False, signer=None, detail="NotSigned")
SUBJECT = check.Signature(valid=True, signer="CN=Example Org")


def run(
    system: str, signers: dict[str, object], signatures: dict[str, object]
) -> tuple[list[str], list[str]]:
    """The signature check of a v1.0.0 tag build, in the mode the switch decides."""
    decided = mode.decide("push", TAG, False, signers)
    found: tuple[list[str], list[str]] = check.problems(
        system, signers, decided, signatures
    )
    return found


def test_switch_on_with_empty_pins_still_fails() -> None:
    found, _ = run("macOS", ON, {"app": DEVELOPER_ID})
    assert "apple_team_id in signers.json is empty" in found[0]
    found, _ = run("Windows", ON, {"app.exe": SUBJECT})
    assert "windows_subject in signers.json is empty" in found[0]


def test_switch_on_with_pins_needs_the_pinned_signers() -> None:
    assert run("macOS", PINNED_ON, {"app": DEVELOPER_ID})[0] == []
    assert run("Windows", PINNED_ON, {"app.exe": SUBJECT})[0] == []
    assert "Team ID not set" in run("macOS", PINNED_ON, {"app": ADHOC})[0][0]
    assert "not valid" in run("Windows", PINNED_ON, {"app.exe": NOT_SIGNED})[0][0]


@pytest.mark.parametrize(
    ("system", "signatures"),
    [("macOS", {"app": ADHOC}), ("Windows", {"app.exe": NOT_SIGNED}), ("Linux", {})],
)
def test_switch_off_on_a_tag_passes_as_unsigned(
    system: str, signatures: dict[str, object]
) -> None:
    found, passed = run(system, OFF, signatures)
    assert found == []
    assert passed[0].startswith("unsigned release: signers.json records")
    assert "signed_release: false" in passed[0]
    assert all("unsigned" in line for line in passed)


def test_switch_off_ignores_the_pins() -> None:
    off_but_pinned = {**PINNED_ON, "signed_release": False}
    assert run("macOS", off_but_pinned, {"app": ADHOC})[0] == []


@pytest.mark.parametrize(
    ("system", "signatures"),
    [("macOS", {"app": DEVELOPER_ID}), ("Windows", {"app.exe": SUBJECT})],
)
def test_a_signed_file_in_an_unsigned_release_fails(
    system: str, signatures: dict[str, object]
) -> None:
    found, _ = run(system, OFF, signatures)
    assert len(found) == 1 and "in an unsigned build" in found[0]


def test_a_broken_ad_hoc_seal_fails_an_unsigned_release() -> None:
    broken = check.Signature(valid=False, signer=None, detail="a sealed file changed")
    assert "ad hoc seal is not valid" in run("macOS", OFF, {"app": broken})[0][0]


@pytest.mark.parametrize("value", ["", "release", "true"])
def test_an_unknown_mode_fails(value: str) -> None:
    found, passed = check.problems("Linux", OFF, value, {})
    assert "unknown build mode" in found[0] and passed == []


def test_the_check_reads_the_mode_from_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    signers = tmp_path / "signers.json"
    signers.write_text(json.dumps(OFF))
    monkeypatch.setattr(check.sys, "platform", "linux")
    monkeypatch.setenv("ISD_BUILD_MODE", "unsigned-release")
    check.main(["--signers", str(signers)])
    assert "PASS: unsigned release" in capsys.readouterr().out
    monkeypatch.delenv("ISD_BUILD_MODE")
    with pytest.raises(SystemExit, match="unknown build mode"):
        check.main(["--signers", str(signers)])


# --- The draft release's files and notes ------------------------------------------------


def installers(directory: Path, version: str = "1.0.0") -> None:
    directory.mkdir(exist_ok=True)
    for name in files.expected_installers(version):
        (directory / name).write_bytes(name.encode())


def test_prepare_names_the_files_as_users_download_them(tmp_path: Path) -> None:
    installers(tmp_path)
    attached = files.prepare(tmp_path, "1.0.0")
    assert [path.name for path in attached] == [
        "ISD.Studio_1.0.0_amd64.deb",
        "ISD.Studio_1.0.0_aarch64.dmg",
        "ISD.Studio_1.0.0_x64-setup.exe",
        "SHA256SUMS.txt",
    ]
    assert sorted(path.name for path in tmp_path.iterdir()) == sorted(
        path.name for path in attached
    )
    lines = (tmp_path / "SHA256SUMS.txt").read_bytes().decode().splitlines()
    for line, path in zip(lines, attached[:3], strict=True):
        assert line == f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}"
    assert b"\r" not in (tmp_path / "SHA256SUMS.txt").read_bytes()


def test_prepare_names_a_pre_release_too(tmp_path: Path) -> None:
    installers(tmp_path, "1.0.0-rc.1")
    attached = files.prepare(tmp_path, "1.0.0-rc.1")
    assert attached[1].name == "ISD.Studio_1.0.0-rc.1_aarch64.dmg"


@pytest.mark.parametrize("change", ["missing", "extra", "other-version"])
def test_prepare_refuses_anything_but_the_three_installers(
    tmp_path: Path, change: str
) -> None:
    installers(tmp_path)
    if change == "missing":
        (tmp_path / "ISD Studio_1.0.0_amd64.deb").unlink()
    elif change == "extra":
        (tmp_path / "notes.txt").write_text("x")
    with pytest.raises(SystemExit, match="Expected exactly"):
        files.prepare(tmp_path, "1.0.1" if change == "other-version" else "1.0.0")
    assert not (tmp_path / "SHA256SUMS.txt").exists()


CHANGELOG = """# Changelog

Intro.

## 1.0.01 (not this one)

Wrong.

## 1.0.0 (2026-12-20)

> See the [checklist](docs/development/release-checklist.md) and
> [#72](https://github.com/example/repo/pull/72), [above](#changelog), [mail](mailto:a@b.c).

### What 1.0 includes

- Item.

## 0.5.0

Old.
"""
DRAFT = """# Changelog

## 1.0.0 (draft, not released)

> **Before release.** This entry is a draft. Date it.

### What 1.0 includes

- Item.
"""
REPO = "example/repo"


def unsigned(changelog: str, version: str) -> str:
    text: str = files.notes(
        changelog, version, f"v{version}", REPO, mode.UNSIGNED_RELEASE
    )
    return text


def test_the_entry_for_the_version_is_found() -> None:
    entry = files.changelog_entry(CHANGELOG, "1.0.0")
    assert entry is not None
    label, body = entry
    assert label == "(2026-12-20)"
    assert body.startswith("> See the") and body.endswith("- Item.")
    assert "Wrong." not in body and "Old." not in body
    assert files.changelog_entry(CHANGELOG, "1.0.0-rc.1") is None
    assert files.changelog_entry(CHANGELOG, "1.0") is None
    assert files.changelog_entry(CHANGELOG, "0.5.0") == ("", "Old.")


def test_the_notes_say_unsigned_and_link_at_the_tag() -> None:
    first, rest = unsigned(CHANGELOG, "1.0.0").split("\n\n", 1)
    assert "**These installers are not code-signed.**" in first
    assert (
        "(https://github.com/example/repo/blob/v1.0.0/docs/user/install.md"
        "#desktop-app)" in first
    )
    assert "`SHA256SUMS.txt`" in first
    blob = "https://github.com/example/repo/blob/v1.0.0"
    assert f"[checklist]({blob}/docs/development/release-checklist.md)" in rest
    assert "[#72](https://github.com/example/repo/pull/72)" in rest
    assert f"[above]({blob}/CHANGELOG.md#changelog)" in rest
    assert "[mail](mailto:a@b.c)" in rest
    assert "### What 1.0 includes" in rest and "## 1.0.0" not in rest


@pytest.mark.parametrize(
    ("changelog", "named"),
    [
        (DRAFT, ['"(draft, not released)" from its heading', '"Before release" note']),
        (DRAFT.replace("(draft, not released)", "(2026-12-20)"), ['"Before release"']),
        (
            DRAFT.replace("> **Before release.** This entry is a draft. Date it.", ""),
            ['"(draft, not released)" from its heading'],
        ),
        (DRAFT.replace("(draft, not released)", "(not released)"), ["(not released)"]),
    ],
    ids=["label-and-note", "note", "label", "not-released"],
)
def test_a_release_refuses_a_draft_entry(changelog: str, named: list[str]) -> None:
    with pytest.raises(ValueError, match="still marked") as refused:
        unsigned(changelog, "1.0.0")
    message = str(refused.value)
    assert message.startswith("The CHANGELOG.md entry for 1.0.0 is still marked")
    assert "by pull request before tagging v1.0.0" in message
    assert all(part in message for part in named)


def test_only_a_pre_release_asks_for_feedback() -> None:
    assert files.is_prerelease("1.0.0-rc.1") and files.is_prerelease("1.0.0-beta.2")
    assert not files.is_prerelease("1.0.0")
    assert "feedback" not in unsigned(CHANGELOG, "1.0.0").lower()
    paragraphs = unsigned(CHANGELOG, "1.0.0-rc.1").split("\n\n")
    assert "not code-signed" in paragraphs[0]
    assert paragraphs[1] == files.FEEDBACK
    assert files.FEEDBACK_MARK in paragraphs[1]
    assert "_to be filled in before publishing_" in paragraphs[1]


def test_a_release_candidate_uses_the_draft_entry_it_leads_to() -> None:
    paragraphs = unsigned(DRAFT, "1.0.0-rc.1").split("\n\n")
    assert paragraphs[2] == (
        "The notes below are the draft entry for 1.0.0 in "
        "[CHANGELOG.md](https://github.com/example/repo/blob/v1.0.0-rc.1/CHANGELOG.md),"
        " as it stands at this tag."
    )
    assert paragraphs[3].startswith("> **Before release.**")
    assert "### What 1.0 includes" in paragraphs[4]
    final = unsigned(CHANGELOG, "1.0.0-rc.1").split("\n\n")
    assert final[2].startswith("The notes below are the entry for 1.0.0 in ")
    own = CHANGELOG.replace("## 0.5.0", "## 1.0.0-rc.1\n\nCandidate.\n\n## 0.5.0")
    assert unsigned(own, "1.0.0-rc.1").endswith(f"{files.FEEDBACK}\n\nCandidate.\n")


def test_a_signed_release_does_not_say_unsigned() -> None:
    text = files.notes(CHANGELOG, "1.0.0", "v1.0.0", REPO, mode.SIGNED)
    assert "not code-signed" not in text and "are signed" in text


def test_a_version_without_an_entry_points_to_the_changelog() -> None:
    for version in ("2.0.0", "2.0.0-rc.1"):
        assert (
            f"[CHANGELOG.md](https://github.com/example/repo/blob/v{version}/"
            f"CHANGELOG.md) has no entry headed {version}"
        ) in unsigned(CHANGELOG, version)


def test_a_build_that_is_not_a_release_has_no_notes() -> None:
    with pytest.raises(ValueError, match="Only a release build"):
        files.notes(CHANGELOG, "1.0.0", "v1.0.0", REPO, mode.UNSIGNED)


def test_the_real_changelog_gives_notes_only_once_its_entry_is_final() -> None:
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    entry = files.changelog_entry(changelog, "1.0.0")
    assert entry is not None
    candidate = unsigned(changelog, "1.0.0-rc.1")
    if files.draft_marks(*entry):
        assert "are the draft entry for 1.0.0" in candidate
        with pytest.raises(ValueError, match="still marked as a draft"):
            unsigned(changelog, "1.0.0")
    else:
        assert "are the entry for 1.0.0" in candidate
        assert "not code-signed" in unsigned(changelog, "1.0.0")


def test_the_notes_command_reports_a_draft_entry_as_an_error(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    changelog = tmp_path / "CHANGELOG.md"
    changelog.write_text(DRAFT)
    argv = ["notes", "--version", "1.0.0", "--tag", "v1.0.0", "--repository", REPO]
    argv += ["--mode", mode.UNSIGNED_RELEASE, "--changelog", str(changelog)]
    assert files.main(argv) == 1
    shown = capsys.readouterr().out
    assert shown.startswith("::error::The CHANGELOG.md entry for 1.0.0 is still marked")
    assert files.main([*argv[:2], "1.0.0-rc.1", *argv[3:]]) == 0
    assert "the draft entry for 1.0.0" in capsys.readouterr().out


def test_the_pre_release_rule_is_printed_for_the_workflow(
    capsys: pytest.CaptureFixture[str],
) -> None:
    for version, expected in (("1.0.0-rc.1", "true"), ("1.0.0", "false")):
        assert files.main(["prerelease", "--version", version]) == 0
        assert capsys.readouterr().out == f"{expected}\n"


def release(tag: str, directory: Path, **changes: object) -> dict[str, object]:
    assets = [
        {
            "name": path.name,
            "size": path.stat().st_size,
            "state": "uploaded",
            "digest": f"sha256:{hashlib.sha256(path.read_bytes()).hexdigest()}",
        }
        for path in sorted(directory.iterdir())
    ]
    return {"tag_name": tag, "draft": True, "html_url": "page", "assets": assets} | (
        changes
    )


def test_releases_are_read_from_every_page() -> None:
    pages = '[{"tag_name": "a"}]\n[{"tag_name": "b"}, {"tag_name": "c"}]\n'
    assert [r["tag_name"] for r in files.releases(pages)] == ["a", "b", "c"]
    assert files.releases("[]") == [] and files.releases("") == []


def test_an_existing_release_or_draft_is_never_replaced(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    listed = [{"tag_name": "v1.0.0", "draft": True, "html_url": "page"}]
    assert files.existing(listed, "v1.0.0") == ["page"]
    assert files.existing(listed, "v1.0.1") == []
    monkeypatch.setattr(files.sys, "stdin", io.StringIO(json.dumps(listed)))
    assert files.main(["absent", "--tag", "v1.0.0"]) == 1
    assert "already exists and is not replaced: page" in capsys.readouterr().out
    monkeypatch.setattr(files.sys, "stdin", io.StringIO(json.dumps(listed)))
    assert files.main(["absent", "--tag", "v1.0.1"]) == 0
    assert capsys.readouterr().out == "No release exists for v1.0.1 yet.\n"


def test_the_draft_must_hold_exactly_the_tested_files(tmp_path: Path) -> None:
    installers(tmp_path)
    files.prepare(tmp_path, "1.0.0")
    good = release("v1.0.0", tmp_path)
    assert files.verify([good, release("v0.9.0", tmp_path)], "v1.0.0", tmp_path) == []
    missing = release("v1.0.0", tmp_path)
    missing["assets"] = missing["assets"][1:]  # type: ignore[index]
    assert "expected" in files.verify([missing], "v1.0.0", tmp_path)[0]
    resized = release("v1.0.0", tmp_path)
    resized["assets"][0]["size"] += 1  # type: ignore[index]
    assert "bytes, expected" in files.verify([resized], "v1.0.0", tmp_path)[0]
    other = release("v1.0.0", tmp_path)
    other["assets"][0]["digest"] = "sha256:" + "0" * 64  # type: ignore[index]
    assert "GitHub reports sha256:" in files.verify([other], "v1.0.0", tmp_path)[0]
    unreported = release("v1.0.0", tmp_path)
    del unreported["assets"][0]["digest"]  # type: ignore[index]
    assert "reports no SHA-256" in files.verify([unreported], "v1.0.0", tmp_path)[0]
    published = release("v1.0.0", tmp_path, draft=False)
    assert "not a draft" in files.verify([published], "v1.0.0", tmp_path)[0]
    assert "found 2" in files.verify([good, good], "v1.0.0", tmp_path)[0]


def test_the_verify_command_reports_each_problem(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    installers(tmp_path)
    files.prepare(tmp_path, "1.0.0")
    good = release("v1.0.0", tmp_path)
    monkeypatch.setattr(files.sys, "stdin", io.StringIO(json.dumps([good])))
    assert files.main(["verify", "--tag", "v1.0.0", str(tmp_path)]) == 0
    assert "holds exactly the tested files" in capsys.readouterr().out
    monkeypatch.setattr(files.sys, "stdin", io.StringIO(json.dumps([])))
    assert files.main(["verify", "--tag", "v1.0.0", str(tmp_path)]) == 1
    shown = capsys.readouterr().out
    assert "does not hold the tested files" in shown and "found 0" in shown


# --- Where the tag points -----------------------------------------------------------------

SHA = "a" * 40
OTHER = "b" * 40


def api(answers: Mapping[str, object]) -> Callable[[str], object]:
    """A stand-in for ``gh api``: known paths answer, others are refused."""

    def get(path: str) -> object:
        if path not in answers:
            raise LookupError(f"HTTP 404: Not Found ({path})")
        return answers[path]

    return get


LIGHTWEIGHT = {
    f"repos/{REPO}/git/ref/tags/v1.0.0": {"object": {"type": "commit", "sha": SHA}}
}
ANNOTATED = {
    f"repos/{REPO}/git/ref/tags/v1.0.0": {"object": {"type": "tag", "sha": "t1"}},
    f"repos/{REPO}/git/tags/t1": {"object": {"type": "commit", "sha": SHA}},
}


def test_the_tag_is_followed_to_its_commit() -> None:
    assert files.tag_commit(api(LIGHTWEIGHT), REPO, "v1.0.0") == SHA
    assert files.tag_commit(api(ANNOTATED), REPO, "v1.0.0") == SHA
    tree = {
        f"repos/{REPO}/git/ref/tags/v1.0.0": {"object": {"type": "tree", "sha": "x"}}
    }
    with pytest.raises(LookupError, match="points to a tree"):
        files.tag_commit(api(tree), REPO, "v1.0.0")
    with pytest.raises(LookupError, match="404"):
        files.tag_commit(api({}), REPO, "v1.0.0")


@pytest.mark.parametrize(
    ("answers", "commit", "code", "shown"),
    [
        (ANNOTATED, SHA, 0, f"v1.0.0 still points to {SHA}."),
        (
            ANNOTATED,
            OTHER,
            1,
            f"v1.0.0 now points to {SHA}, but this run built {OTHER}",
        ),
        ({}, SHA, 1, "Could not read where v1.0.0 points now: HTTP 404"),
    ],
    ids=["same", "moved", "deleted"],
)
def test_a_moved_or_deleted_tag_gets_no_draft(
    answers: dict[str, object],
    commit: str,
    code: int,
    shown: str,
    capsys: pytest.CaptureFixture[str],
) -> None:
    argv = ["same-commit", "--repository", REPO, "--tag", "v1.0.0", "--commit", commit]
    assert files.main(argv, get=api(answers)) == code
    assert shown in capsys.readouterr().out


@pytest.mark.parametrize(
    ("status", "code", "shown"),
    [
        ("identical", 0, f"{SHA} is on main."),
        ("behind", 0, f"{SHA} is on main."),
        ("ahead", 1, f"{SHA} is not on main (the compare API reports 'ahead')"),
        ("diverged", 1, "reports 'diverged'). Tag a commit of main."),
    ],
)
def test_a_release_tag_must_be_on_main(
    status: str, code: int, shown: str, capsys: pytest.CaptureFixture[str]
) -> None:
    get = api({f"repos/{REPO}/compare/main...{SHA}": {"status": status}})
    argv = ["on-main", "--repository", REPO, "--commit", SHA]
    assert files.main(argv, get=get) == code
    assert shown in capsys.readouterr().out
    assert files.main([*argv[:-1], OTHER], get=get) == 1
    assert "Could not compare" in capsys.readouterr().out


# --- The workflow -----------------------------------------------------------------------


def job(name: str) -> str:
    text = WORKFLOW.read_text(encoding="utf-8")
    found = re.search(rf"^  {name}:\n((?:    .*\n|\n)+)", text, re.MULTILINE)
    assert found, f"no job {name}"
    return found[1]


def test_only_the_release_job_can_write_and_it_only_drafts() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    assert re.search(r"^permissions:\n  contents: read\n", text, re.MULTILINE)
    assert text.count("contents: write") == 1
    drafting = job("release")
    assert "    permissions:\n      contents: write\n" in drafting
    assert "needs.version.outputs.release == 'true'" in drafting
    assert "gh release create" in drafting and "--draft" in drafting
    assert "release edit" not in text and "--draft=false" not in text


def test_the_draft_waits_for_every_other_job_to_succeed() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    jobs = re.findall(
        r"^  ([a-z][\w-]*):\n", text.split("\njobs:\n", 1)[1], re.MULTILINE
    )
    drafting = job("release")
    needs = re.search(r"needs: \[([^\]]*)\]", drafting)
    assert needs is not None
    # The offline job runs only by hand, never on a tag push, so it cannot be waited for.
    assert "if: ${{ github.event_name == 'workflow_dispatch' && inputs.offline }}" in (
        job("offline")
    )
    assert sorted(needs[1].split(", ")) == sorted(set(jobs) - {"release", "offline"})
    assert "if: ${{ success() && needs.version.outputs.release == 'true' }}" in drafting


def test_one_draft_job_per_tag_and_the_tag_must_not_have_moved() -> None:
    drafting = job("release")
    assert (
        "    concurrency:\n      group: draft-release-${{ github.ref }}\n"
        "      cancel-in-progress: false\n"
    ) in drafting
    create = drafting.index("gh release create")
    checks = [m.start() for m in re.finditer("release_files.py same-commit", drafting)]
    assert len(checks) == 2 and checks[0] < create < checks[1]
    assert drafting.index("release_files.py absent") < create
    assert "release_files.py prerelease" in drafting and "*-*" not in drafting


def test_a_release_tag_is_checked_before_anything_is_built() -> None:
    versioning = job("version")
    step = versioning[
        versioning.index("- name: Check a release tag's commit and notes") :
    ]
    assert "if: steps.mode.outputs.release == 'true'" in step
    assert "release_files.py on-main" in step and "--branch main" in step
    assert "release_files.py notes" in step
    # Nothing is installed or tested when the version job refused the run.
    assert "if: ${{ !cancelled() && needs.version.result == 'success' }}" in job(
        "smoke"
    )


def test_the_environment_and_the_check_follow_the_version_job() -> None:
    building = job("build")
    assert (
        "environment: ${{ matrix.signed && needs.version.outputs.sign == 'true' "
        "&& 'release' || '' }}" in building
    )
    assert "SIGNING: ${{ matrix.signed && needs.version.outputs.sign == 'true' }}" in (
        building
    )
    assert "ISD_BUILD_MODE: ${{ needs.version.outputs.mode }}" in job("smoke")
    assert "refs/tags/v" not in WORKFLOW.read_text(encoding="utf-8")


def test_every_sparse_checkout_path_exists() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    blocks = re.findall(r"sparse-checkout: \|\n((?:            .*\n)+)", text)
    paths = [line.strip() for block in blocks for line in block.splitlines()]
    assert "packaging/release_mode.py" in paths and "CHANGELOG.md" in paths
    assert [path for path in paths if not (ROOT / path).exists()] == []
