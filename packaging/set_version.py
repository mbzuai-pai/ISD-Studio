"""Set Studio's version in every manifest and lock file, or check that they agree.

    python packaging/set_version.py 1.0.0            # or 1.0.0-rc.1, or v1.0.0
    python packaging/set_version.py --check          # exit 1 if the files disagree
    python packaging/set_version.py --check --tag v1.0.0

The desktop files (npm, Tauri, Cargo) spell the version in Semantic Versioning,
``1.0.0-rc.1``; the Python package spells it in PEP 440, ``1.0.0rc1``. Only the
``-alpha.N``, ``-beta.N``, ``-rc.N`` and ``-dev.N`` pre-releases are accepted, because
each has exactly one PEP 440 spelling. The two schemes order them differently:
Semantic Versioning compares the labels alphabetically, so ``-dev.N`` comes after
``-beta.N`` (and before ``-rc.N``), while PEP 440 puts ``.devN`` before ``aN``. For one
release, use either ``-dev.N`` or ``-alpha.N`` and ``-beta.N``, never both.

Each version value is replaced where it stands, so formatting and every other value
stay as they are. The files are then read again as TOML or JSON, and the script fails
if any of them does not hold the new version.

Afterwards, ``uv lock --check`` and ``npm ci`` confirm the lock files; cargo checks
``Cargo.lock`` on the next ``--locked`` build.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import tomllib
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]

RELEASE = r"(?P<release>(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))"
NUMBER = r"(?P<number>0|[1-9]\d*)"
SEMVER = re.compile(rf"{RELEASE}(?:-(?P<label>alpha|beta|rc|dev)\.{NUMBER})?")
PEP440 = re.compile(rf"{RELEASE}(?:(?P<label>a|b|rc|\.dev){NUMBER})?")
LABELS = {"alpha": "a", "beta": "b", "rc": "rc", "dev": ".dev"}


def pep440(semver: str) -> str:
    """The PEP 440 spelling of a Semantic Versioning version this script accepts."""
    match = SEMVER.fullmatch(semver)
    if match is None:
        raise ValueError(
            f"{semver!r} is not a version this script sets: use MAJOR.MINOR.PATCH, "
            "optionally followed by -alpha.N, -beta.N, -rc.N or -dev.N"
        )
    if match["label"] is None:
        return match["release"]
    return f"{match['release']}{LABELS[match['label']]}{match['number']}"


def semver(pep: str) -> str | None:
    """The Semantic Versioning spelling of a PEP 440 version, if it has one here."""
    match = PEP440.fullmatch(pep)
    if match is None:
        return None
    if match["label"] is None:
        return match["release"]
    label = {v: k for k, v in LABELS.items()}[match["label"]]
    return f"{match['release']}-{label}.{match['number']}"


@dataclass(frozen=True)
class Place:
    """One version value in one file."""

    label: str
    path: str
    python: bool  # PEP 440 spelling
    pattern: re.Pattern[str]  # its "value" group is the version; first match is used
    read: Callable[[dict[str, Any]], Any]  # the same value from the parsed file

    def parse(self, text: str) -> dict[str, Any]:
        loaded: dict[str, Any] = (
            json.loads(text) if self.path.endswith(".json") else tomllib.loads(text)
        )
        return loaded


def _section(header: str) -> re.Pattern[str]:
    """``version = "..."`` in the TOML table ``header``, before the next table."""
    return re.compile(
        rf'^{re.escape(header)}\n(?:(?!\[).*\n)*?version = "(?P<value>[^"]*)"$',
        re.MULTILINE,
    )


def _lock_entry(name: str) -> re.Pattern[str]:
    """The version of package ``name`` in a uv.lock or Cargo.lock."""
    return re.compile(
        rf'^\[\[package\]\]\nname = "{re.escape(name)}"\nversion = "(?P<value>[^"]*)"$',
        re.MULTILINE,
    )


def _locked(name: str) -> Callable[[dict[str, Any]], Any]:
    return lambda d: [p["version"] for p in d["package"] if p["name"] == name]


# The npm files start with the package name and then its version.
NPM_TOP = re.compile(r'\A\{\n\s+"name": "[^"]*",\n\s+"version": "(?P<value>[^"]*)"')
NPM_ROOT_PACKAGE = re.compile(
    r'^\s+"": \{\n\s+"name": "[^"]*",\n\s+"version": "(?P<value>[^"]*)"', re.MULTILINE
)
DESKTOP = "apps/desktop"

PLACES = (
    Place(
        "pyproject.toml",
        "pyproject.toml",
        True,
        _section("[project]"),
        lambda d: d["project"]["version"],
    ),
    Place("uv.lock", "uv.lock", True, _lock_entry("isd-studio"), _locked("isd-studio")),
    Place(
        "package.json",
        f"{DESKTOP}/package.json",
        False,
        NPM_TOP,
        lambda d: d["version"],
    ),
    Place(
        "package-lock.json",
        f"{DESKTOP}/package-lock.json",
        False,
        NPM_TOP,
        lambda d: d["version"],
    ),
    Place(
        "package-lock.json, root package",
        f"{DESKTOP}/package-lock.json",
        False,
        NPM_ROOT_PACKAGE,
        lambda d: d["packages"][""]["version"],
    ),
    Place(
        "tauri.conf.json",
        f"{DESKTOP}/src-tauri/tauri.conf.json",
        False,
        re.compile(r'\A\{\n(?:  "(?!version").*\n)*  "version": "(?P<value>[^"]*)"'),
        lambda d: d["version"],
    ),
    Place(
        "Cargo.toml",
        f"{DESKTOP}/src-tauri/Cargo.toml",
        False,
        _section("[package]"),
        lambda d: d["package"]["version"],
    ),
    Place(
        "Cargo.lock",
        f"{DESKTOP}/src-tauri/Cargo.lock",
        False,
        _lock_entry("isd-studio"),
        _locked("isd-studio"),
    ),
)


def _read(path: Path) -> tuple[str, str]:
    """The file's text with ``\n`` line ends, and the line end it uses."""
    raw = path.read_bytes().decode("utf-8")
    newline = "\r\n" if "\r\n" in raw else "\n"
    return raw.replace("\r\n", "\n"), newline


def _write(path: Path, text: str, newline: str) -> None:
    """Write ``text`` back with the file's own line ends, on any system."""
    path.write_bytes(text.replace("\n", newline).encode("utf-8"))


def read_versions(root: Path = ROOT) -> dict[str, str]:
    """Each place's version, read from its parsed file; ``?`` where none is found.

    The value found by the place's pattern must be the one the parser finds, so
    that ``set_version`` would replace the value the tools read.
    """
    found: dict[str, str] = {}
    for place in PLACES:
        text, _ = _read(root / place.path)
        match = place.pattern.search(text)
        value = place.read(place.parse(text))
        if isinstance(value, list):  # a lock file: exactly one entry for Studio
            value = value[0] if len(value) == 1 else None
        if match is None or not isinstance(value, str) or match["value"] != value:
            found[place.label] = "?"
        else:
            found[place.label] = value
    return found


def problems(root: Path = ROOT, expected: str | None = None) -> list[str]:
    """Why the places disagree with each other, or with ``expected`` if given."""
    versions = read_versions(root)
    if expected is not None:
        try:
            pep440(expected)
        except ValueError as error:
            return [str(error)]
    as_semver = {
        place.label: (semver(value) if place.python else value)
        for place in PLACES
        if (value := versions[place.label]) != "?"
    }
    unreadable = [label for label, value in versions.items() if value == "?"]
    distinct = set(as_semver.values()) | ({expected} if expected else set())
    if not unreadable and len(distinct) == 1 and None not in distinct:
        return []
    lines = [f"{label}: {value}" for label, value in versions.items()]
    if unreadable:
        lines.append(
            "? = no version where the script expects one: " + ", ".join(unreadable)
        )
    if expected is not None:
        lines.append(f"expected: {expected} ({pep440(expected)} for Python)")
    return lines


def set_version(version: str, root: Path = ROOT) -> None:
    """Write ``version`` (Semantic Versioning) to every place."""
    spelling = {False: version, True: pep440(version)}
    # Refuse before writing anything if a file no longer has the shape this script
    # expects, so that no file is changed and none is left half-written.
    unreadable = [k for k, v in read_versions(root).items() if v == "?"]
    if unreadable:
        raise SystemExit(
            "No version where the script expects one, so nothing was changed: "
            + ", ".join(unreadable)
        )
    texts: dict[str, tuple[str, str]] = {}
    for place in PLACES:
        text, newline = texts.get(place.path) or _read(root / place.path)
        match = place.pattern.search(text)
        if match is None:
            raise SystemExit(f"{place.path}: no version where one was expected")
        start, end = match.span("value")
        texts[place.path] = (
            text[:start] + spelling[place.python] + text[end:],
            newline,
        )
    for path, (text, newline) in texts.items():
        _write(root / path, text, newline)
    left = problems(root, version)
    if left:
        raise SystemExit("After writing, the files disagree:\n  " + "\n  ".join(left))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("version", nargs="?", help="such as 1.0.0 or 1.0.0-rc.1")
    parser.add_argument("--check", action="store_true", help="only check agreement")
    parser.add_argument("--tag", help="with --check: the release tag, such as v1.0.0")
    args = parser.parse_args(argv)
    if args.check == (args.version is not None) or (
        args.tag is not None and not args.check
    ):
        parser.error("give a version to set, or --check (optionally with --tag)")
    if args.check:
        expected = args.tag.removeprefix("v") if args.tag is not None else None
        found = problems(ROOT, expected)
        if found:
            print("The version check failed:", *found, sep="\n  ")
            return 1
        print(read_versions(ROOT)["package.json"])
        return 0
    version = args.version.removeprefix("v")
    try:
        pep440(version)
    except ValueError as error:
        parser.error(str(error))
    set_version(version, ROOT)
    print(f"Set {version} ({pep440(version)} for Python) in:")
    for path in dict.fromkeys(place.path for place in PLACES):
        print(f"  {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
