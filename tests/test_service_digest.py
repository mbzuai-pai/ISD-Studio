"""The service digest ignores the code signature and nothing else; the signature check
accepts only what the build had to make.

The binaries are synthetic but laid out as a signing tool leaves them: a PE file
padded to 8 bytes with its certificate table appended and the checksum rewritten, and a
64-bit Mach-O whose signature at the end of ``__LINKEDIT`` is replaced by one of another
size. The installed-app test repeats the one-byte check on the real service.
"""

import hashlib
import importlib
import struct
import sys
from collections.abc import Callable
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

PACKAGING = Path(__file__).resolve().parents[1] / "packaging"


def load(name: str) -> ModuleType:
    sys.path.insert(0, str(PACKAGING))
    try:
        return importlib.import_module(name)
    finally:
        sys.path.remove(str(PACKAGING))


digest = load("service_digest")
check = load("check_signature")
inspect = load("inspect_package")

# --- PE -------------------------------------------------------------------------------

PE_AT = 0x80
OPTIONAL = PE_AT + 24
CHECKSUM = OPTIONAL + 64
CERT_ENTRY = OPTIONAL + 112 + 8 * 4  # PE32+: data directory at +112, entry 4


def pe(code: bytes) -> bytes:
    """An unsigned PE32+ file: headers, then ``code`` (sections and an overlay)."""
    data = bytearray(OPTIONAL + 240)
    data[:2] = b"MZ"
    struct.pack_into("<I", data, 0x3C, PE_AT)
    data[PE_AT : PE_AT + 4] = b"PE\0\0"
    struct.pack_into("<H", data, OPTIONAL, 0x20B)
    struct.pack_into("<I", data, OPTIONAL + 108, 16)  # NumberOfRvaAndSizes
    struct.pack_into("<I", data, CHECKSUM, 0x1234)
    return bytes(data) + code


def signed_pe(unsigned: bytes, certificate: bytes, checksum: int = 0xBEEF) -> bytes:
    """``unsigned`` as signtool leaves it: padded, table appended, checksum rewritten."""
    data = bytearray(unsigned + b"\0" * (-len(unsigned) % 8))
    table = len(data)
    data += certificate
    struct.pack_into("<II", data, CERT_ENTRY, table, len(certificate))
    struct.pack_into("<I", data, CHECKSUM, checksum)
    return bytes(data)


# --- Mach-O ---------------------------------------------------------------------------

LINKEDIT, SIGNATURE = 72, 16  # load command sizes


def macho(code: bytes, signature: bytes) -> bytes:
    """A 64-bit Mach-O: __LINKEDIT, LC_CODE_SIGNATURE, code, then the signature blob."""
    commands = LINKEDIT + SIGNATURE
    start = 32 + commands
    dataoff = start + len(code)
    header = struct.pack("<IIIIIIII", 0xFEEDFACF, 0x0100000C, 0, 2, 2, commands, 0, 0)
    linkedit = struct.pack(
        "<II16sQQQQIIII",
        0x19,
        LINKEDIT,
        b"__LINKEDIT",
        0x100000000,
        len(code) + len(signature) + 0x4000,  # vmsize
        start,
        len(code) + len(signature),  # filesize
        1,
        1,
        0,
        0,
    )
    signature_command = struct.pack("<IIII", 0x1D, SIGNATURE, dataoff, len(signature))
    return header + linkedit + signature_command + code + signature


CODE = bytes(range(256)) * 9 + b"tail"  # 2,308 bytes: not a multiple of 8


@pytest.mark.parametrize("kind", ["pe", "macho", "elf"])
def test_one_changed_byte_of_code_changes_the_digest(kind: str) -> None:
    builders: dict[str, Callable[[bytes], bytes]] = {
        "pe": pe,
        "macho": lambda code: macho(code, b"ad hoc signature"),
        "elf": lambda code: b"\x7fELF" + code,
    }
    build = builders[kind]
    original = build(CODE)
    changed = bytearray(CODE)
    changed[1000] ^= 0x01
    assert digest.digest_bytes(build(bytes(changed))) != digest.digest_bytes(original)
    assert digest.digest_bytes(inspect.one_byte_changed(original)) != (
        digest.digest_bytes(original)
    )


def test_the_pe_digest_ignores_the_signature() -> None:
    unsigned = pe(CODE)
    method, value = digest.digest_bytes(unsigned)
    assert method == "authenticode-sha256"
    first = signed_pe(unsigned, b"certificate one" * 40)
    second = signed_pe(unsigned, b"another, longer certificate" * 90, checksum=7)
    assert len({unsigned, first, second}) == 3
    assert digest.digest_bytes(first) == digest.digest_bytes(second) == (method, value)


def test_the_pe_digest_covers_the_headers_and_the_padding() -> None:
    unsigned = pe(CODE)
    header = bytearray(unsigned)
    header[OPTIONAL + 4] ^= 0x01  # a field the digest does not skip
    assert digest.digest_bytes(bytes(header)) != digest.digest_bytes(unsigned)
    # A signed file whose padding is not zero is not the unsigned file signed.
    signed = bytearray(signed_pe(unsigned, b"certificate" * 10))
    signed[len(unsigned)] = 1
    assert digest.digest_bytes(bytes(signed)) != digest.digest_bytes(unsigned)


def test_the_macho_digest_ignores_the_signature() -> None:
    adhoc = macho(CODE, b"ad hoc" * 30)
    developer_id = macho(CODE, b"Developer ID, CMS and timestamp" * 300)
    method, value = digest.digest_bytes(adhoc)
    assert method == "macho-without-signature-sha256"
    assert adhoc != developer_id
    assert digest.digest_bytes(developer_id) == (method, value)
    # Only the three size fields are blanked: the load commands are still covered.
    moved = bytearray(adhoc)
    moved[32 + 24] ^= 0x01  # the segment's vmaddr
    assert digest.digest_bytes(bytes(moved)) != (method, value)


def test_the_elf_digest_is_the_sha256() -> None:
    data = b"\x7fELF" + CODE
    assert digest.digest_bytes(data) == ("sha256", hashlib.sha256(data).hexdigest())


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (b"\xca\xfe\xba\xbe" + CODE, "universal"),
        (macho(CODE, b"")[: 32 + LINKEDIT] + CODE, "Malformed"),
        (
            b"MZ" + bytes(0x3A) + struct.pack("<I", 0x40) + b"NE\0\0" + CODE,
            "PE signature",
        ),
    ],
    ids=["fat", "truncated-load-commands", "not-pe"],
)
def test_files_the_digest_cannot_describe_are_refused(
    data: bytes, message: str
) -> None:
    with pytest.raises((ValueError, struct.error), match=message):
        digest.digest_bytes(data)


def test_an_unsigned_macho_is_refused() -> None:
    header = struct.pack("<IIIIIIII", 0xFEEDFACF, 0x0100000C, 0, 2, 0, 0, 0, 0)
    with pytest.raises(ValueError, match="without a code signature"):
        digest.digest_bytes(header + CODE)


def test_a_pe_certificate_table_outside_the_file_is_refused() -> None:
    data = bytearray(signed_pe(pe(CODE), b"certificate"))
    struct.pack_into("<II", data, CERT_ENTRY, len(data) - 4, 64)
    with pytest.raises(ValueError, match="outside the file"):
        digest.digest_bytes(bytes(data))


# --- The signature check ----------------------------------------------------------------

SIGNER = "Developer ID Application: Example (TEAM123456)"
GOOD = check.Signature(valid=True, signer=SIGNER, hardened=True)
ADHOC = check.Signature(valid=True, signer=None)
NONE = check.Signature(valid=False, signer=None, detail="NotSigned")


def verdict(
    system: str, signed: bool, expected: bool, found: Any
) -> tuple[list[str], list[str]]:
    record = {"signed": signed, "signer": SIGNER if signed else None}
    signatures = {"app": found} if found else {}
    result: tuple[list[str], list[str]] = check.problems(
        system, record, expected, signatures
    )
    return result


def test_a_signed_build_passes_with_the_recorded_signer() -> None:
    assert verdict("macOS", True, True, GOOD)[0] == []
    windows = check.Signature(valid=True, signer=SIGNER)
    assert verdict("Windows", True, True, windows)[0] == []


@pytest.mark.parametrize(
    ("system", "found", "reason"),
    [
        ("macOS", check.Signature(True, "Someone else", True), "not 'Developer ID"),
        ("macOS", check.Signature(False, SIGNER, True, "invalid"), "not valid"),
        ("macOS", check.Signature(True, SIGNER, False), "hardened runtime"),
        ("macOS", ADHOC, "signed by None"),
        ("Windows", check.Signature(False, SIGNER, detail="UnknownError"), "not valid"),
        ("Windows", NONE, "not valid"),
    ],
)
def test_a_signed_build_fails_without_a_valid_signature_by_its_signer(
    system: str, found: Any, reason: str
) -> None:
    problems = verdict(system, True, True, found)[0]
    assert len(problems) == 1 and reason in problems[0]


def test_a_build_that_had_to_be_signed_cannot_pass_as_unsigned() -> None:
    problems = verdict("macOS", False, True, ADHOC)[0]
    assert problems == ["this build had to be signed, but its record says it is not"]
    assert verdict("Windows", False, True, None)[0]


def test_an_unsigned_build_says_so_and_passes() -> None:
    problems, passed = verdict("macOS", False, False, ADHOC)
    assert (
        problems == [] and "unsigned (a valid ad hoc signature seals it)" in passed[0]
    )
    windows = check.Signature(valid=False, signer=None, detail="NotSigned")
    problems, passed = verdict("Windows", False, False, windows)
    assert problems == [] and passed == ["app: unsigned"]
    problems, passed = verdict("Linux", False, False, None)
    assert problems == [] and "unsigned" in passed[0]


def test_an_unsigned_build_with_a_broken_seal_or_a_signer_fails() -> None:
    assert verdict("macOS", False, False, check.Signature(False, None))[0]
    assert verdict("macOS", False, False, GOOD)[0]
    assert verdict("Windows", False, False, check.Signature(True, SIGNER))[0]


def test_codesign_and_authenticode_output_are_read() -> None:
    developer_id = check.parse_codesign(
        "Executable=/x\nIdentifier=org.mbzuai-pai.isd-studio\n"
        "CodeDirectory v=20500 size=900 flags=0x10000(runtime) hashes=20+7\n"
        f"Authority={SIGNER}\nAuthority=Developer ID Certification Authority\n"
        "Authority=Apple Root CA\nTeamIdentifier=TEAM123456\n",
        verified=True,
    )
    assert developer_id == check.Signature(True, SIGNER, True, developer_id.detail)
    adhoc = check.parse_codesign(
        "CodeDirectory v=20400 size=9 flags=0x2(adhoc) hashes=1+2\nSignature=adhoc\n",
        verified=True,
    )
    assert adhoc.signer is None and not adhoc.hardened
    signed = check.parse_authenticode(
        '{"Status":"Valid","Message":"Signature verified.","Subject":"CN=Example"}'
    )
    assert signed.valid and signed.signer == "CN=Example"
    unsigned = check.parse_authenticode(
        '{"Status":"NotSigned","Message":"The file is not signed.","Subject":null}'
    )
    assert not unsigned.valid and unsigned.signer is None
