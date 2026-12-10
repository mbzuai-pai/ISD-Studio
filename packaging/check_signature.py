"""Check an installed package's code signature against the signers pinned in the repository.

Usage: ISD_BUILD_MODE=<mode> check_signature.py [--signers FILE] [PATH ...]

``ISD_BUILD_MODE`` is the mode that ``release_mode.py`` decided for the run:
``signed``, ``unsigned-release`` or ``unsigned``; any other value fails. Who must have
signed a signed build comes from ``packaging/signers.json``, which is changed by pull
request like any code and never by the build. A wrong certificate in the ``release``
environment therefore fails here, however valid its signature. A Linux package is never
signed.

- **A signed build** of macOS or Windows fails while the pinned value for its system is
  empty.

  - **macOS:** ``codesign --verify --deep --strict`` must pass, ``TeamIdentifier`` must
    be the pinned ``apple_team_id``, the first ``Authority`` must be a
    ``Developer ID Application:`` certificate and the hardened runtime must be on. The
    Team ID does not depend on how ``APPLE_SIGNING_IDENTITY`` names the identity.
  - **Windows:** ``Get-AuthenticodeSignature`` must report ``Valid`` and the signer
    certificate's subject must equal the pinned ``windows_subject``. The subject, not
    the thumbprint: a certificate from a signing service is replaced often.

- **An unsigned release** (a ``v*`` tag while ``signed_release`` in ``signers.json``
  is false) and **any other build** are unsigned: macOS PATHs must carry a valid ad hoc
  signature that seals them (arm64 needs one), and Windows PATHs must carry none. For
  an unsigned release the output says that it is unsigned by that decision.

The service's contents are checked separately, by a digest that ignores the signature
(``inspect_package.py``, ``service_digest.py``).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from release_mode import MODES, SIGNED, SWITCH, UNSIGNED_RELEASE

SIGNERS = Path(__file__).with_name("signers.json")
DEVELOPER_ID = "Developer ID Application:"
SIGNED_SYSTEMS = ("macOS", "Windows")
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
    signer: str | None  # first Authority, or the subject; None if unsigned or ad hoc
    team: str | None = None  # macOS TeamIdentifier, None when not set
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
    lines = shown.splitlines()
    authorities = [
        line.split("=", 1)[1] for line in lines if line.startswith("Authority=")
    ]
    adhoc = "Signature=adhoc" in lines
    team = next(
        (line.split("=", 1)[1] for line in lines if line.startswith("TeamIdentifier=")),
        None,
    )
    directory = next((line for line in lines if line.startswith("CodeDirectory ")), "")
    flags = re.search(r"\bflags=0x[0-9a-f]+\(([^)]*)\)", directory)
    return Signature(
        valid=verified,
        signer=None if adhoc or not authorities else authorities[0],
        team=None if team in (None, "not set") else team,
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


def signed_problems(
    system: str, expected: str, signatures: dict[str, Signature]
) -> tuple[list[str], list[str]]:
    """(problems, passes) for a signed build of ``system``."""
    key = "apple_team_id" if system == "macOS" else "windows_subject"
    found: list[str] = []
    passed: list[str] = []
    if not expected:
        found.append(
            f"this build must be signed, but {key} in {SIGNERS.name} is empty: "
            "record the signer there by pull request before the first signed build"
        )
    if not signatures:
        found.append("this build must be signed, but no file was checked")
    for path, signature in signatures.items():
        if not signature.valid:
            problem = f"the signature is not valid ({signature.detail})"
        elif system == "Windows":
            problem = (
                ""
                if signature.signer == expected
                else f"signed by {signature.signer!r}, but {SIGNERS.name} pins "
                f"{expected!r}"
            )
        elif signature.team != expected:
            problem = (
                f"Team ID {signature.team or 'not set'}, but {SIGNERS.name} pins "
                f"{expected or 'none'}"
            )
        elif not (signature.signer or "").startswith(DEVELOPER_ID):
            problem = f"signed by {signature.signer!r}, not a Developer ID certificate"
        elif not signature.hardened:
            problem = "signed without the hardened runtime"
        else:
            problem = ""
        if problem:
            found.append(f"{path}: {problem}")
        else:
            passed.append(f"{path}: valid signature by {signature.signer}")
    return found, passed


def problems(
    system: str,
    pinned: dict[str, object],
    mode: str,
    signatures: dict[str, Signature],
) -> tuple[list[str], list[str]]:
    """(problems, passes) for the signatures of one installed package."""
    if mode not in MODES:
        return [f"unknown build mode {mode!r}; expected one of {', '.join(MODES)}"], []
    if mode == SIGNED and system in SIGNED_SYSTEMS:
        key = "apple_team_id" if system == "macOS" else "windows_subject"
        expected = pinned.get(key, "")
        return signed_problems(
            system, expected if isinstance(expected, str) else "", signatures
        )
    found: list[str] = []
    passed: list[str] = []
    if mode == UNSIGNED_RELEASE:
        passed.append(
            f"unsigned release: {SIGNERS.name} records {SWITCH}: false, so this release "
            "is built and checked unsigned"
        )
    for path, signature in signatures.items():
        if system == "macOS" and not signature.valid:
            found.append(f"{path}: the ad hoc seal is not valid ({signature.detail})")
        elif signature.signer is not None:
            found.append(f"{path}: signed by {signature.signer!r} in an unsigned build")
        elif system == "macOS":
            passed.append(f"{path}: unsigned (a valid ad hoc signature seals it)")
        else:
            passed.append(f"{path}: unsigned")
    if not signatures:
        passed.append(f"unsigned: {system} packages carry no signature here")
    return found, passed


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--signers", type=Path, default=SIGNERS)
    parser.add_argument("paths", nargs="*", type=Path)
    args = parser.parse_args(argv)
    system = {"darwin": "macOS", "win32": "Windows"}.get(sys.platform, "Linux")
    pinned = json.loads(args.signers.read_text(encoding="utf-8"))
    mode = os.environ.get("ISD_BUILD_MODE", "")
    read = {"macOS": macos_signature, "Windows": windows_signature}.get(system)
    if args.paths and read is None:
        raise SystemExit(f"No signature check on {system}")
    signatures = {str(path): read(path) for path in args.paths} if read else {}
    found, passed = problems(system, pinned, mode, signatures)
    for line in passed:
        print(f"PASS: {line}", flush=True)
    if found:
        raise SystemExit("FAIL: " + "\nFAIL: ".join(found))


if __name__ == "__main__":
    main()
