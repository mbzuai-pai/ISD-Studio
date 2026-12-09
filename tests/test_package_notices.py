"""The package notice generator fails closed on content it cannot account for."""

import importlib
import sys
from importlib import metadata
from pathlib import Path
from typing import Any

import pytest

PACKAGING = Path(__file__).resolve().parents[1] / "packaging"


@pytest.fixture(scope="module")
def notices() -> Any:
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module("collect_notices")
    finally:
        sys.path.remove(str(PACKAGING))


def frozen(pure: list[str], binaries: tuple[str, ...] = ()) -> dict[str, set[str]]:
    return {
        "pyz": set(pure),
        "b": set(binaries),
        "s": {"pyiboot01_bootstrap"},
        "m": {"struct", "pyimod01_archive"},
    }


def manifest(
    pure: list[list[str]], binaries: list[list[str]] | None = None
) -> dict[str, Any]:
    return {
        "base_prefix": sys.base_prefix,
        "pure": pure,
        "binaries": binaries or [],
        "datas": [],
        "scripts": [],
    }


def test_notice_file_names(notices: Any, tmp_path: Path) -> None:
    for name in ("LICENSE", "LICENSE-MIT", "COPYING.txt", "NOTICE", "license.md"):
        (tmp_path / name).write_text("text")
        assert notices.is_notice_file(tmp_path / name)
    for name in ("license.py", "licenses.json", "README.md"):
        (tmp_path / name).write_text("text")
        assert not notices.is_notice_file(tmp_path / name)


def test_archive_must_match_its_manifest(notices: Any) -> None:
    groups = frozen(["json"], binaries=("libextra.so",))
    with pytest.raises(notices.NoticeError, match="differ from the analysis"):
        notices.check_frozen_contents(groups, manifest([["json", "json.py"]]))


@pytest.mark.parametrize(
    "module", ["riboloop.model", "torch", "transformers.models", "mypy.api"]
)
def test_provider_and_development_modules_fail(notices: Any, module: str) -> None:
    groups = frozen([module])
    with pytest.raises(notices.NoticeError, match="Provider or development modules"):
        notices.check_frozen_contents(groups, manifest([[module, "x.py"]]))


def test_model_weights_fail(notices: Any) -> None:
    groups = frozen(["json"], binaries=("heads/model.safetensors",))
    with pytest.raises(notices.NoticeError, match="Model weights"):
        notices.check_frozen_contents(
            groups,
            manifest([["json", "json.py"]], [["heads/model.safetensors", "x"]]),
        )


def test_unowned_file_fails(notices: Any, tmp_path: Path) -> None:
    stray = tmp_path / "stray.py"
    stray.write_text("")
    with pytest.raises(notices.NoticeError, match="No distribution owns"):
        notices.frozen_python(manifest([["stray", str(stray)]]), {})


def test_unreviewed_native_library_fails(notices: Any) -> None:
    dist = metadata.distribution("pytest")
    owned = next(
        str(dist.locate_file(f)) for f in dist.files or [] if f.name == "__init__.py"
    )
    with pytest.raises(notices.NoticeError, match="Unreviewed native library"):
        notices.frozen_python(manifest([], [["native.so", owned]]), {})


def test_component_without_licence_text_fails(
    notices: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(notices, "OUTPUT", tmp_path)
    component = notices.Component(
        "Python service", "example", "1.0", "MIT", "https://example.org", []
    )
    component.texts.append(tmp_path / "missing-LICENSE")
    with pytest.raises(notices.NoticeError, match="Missing licence text"):
        notices.write_notices(
            "target", PACKAGING / "collect_notices.py", [component], [], tmp_path
        )
