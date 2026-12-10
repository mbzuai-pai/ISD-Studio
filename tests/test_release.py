"""A release tag builds what ``packaging/signers.json`` decides, and its draft release
holds exactly the tested installers.

``signed_release`` in that file is the switch: false makes a ``v*`` tag an unsigned
release, true makes it a signed build that must carry the pinned signers. A manual run
with **sign** is signed either way. The release job's files and notes are prepared by
``packaging/release_files.py``.
"""

import hashlib
import importlib
import json
import re
import sys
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


def test_the_entry_for_the_version_is_found() -> None:
    entry = files.changelog_entry(CHANGELOG, "1.0.0")
    assert entry is not None
    assert entry.startswith("> See the") and entry.endswith("- Item.")
    assert "Wrong." not in entry and "Old." not in entry
    assert files.changelog_entry(CHANGELOG, "1.0.0-rc.1") is None
    assert files.changelog_entry(CHANGELOG, "1.0") is None


def test_the_notes_say_unsigned_and_link_at_the_tag() -> None:
    text = files.notes(
        CHANGELOG, "1.0.0", "v1.0.0", "example/repo", mode.UNSIGNED_RELEASE
    )
    first, rest = text.split("\n\n", 1)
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


def test_only_a_pre_release_asks_for_feedback() -> None:
    assert files.is_prerelease("1.0.0-rc.1") and files.is_prerelease("1.0.0-beta.2")
    assert not files.is_prerelease("1.0.0")
    release = files.notes(
        CHANGELOG, "1.0.0", "v1.0.0", "example/repo", mode.UNSIGNED_RELEASE
    )
    assert "feedback" not in release.lower()
    candidate = files.notes(
        CHANGELOG, "1.0.0-rc.1", "v1.0.0-rc.1", "example/repo", mode.UNSIGNED_RELEASE
    )
    paragraphs = candidate.split("\n\n")
    assert "not code-signed" in paragraphs[0]
    assert paragraphs[1] == files.FEEDBACK
    assert files.FEEDBACK_MARK in paragraphs[1]
    assert "_to be filled in before publishing_" in paragraphs[1]
    assert paragraphs[2].startswith("[CHANGELOG.md](")


def test_a_signed_release_does_not_say_unsigned() -> None:
    text = files.notes(CHANGELOG, "1.0.0", "v1.0.0", "example/repo", mode.SIGNED)
    assert "not code-signed" not in text and "are signed" in text


def test_a_version_without_an_entry_points_to_the_changelog() -> None:
    text = files.notes(
        CHANGELOG, "1.0.0-rc.1", "v1.0.0-rc.1", "example/repo", mode.UNSIGNED_RELEASE
    )
    assert (
        "[CHANGELOG.md](https://github.com/example/repo/blob/v1.0.0-rc.1/CHANGELOG.md)"
        " has no entry headed 1.0.0-rc.1" in text
    )


def test_a_build_that_is_not_a_release_has_no_notes() -> None:
    with pytest.raises(SystemExit, match="Only a release build"):
        files.notes(CHANGELOG, "1.0.0", "v1.0.0", "example/repo", mode.UNSIGNED)


def test_the_real_changelog_has_an_entry_for_1_0_0() -> None:
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    assert files.changelog_entry(changelog, "1.0.0")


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


def test_an_existing_release_or_draft_is_never_replaced(tmp_path: Path) -> None:
    listed = [{"tag_name": "v1.0.0", "draft": True, "html_url": "page"}]
    assert files.existing(listed, "v1.0.0") == ["page"]
    assert files.existing(listed, "v1.0.1") == []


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
    assert "GitHub reports" in files.verify([other], "v1.0.0", tmp_path)[0]
    published = release("v1.0.0", tmp_path, draft=False)
    assert "not a draft" in files.verify([published], "v1.0.0", tmp_path)[0]
    assert "found 2" in files.verify([good, good], "v1.0.0", tmp_path)[0]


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
    assert "needs: [version, build, smoke]" in drafting
    assert "needs.version.outputs.release == 'true'" in drafting
    assert "gh release create" in drafting and "--draft" in drafting
    assert "release edit" not in text and "--draft=false" not in text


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
