"""A digest of the frozen service that does not change when the service is code-signed.

``collect_notices.py`` describes the service before ``tauri build``, and a release
build then signs it: with a Developer ID on macOS, with Authenticode on Windows. A
SHA-256 of the whole file would no longer match the installed service. This digest
covers every byte of the file except those that signing writes, so the notices still
describe exactly the installed code, and the signature is checked on its own
(``check_signature.py``).

- **Windows (PE):** the Authenticode digest. The file is hashed without its checksum
  field, without the certificate-table entry of the data directory and without the
  certificate table, which must be the last thing in the file. Signing tools pad an
  unsigned file with zeros to a multiple of 8 bytes before they append the table, so
  an unsigned file is hashed with that padding. Every byte between the headers and the
  table is hashed in file order; for a file whose sections follow each other without
  gaps, as in every file the build makes, that is the Authenticode digest.
- **macOS (64-bit Mach-O, one architecture):** the file up to its code signature, with
  the three size fields that signing rewrites set to zero: the ``vmsize`` and
  ``filesize`` of the ``__LINKEDIT`` segment and the ``datasize`` of
  ``LC_CODE_SIGNATURE``. The signature and ``__LINKEDIT`` must both end at the end of
  the file, so no byte after the signature goes unchecked. A Mach-O without a code
  signature is refused: every arm64 executable is signed, at least ad hoc, and adding
  a first signature also changes the load commands.
- **Anything else (Linux ELF):** the SHA-256 of the whole file. Linux packages are not
  signed.

Every method is SHA-256 over the bytes it covers. A file that does not have the layout
described here is refused with ``ValueError``.
"""

from __future__ import annotations

import hashlib
import struct
from dataclasses import dataclass, field
from pathlib import Path

PE_MAGIC = b"MZ"
MACHO_64 = b"\xcf\xfa\xed\xfe"  # MH_MAGIC_64, little-endian (arm64 and x86-64)
FAT_MAGICS = (b"\xca\xfe\xba\xbe", b"\xbe\xba\xfe\xca")
LC_SEGMENT_64 = 0x19
LC_CODE_SIGNATURE = 0x1D
CERTIFICATE_TABLE = 4  # index in the PE data directory


@dataclass(frozen=True)
class Plan:
    """Which bytes of a file the digest covers."""

    method: str
    end: int  # bytes from ``end`` on are not covered (a signature)
    skipped: list[tuple[int, int]] = field(default_factory=list)  # [start, stop)
    zeroed: list[tuple[int, int]] = field(default_factory=list)  # hashed as zeros
    padding: int = 0  # zero bytes hashed after ``end``

    def covers(self, offset: int) -> bool:
        """Whether a change of the byte at ``offset`` changes the digest."""
        return offset < self.end and not any(
            start <= offset < stop for start, stop in (*self.skipped, *self.zeroed)
        )


def service_digest(path: Path) -> tuple[str, str]:
    """``(method, hex digest)`` of the file at ``path``."""
    return digest_bytes(path.read_bytes())


def digest_bytes(data: bytes) -> tuple[str, str]:
    plan = plan_for(data)
    covered = bytearray(data[: plan.end])
    for start, stop in plan.zeroed:
        covered[start:stop] = bytes(stop - start)
    digest = hashlib.sha256()
    position = 0
    for start, stop in sorted(plan.skipped):
        digest.update(covered[position:start])
        position = stop
    digest.update(covered[position:])
    digest.update(bytes(plan.padding))
    return plan.method, digest.hexdigest()


def plan_for(data: bytes) -> Plan:
    try:
        if data.startswith(PE_MAGIC):
            return _pe(data)
        if data.startswith(MACHO_64):
            return _macho(data)
    except struct.error as error:
        raise ValueError(f"A truncated header: {error}") from error
    if data[:4] in FAT_MAGICS:
        raise ValueError("A universal (fat) Mach-O is not supported; build one arch")
    return Plan("sha256", len(data))


def _pe(data: bytes) -> Plan:
    (pe,) = struct.unpack_from("<I", data, 0x3C)
    if data[pe : pe + 4] != b"PE\0\0":
        raise ValueError("Not a PE file: no PE signature")
    optional = pe + 24
    (magic,) = struct.unpack_from("<H", data, optional)
    if magic == 0x10B:  # PE32
        count_at, directory = optional + 92, optional + 96
    elif magic == 0x20B:  # PE32+
        count_at, directory = optional + 108, optional + 112
    else:
        raise ValueError(f"Not a PE file: optional header magic {magic:#x}")
    (count,) = struct.unpack_from("<I", data, count_at)
    if count <= CERTIFICATE_TABLE:
        raise ValueError("The PE data directory has no certificate-table entry")
    checksum = optional + 64
    entry = directory + 8 * CERTIFICATE_TABLE
    table, size = struct.unpack_from("<II", data, entry)
    skipped = [(checksum, checksum + 4), (entry, entry + 8)]
    if not size:
        return Plan("authenticode-sha256", len(data), skipped, padding=-len(data) % 8)
    if table < entry + 8 or table + size != len(data):
        raise ValueError(
            "The PE certificate table is not the last thing in the file, or lies "
            "outside it"
        )
    return Plan("authenticode-sha256", table, skipped)


def _macho(data: bytes) -> Plan:
    ncmds, sizeofcmds = struct.unpack_from("<II", data, 16)
    offset, end = 32, 32 + sizeofcmds
    linkedit: tuple[int, int, int] | None = None  # field offset, fileoff, filesize
    signature: tuple[int, int, int] | None = None  # field offset, dataoff, datasize
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, offset)
        if cmdsize < 8 or offset + cmdsize > end:
            raise ValueError("Malformed Mach-O load commands")
        name = data[offset + 8 : offset + 24].rstrip(b"\0")
        if cmd == LC_SEGMENT_64 and name == b"__LINKEDIT":
            # segment_command_64: segname[16], vmaddr, vmsize, fileoff, filesize, ...
            fileoff, filesize = struct.unpack_from("<QQ", data, offset + 40)
            linkedit = (offset, fileoff, filesize)
        elif cmd == LC_CODE_SIGNATURE:
            dataoff, datasize = struct.unpack_from("<II", data, offset + 8)
            signature = (offset, dataoff, datasize)
        offset += cmdsize
    if signature is None:
        raise ValueError("A Mach-O without a code signature (sign it, at least ad hoc)")
    if linkedit is None:
        raise ValueError("A signed Mach-O without a __LINKEDIT segment")
    command, dataoff, datasize = signature
    segment, fileoff, filesize = linkedit
    if not end <= dataoff <= len(data):
        raise ValueError("The Mach-O code signature lies outside the file")
    if dataoff + datasize != len(data) or fileoff + filesize != len(data):
        raise ValueError(
            "The Mach-O code signature and __LINKEDIT do not end at the end of the "
            "file, so bytes after the signature would not be covered"
        )
    zeroed = [(segment + 32, segment + 40), (segment + 48, segment + 56)]
    return Plan(
        "macho-without-signature-sha256",
        dataoff,
        zeroed=[*zeroed, (command + 12, command + 16)],
    )
