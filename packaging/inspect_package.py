"""Inspect an installed package: notices present and current, no excluded content.

Usage: inspect_package.py NOTICES_DIR SERVICE_EXECUTABLE ROOT [ROOT ...]

NOTICES_DIR is the installed ``notices`` resource folder and SERVICE_EXECUTABLE the
installed sidecar. Every file below each ROOT is listed with its size and checked.

The service is compared by a digest that its code signature does not change
(``service_digest.py``), so a signed and an unsigned build are checked alike; the
signature itself is checked by ``check_signature.py``.
"""

import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any

from service_digest import digest_bytes, service_digest

REQUIRED = ("LICENSE", "LICENSE-DOCS", "THIRD-PARTY-NOTICES.txt", "inventory.json")
WEIGHT_SUFFIXES = (".safetensors", ".pt", ".pth", ".ckpt", ".onnx", ".gguf", ".h5")
# Optional provider code and NVIDIA's CUDA libraries reach a user's computer only through
# provider setup (issues #7 and #69); none of them may ship in Studio's installers.
PROVIDER_NAMES = ("riboloop", "saeflow", "torch", "transformers", "nvidia", "triton")
CUDA_LIBRARY = re.compile(
    r"^(lib)?(cuda|cudart|cublas|cublaslt|cudnn|cufft|cufile|curand|cusolver|cusparse"
    r"|cusparselt|cupti|nccl|nvrtc|nvjitlink|nvshmem|nvtx|nvtoolsext)[^/]*"
    r"\.(so(\.[0-9.]+)?|dll|dylib)$"
)
BINARY_MAGIC = (b"\x7fELF", b"MZ", b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe")
# NSIS writes this signature into every installer and uninstaller it builds.
NSIS_SIGNATURE = b"NullsoftInst"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def native_code_problem(
    path: Path, inventory: dict[str, Any], service_digest_value: str
) -> str | None:
    """Why a native program or library is not one the notices account for, if so."""
    name = path.name.lower()
    if name in ("isd-studio", "isd-studio.exe"):
        return None  # the shell, built after the notices (Rust crates and toolchain)
    if name in ("isd-runtime", "isd-runtime.exe"):
        same = service_digest(path)[1] == service_digest_value
        return None if same else "differs from the service the notices describe"
    if name in inventory.get("bundled_files", {}):
        accepted = inventory["bundled_files"][name]
        same = sha256(path) in accepted
        return None if same else "differs from the release the Tauri bundler accepts"
    if name == "uninstall.exe" and "windows" in inventory["target"]:
        found = NSIS_SIGNATURE in path.read_bytes()
        return None if found else "is not an NSIS uninstaller"
    return "is not covered by the notices"


def one_byte_changed(data: bytes) -> bytes:
    """``data`` with the byte in the middle inverted: in the program's code, not in a
    signature, which every format here keeps at the end."""
    middle = len(data) // 2
    return data[:middle] + bytes([data[middle] ^ 0xFF]) + data[middle + 1 :]


def excluded(relative: str) -> str | None:
    """What an installed file is, if it must not ship (``relative`` in lower case)."""
    if relative.endswith(WEIGHT_SUFFIXES):
        return "Model weights"
    if CUDA_LIBRARY.match(relative.rsplit("/", 1)[-1]):
        return "NVIDIA CUDA library"
    parts = relative.replace(".", "/").split("/")
    if any(part in PROVIDER_NAMES for part in parts):
        return "Optional provider content"
    return None


def main(notices: Path, service: Path, roots: list[Path]) -> None:
    missing = [name for name in REQUIRED if not (notices / name).is_file()]
    if missing:
        raise SystemExit(f"Missing from {notices}: {missing}")
    inventory = json.loads((notices / "inventory.json").read_text(encoding="utf-8"))
    recorded = inventory["service"]
    method, value = service_digest(service)
    if (method, value) != (recorded["digest_method"], recorded["digest"]):
        raise SystemExit(
            "The installed service differs from the one the notices describe "
            f"({method}: installed {value[:16]}, notices {recorded['digest'][:16]})"
        )
    changed = one_byte_changed(service.read_bytes())
    if digest_bytes(changed)[1] == value:
        raise SystemExit("The service digest did not notice a changed byte")
    for crate in inventory["covered_source"]:
        if not (notices / "covered-source" / crate).is_file():
            raise SystemExit(f"Covered source {crate} is missing")
    text = (notices / "THIRD-PARTY-NOTICES.txt").read_text(encoding="utf-8")
    absent = [c["name"] for c in inventory["components"] if c["name"] not in text]
    if absent:
        raise SystemExit(f"Components missing from the notice text: {absent}")

    total = 0
    for root in roots:
        files = [root] if root.is_file() else sorted(root.rglob("*"))
        for path in (p for p in files if p.is_file()):
            relative = (
                path.name if path == root else path.relative_to(root).as_posix()
            ).lower()
            if problem := excluded(relative):
                raise SystemExit(f"{problem} in the package: {path}")
            with path.open("rb") as stream:
                native = stream.read(4).startswith(BINARY_MAGIC)
            if native and (problem := native_code_problem(path, inventory, value)):
                raise SystemExit(f"Native code {path} {problem}")
            size = path.stat().st_size
            total += size
            print(f"{size:>12,}  {path}")
    layers: dict[str, int] = {}
    for component in inventory["components"]:
        layer = component["layer"].split(";")[0]
        layers[layer] = layers.get(layer, 0) + 1
    print(
        f"PASS: {total:,} bytes installed; notices for {inventory['target']} cover "
        + ", ".join(f"{n} {layer}" for layer, n in layers.items())
        + f"; {len(inventory['covered_source'])} covered-source archives; "
        f"service {method} matches, and a copy with one byte changed does not; "
        "no weights or provider modules",
        flush=True,
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]), [Path(p) for p in sys.argv[3:]])
