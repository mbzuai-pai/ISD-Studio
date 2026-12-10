"""Studio's version is the same in every manifest and lock file.

``packaging/set_version.py`` sets it; this test fails when the files disagree, for
example after a hand edit of one of them.
"""

import importlib
import shutil
import sys
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[1]
PACKAGING = ROOT / "packaging"


def load() -> ModuleType:
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module("set_version")
    finally:
        sys.path.remove(str(PACKAGING))


set_version = load()


def test_the_version_is_the_same_everywhere() -> None:
    assert set_version.problems() == []


def test_every_place_is_read() -> None:
    versions = set_version.read_versions()
    assert len(versions) == len(set_version.PLACES) == 8
    assert "?" not in versions.values()
    paths = {place.path for place in set_version.PLACES}
    assert {"pyproject.toml", "uv.lock", "apps/desktop/src-tauri/Cargo.lock"} <= paths


@pytest.mark.parametrize(
    ("semver", "pep440"),
    [
        ("1.0.0", "1.0.0"),
        ("0.5.0-dev.0", "0.5.0.dev0"),
        ("1.0.0-alpha.1", "1.0.0a1"),
        ("1.0.0-beta.2", "1.0.0b2"),
        ("1.0.0-rc.1", "1.0.0rc1"),
        ("10.20.30-rc.10", "10.20.30rc10"),
    ],
)
def test_the_two_spellings(semver: str, pep440: str) -> None:
    assert set_version.pep440(semver) == pep440
    assert set_version.semver(pep440) == semver


@pytest.mark.parametrize(
    "version", ["1.0", "v1.0.0", "1.0.0-rc1", "1.0.0-preview.1", "01.0.0", "1.0.0+1"]
)
def test_other_versions_are_refused(version: str) -> None:
    with pytest.raises(ValueError, match="not a version this script sets"):
        set_version.pep440(version)


@pytest.fixture
def copy(tmp_path: Path) -> Path:
    for path in {place.path for place in set_version.PLACES}:
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / path, tmp_path / path)
    return tmp_path


def test_setting_changes_only_the_version_values(copy: Path) -> None:
    # A version the repository never states, so that all eight values must change
    # whatever version the repository is at.
    target, python = "9.8.7-rc.6", "9.8.7rc6"
    assert {target, python}.isdisjoint(set_version.read_versions(ROOT).values())
    before = {
        p: (copy / p).read_text("utf-8") for p in {x.path for x in set_version.PLACES}
    }
    set_version.set_version(target, copy)
    assert set_version.problems(copy, target) == []
    versions = set_version.read_versions(copy)
    assert versions["pyproject.toml"] == versions["uv.lock"] == python
    assert (
        versions["Cargo.lock"] == versions["package-lock.json, root package"] == target
    )
    changed = 0
    for path, text in before.items():
        after = (copy / path).read_text("utf-8").splitlines()
        lines = text.splitlines()
        assert len(after) == len(lines), path
        for old, new in zip(lines, after, strict=True):
            if old != new:
                changed += 1
                assert "version" in old and "9.8.7" in new, (path, old, new)
    assert changed == 8


def test_a_disagreeing_file_is_named(copy: Path) -> None:
    cargo = copy / "apps/desktop/src-tauri/Cargo.toml"
    text = cargo.read_text("utf-8")
    version = set_version.read_versions(copy)["Cargo.toml"]
    cargo.write_text(
        text.replace(f'version = "{version}"', 'version = "9.9.9"', 1), "utf-8"
    )
    found = set_version.problems(copy)
    assert "Cargo.toml: 9.9.9" in found


def test_a_value_the_pattern_misses_is_reported(copy: Path) -> None:
    # A package.json whose first key is no longer the name: the pattern would replace
    # nothing, so the check must not trust the parsed value alone.
    path = copy / "apps/desktop/package.json"
    text = path.read_text("utf-8")
    path.write_text(text.replace("{\n", '{\n\t"private": true,\n', 1), "utf-8")
    assert set_version.read_versions(copy)["package.json"] == "?"
    assert set_version.problems(copy)
    before = {p: (copy / p).read_bytes() for p in {x.path for x in set_version.PLACES}}
    with pytest.raises(SystemExit, match="nothing was changed: package.json"):
        set_version.set_version("1.0.0", copy)
    after = {p: (copy / p).read_bytes() for p in before}
    assert after == before  # no file was written, not even those that were readable


def test_the_tag_must_match(copy: Path) -> None:
    current = set_version.read_versions(copy)["package.json"]
    assert set_version.problems(copy, current) == []
    found = set_version.problems(copy, "1.0.0" if current != "1.0.0" else "1.0.1")
    assert found and found[-1].startswith("expected: ")
    [refusal] = set_version.problems(copy, "1.0")
    assert refusal.startswith("'1.0' is not a version this script sets")


def test_the_command_line(copy: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(set_version, "ROOT", copy)
    assert set_version.main(["--check"]) == 0
    assert set_version.main(["v1.0.0"]) == 0
    assert set_version.main(["--check", "--tag", "v1.0.0"]) == 0
    assert set_version.main(["--check", "--tag", "v1.0.1"]) == 1
    assert set_version.main(["--check", "--tag", ""]) == 1  # an empty tag is compared
    with pytest.raises(SystemExit):
        set_version.main([])
    with pytest.raises(SystemExit):
        set_version.main(["1.0.0", "--check"])


def test_line_ends_are_kept(copy: Path) -> None:
    # A Windows checkout can have CRLF line ends; the script must not change them.
    cargo = copy / "apps/desktop/src-tauri/Cargo.toml"
    cargo.write_bytes(cargo.read_bytes().replace(b"\n", b"\r\n"))
    lf = copy / "pyproject.toml"
    set_version.set_version("1.0.0", copy)
    assert b"\r\n" not in lf.read_bytes()
    data = cargo.read_bytes()
    assert data.count(b"\n") == data.count(b"\r\n") > 0
    assert set_version.problems(copy, "1.0.0") == []
