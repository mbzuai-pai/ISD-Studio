"""Generate the licence texts and third-party notices shipped in a desktop package.

Run by build_sidecar.py in the locked build environment, after PyInstaller has frozen
the service and before ``tauri build`` bundles ``apps/desktop/src-tauri/notices``.
Inputs are the frozen service and its analysis manifest, the interpreter, uv.lock,
the frontend package-lock.json and the target-resolved Cargo graphs. Every file in
the frozen service must belong to a distribution with a recorded licence, otherwise
the build fails. Provider code, model weights and development tools must be absent.
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import site
import subprocess
import sys
import sysconfig
import tarfile
import tomllib
import urllib.request
import zipfile
from dataclasses import dataclass, field
from importlib import import_module, metadata
from pathlib import Path
from typing import Any

from service_digest import service_digest

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "apps/desktop"
SIDECAR = ROOT / "build/sidecar"
SOURCES = ROOT / "build/notice-sources"
SUPPLEMENT = ROOT / "packaging/licenses"
OUTPUT = DESKTOP / "src-tauri/notices"

NOTICE_PREFIXES = ("license", "licence", "copying", "notice", "copyright", "unlicense")
CODE_SUFFIXES = {".rs", ".py", ".pyi", ".json", ".js", ".ts", ".c", ".h", ".toml"}
SKIPPED_DIRS = {"tests", "test", "benches", "examples", "target", ".github", "docs"}

# Optional provider code and resources are acquired separately (issue #7), and
# development or build tooling must not ship. Matches fail the build.
FORBIDDEN_MODULES = {
    "riboloop",
    "riboloop_bench",
    "riboloop_sae",
    "saeflow",
    "torch",
    "transformers",
    # Installed with the CUDA build of PyTorch by provider setup, never shipped (#69).
    "nvidia",
    "triton",
    "huggingface_hub",
    "mypy",
    "pytest",
    "_pytest",
    "ruff",
    "setuptools",
    "pkg_resources",
    "_distutils_hack",
    "PyInstaller",
}
WEIGHT_SUFFIXES = (".safetensors", ".pt", ".pth", ".ckpt", ".onnx", ".gguf", ".h5")
WINDOWS_SYSTEM_DLL = re.compile(
    r"^(ucrtbase\.dll|api-ms-win-.*|ext-ms-win-.*)$", re.IGNORECASE
)

# Native code from site-packages is accepted only after its embedded components are
# accounted for. A Rust extension embeds the crates resolved from its locked sdist;
# cryptography's wheel also links OpenSSL statically. cffi links libffi. pywin32
# (Windows, required by the MCP SDK) compiles only its own sources.
RUST_EXTENSIONS = {"pydantic-core", "rpds-py", "cryptography"}
OWN_NATIVE_CODE = {"pywin32", "cffi"}
REVIEWED_NATIVE = RUST_EXTENSIONS | OWN_NATIVE_CODE

# Upstream texts for packages that publish no licence file of their own.
CRATE_FALLBACK = {
    "alloc-stdlib": ["alloc-stdlib.txt"],
    "dlopen2": ["dlopen2.txt"],
    "dlopen2_derive": ["dlopen2.txt"],
    "jni-sys-macros": ["jni-sys-macros.txt"],
    "libappindicator-sys": ["libappindicator-sys.txt"],
    "selectors": ["MPL-2.0.txt"],
}
CRATE_FAMILY_FALLBACK = {
    ("objc2", "block2", "dispatch2"): ["objc2.txt", "objc2-upstream.md"],
    ("webview2-com",): ["webview2-rs.txt"],
}
# Dev dependencies whose code or CSS the build puts into the frontend: bundler runtime
# helpers, Tailwind's generated CSS with its preflight, and tw-animate-css's CSS.
BUNDLER_RUNTIME = {
    "node_modules/vite",
    "node_modules/rolldown",
    "node_modules/tailwindcss",
    "node_modules/tw-animate-css",
}
NPM_FALLBACK = {"react-remove-scroll-bar": ["react-remove-scroll-bar.txt"]}
# Code that an npm package carries from another publisher and that reaches the
# frontend: package -> (name, version, licence, source, licence text, file, marker).
# Tailwind's preflight (its base styles, compiled into the frontend CSS) reproduces
# rules and comments of modern-normalize 2.0.0. The build fails when the file no longer
# contains the marker, so the entry is reviewed when the package changes.
EMBEDDED_NPM = {
    "tailwindcss": (
        "modern-normalize",
        "2.0.0",
        "MIT",
        "https://github.com/sindresorhus/modern-normalize/tree/v2.0.0",
        "modern-normalize.txt",
        "preflight.css",
        "Add the correct text decoration in Chrome, Edge, and Safari.",
    ),
}
# Font files committed to the frontend source rather than installed from npm, by
# folder: name, licence, source and the licence text beside them. A font file anywhere
# else in the frontend source fails the build until it is recorded here.
VENDORED_FONTS = {
    "apps/desktop/src/assets/brand/fonts": (
        "Inter",
        "OFL-1.1",
        "https://github.com/rsms/inter",
        "OFL.txt",
    ),
}
FONT_SUFFIXES = {".woff", ".woff2", ".ttf", ".otf", ".eot"}
# Components that come from outside every lockfile. Each version is read from the
# build: from the installed Tauri CLI, whose bundler downloads them, or from the locked
# crate that carries the file. The licence texts in packaging/licenses (and the plugin
# source below) were checked for these releases. Any other release fails the build
# until its texts are checked and this table is updated.
REVIEWED_RELEASES = {
    "WebView2 SDK": "1.0.3800.47",
    "NSIS": "3.13",
    "nsis_tauri_utils": "0.6.1",
    "gst-plugin-tauri": "0.0.2",
}
# Where the Tauri CLI records what its bundler downloads.
BUNDLER_PATTERNS = {
    "NSIS": rb"binary-releases/releases/download/nsis-([0-9][0-9.]*)/nsis-",
    "nsis_tauri_utils": rb"nsis_tauri_utils-v([0-9][0-9.]*)/nsis_tauri_utils\.zip",
    "gst-plugin-tauri": rb"tauri-gstreamer-plugin/releases/download/gst-plugin-tauri-v"
    rb"([0-9][0-9.]*)",
}
# The SHA-256 values the bundler accepts for the prebuilt plugin, one per architecture.
GSTREAMER_PLUGIN_HASHES = rb"gst_plugin((?:[0-9A-Fa-f]{64})+)libgsttauriasset\.so"
# The bundler adds that prebuilt plugin to every Linux package. Its crates are resolved
# from the source of the reviewed release (the commit tagged gst-plugin-tauri-v0.0.2),
# whose Cargo.lock must match this hash.
GSTREAMER_PLUGIN = {
    "commit": "17eb91d8402ed0286ed0be6a086acad8e10e6c15",
    "lock_sha256": "550165167cf55d722d8aaac7aa56a9c3ea666ff987dc1f54c2b610d6801c32fe",
}


@dataclass
class Component:
    layer: str
    name: str
    version: str
    license: str
    source: str
    texts: list[Path]
    note: str = ""
    refs: list[int] = field(default_factory=list)


class NoticeError(RuntimeError):
    """A shipped component lacks a recorded licence, or forbidden content was found."""


def is_notice_file(path: Path) -> bool:
    name = path.name.lower()
    return (
        name.startswith(NOTICE_PREFIXES)
        and path.suffix.lower() not in CODE_SUFFIXES
        and path.is_file()
    )


def read_text(path: Path) -> str:
    data = path.read_bytes()
    try:
        return data.decode("utf-8-sig").strip()
    except UnicodeDecodeError:
        return data.decode("latin-1").strip()


def host_target() -> str:
    info = subprocess.check_output(["rustc", "-vV"], text=True)
    return next(
        line.split()[1] for line in info.splitlines() if line.startswith("host:")
    )


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


# --- Frozen Python service -------------------------------------------------------


def archive_contents(binary: Path) -> dict[str, set[str]]:
    """Entries of the PyInstaller archive, grouped by type code; PYZ modules under "pyz"."""
    readers = import_module("PyInstaller.archive.readers")
    archive = readers.CArchiveReader(str(binary))
    groups: dict[str, set[str]] = {"pyz": set()}
    for name, entry in archive.toc.items():
        kind = str(entry[-1])
        groups.setdefault(kind, set()).add(name.replace("\\", "/"))
        if kind == "z":
            groups["pyz"].update(archive.open_embedded_archive(name).toc)
    return groups


def check_frozen_contents(
    groups: dict[str, set[str]], manifest: dict[str, Any]
) -> None:
    def names(key: str) -> set[str]:
        return {str(n).replace("\\", "/") for n, _ in manifest[key]}

    bootstrap = {n for n in groups.get("m", set()) if n.startswith("pyimod")} | {
        "struct"
    }
    # PyInstaller files data under the binary type code on some platforms, so data
    # files and libraries are compared together.
    expected = {
        "files": names("binaries") | names("datas"),
        "s": names("scripts") | {"pyiboot01_bootstrap"},
        "m": bootstrap,
    }
    for kind, wanted in expected.items():
        found = (
            groups.get("b", set()) | groups.get("x", set())
            if kind == "files"
            else groups.get(kind, set())
        )
        if found != wanted:
            raise NoticeError(
                f"Frozen archive entries of type {kind!r} differ from the analysis "
                f"manifest (only in archive: {sorted(found - wanted)}; only in "
                f"manifest: {sorted(wanted - found)}). Rebuild the sidecar first."
            )
    if not groups["pyz"] <= names("pure"):
        raise NoticeError("Frozen modules differ from the analysis manifest")

    everything = set().union(*groups.values())
    top = {re.split(r"[/.]", n, maxsplit=1)[0] for n in everything}
    if blocked := sorted(top & FORBIDDEN_MODULES):
        raise NoticeError(f"Provider or development modules in the service: {blocked}")
    if weights := sorted(
        n
        for n in everything
        if n.lower().endswith(WEIGHT_SUFFIXES) or "pytorch_model" in n.lower()
    ):
        raise NoticeError(f"Model weights in the frozen service: {weights}")
    if system := sorted(
        n for n in everything if WINDOWS_SYSTEM_DLL.match(Path(n).name)
    ):
        raise NoticeError(f"Operating-system DLLs in the frozen service: {system}")


def distribution_files(base: Path) -> dict[Path, metadata.Distribution]:
    """Installed files by owning distribution, including the base interpreter's own
    site-packages, which the build environment does not see but PyInstaller can."""
    owners: dict[Path, metadata.Distribution] = {}
    paths = [*sys.path, *site.getsitepackages([str(base)])]
    for dist in metadata.distributions(path=paths):
        for item in dist.files or []:
            owners.setdefault(Path(str(dist.locate_file(item))).resolve(), dist)
    return owners


def cpython_file(path: Path, base: Path) -> bool:
    """A file of the interpreter or its standard library, not of a package in it."""
    return path.is_relative_to(base) and not {"site-packages", "dist-packages"} & set(
        path.relative_to(base).parts
    )


def canonical(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def declared_license(dist: metadata.Distribution) -> str:
    meta = dist.metadata
    if canonical(meta["Name"]) == "pyinstaller":
        return "GPL-2.0-or-later WITH Bootloader-exception"
    if expression := meta.get_all("License-Expression"):
        return str(expression[0])
    classifiers = [
        c.removeprefix("License :: ").removeprefix("OSI Approved :: ")
        for c in meta.get_all("Classifier") or []
        if c.startswith("License ::")
    ]
    if classifiers:
        return " / ".join(classifiers)
    raw = str((meta.get_all("License") or [""])[0]).strip()
    return raw.splitlines()[0][:80] if raw else ""


def python_license_files(dist: metadata.Distribution) -> list[Path]:
    files = [
        Path(str(dist.locate_file(f)))
        for f in dist.files or []
        if Path(str(f)).name.lower().startswith(NOTICE_PREFIXES)
    ]
    return sorted({f for f in files if is_notice_file(f)})


STUDIO_PACKAGES = ("isd_studio", "isd_workspace_protocol", "isd_agent_bridge")
"""The packages of this repository that the frozen service contains. They are Studio's own
code under LICENSE, whether the build installed the project or only put ``src/`` on the
path. The service imports ``isd_agent_bridge`` for the redactor it shares with it."""


def is_studio_source(path: Path) -> bool:
    """Whether a file of the frozen service is a source file of Studio's own packages."""
    return any(
        path.is_relative_to((ROOT / "src" / name).resolve()) for name in STUDIO_PACKAGES
    )


def frozen_python(
    manifest: dict[str, Any], groups: dict[str, set[str]]
) -> tuple[list[Component], list[str]]:
    base = Path(manifest["base_prefix"]).resolve()
    entry = (ROOT / "packaging/service_entry.py").resolve()
    work = (SIDECAR / "work").resolve()
    owners = distribution_files(base)
    used: dict[str, metadata.Distribution] = {}
    native: list[str] = []
    stdlib = set(sys.stdlib_module_names)
    # A module entry without a source is a namespace package: a name with no file.
    # Its modules and data files, if any, are attributed separately.

    for key in ("pure", "binaries", "datas", "scripts"):
        for name, source in manifest[key]:
            if key == "pure" and source in ("-", ""):
                continue
            path = Path(source).resolve()
            if is_studio_source(path) or path == entry:
                continue
            # A package's own record decides first, so that a package installed in
            # the base interpreter is not listed under CPython's licence.
            if path in owners:
                dist = owners[path]
                owner = canonical(dist.metadata["Name"])
                if owner == "isd-studio":
                    continue  # Studio's own metadata, under LICENSE and LICENSE-DOCS
                used[owner] = dist
            elif cpython_file(path, base):
                owner = "CPython"
            elif path.is_relative_to(work) and name == "base_library.zip":
                members = zipfile.ZipFile(path).namelist()
                if any(m.split("/")[0].split(".")[0] not in stdlib for m in members):
                    raise NoticeError("base_library.zip contains non-standard modules")
                owner = "CPython"
            else:
                raise NoticeError(f"No distribution owns {name} ({source})")
            if key == "binaries":
                native.append(f"{name} [{owner}]")
                if owner != "CPython" and owner not in REVIEWED_NATIVE:
                    raise NoticeError(
                        f"Unreviewed native library {name} from {owner}. Record the "
                        "components it embeds before shipping it."
                    )
    used["pyinstaller"] = metadata.distribution("pyinstaller")  # bootloader

    components = []
    for owner, dist in sorted(used.items()):
        version = dist.version
        name = dist.metadata["Name"]
        texts = python_license_files(dist)
        license_name = declared_license(dist)
        if not texts or not license_name:
            raise NoticeError(
                f"No recorded licence for Python package {name} {version}"
            )
        note = (
            "Bootloader embedded in the service executable; the bootloader exception "
            "permits distribution under other terms."
            if owner == "pyinstaller"
            else ""
        )
        components.append(
            Component(
                "Python service",
                name,
                version,
                license_name,
                f"https://pypi.org/project/{name}/{version}/",
                texts,
                note,
            )
        )
    return components, sorted(native)


def python_distribution(native: list[str]) -> Component:
    build_file = Path(sys.base_prefix) / "BUILD"
    reviewed = read_text(SUPPLEMENT / "python-standalone/BUILD")
    actual = read_text(build_file) if build_file.is_file() else "unknown"
    if actual != reviewed:
        raise NoticeError(
            f"Python distribution build {actual} has no reviewed notice set "
            f"(reviewed: {reviewed}). Freeze with the uv-managed CPython pinned in the "
            "workflow, or review and update packaging/licenses/python-standalone."
        )
    stdlib_license = Path(sysconfig.get_path("stdlib")) / "LICENSE.txt"
    if not stdlib_license.is_file():
        stdlib_license = Path(sys.base_prefix) / "LICENSE.txt"
    components = sorted((SUPPLEMENT / "python-standalone").glob("LICENSE.*.txt"))
    return Component(
        "Python service",
        "CPython (python-build-standalone)",
        f"{sys.version.split()[0]}+{actual}",
        "PSF-2.0 and component licences",
        f"https://github.com/astral-sh/python-build-standalone/releases/tag/{actual}",
        [stdlib_license, *components],
        "Interpreter, standard library and the native libraries linked into it. "
        "Native libraries in the frozen service: " + ", ".join(native),
    )


# --- Rust ------------------------------------------------------------------------


def cargo_lock_checksums(lock: Path) -> dict[tuple[str, str], str]:
    data = tomllib.loads(lock.read_text(encoding="utf-8"))
    return {
        (p["name"], p["version"]): p["checksum"]
        for p in data.get("package", [])
        if "checksum" in p
    }


def shipped_crates(manifest: Path, target: str) -> list[dict[str, Any]]:
    """Registry crates reachable through normal and build dependencies for target."""
    data = json.loads(
        subprocess.check_output(
            [
                "cargo",
                "metadata",
                "--locked",
                "--format-version",
                "1",
                "--filter-platform",
                target,
                "--manifest-path",
                str(manifest),
            ],
            cwd=manifest.parent,
        )
    )
    nodes = {n["id"]: n for n in data["resolve"]["nodes"]}
    keep: set[str] = set()
    # A virtual workspace (cryptography) has no root package; start from its members.
    root = data["resolve"]["root"]
    pending = [root] if root else list(data["workspace_members"])
    while pending:
        key = pending.pop()
        if key in keep:
            continue
        keep.add(key)
        pending.extend(
            d["pkg"]
            for d in nodes[key]["deps"]
            if any(k["kind"] != "dev" for k in d["dep_kinds"])
        )
    return [p for p in data["packages"] if p["id"] in keep and p["source"]]


def crate_license_files(folder: Path, name: str) -> list[Path]:
    files = sorted(
        f
        for f in folder.rglob("*")
        if is_notice_file(f)
        and len(f.relative_to(folder).parts) <= 3
        and not SKIPPED_DIRS & set(f.relative_to(folder).parts[:-1])
    )
    if files:
        return files
    fallback = CRATE_FALLBACK.get(name)
    if fallback is None:
        fallback = next(
            (
                texts
                for prefixes, texts in CRATE_FAMILY_FALLBACK.items()
                if name.startswith(prefixes)
            ),
            [],
        )
    return [SUPPLEMENT / f for f in fallback]


def covered_source(pkg: dict[str, Any], checksum: str, destination: Path) -> Path:
    """Copy the original .crate archive, verified against the Cargo.lock checksum."""
    name, version = pkg["name"], pkg["version"]
    crate = f"{name}-{version}.crate"
    folder = Path(pkg["manifest_path"]).parent
    cached = folder.parents[2] / "cache" / folder.parent.name / crate
    target = destination / crate
    if cached.is_file():
        shutil.copyfile(cached, target)
    else:
        urllib.request.urlretrieve(
            f"https://static.crates.io/crates/{name}/{crate}", target
        )
    if sha256(target) != checksum:
        raise NoticeError(f"{crate} does not match its Cargo.lock checksum")
    return target


def reviewed(component: str, found: str, where: str) -> str:
    expected = REVIEWED_RELEASES[component]
    if found != expected:
        raise NoticeError(
            f"{where} uses {component} {found}, but the notices were reviewed for "
            f"{expected}. Check its licence texts in packaging/licenses (for the "
            "GStreamer plugin, also GSTREAMER_PLUGIN) and update REVIEWED_RELEASES in "
            "packaging/collect_notices.py."
        )
    return found


def cli_package(target: str) -> str:
    """The npm package of the Tauri CLI for a Rust host target."""
    arch = {"x86_64": "x64", "aarch64": "arm64", "i686": "ia32"}[target.split("-")[0]]
    if target.endswith("apple-darwin"):
        return f"cli-darwin-{arch}"
    if target.endswith("windows-msvc"):
        return f"cli-win32-{arch}-msvc"
    if target.endswith("linux-gnu"):
        return f"cli-linux-{arch}-gnu"
    raise NoticeError(f"No Tauri CLI package recorded for {target}")


@dataclass
class TauriCli:
    """The installed Tauri CLI. Its bundler adds downloaded tools to the packages."""

    version: str
    binary: bytes

    @classmethod
    def installed(cls, target: str) -> TauriCli:
        """The CLI binary npm installed for this host (on Linux it installs both the
        glibc and the musl one)."""
        lock = json.loads((DESKTOP / "package-lock.json").read_text(encoding="utf-8"))
        version = lock["packages"]["node_modules/@tauri-apps/cli"]["version"]
        name = cli_package(target)
        found = sorted((DESKTOP / "node_modules/@tauri-apps" / name).glob("*.node"))
        if len(found) != 1:
            raise NoticeError(
                f"Expected one Tauri CLI binary in @tauri-apps/{name}, found "
                f"{len(found)}; run npm ci"
            )
        package = json.loads((found[0].parent / "package.json").read_text("utf-8"))
        if package["version"] != version:
            raise NoticeError(
                f"Installed Tauri CLI {package['version']} differs from "
                f"package-lock.json ({version}); run npm ci"
            )
        return cls(version, found[0].read_bytes())

    def download(self, component: str) -> str:
        """The reviewed release of a component the bundler downloads."""
        found = {
            m.group(1).decode().rstrip(".")
            for m in re.finditer(BUNDLER_PATTERNS[component], self.binary)
        }
        if len(found) != 1:
            raise NoticeError(
                f"Cannot read the {component} release from Tauri CLI {self.version} "
                f"(found {sorted(found)}). Check what its bundler downloads and update "
                "BUNDLER_PATTERNS in packaging/collect_notices.py."
            )
        return reviewed(component, found.pop(), f"Tauri CLI {self.version}")

    def gstreamer_plugin_hashes(self) -> list[str]:
        found = re.findall(GSTREAMER_PLUGIN_HASHES, self.binary)
        if len(found) != 1:
            raise NoticeError(
                f"Cannot read the GStreamer plugin hashes from Tauri CLI {self.version}."
                " Update GSTREAMER_PLUGIN_HASHES in packaging/collect_notices.py."
            )
        hashes = found[0].decode().lower()
        return [hashes[i : i + 64] for i in range(0, len(hashes), 64)]


def gstreamer_plugin_manifest() -> Path:
    """Unpack the source of the GStreamer plugin the Tauri bundler adds on Linux."""
    commit = GSTREAMER_PLUGIN["commit"]
    folder = SOURCES / f"tauri-gstreamer-plugin-{commit}"
    if not (folder / "Cargo.lock").is_file():
        SOURCES.mkdir(parents=True, exist_ok=True)
        archive = SOURCES / f"tauri-gstreamer-plugin-{commit}.tar.gz"
        urllib.request.urlretrieve(
            "https://codeload.github.com/tauri-apps/tauri-gstreamer-plugin/tar.gz/"
            + commit,
            archive,
        )
        with tarfile.open(archive) as source:
            source.extractall(SOURCES, filter="data")
    lock = folder / "Cargo.lock"
    if sha256(lock) != GSTREAMER_PLUGIN["lock_sha256"]:
        raise NoticeError("The GStreamer plugin source differs from the reviewed one")
    # The tagged Cargo.toml says 0.0.2 while its Cargo.lock still records the plugin
    # itself as 0.0.1, so `cargo metadata --locked` would have to rewrite the lock.
    # Only that root version differs; give the unpacked manifest the locked one.
    root = next(
        p
        for p in tomllib.loads(lock.read_text(encoding="utf-8"))["package"]
        if "source" not in p
    )
    manifest = folder / "Cargo.toml"
    text = manifest.read_text(encoding="utf-8")
    declared = f'version = "{REVIEWED_RELEASES["gst-plugin-tauri"]}"'
    locked = f'version = "{root["version"]}"'
    if declared in text and declared != locked:
        manifest.write_text(text.replace(declared, locked, 1), encoding="utf-8")
    return manifest


def gstreamer_plugin(manifest: Path, version: str) -> Component:
    folder = manifest.parent
    return Component(
        "Native shell",
        "gst-plugin-tauri (libgsttauriasset.so)",
        version,
        "MIT OR Apache-2.0",
        "https://github.com/tauri-apps/tauri-gstreamer-plugin/tree/"
        + GSTREAMER_PLUGIN["commit"],
        [folder / "LICENSE-MIT", folder / "LICENSE-APACHE-2.0"],
        "Prebuilt by Tauri and added to the Linux package for asset:// media. It "
        "loads the system GStreamer, which is not bundled.",
    )


def rust_components(
    target: str, covered_dir: Path, extensions: set[str], cli: TauriCli
) -> tuple[list[Component], list[str], dict[str, Path]]:
    """Crates in the shell and the Rust extensions, the covered-source archives, and
    the shell's crates by name with their source folders."""
    shell = DESKTOP / "src-tauri/Cargo.toml"
    graphs = [
        ("Native shell", shell, cargo_lock_checksums(shell.with_name("Cargo.lock")))
    ]
    for name in sorted(extensions):
        manifest = rust_sdist_manifest(name)
        graphs.append(
            (
                f"Python service ({name})",
                manifest,
                cargo_lock_checksums(manifest.with_name("Cargo.lock")),
            )
        )
    extra = []
    if "linux" in target:
        version = cli.download("gst-plugin-tauri")
        plugin = gstreamer_plugin_manifest()
        extra.append(gstreamer_plugin(plugin, version))
        graphs.append(
            (
                "Linux GStreamer plugin",
                plugin,
                cargo_lock_checksums(plugin.with_name("Cargo.lock")),
            )
        )
    seen: dict[tuple[str, str], Component] = {}
    covered: list[str] = []
    shell_crates: dict[str, Path] = {}
    for layer, manifest, checksums in graphs:
        for pkg in shipped_crates(manifest, target):
            if manifest == shell:
                shell_crates[pkg["name"]] = Path(pkg["manifest_path"]).parent
            key = (pkg["name"], pkg["version"])
            if key in seen:
                if layer not in seen[key].layer:
                    seen[key].layer += f"; {layer}"
                continue
            license_name = pkg["license"] or (
                f"See {pkg['license_file']}" if pkg.get("license_file") else ""
            )
            folder = Path(pkg["manifest_path"]).parent
            texts = crate_license_files(folder, pkg["name"])
            if not texts or not license_name:
                raise NoticeError(
                    f"No recorded licence for Rust crate {key[0]} {key[1]}"
                )
            crate = f"{key[0]}-{key[1]}.crate"
            note = ""
            if "MPL-2.0" in license_name:
                if key not in checksums:
                    raise NoticeError(f"No Cargo.lock checksum for {crate}")
                covered_source(pkg, checksums[key], covered_dir)
                covered.append(crate)
                note = f"Unmodified covered source: covered-source/{crate}"
            seen[key] = Component(
                layer,
                key[0],
                key[1],
                license_name,
                f"https://static.crates.io/crates/{key[0]}/{crate}",
                texts,
                note,
            )
    return (
        extra + sorted(seen.values(), key=lambda c: (c.name, c.version)),
        covered,
        shell_crates,
    )


def rust_sdist_manifest(name: str) -> Path:
    """Unpack the locked sdist of a Rust extension to resolve the crates in its wheel."""
    lock = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))
    pkg = next(p for p in lock["package"] if p["name"] == name)
    if pkg["version"] != metadata.version(name):
        raise NoticeError(f"Installed {name} differs from uv.lock")
    sdist = pkg["sdist"]
    SOURCES.mkdir(parents=True, exist_ok=True)
    archive = SOURCES / Path(sdist["url"]).name
    if not archive.is_file():
        urllib.request.urlretrieve(sdist["url"], archive)
    if "sha256:" + sha256(archive) != sdist["hash"]:
        archive.unlink()
        raise NoticeError(f"{name} sdist does not match uv.lock")
    folder = SOURCES / f"{name.replace('-', '_')}-{pkg['version']}"
    if not folder.is_dir():
        with tarfile.open(archive) as source:
            source.extractall(SOURCES, filter="data")
    return folder / "Cargo.toml"


def rust_standard_library() -> tuple[Component, Path]:
    sysroot = Path(
        subprocess.check_output(["rustc", "--print", "sysroot"], text=True).strip()
    )
    docs = sysroot / "share/doc/rust"
    attribution = next(
        docs / n
        for n in ("COPYRIGHT-library.html", "COPYRIGHT", "COPYRIGHT.html")
        if (docs / n).is_file()
    )
    version = subprocess.check_output(["rustc", "-V"], text=True).split()[1]
    texts = sorted(f for f in (docs / "licenses").glob("*") if f.is_file())
    return (
        Component(
            "Native shell",
            "Rust standard library",
            version,
            "MIT OR Apache-2.0",
            "https://github.com/rust-lang/rust",
            texts or [docs / "LICENSE-MIT", docs / "LICENSE-APACHE"],
            f"Full attribution for the toolchain: {attribution.name}",
        ),
        attribution,
    )


# --- Frontend and platform components -----------------------------------------------


def frontend_components() -> list[Component]:
    packages = json.loads((DESKTOP / "package-lock.json").read_text(encoding="utf-8"))
    components = []
    for path, pkg in sorted(packages["packages"].items()):
        if not path or (pkg.get("dev") and path not in BUNDLER_RUNTIME):
            continue
        name = path.split("node_modules/")[-1]
        folder = DESKTOP / path
        if not folder.is_dir():
            if pkg.get("optional"):
                continue
            raise NoticeError(f"npm package {name} is not installed; run npm ci")
        texts = sorted(f for f in folder.iterdir() if is_notice_file(f))
        texts = texts or [SUPPLEMENT / f for f in NPM_FALLBACK.get(name, [])]
        if not texts or not pkg.get("license"):
            raise NoticeError(f"No recorded licence for npm package {name}")
        note = "Build output in the frontend (dev dependency)" if pkg.get("dev") else ""
        components.append(
            Component(
                "Frontend",
                name,
                pkg["version"],
                pkg["license"],
                f"https://www.npmjs.com/package/{name}/v/{pkg['version']}",
                texts,
                note,
            )
        )
        if name in EMBEDDED_NPM:
            components.append(embedded_npm(name, folder))
    return components


def embedded_npm(package: str, folder: Path) -> Component:
    name, version, license_name, source, text, carrier, marker = EMBEDDED_NPM[package]
    path = folder / carrier
    if not path.is_file() or marker not in path.read_text(encoding="utf-8"):
        raise NoticeError(
            f"{package}/{carrier} no longer contains the {name} code it is listed with;"
            f" review EMBEDDED_NPM[{package!r}] in packaging/collect_notices.py"
        )
    return Component(
        "Frontend",
        name,
        version,
        license_name,
        source,
        [SUPPLEMENT / text],
        f"Included in {package}'s {carrier}, compiled into the frontend CSS",
    )


def vendored_fonts() -> list[Component]:
    folders: dict[str, list[str]] = {}
    for font in sorted((DESKTOP / "src").rglob("*")):
        if font.suffix.lower() in FONT_SUFFIXES and font.is_file():
            folder = font.parent.relative_to(ROOT).as_posix()
            if folder not in VENDORED_FONTS:
                raise NoticeError(
                    f"Font {font.relative_to(ROOT).as_posix()} has no recorded licence;"
                    " add its folder to VENDORED_FONTS in packaging/collect_notices.py"
                )
            folders.setdefault(folder, []).append(font.name)
    components = []
    for folder, files in folders.items():
        name, license_name, source, text = VENDORED_FONTS[folder]
        components.append(
            Component(
                "Frontend",
                f"{name} font",
                "as committed",
                license_name,
                source,
                [ROOT / folder / text],
                "Font files in the interface: " + ", ".join(files),
            )
        )
    return components


def embedded_libraries(owners: set[str]) -> list[Component]:
    """C libraries that native Python packages link statically or carry with them."""
    found = []
    if "cryptography" in owners:
        backend = import_module("cryptography.hazmat.backends.openssl.backend")
        version = str(backend.backend.openssl_version_text()).split()[1]
        found.append(
            Component(
                "Python service",
                "OpenSSL (linked into cryptography)",
                version,
                "Apache-2.0",
                "https://github.com/openssl/openssl",
                [SUPPLEMENT / "python-standalone/LICENSE.openssl-3.txt"],
                "Statically linked into the cryptography wheel used by the MCP SDK.",
            )
        )
    if "cffi" in owners:
        found.append(
            Component(
                "Python service",
                "libffi (linked into cffi)",
                "bundled with cffi " + metadata.version("cffi"),
                "MIT",
                "https://github.com/libffi/libffi",
                [SUPPLEMENT / "python-standalone/LICENSE.libffi.txt"],
            )
        )
    return found


def file_version(dll: Path) -> str:
    """The file version in a Windows executable's version resource."""
    data = dll.read_bytes()
    at = data.find((0xFEEF04BD).to_bytes(4, "little"))  # VS_FIXEDFILEINFO signature
    if at < 0:
        raise NoticeError(f"No version resource in {dll}")
    high = int.from_bytes(data[at + 8 : at + 12], "little")
    low = int.from_bytes(data[at + 12 : at + 16], "little")
    return f"{high >> 16}.{high & 0xFFFF}.{low >> 16}.{low & 0xFFFF}"


def windows_components(
    target: str, crates: dict[str, Path], cli: TauriCli
) -> list[Component]:
    if sys.platform != "win32":
        return []
    found = []
    if "webview2-com-sys" in crates:
        # The crate carries the loader from one WebView2 SDK release for each
        # architecture; the shell links its static form.
        arch = {"x86_64": "x64", "aarch64": "arm64", "i686": "x86"}[
            target.split("-")[0]
        ]
        sdk = reviewed(
            "WebView2 SDK",
            file_version(crates["webview2-com-sys"] / arch / "WebView2Loader.dll"),
            "webview2-com-sys",
        )
        found.append(
            Component(
                "Native shell",
                "Microsoft WebView2 SDK loader (static, via webview2-com-sys)",
                sdk,
                "BSD-3-Clause-style Microsoft licence",
                f"https://www.nuget.org/packages/Microsoft.Web.WebView2/{sdk}",
                [
                    SUPPLEMENT / "WebView2-LICENSE.txt",
                    SUPPLEMENT / "WebView2-NOTICE.txt",
                ],
                "The WebView2 runtime itself is not bundled; it is installed with Windows.",
            )
        )
    nsis = cli.download("NSIS")
    utils = cli.download("nsis_tauri_utils")
    found += [
        Component(
            "Installer",
            "NSIS installer stub and plug-ins",
            nsis,
            "Zlib AND bzip2-1.0.6 AND CPL-1.0 (LZMA module)",
            "https://github.com/kichik/nsis/tree/v" + nsis.replace(".", ""),
            [SUPPLEMENT / "NSIS-COPYING.txt"],
            "Corresponding source of the LZMA decompressor in the setup program is "
            "available from the source link.",
        ),
        Component(
            "Installer",
            "nsis_tauri_utils plug-in",
            utils,
            "MIT OR Apache-2.0",
            "https://github.com/tauri-apps/nsis-tauri-utils/tree/nsis_tauri_utils-v"
            + utils,
            [
                SUPPLEMENT / "nsis-tauri-utils-MIT.txt",
                SUPPLEMENT / "nsis-tauri-utils-Apache-2.0.txt",
            ],
        ),
    ]
    return found


# --- Output ------------------------------------------------------------------------


def write_notices(
    target: str,
    sidecar: Path,
    components: list[Component],
    covered: list[str],
    attribution: Path,
    bundled: dict[str, list[str]],
) -> None:
    texts: dict[str, int] = {}
    for component in components:
        for path in component.texts:
            if not path.is_file():
                raise NoticeError(f"Missing licence text {path} for {component.name}")
            body = read_text(path)
            if not body:
                raise NoticeError(f"Empty licence text {path} for {component.name}")
            number = texts.setdefault(body, len(texts) + 1)
            if number not in component.refs:
                component.refs.append(number)

    lines = [
        "ISD Studio: licences and third-party notices",
        "=" * 44,
        "",
        f"Build target: {target}",
        (
            "ISD Studio's own code is licensed under Apache-2.0 (LICENSE). Its "
            "documentation is licensed under CC BY 4.0 (LICENSE-DOCS)."
        ),
        (
            "The components below are distributed in this package under their own "
            "terms. Each entry names its declared licence, its source and the numbered "
            "licence and notice texts that follow the list."
        ),
        (
            "Optional RiboLoop code, model weights and datasets are not included. Users "
            "acquire them separately from their publishers under their own terms."
        ),
        (
            "MPL-2.0 covered source: the original Cargo packages are in covered-source/ "
            "next to this file."
        ),
        f"The Rust toolchain attribution file is {attribution.name}.",
        "",
    ]
    for layer in dict.fromkeys(c.layer.split(";")[0] for c in components):
        group = [c for c in components if c.layer.split(";")[0] == layer]
        lines += [f"{layer} ({len(group)} components)", "-" * 40]
        for c in group:
            refs = ", ".join(f"[{n}]" for n in c.refs)
            lines.append(f"{c.name} {c.version} | {c.license} | {c.source} | {refs}")
            if c.note:
                lines.append(f"    {c.note}")
            if ";" in c.layer:
                lines.append(f"    Also used by: {c.layer.split('; ', 1)[1]}")
        lines.append("")
    body = "\n".join(lines)
    for text, number in texts.items():
        body += f"\n\n========== [{number}] ==========\n{text}\n"
    (OUTPUT / "THIRD-PARTY-NOTICES.txt").write_text(
        body, encoding="utf-8", newline="\n"
    )

    method, value = service_digest(sidecar)
    inventory = {
        "target": target,
        # A digest that signing does not change: Tauri signs the service after this
        # (service_digest.py), and inspect_package.py compares the installed copy.
        "service": {
            "file": sidecar.name,
            "digest_method": method,
            "digest": value,
        },
        "covered_source": covered,
        # Files the bundler adds from a download, with the hashes it accepts for them.
        "bundled_files": bundled,
        "components": [
            {
                "layer": c.layer,
                "name": c.name,
                "version": c.version,
                "license": c.license,
                "source": c.source,
                "texts": c.refs,
            }
            for c in components
        ],
    }
    (OUTPUT / "inventory.json").write_text(
        json.dumps(inventory, indent=1) + "\n", encoding="utf-8", newline="\n"
    )


def main() -> None:
    target = host_target()
    suffix = ".exe" if sys.platform == "win32" else ""
    sidecar = DESKTOP / "src-tauri/binaries" / f"isd-runtime-{target}{suffix}"
    manifest = json.loads((SIDECAR / "manifest.json").read_text(encoding="utf-8"))
    groups = archive_contents(sidecar)
    check_frozen_contents(groups, manifest)

    if OUTPUT.exists():
        shutil.rmtree(OUTPUT)
    covered_dir = OUTPUT / "covered-source"
    covered_dir.mkdir(parents=True)
    for name in ("LICENSE", "LICENSE-DOCS"):
        shutil.copyfile(ROOT / name, OUTPUT / name)

    python, native = frozen_python(manifest, groups)
    std, attribution = rust_standard_library()
    shutil.copyfile(attribution, OUTPUT / attribution.name)
    owners = {entry.rsplit("[", 1)[1].rstrip("]") for entry in native}
    cli = TauriCli.installed(target)
    crates, covered, shell_crates = rust_components(
        target, covered_dir, owners & RUST_EXTENSIONS, cli
    )
    bundled = (
        {"libgsttauriasset.so": cli.gstreamer_plugin_hashes()}
        if "linux" in target
        else {}
    )
    components = [
        python_distribution(native),
        *python,
        std,
        *crates,
        *frontend_components(),
        *vendored_fonts(),
        *embedded_libraries(owners),
        *windows_components(target, shell_crates, cli),
    ]
    write_notices(target, sidecar, components, covered, attribution, bundled)
    print(
        f"Notices for {target}: {len(components)} components, "
        f"{len(covered)} covered-source archives, service "
        f"{' '.join(service_digest(sidecar))[:64]}"
    )


if __name__ == "__main__":
    try:
        main()
    except NoticeError as error:
        sys.exit(f"Third-party notice check failed: {error}")
