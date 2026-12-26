"""The package notice generator fails closed on content it cannot account for."""

import ast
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
    "module",
    [
        "riboloop.model",
        "torch",
        "transformers.models",
        "mypy.api",
        "nvidia.cudnn",
        "triton.language",
    ],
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
            "target", PACKAGING / "collect_notices.py", [component], [], tmp_path, {}
        )


def test_base_interpreter_packages_are_not_cpython(
    notices: Any, tmp_path: Path
) -> None:
    base = tmp_path / "base"
    stdlib = base / "lib/python3.11/json/__init__.py"
    package = base / "lib/python3.11/site-packages/extra/__init__.py"
    for path in (stdlib, package):
        path.parent.mkdir(parents=True)
        path.write_text("")
    assert notices.cpython_file(stdlib, base)
    assert not notices.cpython_file(package, base)
    frozen_manifest = {**manifest([["extra", str(package)]]), "base_prefix": str(base)}
    with pytest.raises(notices.NoticeError, match="No distribution owns"):
        notices.frozen_python(frozen_manifest, {})


def cli(binary: bytes) -> Any:
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module("collect_notices").TauriCli("2.99.0", binary)
    finally:
        sys.path.remove(str(PACKAGING))


def test_bundler_downloads_are_read_from_the_cli(notices: Any) -> None:
    binary = (
        b"..https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.13/"
        b"nsis-3.13.zipDB14..nsis_tauri_utils-v0.6.1/nsis_tauri_utils.zip83AE.."
    )
    assert cli(binary).download("NSIS") == "3.13"
    assert cli(binary).download("nsis_tauri_utils") == "0.6.1"
    with pytest.raises(notices.NoticeError, match="Cannot read the gst-plugin-tauri"):
        cli(binary).download("gst-plugin-tauri")


def test_unreviewed_bundler_release_fails(notices: Any) -> None:
    binary = b"binary-releases/releases/download/nsis-3.14/nsis-3.14.zip"
    with pytest.raises(notices.NoticeError, match="reviewed for 3.13"):
        cli(binary).download("NSIS")


def test_gstreamer_plugin_hashes(notices: Any) -> None:
    first, second = "AB" * 32, "cd" * 32
    binary = f"bundle::linux::gst_plugin{first}{second}libgsttauriasset.so".encode()
    assert cli(binary).gstreamer_plugin_hashes() == [first.lower(), second]


def test_webview2_loader_version(notices: Any, tmp_path: Path) -> None:
    dll = tmp_path / "WebView2Loader.dll"
    fixed = (0xFEEF04BD).to_bytes(4, "little") + bytes(4)
    fixed += ((1 << 16) | 0).to_bytes(4, "little")
    fixed += ((3800 << 16) | 47).to_bytes(4, "little")
    dll.write_bytes(b"MZ" + bytes(100) + fixed)
    assert notices.file_version(dll) == "1.0.3800.47"
    with pytest.raises(notices.NoticeError, match="reviewed for 1.0.3800.47"):
        notices.reviewed("WebView2 SDK", "1.0.3900.1", "webview2-com-sys")


def test_unrecorded_font_fails(
    notices: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(notices, "ROOT", tmp_path)
    monkeypatch.setattr(notices, "DESKTOP", tmp_path / "apps/desktop")
    font = tmp_path / "apps/desktop/src/assets/other/Display.woff2"
    font.parent.mkdir(parents=True)
    font.write_bytes(b"wOF2")
    with pytest.raises(notices.NoticeError, match="has no recorded licence"):
        notices.vendored_fonts()


def test_embedded_npm_code_is_listed_while_present(
    notices: Any, tmp_path: Path
) -> None:
    folder = tmp_path / "tailwindcss"
    folder.mkdir()
    marker = notices.EMBEDDED_NPM["tailwindcss"][-1]
    (folder / "preflight.css").write_text(f"/* {marker} */\nabbr {{}}\n")
    component = notices.embedded_npm("tailwindcss", folder)
    assert (component.name, component.version, component.license) == (
        "modern-normalize",
        "2.0.0",
        "MIT",
    )
    assert all(path.is_file() for path in component.texts)
    (folder / "preflight.css").write_text("/* rewritten */\n")
    with pytest.raises(notices.NoticeError, match="review EMBEDDED_NPM"):
        notices.embedded_npm("tailwindcss", folder)


def test_installed_tailwind_carries_modern_normalize(notices: Any) -> None:
    folder = notices.DESKTOP / "node_modules/tailwindcss"
    if not folder.is_dir():
        pytest.skip("npm packages are not installed")
    assert notices.embedded_npm("tailwindcss", folder).name == "modern-normalize"


def test_cli_package_for_each_target(notices: Any) -> None:
    assert notices.cli_package("aarch64-apple-darwin") == "cli-darwin-arm64"
    assert notices.cli_package("x86_64-unknown-linux-gnu") == "cli-linux-x64-gnu"
    assert notices.cli_package("x86_64-pc-windows-msvc") == "cli-win32-x64-msvc"


def test_studios_own_packages_are_not_attributed_to_a_distribution(
    notices: Any, tmp_path: Path
) -> None:
    root = Path(notices.ROOT)
    for name in (
        "isd_studio/runtime.py",
        "isd_workspace_protocol/refs.py",
        "isd_agent_bridge/redact.py",
    ):
        assert notices.is_studio_source((root / "src" / name).resolve()), name
    for other in (
        root / "src" / "isd_studio_look_alike" / "x.py",
        tmp_path / "isd_workspace_protocol" / "refs.py",
    ):
        assert not notices.is_studio_source(other.resolve()), other


def test_the_packages_the_project_store_imports_from_this_repository_are_listed(
    notices: Any,
) -> None:
    source = (Path(notices.ROOT) / "src/isd_studio/workspace/store.py").read_text()
    imported = {
        node.module.split(".")[0]
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.ImportFrom) and node.module
    }
    ours = {name for name in imported if name.startswith("isd_")}
    assert (
        "isd_workspace_protocol" in ours
    )  # the service imports it once it opens projects
    assert ours <= set(notices.STUDIO_PACKAGES)


def test_the_notices_account_for_every_package_of_ours_that_the_service_imports(
    notices: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The desktop build runs the real function over what PyInstaller found. Run here over
    the packages of this repository that the service's code imports, inside functions too,
    a new one that is not counted as Studio's own fails in the suite and not in the build.
    """
    source = Path(notices.ROOT) / "src"
    found: set[str] = set()
    waiting = ["isd_studio"]
    while waiting:
        package = waiting.pop()
        if package in found:
            continue
        found.add(package)
        for path in (source / package).rglob("*.py"):
            for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
                if isinstance(node, ast.Import):
                    names = [alias.name for alias in node.names]
                elif isinstance(node, ast.ImportFrom) and not node.level:
                    names = [str(node.module)]
                else:
                    continue
                tops = [name.split(".")[0] for name in names]
                waiting += [top for top in tops if top.startswith("isd_")]
    assert (
        "isd_workspace_protocol" in found
    )  # the queue's record of who submitted a job
    assert "isd_agent_bridge" in found  # the redactor of what the service logs

    # The build's bootloader, which the function always lists, is not installed for tests.
    installed = metadata.distribution
    monkeypatch.setattr(
        notices.metadata,
        "distribution",
        lambda name: installed("pytest" if name == "pyinstaller" else name),
    )
    modules = [
        [name, str(path)] for name in found for path in (source / name).rglob("*.py")
    ]
    components, native = notices.frozen_python(manifest(modules), {})
    assert [c.name for c in components] == ["pytest"] and not native
