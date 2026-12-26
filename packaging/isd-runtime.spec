# PyInstaller specification for the frozen Studio service (the desktop sidecar).
#
# Build it through packaging/build_sidecar.py. Besides the executable, this writes
# build/sidecar/manifest.json, which records the source file of every module, data
# file and native library in the archive. packaging/collect_notices.py attributes
# each of them to a distribution with a recorded licence and fails otherwise.
import json
import os
import sys
from importlib.util import find_spec
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

root = Path(SPECPATH).parent
package = root / "src" / "isd_studio"
workers = [
    *package.glob("providers/*_worker.py"),
    package / "probe_worker.py",
    package / "atlas" / "worker.py",
    # Loaded by the workers by path: float32 without TF32 (validation finding D9).
    package / "providers" / "strict_float32.py",
    # Loaded by the workers by path: one small MKL call first (validation finding D13).
    package / "providers" / "mkl_first_call.py",
    # Provider setup installs exactly these hashed files (issue #69).
    *sorted((package / "providers" / "locks").glob("*.txt")),
]

# Build tooling that PyInstaller would otherwise follow from its own runtime hooks.
# None of it is imported by the service. Test and type-checking tools are listed
# so that a future dependency change cannot pull them in silently.
BUILD_ONLY = [
    "setuptools",
    "pkg_resources",
    "_distutils_hack",
    "distutils",
    "PyInstaller",
    "mypy",
    "pytest",
    "_pytest",
    "ruff",
    "tkinter",
    "_tkinter",
]

# packaging/service_entry.py runs the runtime module, the command line or the MCP
# server. It reaches them dynamically, so they are named here. The MCP server is
# included once the build environment has it (the ``mcp`` extra).
interfaces = ["isd_studio.runtime", "isd_studio.cli", "isd_studio.cli.app"]
if find_spec("isd_studio.mcp") is not None and find_spec("mcp") is not None:
    interfaces += collect_submodules("isd_studio.mcp")

# The credential store's modules are imported by name, at their first use (ADR 0006).
interfaces += collect_submodules("isd_studio.credentials")
if sys.platform.startswith("linux"):
    interfaces += ["secretstorage"]

analysis = Analysis(
    [str(root / "packaging" / "service_entry.py")],
    pathex=[str(root / "src")],
    binaries=[],
    datas=[(str(p), str(p.relative_to(root / "src").parent)) for p in workers],
    hiddenimports=[*interfaces, *collect_submodules("uvicorn")],
    excludes=BUILD_ONLY,
)

# Operating-system libraries present on every supported release of the target. Never
# redistribute copies harvested from the build machine: they belong to the OS vendor,
# and libgcc_s is GPL-3.0 with an exception that covers compiled programs, not copies.
def operating_system_library(name):
    n = Path(name).name.lower()
    if sys.platform == "win32":
        return n == "ucrtbase.dll" or n.startswith(("api-ms-win-", "ext-ms-win-"))
    if sys.platform.startswith("linux"):
        return n == "libgcc_s.so.1"
    return False


analysis.binaries = [e for e in analysis.binaries if not operating_system_library(e[0])]

manifest = root / "build" / "sidecar" / "manifest.json"
manifest.parent.mkdir(parents=True, exist_ok=True)
manifest.write_text(
    json.dumps(
        {
            "python": sys.version.split()[0],
            "base_prefix": sys.base_prefix,
            "pure": [[name, src] for name, src, _ in analysis.pure],
            "binaries": [[name, src] for name, src, _ in analysis.binaries],
            "datas": [[name, src] for name, src, _ in analysis.datas],
            "scripts": [[name, src] for name, src, _ in analysis.scripts],
        },
        indent=1,
    )
)

# With a Developer ID in the environment, PyInstaller signs every library it embeds
# with that identity. The hardened runtime that notarisation requires only loads the
# libraries the one-file executable extracts at start-up if they carry the same Team ID.
identity = os.environ.get("APPLE_SIGNING_IDENTITY") if sys.platform == "darwin" else None

pyz = PYZ(analysis.pure)
exe = EXE(
    pyz,
    analysis.scripts,
    analysis.binaries,
    analysis.datas,
    [],
    name="isd-runtime",
    console=True,
    upx=False,
    codesign_identity=identity or None,
)
