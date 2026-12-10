"""Prepare, describe and check the files of a draft GitHub release made from a tag build.

    python packaging/release_files.py prepare --version 1.0.0 DIR
    python packaging/release_files.py notes --version 1.0.0 --tag v1.0.0 \\
        --repository owner/name --mode unsigned-release > notes.md
    gh api --paginate repos/owner/name/releases | \\
        python packaging/release_files.py absent --tag v1.0.0
    gh api --paginate repos/owner/name/releases | \\
        python packaging/release_files.py verify --tag v1.0.0 DIR

**prepare.** DIR holds the three installers that the tag build tested, named as Tauri
names them (``ISD Studio_1.0.0_amd64.deb``). GitHub turns the spaces in an asset's name
into dots, so each file is renamed to the name users download
(``ISD.Studio_1.0.0_amd64.deb``) and ``SHA256SUMS.txt`` lists those names, in the
format that ``sha256sum -c`` and ``shasum -a 256 -c`` read. Anything but exactly the
three expected installers fails.

**notes.** The release text: one line on whether the installers are signed and where
the first-launch steps are, then the ``CHANGELOG.md`` entry headed with the version, or
a pointer to ``CHANGELOG.md`` when there is none (as for most pre-releases). Relative
links are made absolute at the tag, since a release page cannot resolve them. A
pre-release also gets a line asking for feedback, with a visible placeholder that the
maintainer replaces in the draft before publishing it.

**absent.** Fails if any release for the tag, a draft included, already exists: a
release is never replaced. Delete it first to draft it again.

**verify.** Reads the repository's releases (the JSON of ``gh api --paginate``) and
checks that the draft for the tag holds exactly DIR's files, with the same sizes and,
where GitHub reports one, the same SHA-256.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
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
SCHEME = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*:")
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


def changelog_entry(changelog: str, version: str) -> str | None:
    """The body of the ``## <version>`` entry, without its heading; None if absent."""
    lines = changelog.splitlines()
    heading = re.compile(rf"## {re.escape(version)}(?:\s.*)?")
    start = next((i for i, line in enumerate(lines) if heading.fullmatch(line)), None)
    if start is None:
        return None
    end = next(
        (i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")),
        len(lines),
    )
    return "\n".join(lines[start + 1 : end]).strip()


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
        raise SystemExit(f"Only a release build has release notes, not {mode!r}")
    entry = changelog_entry(changelog, version)
    if entry is None:
        body = (
            f"[CHANGELOG.md](https://github.com/{repository}/blob/{tag}/CHANGELOG.md) "
            f"has no entry headed {version}; it describes the changes up to this tag."
        )
    else:
        body = absolute_links(entry, repository, tag)
    if not is_prerelease(version):
        return f"{status}\n\n{body}\n"
    return f"{status}\n\n{FEEDBACK}\n\n{body}\n"


def is_prerelease(version: str) -> bool:
    """A version with a pre-release part (``1.0.0-rc.1``) makes a GitHub pre-release."""
    return "-" in version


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
        if digest and digest != f"sha256:{sha256(path)}":
            problems.append(f"{name}: GitHub reports {digest}")
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    prepare_command = commands.add_parser("prepare")
    prepare_command.add_argument("--version", required=True)
    prepare_command.add_argument("directory", type=Path)
    notes_command = commands.add_parser("notes")
    for option in ("--version", "--tag", "--repository", "--mode"):
        notes_command.add_argument(option, required=True)
    notes_command.add_argument("--changelog", type=Path, default=Path("CHANGELOG.md"))
    absent_command = commands.add_parser("absent")
    absent_command.add_argument("--tag", required=True)
    verify_command = commands.add_parser("verify")
    verify_command.add_argument("--tag", required=True)
    verify_command.add_argument("directory", type=Path)
    args = parser.parse_args(argv)
    if args.command == "prepare":
        for path in prepare(args.directory, args.version):
            print(f"{path.name}: {path.stat().st_size} bytes")
        print((args.directory / SUMS).read_text(encoding="utf-8"), end="")
    elif args.command == "notes":
        changelog = args.changelog.read_text(encoding="utf-8")
        sys.stdout.write(
            notes(changelog, args.version, args.tag, args.repository, args.mode)
        )
    elif args.command == "absent":
        pages = existing(releases(sys.stdin.read()), args.tag)
        if pages:
            print(
                f"::error::A release for {args.tag} already exists and is not "
                f"replaced: {', '.join(pages)}. Delete it to draft the release again."
            )
            return 1
        print(f"No release exists for {args.tag} yet.")
    else:
        problems = verify(releases(sys.stdin.read()), args.tag, args.directory)
        if problems:
            print("::error::The draft release does not hold the tested files:")
            print(*problems, sep="\n")
            return 1
        print(f"The draft for {args.tag} holds exactly the tested files and checksums.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
