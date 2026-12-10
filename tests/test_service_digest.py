"""The service digest ignores the code signature and nothing else; the signature check
accepts only the signers pinned in the repository.

The binaries are synthetic but laid out as compilers and signing tools leave them: PE32
and PE32+ files with a section table and data after the last section (as PyInstaller's
archive), signed by padding to 8 bytes, appending a certificate table and rewriting
the checksum; and a 64-bit Mach-O whose signature at the end of ``__LINKEDIT`` is
replaced by one of another size. A second, plain Authenticode implementation written in
the order of the specification checks the PE digest. The installed-app test repeats
the one-byte checks on the real service.
"""

import hashlib
import importlib
import struct
import sys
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
ALIGN = 0x200


def u16(data: bytes, at: int) -> int:
    value: int = struct.unpack_from("<H", data, at)[0]
    return value


def u32(data: bytes, at: int) -> int:
    value: int = struct.unpack_from("<I", data, at)[0]
    return value


def layout(plus: bool) -> tuple[int, int, int]:
    """Offsets of the optional header, the checksum and the certificate-table entry."""
    optional = PE_AT + 24
    return optional, optional + 64, optional + (112 if plus else 96) + 8 * 4


def pe(sections: list[bytes], overlay: bytes = b"", plus: bool = True) -> bytes:
    """An unsigned PE file: headers, a section table listing the sections in reverse
    file order, the sections (each padded to 0x200 bytes), then ``overlay``."""
    optional, checksum, _ = layout(plus)
    optional_size = 240 if plus else 224
    table = optional + optional_size
    headers = -(-(table + 40 * len(sections)) // ALIGN) * ALIGN
    data = bytearray(headers)
    data[:2] = b"MZ"
    struct.pack_into("<I", data, 0x3C, PE_AT)
    data[PE_AT : PE_AT + 4] = b"PE\0\0"
    struct.pack_into("<HH", data, PE_AT + 4, 0x8664, len(sections))
    struct.pack_into("<H", data, PE_AT + 20, optional_size)
    struct.pack_into("<H", data, optional, 0x20B if plus else 0x10B)
    struct.pack_into("<I", data, optional + 60, headers)  # SizeOfHeaders
    struct.pack_into("<I", data, checksum, 0x1234)
    struct.pack_into("<I", data, optional + (108 if plus else 92), 16)
    body = bytearray()
    for index, raw in enumerate(sections):
        raw = raw + bytes(-len(raw) % ALIGN)
        entry = table + 40 * (len(sections) - 1 - index)  # reverse order in the table
        data[entry : entry + 8] = f".s{index}".encode().ljust(8, b"\0")
        struct.pack_into("<I", data, entry + 16, len(raw))  # SizeOfRawData
        struct.pack_into(
            "<I", data, entry + 20, headers + len(body)
        )  # PointerToRawData
        body += raw
    return bytes(data) + bytes(body) + overlay


def signed_pe(
    unsigned: bytes, certificate: bytes, plus: bool = True, checksum: int = 0xBEEF
) -> bytes:
    """``unsigned`` as signtool leaves it: padded, table appended, checksum rewritten."""
    _, checksum_at, entry = layout(plus)
    data = bytearray(unsigned + b"\0" * (-len(unsigned) % 8))
    table = len(data)
    data += certificate
    struct.pack_into("<II", data, entry, table, len(certificate))
    struct.pack_into("<I", data, checksum_at, checksum)
    return bytes(data)


def authenticode_by_the_specification(signed: bytes) -> str:
    """The Authenticode digest in the specification's order: the headers without the
    checksum and the certificate-table entry, the sections sorted by file offset, then
    the remaining data except the certificate table."""
    pe_at = u32(signed, 0x3C)
    optional = pe_at + 24
    plus = u16(signed, optional) == 0x20B
    _, checksum, entry = layout(plus)
    headers = u32(signed, optional + 60)
    digest = hashlib.sha256()
    digest.update(signed[:checksum])
    digest.update(signed[checksum + 4 : entry])
    digest.update(signed[entry + 8 : headers])
    hashed = headers
    table = optional + u16(signed, pe_at + 20)
    sections = sorted(
        (u32(signed, at + 20), u32(signed, at + 16))
        for at in range(table, table + 40 * u16(signed, pe_at + 6), 40)
    )
    for pointer, size in sections:
        digest.update(signed[pointer : pointer + size])
        hashed += size
    certificate_size = u32(signed, entry + 4)
    extra = len(signed) - certificate_size - hashed
    digest.update(signed[hashed : hashed + extra])
    return digest.hexdigest()


SECTIONS = [b"\x90" * 700, bytes(range(256)) * 5, b"data" * 300]
ARCHIVE = b"PyInstaller archive and cookie" * 41  # 1,230 bytes: not a multiple of 8


@pytest.mark.parametrize("plus", [True, False], ids=["PE32+", "PE32"])
def test_the_pe_digest_is_authenticode_signed_or_not(plus: bool) -> None:
    unsigned = pe(SECTIONS, ARCHIVE, plus)
    assert len(unsigned) % 8
    first = signed_pe(unsigned, b"certificate one" * 40, plus)
    second = signed_pe(unsigned, b"another, longer certificate" * 90, plus, checksum=7)
    method, value = digest.digest_bytes(unsigned)
    assert method == "authenticode-sha256"
    assert digest.digest_bytes(first) == digest.digest_bytes(second) == (method, value)
    assert authenticode_by_the_specification(first) == value
    assert authenticode_by_the_specification(second) == value


def test_an_unsigned_pe_already_a_multiple_of_8_is_not_padded() -> None:
    unsigned = pe(SECTIONS, ARCHIVE[:-6])
    assert len(unsigned) % 8 == 0
    signed = signed_pe(unsigned, b"certificate" * 30)
    assert len(signed) == len(unsigned) + len(b"certificate" * 30)
    assert digest.digest_bytes(unsigned) == digest.digest_bytes(signed)
    assert authenticode_by_the_specification(signed) == digest.digest_bytes(unsigned)[1]


@pytest.mark.parametrize("where", ["header", "section", "archive"])
def test_a_changed_pe_byte_changes_the_digest(where: str) -> None:
    unsigned = pe(SECTIONS, ARCHIVE)
    offset = {
        "header": PE_AT + 24 + 4,  # a field the digest does not skip
        "section": len(unsigned) - len(ARCHIVE) - 100,
        "archive": len(unsigned) - 10,  # data after the last section
    }[where]
    changed = bytearray(unsigned)
    changed[offset] ^= 0x01
    assert digest.digest_bytes(bytes(changed)) != digest.digest_bytes(unsigned)
    signed = signed_pe(bytes(changed), b"certificate" * 20)
    assert digest.digest_bytes(signed) != digest.digest_bytes(unsigned)


def test_signing_padding_that_is_not_zero_is_covered() -> None:
    unsigned = pe(SECTIONS, ARCHIVE)
    signed = bytearray(signed_pe(unsigned, b"certificate" * 10))
    signed[len(unsigned)] = 1
    assert digest.digest_bytes(bytes(signed)) != digest.digest_bytes(unsigned)


@pytest.mark.parametrize("case", ["trailing", "inside", "outside"])
def test_a_certificate_table_not_at_the_end_is_refused(case: str) -> None:
    signed = signed_pe(pe(SECTIONS, ARCHIVE), b"certificate" * 10)
    _, _, entry = layout(True)
    data = bytearray(signed)
    if case == "trailing":
        data += b"appended after the table"
    elif case == "inside":
        table = u32(signed, entry)
        struct.pack_into("<II", data, entry, table - 64, 32)
    else:
        struct.pack_into("<II", data, entry, len(data) - 4, 64)
    with pytest.raises(ValueError, match="certificate table is not the last thing"):
        digest.digest_bytes(bytes(data))


# --- Mach-O ---------------------------------------------------------------------------

LINKEDIT, SIGNATURE = 72, 16  # load command sizes


def macho(code: bytes, signature: bytes, trailing: bytes = b"") -> bytes:
    """A 64-bit Mach-O: __LINKEDIT, LC_CODE_SIGNATURE, code, then the signature blob.
    ``trailing`` is appended after the signature without changing the load commands."""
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
    return header + linkedit + signature_command + code + signature + trailing


CODE = bytes(range(256)) * 9 + b"tail"


def test_the_macho_digest_ignores_the_signature() -> None:
    adhoc = macho(CODE, b"ad hoc" * 30)
    developer_id = macho(CODE, b"Developer ID, CMS and timestamp" * 300)
    method, value = digest.digest_bytes(adhoc)
    assert method == "macho-without-signature-sha256"
    assert adhoc != developer_id
    assert digest.digest_bytes(developer_id) == (method, value)
    moved = bytearray(adhoc)
    moved[32 + 24] ^= 0x01  # the segment's vmaddr: covered, unlike the size fields
    assert digest.digest_bytes(bytes(moved)) != (method, value)


def test_bytes_after_the_macho_signature_are_refused() -> None:
    with pytest.raises(ValueError, match="do not end at the end of the file"):
        digest.digest_bytes(macho(CODE, b"ad hoc" * 30, trailing=b"thirteen byte"))
    # __LINKEDIT ending before the end of the file is refused as well.
    shrunk = bytearray(macho(CODE, b"ad hoc" * 30))
    struct.pack_into("<Q", shrunk, 32 + 48, len(CODE))  # filesize without the signature
    with pytest.raises(ValueError, match="do not end at the end of the file"):
        digest.digest_bytes(bytes(shrunk))


def test_an_unsigned_macho_is_refused() -> None:
    header = struct.pack("<IIIIIIII", 0xFEEDFACF, 0x0100000C, 0, 2, 0, 0, 0, 0)
    with pytest.raises(ValueError, match="without a code signature"):
        digest.digest_bytes(header + CODE)


# --- All formats ----------------------------------------------------------------------


def build(kind: str) -> bytes:
    if kind == "pe":
        return signed_pe(pe(SECTIONS, ARCHIVE), b"certificate" * 20)
    if kind == "macho":
        return macho(CODE, b"ad hoc signature")
    return b"\x7fELF" + CODE


@pytest.mark.parametrize("kind", ["pe", "macho", "elf"])
def test_the_installed_app_test_probes_start_middle_and_end(kind: str) -> None:
    data = build(kind)
    offsets = inspect.probe_offsets(data)
    plan = digest.plan_for(data)
    assert len(set(offsets)) == 3 and offsets == sorted(offsets)
    assert offsets[0] <= 80 and offsets[2] >= plan.end - 16  # skipping zeroed fields
    for offset in offsets:
        assert inspect.changed_digest(data, offset) != digest.digest_bytes(data)


def test_the_elf_digest_is_the_sha256() -> None:
    data = b"\x7fELF" + CODE
    assert digest.digest_bytes(data) == ("sha256", hashlib.sha256(data).hexdigest())


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (b"\xca\xfe\xba\xbe" + CODE, "universal"),
        (macho(CODE, b"x")[: 32 + LINKEDIT] + CODE, "Malformed"),
        (
            b"MZ" + bytes(0x3A) + struct.pack("<I", 0x40) + b"NE\0\0" + CODE,
            "PE signature",
        ),
        (b"MZ" + bytes(20), "truncated header"),
        (b"\xcf\xfa\xed\xfe" + bytes(8), "truncated header"),
    ],
    ids=["fat", "load-commands", "not-pe", "short-pe", "short-macho"],
)
def test_files_the_digest_cannot_describe_are_refused(
    data: bytes, message: str
) -> None:
    with pytest.raises(ValueError, match=message):
        digest.digest_bytes(data)


# --- The signature check ----------------------------------------------------------------

# codesign --display --verbose=2, in the formats it prints: a Developer ID app (captured
# from a Developer ID-signed app, with the organisation and Team ID replaced), a
# self-signed identity (from the throwaway CI run) and an ad hoc signature (Studio).
DEVELOPER_ID = """Executable=/Applications/Example.app/Contents/MacOS/Example
Identifier=org.example.app
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=637 flags=0x12a00(kill,restrict,library-validation,runtime) hashes=9+7 location=embedded
Signature size=8990
Authority=Developer ID Application: Example Org (ABCDE12345)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=Dec 1, 2026 at 12:43:39 PM
TeamIdentifier=ABCDE12345
Runtime Version=15.5.0
"""
SELF_SIGNED = """Identifier=org.mbzuai-pai.isd-studio
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=96314 flags=0x10000(runtime) hashes=3003+3 location=embedded
Signature size=1673
Authority=ISD Signing Check (throwaway)
TeamIdentifier=not set
"""
ADHOC = """Identifier=isd-runtime-55554944e7cd15a99549233bdaf10a2e9a62f8a5
Format=Mach-O thin (arm64)
CodeDirectory v=20400 size=183789 flags=0x2(adhoc) hashes=5737+2 location=embedded
Signature=adhoc
TeamIdentifier=not set
"""
UNSIGNED = "unsigned"
PINNED = {
    "apple_team_id": "ABCDE12345",
    "windows_subject": "CN=Example Org, O=Example Org",
}


def macos(shown: str, verified: bool = True) -> dict[str, Any]:
    return {"app": check.parse_codesign(shown, verified)}


def test_codesign_output_is_read() -> None:
    developer_id = check.parse_codesign(DEVELOPER_ID, verified=True)
    assert developer_id.signer == "Developer ID Application: Example Org (ABCDE12345)"
    assert developer_id.team == "ABCDE12345" and developer_id.hardened
    self_signed = check.parse_codesign(SELF_SIGNED, verified=True)
    assert self_signed.signer == "ISD Signing Check (throwaway)"
    assert self_signed.team is None and self_signed.hardened
    adhoc = check.parse_codesign(ADHOC, verified=True)
    assert adhoc.signer is None and adhoc.team is None and not adhoc.hardened


def test_authenticode_output_is_read() -> None:
    signed = check.parse_authenticode(
        '{"Status":"Valid","Message":"Signature verified.","Subject":"CN=Example"}'
    )
    assert signed.valid and signed.signer == "CN=Example"
    unsigned = check.parse_authenticode(
        '{"Status":"NotSigned","Message":"The file is not signed.","Subject":null}'
    )
    assert not unsigned.valid and unsigned.signer is None
    untrusted = check.parse_authenticode(
        '{"Status":"UnknownError","Message":"A certificate chain processed, but '
        'terminated in a root certificate which is not trusted","Subject":"CN=Example"}'
    )
    assert not untrusted.valid and untrusted.signer == "CN=Example"


def test_a_macos_release_build_passes_with_the_pinned_team() -> None:
    found, passed = check.problems("macOS", PINNED, check.SIGNED, macos(DEVELOPER_ID))
    assert found == [] and "Developer ID Application: Example Org" in passed[0]


@pytest.mark.parametrize(
    ("shown", "pinned", "verified", "reason"),
    [
        (
            DEVELOPER_ID,
            {**PINNED, "apple_team_id": "ZZZZZ99999"},
            True,
            "pins ZZZZZ99999",
        ),
        (DEVELOPER_ID, PINNED, False, "not valid"),
        (SELF_SIGNED, PINNED, True, "Team ID not set"),
        (ADHOC, PINNED, True, "Team ID not set"),
        (DEVELOPER_ID.replace(",runtime", ""), PINNED, True, "hardened runtime"),
        (
            DEVELOPER_ID.replace("Developer ID Application", "Apple Development"),
            PINNED,
            True,
            "not a Developer ID",
        ),
    ],
    ids=["other-team", "invalid", "self-signed", "ad-hoc", "no-runtime", "not-dev-id"],
)
def test_a_macos_release_build_fails_without_the_pinned_developer_id(
    shown: str, pinned: dict[str, str], verified: bool, reason: str
) -> None:
    found, passed = check.problems(
        "macOS", pinned, check.SIGNED, macos(shown, verified)
    )
    assert len(found) == 1 and reason in found[0] and passed == []


def test_a_release_build_fails_while_the_signer_is_not_pinned() -> None:
    empty = {"apple_team_id": "", "windows_subject": ""}
    found, _ = check.problems("macOS", empty, check.SIGNED, macos(SELF_SIGNED))
    assert "apple_team_id in signers.json is empty" in found[0]
    windows = {"app.exe": check.Signature(valid=True, signer="CN=Anyone")}
    found, _ = check.problems("Windows", empty, check.SIGNED, windows)
    assert "windows_subject in signers.json is empty" in found[0]


def test_a_windows_release_build_needs_the_pinned_subject() -> None:
    good = {"app.exe": check.Signature(valid=True, signer=PINNED["windows_subject"])}
    assert check.problems("Windows", PINNED, check.SIGNED, good)[0] == []
    other = {"app.exe": check.Signature(valid=True, signer="CN=Someone else")}
    assert (
        "pins 'CN=Example Org"
        in check.problems("Windows", PINNED, check.SIGNED, other)[0][0]
    )
    untrusted = {"app.exe": check.Signature(False, PINNED["windows_subject"])}
    assert (
        "not valid" in check.problems("Windows", PINNED, check.SIGNED, untrusted)[0][0]
    )
    unsigned = {
        "app.exe": check.Signature(valid=False, signer=None, detail="NotSigned")
    }
    assert check.problems("Windows", PINNED, check.SIGNED, unsigned)[0]


def test_a_release_build_with_nothing_to_check_fails() -> None:
    assert check.problems("macOS", PINNED, check.SIGNED, {})[0]


def test_other_builds_say_unsigned_and_pass() -> None:
    found, passed = check.problems("macOS", PINNED, UNSIGNED, macos(ADHOC))
    assert found == [] and "unsigned (a valid ad hoc signature seals it)" in passed[0]
    windows = {"app.exe": check.Signature(valid=False, signer=None, detail="NotSigned")}
    assert check.problems("Windows", PINNED, UNSIGNED, windows) == (
        [],
        ["app.exe: unsigned"],
    )
    found, passed = check.problems("Linux", PINNED, check.SIGNED, {})
    assert found == [] and "Linux packages carry no signature" in passed[0]


def test_other_builds_fail_with_a_broken_seal_or_a_signer() -> None:
    assert check.problems("macOS", PINNED, UNSIGNED, macos(ADHOC, verified=False))[0]
    assert check.problems("macOS", PINNED, UNSIGNED, macos(DEVELOPER_ID))[0]
    signed = {"app.exe": check.Signature(valid=True, signer="CN=Example")}
    assert check.problems("Windows", PINNED, UNSIGNED, signed)[0]


def test_the_pinned_signers_file_has_the_switch_and_both_keys() -> None:
    import json

    pinned = json.loads((PACKAGING / "signers.json").read_text(encoding="utf-8"))
    assert set(pinned) == {"signed_release", "apple_team_id", "windows_subject"}
    assert isinstance(pinned["signed_release"], bool)
    assert isinstance(pinned["apple_team_id"], str)
    assert isinstance(pinned["windows_subject"], str)
