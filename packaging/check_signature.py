"""Check the code signature of an installed package against what the build had to make.

Usage: check_signature.py SIGNING_RECORD [PATH ...]

SIGNING_RECORD is the build job's ``signing.json``: ``{"signed": bool, "signer": str
or null}``, the signer being the Developer ID identity (macOS) or the certificate's
subject (Windows) the build signed with. ``ISD_SIGNING_EXPECTED`` (``true`` or
``false``) comes from the workflow's own release condition, independently of the
build: a ``v*`` tag, or a manual run with **sign**, on macOS or Windows. A build that
had to be signed fails here if its record or its files say otherwise.

- **Signed:** every PATH must carry a valid signature by the recorded signer. On macOS,
  ``codesign --verify --deep --strict`` must pass, the first ``Authority`` must be the
  signer and the code must use the hardened runtime. On Windows,
  ``Get-AuthenticodeSignature`` must report ``Valid`` and the signer's subject.
- **Unsigned:** macOS PATHs must still carry a valid ad hoc signature that seals them
  (arm64 needs one); Windows PATHs must carry none; Linux packages are never signed.

The service's contents are checked separately, by a digest that ignores the signature
(``inspect_package.py``, ``service_digest.py``).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

# Get-AuthenticodeSignature for the path in ISD_SIGNATURE_PATH, as one JSON object.
AUTHENTICODE = (
    "$s = Get-AuthenticodeSignature -LiteralPath $env:ISD_SIGNATURE_PATH; "
    "[pscustomobject]@{ Status = [string]$s.Status; Message = $s.StatusMessage; "
    "Subject = $s.SignerCertificate.Subject } | ConvertTo-Json -Compress"
)


@dataclass(frozen=True)
class Signature:
    """What the operating system's tool says about one file's signature."""

    valid: bool  # the signature verifies (macOS: also seals nested code)
    signer: str | None  # None when unsigned or ad hoc
    hardened: bool = False  # macOS: the hardened runtime
    detail: str = ""


def macos_signature(path: Path) -> Signature:
    verify = subprocess.run(
        ["codesign", "--verify", "--deep", "--strict", "--verbose=2", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )
    shown = subprocess.run(
        ["codesign", "--display", "--verbose=2", str(path)],
        capture_output=True,
        text=True,
        check=False,
    ).stderr
    return parse_codesign(shown, verify.returncode == 0, verify.stderr.strip())


def parse_codesign(shown: str, verified: bool, detail: str = "") -> Signature:
    """A Signature from ``codesign --display --verbose=2`` output."""
    authorities = [
        line.split("=", 1)[1]
        for line in shown.splitlines()
        if line.startswith("Authority=")
    ]
    adhoc = "Signature=adhoc" in shown.splitlines()
    directory = next(
        (line for line in shown.splitlines() if line.startswith("CodeDirectory ")), ""
    )
    flags = re.search(r"\bflags=0x[0-9a-f]+\(([^)]*)\)", directory)
    return Signature(
        valid=verified,
        signer=None if adhoc or not authorities else authorities[0],
        hardened=flags is not None and "runtime" in flags.group(1).split(","),
        detail=detail or directory,
    )


def windows_signature(path: Path) -> Signature:
    shell = shutil.which("pwsh") or "powershell"
    shown = subprocess.run(
        [shell, "-NoProfile", "-NonInteractive", "-Command", AUTHENTICODE],
        env={**os.environ, "ISD_SIGNATURE_PATH": str(path)},
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    return parse_authenticode(shown)


def parse_authenticode(shown: str) -> Signature:
    """A Signature from the JSON that AUTHENTICODE prints."""
    found = json.loads(shown)
    status = found.get("Status")
    return Signature(
        valid=status == "Valid",
        signer=None if status == "NotSigned" else found.get("Subject"),
        detail=f"{status}: {found.get('Message') or ''}".strip(),
    )


def problems(
    system: str,
    record: dict[str, object],
    expected: bool,
    signatures: dict[str, Signature],
) -> tuple[list[str], list[str]]:
    """(problems, passes) for the signatures of one installed package."""
    signed = record.get("signed") is True
    signer = record.get("signer")
    found: list[str] = []
    passed: list[str] = []
    if expected and not signed:
        found.append("this build had to be signed, but its record says it is not")
    if signed and not (isinstance(signer, str) and signer):
        found.append("the build says it signed, but names no signer")
    if signed and system == "Linux":
        found.append("a Linux package cannot be signed by this workflow")
    for path, signature in signatures.items():
        if signed:
            if not signature.valid:
                found.append(f"{path}: the signature is not valid ({signature.detail})")
            elif signature.signer != signer:
                found.append(f"{path}: signed by {signature.signer!r}, not {signer!r}")
            elif system == "macOS" and not signature.hardened:
                found.append(f"{path}: signed without the hardened runtime")
            else:
                passed.append(f"{path}: valid signature by {signer}")
        elif system == "macOS":
            if not signature.valid:
                found.append(
                    f"{path}: the ad hoc seal is not valid ({signature.detail})"
                )
            elif signature.signer is not None:
                found.append(
                    f"{path}: signed by {signature.signer!r} in an unsigned build"
                )
            else:
                passed.append(f"{path}: unsigned (a valid ad hoc signature seals it)")
        elif signature.signer is not None:
            found.append(f"{path}: signed by {signature.signer!r} in an unsigned build")
        else:
            passed.append(f"{path}: unsigned")
    if not signatures and not signed:
        passed.append(f"unsigned: {system} packages carry no signature here")
    return found, passed


def main(record_path: Path, paths: list[Path]) -> None:
    system = {"darwin": "macOS", "win32": "Windows"}.get(sys.platform, "Linux")
    record = json.loads(record_path.read_text(encoding="utf-8"))
    expected = os.environ.get("ISD_SIGNING_EXPECTED") == "true"
    read = {"macOS": macos_signature, "Windows": windows_signature}.get(system)
    if paths and read is None:
        raise SystemExit(f"No signature check on {system}")
    signatures = {str(path): read(path) for path in paths} if read else {}
    found, passed = problems(system, record, expected, signatures)
    for line in passed:
        print(f"PASS: {line}", flush=True)
    if found:
        raise SystemExit("FAIL: " + "\nFAIL: ".join(found))


if __name__ == "__main__":
    main(Path(sys.argv[1]), [Path(p) for p in sys.argv[2:]])
