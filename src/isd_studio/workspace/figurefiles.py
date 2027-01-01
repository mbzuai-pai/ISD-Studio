"""Figure files (PNG, JPEG and SVG): what is checked of one before a window shows it
(``docs/design/workspace-protocol-details.md``, "Figures"). No picture is decoded here:
a PNG or JPEG is read as far as its header goes, and an SVG as far as its root element,
or to its end where it has a ``<use>``, which can ask much of a window.

A file that is not shown is refused with a :class:`FigureError`, one sentence.
"""

import re
from typing import Final, Literal
from urllib.parse import unquote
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
# The root of an SVG is looked for in so much of it. The longer a start tag, the longer
# the parser holds Python's lock, and every other request waits.
_HEAD: Final = 1 << 20
_CHUNK: Final = 1 << 16  # given to the parser at a time, so that other threads run
# A <use> element, with or without a prefix.
# It is looked for from "use" on, which is fast whatever else the file holds.
_USE: Final = re.compile(rb"use(?<=[<:]use)[\s/>]")
# A start tag that is longer than this is not given to the parser with more attributes
# than that: it holds Python's lock while it takes them in.
_LONG: Final = 1 << 17
_ATTRIBUTES: Final = 10_000
# What a start tag holds up to its ">", which a value in quotes may hold too.
_TAG: Final = re.compile(rb"""(?:[^<>"']++|"[^<"]*+"|'[^<']*+')*+""")
# ``<use>`` draws another element again, with that one's own uses: a few lines can ask for
# millions. So many times its own elements an SVG may be drawn as, and so many more.
# matplotlib's markers and letters are one element each, so a plot passes at any size.
_TIMES: Final = 4
_SPARE: Final = 200_000
_NO_BREAKS: Final = str.maketrans("", "", "\t\n\r")  # which a browser drops in a link
# How a file in UTF-32 begins, which the parser does not read.
_UTF_32: Final = (b"\xff\xfe\0\0", b"\0\0\xfe\xff", b"<\0\0\0", b"\0\0\0<")
_BAD_ENCODING: Final = frozenset(
    expat.errors.codes[name]
    for name in (
        expat.errors.XML_ERROR_UNKNOWN_ENCODING,
        expat.errors.XML_ERROR_INCORRECT_ENCODING,
    )
)
# Segments of a JPEG before its picture: a usual file has some tens, and a colour profile
# or XMP can add some hundreds.
_SEGMENTS: Final = 10_000
# A JPEG's marker that a segment follows, or that begins or ends the picture: FF and its
# code. The others stand alone (01, D0 to D8), FF FF is filling and FF 00 is no marker.
_MARKER: Final = re.compile(rb"\xff([^\x00\x01\xd0-\xd8\xff])")
# The frame headers, which hold the size: C4, C8 and CC are other things.
_FRAMES: Final = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}


class FigureError(ValueError):
    """A file that is not shown; its message is a sentence for a person."""


class _Stop(Exception):
    """Ends the search for an SVG's root: at that element, with its name and attributes,
    or with None twice at a DOCTYPE that has declarations of its own."""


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
    for _ in range(_SEGMENTS + 1):  # and the marker that begins the picture
        if not (marker := _MARKER.search(data, at)):
            return None
        code, at = marker[1][0], marker.end()
        if code == 0xDA:  # the picture begins, and the header is over
            return (size[1], size[0]) if size and turned else size
        if code == 0xD9:  # the end, with no picture before it
            return None
        length = int.from_bytes(data[at : at + 2])
        segment = data[at + 2 : at + length]  # a wrong length finds less, or nothing
        if code in _FRAMES:
            # One frame header, with both sides in it: of two, WebKit draws the last
            if size is not None or len(segment) < 5:
                return None
            size = int.from_bytes(segment[3:5]), int.from_bytes(segment[1:3])
        elif code == 0xE1 and turned is None and segment.startswith(b"Exif\0\0"):
            turned = _turns(segment[6:])
        at += length
    raise FigureError(
        f"The JPEG has more than {_SEGMENTS:,} segments before its picture, "
        "the most that are read."
    )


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
    """Refuses what is not XML with ``svg`` as its root, or asks too much of a window.

    The parser is not told of namespaces: for them it writes a namespace's whole address
    into every name that has its prefix, which a small file can make gigabytes. The
    root's own ``xmlns`` says whether it is an SVG. No entity is ever expanded, since a
    DOCTYPE with declarations of its own is refused before them, and no other file or
    address is opened."""
    if data.startswith(b"\x1f\x8b"):
        raise FigureError("A compressed SVG (.svgz) is not shown: unpack it first.")
    unread = (
        "The SVG is written in a text encoding that is not read here: save it as UTF-8."
    )
    if data[:4] in _UTF_32:
        raise FigureError(unread)

    def root(name: str, attributes: dict[str, str]) -> None:
        raise _Stop(name, attributes)

    def doctype(name: str, system: object, public: object, own: int) -> None:
        if own:
            raise _Stop(None, None)

    parser = expat.ParserCreate()
    parser.StartElementHandler = root
    parser.StartDoctypeDeclHandler = doctype
    try:
        parser.Parse(data[:_HEAD], len(data) <= _HEAD)
    except _Stop as stop:
        name, attributes = stop.args
    except (LookupError, ValueError) as exc:  # Python has no codec for it
        raise FigureError(unread) from exc
    except expat.ExpatError as exc:
        if exc.code in _BAD_ENCODING:
            raise FigureError(unread) from exc
        raise _not(".svg", "an SVG image") from exc
    else:
        raise FigureError(
            f"The SVG's first element does not end within the first {_HEAD >> 20} MiB "
            "of the file, which is as far as it is looked for."
        )
    if name is None:
        raise FigureError(
            "The SVG defines abbreviations of its own, which are not read here. Save it "
            'again without them: in Illustrator, turn off "Preserve Illustrator Editing '
            'Capabilities".'
        )
    prefix, _, local = name.rpartition(":")
    space = attributes.get(f"xmlns:{prefix}" if prefix else "xmlns")
    if local != "svg" or (prefix and space is None):
        raise _not(".svg", "an SVG image")
    if space != _SVG:
        raise FigureError(
            f'The SVG\'s outermost element lacks xmlns="{_SVG}", without which it is '
            "not shown as a picture."
        )
    plain = _without_utf_16(data)
    if _USE.search(plain):
        _refuse_crowded(plain)
        _count_uses(data)


def _without_utf_16(data: bytes) -> bytes:
    """A file in UTF-16 as UTF-8, so that a "<" in its bytes is one in its text."""
    if data[:2] == b"\xfe\xff" or data[:1] == b"\0":
        return data.decode("utf-16-be", "replace").encode()
    if data[:2] == b"\xff\xfe" or data[1:2] == b"\0":
        return data.decode("utf-16-le", "replace").encode()
    return data


def _refuse_crowded(plain: bytes) -> None:
    # A long tag holds no "<", so it fills one of these steps.
    step, at = _LONG // 2, 0
    while at < len(plain):
        if plain.find(b"<", at, at + step) >= 0:
            at += step
            continue
        start, following = plain.rfind(b"<", 0, at), plain.find(b"<", at)
        at = len(plain) if following < 0 else following
        if plain.startswith((b"<!", b"<?"), start):  # a comment and the like
            continue
        tag = _TAG.match(plain, start + 1, at)
        end = tag.end() if tag else start
        if end - start > _LONG and plain.count(b"=", start, end) > _ATTRIBUTES:
            raise FigureError(
                f"The SVG has an element with more than {_ATTRIBUTES:,} attributes, "
                "the most that are read."
            )


def _count_uses(data: bytes) -> None:
    """Refuses an SVG that its ``<use>`` elements would draw as far more elements than
    it has, or without end."""
    # The document and then each element with an id: how many elements it holds outside
    # those below with an id, which of these it holds, and the ids that it uses.
    counts = [0]
    brings: dict[int, list[int | str]] = {}
    named: dict[str, int] = {}
    inside = [0]  # for each open element, which of these it belongs to

    def start(name: str, attributes: dict[str, str]) -> None:
        owner = inside[-1]
        if element := attributes.get("id") or attributes.get("xml:id"):
            named.setdefault(element, len(counts))
            brings.setdefault(owner, []).append(len(counts))
            owner = len(counts)
            counts.append(0)
        counts[owner] += 1
        inside.append(owner)
        if name.rpartition(":")[2] == "use":
            link = attributes.get("href") or next(
                (v for k, v in attributes.items() if k.endswith(":href")), ""
            )
            link = link.strip().translate(_NO_BREAKS)
            if link.startswith("#"):
                brings.setdefault(owner, []).append(link[1:])

    parser = expat.ParserCreate()
    parser.StartElementHandler = start
    parser.EndElementHandler = lambda name: inside.pop()
    try:
        for at in range(0, len(data), _CHUNK):
            parser.Parse(data[at : at + _CHUNK], False)
        parser.Parse(b"", True)
    except (expat.ExpatError, LookupError, ValueError) as exc:
        raise FigureError(
            "The SVG cannot be read to its end: the file is damaged or cut off."
        ) from exc

    allowed = _TIMES * sum(counts) + _SPARE
    # what each is drawn as, uses and all, up to one over what is allowed
    drawn: list[int | None] = [None] * len(counts)
    begun: set[int] = set()  # those whose parts have been asked for
    wanted = [0]
    while wanted:
        one = wanted[-1]
        if drawn[one] is not None:
            wanted.pop()
            continue
        parts = [
            p if isinstance(p, int) else named.get(p) or named.get(unquote(p))
            for p in brings.get(one, ())
        ]
        first = {p for p in parts if p is not None and drawn[p] is None}
        if not first:
            total = counts[one] + sum(drawn[p] or 0 for p in parts if p is not None)
            drawn[one] = min(total, allowed + 1)
            continue
        begun.add(one)
        if first & begun:
            raise FigureError(
                "The SVG has a <use> that leads back to itself, so it is not drawn."
            )
        wanted.extend(first)
    if (drawn[0] or 0) > allowed:
        raise FigureError(
            "The SVG repeats its parts with <use> too often to be drawn: more than "
            f"{allowed:,} elements, from the {sum(counts):,} in the file."
        )
