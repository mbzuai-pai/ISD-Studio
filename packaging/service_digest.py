"""A digest of the frozen service that does not change when the service is code-signed.

``collect_notices.py`` describes the service before ``tauri build``, and a release
build then signs it: with a Developer ID on macOS, with Authenticode on Windows. A
SHA-256 of the whole file would no longer match the installed service. This digest
covers every byte of the program except those that signing writes, so the notices
still describe exactly the installed code, and the signature is checked on its own
(``check_signature.py``).

- **Windows (PE):** the Authenticode digest. The file is hashed without its checksum
  field, without the certificate-table entry of the data directory and without the
  certificate table. Signing tools pad an unsigned file with zeros to a multiple of
  8 bytes before they append the table, so an unsigned file is hashed with that
  padding.
- **macOS (64-bit Mach-O, one architecture):** the file up to its code signature, with
  the three size fields that signing rewrites set to zero: the ``vmsize`` and
  ``filesize`` of the ``__LINKEDIT`` segment and the ``datasize`` of
  ``LC_CODE_SIGNATURE``. A Mach-O without a code signature is refused: every arm64
  executable is signed, at least ad hoc, and adding a first signature also changes
  the load commands.
- **Anything else (Linux ELF):** the SHA-256 of the whole file. Linux packages are not
  signed.

Every method is SHA-256 over the bytes it covers.
"""

from __future__ import annotations

import hashlib
import struct
from pathlib import Path

PE_MAGIC = b"MZ"
MACHO_64 = b"\xcf\xfa\xed\xfe"  # MH_MAGIC_64, little-endian (arm64 and x86-64)
FAT_MAGICS = (b"\xca\xfe\xba\xbe", b"\xbe\xba\xfe\xca")
LC_SEGMENT_64 = 0x19
LC_CODE_SIGNATURE = 0x1D
CERTIFICATE_TABLE = 4  # index in the PE data directory


def service_digest(path: Path) -> tuple[str, str]:
    """``(method, hex digest)`` of the file at ``path``."""
    return digest_bytes(path.read_bytes())


def digest_bytes(data: bytes) -> tuple[str, str]:
    if data.startswith(PE_MAGIC):
        return "authenticode-sha256", authenticode(data)
    if data.startswith(MACHO_64):
        return "macho-without-signature-sha256", macho_without_signature(data)
    if data[:4] in FAT_MAGICS:
        raise ValueError("A universal (fat) Mach-O is not supported; build one arch")
    return "sha256", hashlib.sha256(data).hexdigest()


def authenticode(data: bytes) -> str:
    """The Authenticode SHA-256 of a PE file, signed or not."""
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
    digest = hashlib.sha256()
    digest.update(data[:checksum])
    digest.update(data[checksum + 4 : entry])
    if size:
        if table + size > len(data) or table < entry + 8:
            raise ValueError("The PE certificate table lies outside the file")
        digest.update(data[entry + 8 : table])
        digest.update(data[table + size :])
    else:
        digest.update(data[entry + 8 :])
        digest.update(b"\0" * (-len(data) % 8))
    return digest.hexdigest()


def macho_without_signature(data: bytes) -> str:
    """SHA-256 of a signed 64-bit Mach-O without its code signature."""
    ncmds, sizeofcmds = struct.unpack_from("<II", data, 16)
    offset, end = 32, 32 + sizeofcmds
    linkedit_sizes: tuple[int, int] | None = None  # offsets of vmsize and filesize
    signature: tuple[int, int] | None = None  # offset of datasize, and dataoff
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, offset)
        if cmdsize < 8 or offset + cmdsize > end:
            raise ValueError("Malformed Mach-O load commands")
        if cmd == LC_SEGMENT_64 and data[offset + 8 : offset + 24].rstrip(b"\0") == (
            b"__LINKEDIT"
        ):
            # segment_command_64: segname[16], vmaddr, vmsize, fileoff, filesize, ...
            linkedit_sizes = (offset + 32, offset + 48)
        elif cmd == LC_CODE_SIGNATURE:
            (dataoff,) = struct.unpack_from("<I", data, offset + 8)
            signature = (offset + 12, dataoff)
        offset += cmdsize
    if signature is None:
        raise ValueError("A Mach-O without a code signature (sign it, at least ad hoc)")
    if linkedit_sizes is None:
        raise ValueError("A signed Mach-O without a __LINKEDIT segment")
    datasize_at, dataoff = signature
    if not end <= dataoff <= len(data):
        raise ValueError("The Mach-O code signature lies outside the file")
    covered = bytearray(data[:dataoff])
    for field, width in (
        (linkedit_sizes[0], 8),
        (linkedit_sizes[1], 8),
        (datasize_at, 4),
    ):
        covered[field : field + width] = bytes(width)
    return hashlib.sha256(covered).hexdigest()
