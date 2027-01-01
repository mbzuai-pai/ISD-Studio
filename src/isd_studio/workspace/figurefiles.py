"""Figure files (PNG, JPEG and SVG): what is checked of one before a window shows it
(``docs/design/workspace-protocol-details.md``, "Figures"). No picture is decoded here:
a PNG or JPEG is read as far as its header goes, and an SVG as far as its root element.

A file that is not shown is refused with a :class:`FigureError`, one sentence.
"""

import re
from typing import Final, Literal
from xml.parsers import expat

__all__ = ["MAX_BYTES", "MAX_PIXELS", "SUFFIXES", "FigureError", "read", "too_large"]

MAX_BYTES: Final = 32 * 1024 * 1024
"""The largest file that is read as a figure. Its answer carries it in base64, 43 MiB of
text for the largest, which the service, the shell and the window each hold at once."""

MAX_PIXELS: Final = 100_000_000
"""The most pixels of a PNG or JPEG. A window unpacks each to four bytes, which is 400 MB
for this many, and a small file can claim billions. A page of 180 × 240 mm at 1200 dpi
has 96 million."""

SUFFIXES: Final = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
}

_SVG: Final = "http://www.w3.org/2000/svg"
# A JPEG's marker that a segment follows, or that begins or ends the picture: FF and its
# code. The others stand alone (01, D0 to D8), FF FF is filling and FF 00 is no marker.
_MARKER: Final = re.compile(rb"\xff([^\x00\x01\xd0-\xd8\xff])")
# The frame headers, which hold the size: C4, C8 and CC are other things.
_FRAMES: Final = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}


class FigureError(ValueError):
    """A file that is not shown; its message is a sentence for a person."""


class _Stop(Exception):
    """Ends the reading of an SVG: at its root element, whose name it holds, or with
    None at a DOCTYPE that has declarations of its own."""


def too_large(size: int) -> str:
    return (
        f"The file has {size:,} bytes, more than the {MAX_BYTES:,} "
        f"({MAX_BYTES >> 20} MiB) that are read as a figure."
    )


def read(data: bytes, suffix: str) -> tuple[str, int | None, int | None]:
    """The media type of a file whose name ends in ``suffix``, one of :data:`SUFFIXES`,
    and of a PNG or JPEG its width and height as a window shows them."""
    if len(data) > MAX_BYTES:
        raise FigureError(
            f"The file grew while it was read, past the {MAX_BYTES:,} bytes "
            f"({MAX_BYTES >> 20} MiB) that are read as a figure."
        )
    media_type = SUFFIXES[suffix]
    if media_type == "image/svg+xml":
        _svg(data)
        return media_type, None, None
    magic, sides, name = (
        (b"\x89PNG\r\n\x1a\n", _png, "PNG")
        if media_type == "image/png"
        else (b"\xff\xd8\xff", _jpeg, "JPEG")
    )
    if not data.startswith(magic):
        raise _not(suffix, f"a {name} image")
    width, height = sides(data) or (0, 0)
    if not width or not height:
        raise FigureError(
            f"The {name} does not give its size: the file is damaged or cut off."
        )
    if width * height > MAX_PIXELS:
        raise FigureError(
            f"The picture is {width:,} × {height:,} pixels, {width * height:,} in all, "
            f"more than the {MAX_PIXELS:,} that are shown."
        )
    return media_type, width, height


def _not(suffix: str, kind: str) -> FigureError:
    return FigureError(f"The file's name ends in {suffix}, but it is not {kind}.")


def _png(data: bytes) -> tuple[int, int] | None:
    # IHDR comes first: its length, its name, 13 bytes that begin with the sides, a CRC.
    if data[8:16] != b"\0\0\0\rIHDR" or len(data) < 33:
        return None
    width, height = int.from_bytes(data[16:20]), int.from_bytes(data[20:24])
    at = 33
    # A window turns the picture by an Exif chunk too, where one precedes the pixels.
    while at + 8 <= len(data):
        length, name = int.from_bytes(data[at : at + 4]), data[at + 4 : at + 8]
        if name == b"eXIf" and _turns(data[at + 8 : at + 8 + length]):
            return height, width
        if name in (b"eXIf", b"IDAT"):
            break
        at += 12 + length
    return width, height


def _jpeg(data: bytes) -> tuple[int, int] | None:
    size: tuple[int, int] | None = None
    turned: bool | None = None  # by the first Exif segment, as browsers do it
    at = 2
    while marker := _MARKER.search(data, at):
        code, at = marker[1][0], marker.end()
        if code == 0xDA:  # the picture begins, and the header is over
            return (size[1], size[0]) if size and turned else size
        if code == 0xD9:  # the end, with no picture before it
            break
        length = int.from_bytes(data[at : at + 2])
        segment = data[at + 2 : at + length]  # a wrong length finds less, or nothing
        if code in _FRAMES and size is None and len(segment) >= 5:
            size = int.from_bytes(segment[3:5]), int.from_bytes(segment[1:3])
        elif code == 0xE1 and turned is None and segment.startswith(b"Exif\0\0"):
            turned = _turns(segment[6:])
        at += length
    return None


def _turns(exif: bytes) -> bool:
    """Whether the orientation in this Exif block, a TIFF, is one that shows the width as
    the height: 5 to 8. False where none can be read."""
    order: Literal["little", "big"] = "little" if exif[:2] == b"II" else "big"

    def number(at: int, size: int = 2) -> int:
        return int.from_bytes(exif[at : at + size], order)

    if exif[:2] not in (b"II", b"MM") or number(2) != 42:
        return False
    # The first directory: a count, then its entries of 12 bytes.
    entries = number(4, 4) + 2
    for entry in range(entries, entries + 12 * number(entries - 2), 12):
        if number(entry) == 0x0112:  # the orientation, a 16-bit number (type 3)
            return number(entry + 2) == 3 and 5 <= number(entry + 8) <= 8
    return False


def _svg(data: bytes) -> None:
    """Refuses what is not XML with ``svg`` as its root. The parser stops at the root's
    start tag, and before a DOCTYPE's own declarations, so no entity is ever expanded;
    it opens no other file and no address."""
    if data.startswith(b"\x1f\x8b"):
        raise FigureError("A compressed SVG (.svgz) is not shown: unpack it first.")

    def root(name: str, attributes: object) -> None:
        raise _Stop(name)

    def doctype(name: str, system: object, public: object, own: int) -> None:
        if own:
            raise _Stop(None)

    parser = expat.ParserCreate(namespace_separator=" ")
    parser.StartElementHandler = root
    parser.StartDoctypeDeclHandler = doctype
    try:
        parser.Parse(data, True)
    except _Stop as stop:
        name = stop.args[0]
        if name == f"{_SVG} svg":
            return
        if name is None:
            raise FigureError(
                "The SVG's DOCTYPE has declarations of its own, such as entities, "
                "which are not read here."
            ) from None
        if name.rpartition(" ")[2] == "svg":
            raise FigureError(
                f'The SVG\'s outermost element lacks xmlns="{_SVG}", without which it '
                "is not shown as a picture."
            ) from None
    except (expat.ExpatError, LookupError, ValueError):
        pass  # not XML, or in an encoding that the parser does not read
    raise _not(".svg", "an SVG image")
