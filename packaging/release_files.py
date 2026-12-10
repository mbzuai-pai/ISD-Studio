"""Prepare, describe and check the files of a draft GitHub release made from a tag build.

    python packaging/release_files.py prepare --version 1.0.0 DIR
    python packaging/release_files.py notes --version 1.0.0 --tag v1.0.0 \\
        --repository owner/name --mode unsigned-release > notes.md
    gh api --paginate repos/owner/name/releases | \\
        python packaging/release_files.py absent --tag v1.0.0
    gh api --paginate repos/owner/name/releases | \\
        python packaging/release_files.py verify --tag v1.0.0 DIR
    python packaging/release_files.py prerelease --version 1.0.0-rc.1
    python packaging/release_files.py on-main --repository owner/name --commit SHA
    python packaging/release_files.py same-commit --repository owner/name \\
        --tag v1.0.0 --commit SHA

**prepare.** DIR holds the three installers that the tag build tested, named as Tauri
names them (``ISD Studio_1.0.0_amd64.deb``). GitHub turns the spaces in an asset's name
into dots, so each file is renamed to the name users download
(``ISD.Studio_1.0.0_amd64.deb``) and ``SHA256SUMS.txt`` lists those names, in the
format that ``sha256sum -c`` and ``shasum -a 256 -c`` read. Anything but exactly the
three expected installers fails.

**notes.** The release text: one line on whether the installers are signed and where
the first-launch steps are, then the ``CHANGELOG.md`` entry headed with the version.
Relative links are made absolute at the tag, since a release page cannot resolve them.

- A release (``1.0.0``) refuses an entry still marked as a draft, by the word "draft" or
  "not released" in its heading or by a "Before release" note, and says what to remove.
  Without an entry, the notes point to ``CHANGELOG.md``.
- A pre-release (``1.0.0-rc.1``) uses its own entry if there is one, otherwise the entry
  of the release it leads to (``1.0.0``), introduced as that entry, draft or not;
  otherwise it points to ``CHANGELOG.md``. It also gets a line asking for feedback, with
  a visible placeholder that the maintainer replaces in the draft before publishing.

**prerelease.** Prints ``true`` for a version with a pre-release part, ``false``
otherwise: the one rule for both the notes and ``gh release create --prerelease``.

**on-main.** Fails unless the commit is on ``main`` (the compare API reports ``main``
as ahead of it or identical). It catches a tag on the wrong commit, not someone with
write access who edits this check in the tagged commit.

**same-commit.** Fails unless the tag still points to the commit this run built,
following annotated tags: a tag deleted and created again elsewhere while the run was
building must not get a draft with the old commit's files.

**absent.** Fails if any release for the tag, a draft included, already exists: a
release is never replaced. Delete it first to draft it again.

**verify.** Reads the repository's releases (the JSON of ``gh api --paginate``) and
checks that the draft for the tag holds exactly DIR's files, with the same sizes and the
same SHA-256 as GitHub reports for each.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from release_mode import SIGNED, UNSIGNED_RELEASE

PRODUCT = "ISD Studio"
SUMS = "SHA256SUMS.txt"
INSTALL_GUIDE = "docs/user/install.md#desktop-app"
# A pre-release asks for feedback. The maintainer replaces this line in the draft, with
# the way to give feedback, before publishing it.
FEEDBACK_MARK = "FEEDBACK: replace this line before publishing"
FEEDBACK = (
    "**This is a release candidate. How to give feedback:** "
    f"<!-- {FEEDBACK_MARK} --> _to be filled in before publishing_"
)
DRAFT_LABEL = re.compile(r"\b(?:draft|not released)\b", re.IGNORECASE)
BEFORE_RELEASE = re.compile(r"^>\s*\*\*Before release\b", re.IGNORECASE | re.MULTILINE)
SCHEME = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*:")
# compare/<main>...<commit>: the commit is on main when main is ahead of it or the same.
ON_MAIN = ("behind", "identical")
INLINE_LINK = re.compile(r"(\]\()([^)\s]+)(\))")


def asset_name(name: str) -> str:
    """The name GitHub gives an uploaded file: spaces become dots."""
    return name.replace(" ", ".")


def expected_installers(version: str) -> list[str]:
    """The installers of ``version``, as Tauri names them."""
    return [
        f"{PRODUCT}_{version}_amd64.deb",
        f"{PRODUCT}_{version}_aarch64.dmg",
        f"{PRODUCT}_{version}_x64-setup.exe",
    ]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def prepare(directory: Path, version: str) -> list[Path]:
    """Rename the installers to their asset names and write the checksums file.

    Returns the files to attach, the checksums file last.
    """
    found = sorted(path.name for path in directory.iterdir())
    expected = expected_installers(version)
    if found != sorted(expected):
        raise SystemExit(
            f"Expected exactly {', '.join(expected)} in {directory}, found "
            f"{', '.join(found) or 'nothing'}"
        )
    renamed = []
    for name in expected:
        target = directory / asset_name(name)
        (directory / name).rename(target)
        renamed.append(target)
    sums = directory / SUMS
    sums.write_text(
        "".join(f"{sha256(path)}  {path.name}\n" for path in renamed),
        encoding="utf-8",
        newline="\n",
    )
    return [*renamed, sums]


def changelog_entry(changelog: str, version: str) -> tuple[str, str] | None:
    """(the rest of the heading, the body) of the ``## <version>`` entry; None if absent."""
    lines = changelog.splitlines()
    heading = re.compile(rf"## {re.escape(version)}(\s.*)?")
    found = next(
        (
            (i, match)
            for i, line in enumerate(lines)
            if (match := heading.fullmatch(line))
        ),
        None,
    )
    if found is None:
        return None
    start, match = found
    end = next(
        (i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")),
        len(lines),
    )
    return (match[1] or "").strip(), "\n".join(lines[start + 1 : end]).strip()


def draft_marks(label: str, body: str) -> list[str]:
    """What still marks a changelog entry as a draft."""
    marks = []
    if DRAFT_LABEL.search(label):
        marks.append(f'"{label}" from its heading')
    if BEFORE_RELEASE.search(body):
        marks.append('the "Before release" note')
    return marks


def absolute_links(text: str, repository: str, tag: str) -> str:
    """Inline links relative to the repository root, made absolute at ``tag``."""
    base = f"https://github.com/{repository}/blob/{tag}"

    def replace(match: re.Match[str]) -> str:
        target = match[2]
        if SCHEME.match(target):
            return match[0]
        if target.startswith("#"):
            target = f"CHANGELOG.md{target}"
        return f"{match[1]}{base}/{target.removeprefix('./')}{match[3]}"

    return INLINE_LINK.sub(replace, text)


def notes(changelog: str, version: str, tag: str, repository: str, mode: str) -> str:
    """The text of the draft release."""
    guide = f"https://github.com/{repository}/blob/{tag}/{INSTALL_GUIDE}"
    if mode == UNSIGNED_RELEASE:
        status = (
            "**These installers are not code-signed.** macOS and Windows warn when "
            f"you first open them; the [install guide]({guide}) gives the steps. "
            f"`{SUMS}` lists the SHA-256 of each file."
        )
    elif mode == SIGNED:
        status = (
            "The macOS and Windows installers are signed, and the macOS app is "
            f"notarised; the Ubuntu package is not signed. The [install guide]({guide}) "
            f"gives the steps. `{SUMS}` lists the SHA-256 of each file."
        )
    else:
        raise ValueError(f"Only a release build has release notes, not {mode!r}")
    log = f"https://github.com/{repository}/blob/{tag}/CHANGELOG.md"
    entry = changelog_entry(changelog, version)
    parts = [status]
    if is_prerelease(version):
        parts.append(FEEDBACK)
        release = version.split("-", 1)[0]
        if entry is None and (leads_to := changelog_entry(changelog, release)):
            kind = "the draft entry" if draft_marks(*leads_to) else "the entry"
            parts.append(
                f"The notes below are {kind} for {release} in [CHANGELOG.md]({log}), "
                "as it stands at this tag."
            )
            entry = leads_to
    elif entry is not None and (marks := draft_marks(*entry)):
        raise ValueError(
            f"The CHANGELOG.md entry for {version} is still marked as a draft: remove "
            f"{' and '.join(marks)} by pull request before tagging {tag}."
        )
    if entry is None:
        parts.append(
            f"[CHANGELOG.md]({log}) has no entry headed {version}; it describes the "
            "changes up to this tag."
        )
    else:
        parts.append(absolute_links(entry[1], repository, tag))
    return "\n\n".join(parts) + "\n"


def is_prerelease(version: str) -> bool:
    """A version with a pre-release part (``1.0.0-rc.1``) makes a GitHub pre-release."""
    return "-" in version


def gh_api(path: str) -> Any:
    """``gh api <path>``, parsed; LookupError if GitHub refuses the request."""
    run = subprocess.run(
        ["gh", "api", path], capture_output=True, text=True, check=False
    )
    if run.returncode != 0:
        raise LookupError(run.stderr.strip() or f"gh api exited with {run.returncode}")
    return json.loads(run.stdout)


def tag_commit(get: Callable[[str], Any], repository: str, tag: str) -> str:
    """The commit ``tag`` points to now, through any annotated tag objects."""
    target = get(f"repos/{repository}/git/ref/tags/{tag}")["object"]
    for _ in range(8):
        if target["type"] == "commit":
            return str(target["sha"])
        if target["type"] != "tag":
            raise LookupError(f"{tag} points to a {target['type']}, not a commit")
        target = get(f"repos/{repository}/git/tags/{target['sha']}")["object"]
    raise LookupError(f"{tag} goes through too many tag objects")


def on_main(
    get: Callable[[str], Any], repository: str, commit: str, branch: str = "main"
) -> str | None:
    """None if ``commit`` is on ``branch``; otherwise what the compare API reports."""
    status = str(get(f"repos/{repository}/compare/{branch}...{commit}")["status"])
    return None if status in ON_MAIN else status


def releases(text: str) -> list[dict[str, Any]]:
    """Every release in ``gh api --paginate`` output: one JSON array per page."""
    decoder = json.JSONDecoder()
    found: list[dict[str, Any]] = []
    at = 0
    while text[at:].strip():
        at += len(text[at:]) - len(text[at:].lstrip())
        page, at = decoder.raw_decode(text, at)
        found.extend(page)
    return found


def existing(listed: list[dict[str, Any]], tag: str) -> list[str]:
    """The pages of releases, drafts included, already made for ``tag``."""
    return [
        str(release.get("html_url"))
        for release in listed
        if release.get("tag_name") == tag
    ]


def verify(listed: list[dict[str, Any]], tag: str, directory: Path) -> list[str]:
    """Problems with the draft for ``tag``, compared with the files in ``directory``."""
    matching = [release for release in listed if release.get("tag_name") == tag]
    if len(matching) != 1:
        return [f"expected one release for {tag}, found {len(matching)}"]
    release = matching[0]
    problems = [] if release.get("draft") else [f"the release for {tag} is not a draft"]
    local = {path.name: path for path in directory.iterdir()}
    assets = {asset["name"]: asset for asset in release.get("assets", [])}
    if sorted(assets) != sorted(local):
        problems.append(f"attached {sorted(assets)}, expected {sorted(local)}")
    for name in sorted(set(assets) & set(local)):
        asset, path = assets[name], local[name]
        if asset.get("state") != "uploaded":
            problems.append(f"{name}: state {asset.get('state')!r}")
        if asset.get("size") != path.stat().st_size:
            problems.append(
                f"{name}: {asset.get('size')} bytes, expected {path.stat().st_size}"
            )
        digest = asset.get("digest")
        if not digest:
            problems.append(f"{name}: GitHub reports no SHA-256")
        elif digest != f"sha256:{sha256(path)}":
            problems.append(f"{name}: GitHub reports {digest}")
    return problems


def main(argv: list[str] | None = None, get: Callable[[str], Any] = gh_api) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    prepare_command = commands.add_parser("prepare")
    prepare_command.add_argument("--version", required=True)
    prepare_command.add_argument("directory", type=Path)
    notes_command = commands.add_parser("notes")
    for option in ("--version", "--tag", "--repository", "--mode"):
        notes_command.add_argument(option, required=True)
    notes_command.add_argument("--changelog", type=Path, default=Path("CHANGELOG.md"))
    commands.add_parser("prerelease").add_argument("--version", required=True)
    absent_command = commands.add_parser("absent")
    absent_command.add_argument("--tag", required=True)
    verify_command = commands.add_parser("verify")
    verify_command.add_argument("--tag", required=True)
    verify_command.add_argument("directory", type=Path)
    main_command = commands.add_parser("on-main")
    for option in ("--repository", "--commit"):
        main_command.add_argument(option, required=True)
    main_command.add_argument("--branch", default="main")
    same_command = commands.add_parser("same-commit")
    for option in ("--repository", "--tag", "--commit"):
        same_command.add_argument(option, required=True)
    args = parser.parse_args(argv)
    if args.command == "prepare":
        for path in prepare(args.directory, args.version):
            print(f"{path.name}: {path.stat().st_size} bytes")
        print((args.directory / SUMS).read_text(encoding="utf-8"), end="")
    elif args.command == "notes":
        changelog = args.changelog.read_text(encoding="utf-8")
        try:
            text = notes(changelog, args.version, args.tag, args.repository, args.mode)
        except ValueError as error:
            print(f"::error::{error}")
            return 1
        sys.stdout.write(text)
    elif args.command == "prerelease":
        print(str(is_prerelease(args.version)).lower())
    elif args.command == "absent":
        pages = existing(releases(sys.stdin.read()), args.tag)
        if pages:
            print(
                f"::error::A release for {args.tag} already exists and is not "
                f"replaced: {', '.join(pages)}. Delete it to draft the release again."
            )
            return 1
        print(f"No release exists for {args.tag} yet.")
    elif args.command == "verify":
        problems = verify(releases(sys.stdin.read()), args.tag, args.directory)
        if problems:
            print("::error::The draft release does not hold the tested files:")
            print(*problems, sep="\n")
            return 1
        print(f"The draft for {args.tag} holds exactly the tested files and checksums.")
    elif args.command == "on-main":
        try:
            status = on_main(get, args.repository, args.commit, args.branch)
        except LookupError as error:
            print(
                f"::error::Could not compare {args.commit} with {args.branch}: {error}"
            )
            return 1
        if status is not None:
            print(
                f"::error::{args.commit} is not on {args.branch} (the compare API "
                f"reports {status!r}). Tag a commit of {args.branch}."
            )
            return 1
        print(f"{args.commit} is on {args.branch}.")
    else:
        try:
            now = tag_commit(get, args.repository, args.tag)
        except LookupError as error:
            print(f"::error::Could not read where {args.tag} points now: {error}")
            return 1
        if now != args.commit:
            print(
                f"::error::{args.tag} now points to {now}, but this run built "
                f"{args.commit}: the tag was moved or created again while the run was "
                "building. Nothing is drafted from this run."
            )
            return 1
        print(f"{args.tag} still points to {args.commit}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
