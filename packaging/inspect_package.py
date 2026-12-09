"""Inspect an installed package: notices present and current, no excluded content.

Usage: inspect_package.py NOTICES_DIR SERVICE_EXECUTABLE ROOT [ROOT ...]

NOTICES_DIR is the installed ``notices`` resource folder and SERVICE_EXECUTABLE the
installed sidecar. Every file below each ROOT is listed with its size and checked.
"""

import hashlib
import json
import sys
from pathlib import Path

REQUIRED = ("LICENSE", "LICENSE-DOCS", "THIRD-PARTY-NOTICES.txt", "inventory.json")
WEIGHT_SUFFIXES = (".safetensors", ".pt", ".pth", ".ckpt", ".onnx", ".gguf", ".h5")
PROVIDER_NAMES = ("riboloop", "saeflow", "torch", "transformers")
# Every native program or library a package may install. Any other one has no entry
# in the notices, so it fails the inspection until it is accounted for.
EXPECTED_BINARIES = {
    "isd-studio",
    "isd-studio.exe",
    "isd-runtime",
    "isd-runtime.exe",
    "libgsttauriasset.so",
    "uninstall.exe",
}
BINARY_MAGIC = (b"\x7fELF", b"MZ", b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def main(notices: Path, service: Path, roots: list[Path]) -> None:
    missing = [name for name in REQUIRED if not (notices / name).is_file()]
    if missing:
        raise SystemExit(f"Missing from {notices}: {missing}")
    inventory = json.loads((notices / "inventory.json").read_text(encoding="utf-8"))
    if inventory["service"]["sha256"] != sha256(service):
        raise SystemExit(
            "The installed service differs from the one the notices describe"
        )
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
            if relative.endswith(WEIGHT_SUFFIXES):
                raise SystemExit(f"Model weights in the package: {path}")
            parts = relative.replace(".", "/").split("/")
            if any(part in PROVIDER_NAMES for part in parts):
                raise SystemExit(f"Optional provider content in the package: {path}")
            with path.open("rb") as stream:
                native = stream.read(4).startswith(BINARY_MAGIC)
            if native and path.name.lower() not in EXPECTED_BINARIES:
                raise SystemExit(f"Native code not covered by the notices: {path}")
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
        "service hash matches; no weights or provider modules",
        flush=True,
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]), [Path(p) for p in sys.argv[3:]])
