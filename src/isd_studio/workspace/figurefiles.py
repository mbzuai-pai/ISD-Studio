"""Figure files (PNG, JPEG and SVG): what is checked of one before a window shows it
(``docs/design/workspace-protocol-details.md``, "Figures"). No picture is decoded here:
a PNG or JPEG is read as far as its header goes, and an SVG as far as its root element,
or to its end where it has a ``<use>``, a marker or a mask, which can ask much of a
window.

A file that is not shown is refused with a :class:`FigureError`, one sentence.
"""

import re
from collections.abc import Iterator
from itertools import chain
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
# An SVG with one of these elements is read to its end. Each is looked for from its name
# on, which is fast whatever else the file holds.
_COSTLY: Final = tuple(
    re.compile(rb"%s(?<=[<:]%s)[\s/>]" % (tag, tag))
    for tag in (b"use", b"marker", b"mask")
)
# A start tag that is longer than this is not given to the parser with more attributes
# than that: it holds Python's lock while it takes them in.
_LONG: Final = 1 << 17
_ATTRIBUTES: Final = 10_000
# What a start tag holds up to its ">", which a value in quotes may hold too.
_TAG: Final = re.compile(rb"""(?:[^<>"']++|"[^<"]*+"|'[^<']*+')*+""")
# ``<use>`` draws another element again. So many times its own elements an SVG may be
# drawn as, and so many more.
# matplotlib's markers and letters are one element each, so a plot passes at any size.
_TIMES: Final = 4
_SPARE: Final = 500_000
# The most uses inside one another, which a window pays for more than for their number,
# and the most masks. Programs that draw figures nest two or three of either.
_USES_DEEP: Final = 20
_MASKS_DEEP: Final = 3
# What a masked shape counts as: a window draws each through a picture of its own.
_MASKED: Final = 25
# The most elements inside one another in a file that is read to its end: no window draws
# so many, and the parser holds each one that is open.
_LEVELS: Final = 10_000
# The most different names that a <marker> and the elements around it may link to,
# which are few in a figure.
_INHERITED: Final = 64
# The most steps that are spent on the links by which masks and markers name their own:
# a figure has few of them.
_COMPARED: Final = 1_000_000
# The longest id, link or style that is read, and the most different names that links
# may give: far more than a figure has. A name is held while the elements are counted.
_VALUE: Final = 1 << 20
_NAMES: Final = 500_000
# An escape of CSS, and what follows the "#" of each url() in a value.
_ESCAPE: Final = re.compile(r"\\(?:([0-9a-fA-F]{1,6})[ \t\r\n\f]?|(.))", re.DOTALL)
_URL: Final = re.compile(
    r"""url\(\s*+(?:"[^"#]*+#([^"]*+)|'[^'#]*+#([^']*+)|[^()"'#]*+#([^)]*+))""",
    re.IGNORECASE,
)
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
            f"The SVG's opening tag does not end within the first {_HEAD >> 20} MiB "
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
    if any(tag.search(plain) for tag in _COSTLY):
        _refuse_crowded(plain)
        _refuse_costly(data)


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


def _short(value: str) -> str:
    if len(value) > _VALUE:
        raise FigureError(
            f"The SVG has an id, a link or a style of more than {_VALUE:,} characters, "
            "the most that are read."
        )
    return value


def _names(text: str) -> tuple[str, ...]:
    """What a browser may take an id, or what follows the "#" of a link, to be: without
    blanks, and with its percent signs read as UTF-8, as Latin-1 or not at all."""
    forms = [text]
    if "%" in text:
        forms += unquote(text), unquote(text, "latin-1")
    return tuple({"".join(form.split()) for form in forms})


def _character(escape: re.Match[str]) -> str:
    return escape[2] or chr(min(int(escape[1], 16), 0x10FFFF))


def _refers(attributes: dict[str, str]) -> Iterator[str]:
    """What follows the "#" of each url() that may name a marker or a mask. A style is
    not taken apart: what the link leads to says which of the two it is."""
    for key, value in attributes.items():
        if key in ("style", "mask") or key.startswith("marker"):
            if "\\" in _short(value):  # a window reads the escapes of CSS
                value = _ESCAPE.sub(_character, value)
            for url in _URL.finditer(value):
                yield url[url.lastindex or 0]


def _leads_back() -> FigureError:
    return FigureError(
        "The SVG has a <use>, a marker or a mask that leads back to itself, so it is "
        "not drawn."
    )


def _refuse_costly(data: bytes) -> None:
    """Refuses an SVG that would take far longer to draw than its elements say, or for
    ever: by ``<use>``, which draws an element again with what that one draws, by a
    marker that draws markers, or by masks inside masks.

    A link is not followed as a browser follows it, since browsers differ: every element
    that it may mean counts, and of those the largest."""
    # The parts: the document, each element with an id, and each name that a link gives.
    # Of each: its own elements, and the parts that it draws. An element with an id
    # draws all of them and a name the largest, and a name is a level of uses or masks.
    counts = [0]
    draws: dict[int, list[int]] = {}
    kinds: dict[int, str] = {}  # "use" or "ref" for a name, "either" for a link of many
    links: dict[tuple[str, tuple[str, ...]], int] = {}  # its part, by what it may mean
    texts: list[str] = []  # each id, and beside it the element that has it
    holders: list[int] = []
    masks: set[int] = set()  # the elements that are masks, and those that are markers
    markers: set[int] = set()
    written: dict[int, tuple[str, ...]] = {}  # the ids of each of the two, as they are
    around: dict[str, list[tuple[str, ...]]] = {}  # those ids of the open ones, by name
    # The part of a link that a mask or marker gives to its own name, and the ids that
    # it leaves out.
    inner: dict[tuple[tuple[str, ...], tuple[tuple[str, ...], ...]], int] = {}
    # For each open element: its part; the links of it and of those around it, which a
    # <marker> inside them inherits, and the part that draws them (0 for none); and the
    # names of the mask or marker that it is.
    inside: list[tuple[int, tuple[tuple[str, ...], ...], int, tuple[str, ...]]] = [
        (0, (), 0, ())
    ]
    compared = 0
    used = animated = False

    def part(kind: str = "") -> int:
        counts.append(0)
        if kind:
            kinds[len(counts) - 1] = kind
        return len(counts) - 1

    def link(kind: str, may: tuple[str, ...]) -> int:
        if (kind, may) not in links:
            if len(links) == _NAMES:
                raise FigureError(
                    f"The SVG links to more than {_NAMES:,} different names, the most "
                    "that are read."
                )
            links[kind, may] = part(kind if len(may) == 1 else "either")
            if len(may) > 1:
                draws[links[kind, may]] = [link(kind, (one,)) for one in may]
        return links[kind, may]

    def refer(may: tuple[str, ...]) -> int:
        # A window leaves out a link by which a mask or marker, or what stands in it,
        # names that one. Others with the very same ids are left out with it, as where
        # two figures are put into one file: a window takes one of them for all these
        # links and goes no further.
        own = tuple(around[word][-1] for word in may if word in around)
        if not own:
            return link("ref", may)
        if (may, own) not in inner:
            inner[may, own] = part("ref")
        return inner[may, own]

    def start(name: str, attributes: dict[str, str]) -> None:
        nonlocal used, animated, compared
        if len(inside) > _LEVELS:
            raise FigureError(
                f"The SVG has more than {_LEVELS:,} levels of elements inside one "
                "another, the most that are read."
            )
        owner, named, carried, _ = inside[-1]
        tag = name.rpartition(":")[2]
        ids = [_short(attributes[k]) for k in ("id", "xml:id") if k in attributes]
        opened: tuple[str, ...] = ()
        if ids:
            element = part()
            draws.setdefault(owner, []).append(element)
            owner = element
            texts.extend(ids)
            holders.extend([element] * len(ids))
            if tag in ("mask", "marker"):
                (masks if tag == "mask" else markers).add(element)
                written[element] = tuple(ids)
                opened = tuple({word for text in ids for word in _names(text)})
                for word in opened:
                    around.setdefault(word, []).append(written[element])
        counts[owner] += 1
        given = dict.fromkeys(_names(text) for text in _refers(attributes))
        for may in given:
            if may not in named and len(named) <= _INHERITED:
                named = (*named, may)
                both = part()
                draws[both] = [refer(may), carried] if carried else [refer(may)]
                carried = both
        if tag != "marker":
            for may in given:
                draws.setdefault(owner, []).append(refer(may))
        elif len(named) > _INHERITED:
            raise FigureError(
                "The SVG has a <marker> that, with the elements around it, links to "
                f"more than {_INHERITED} different names, the most that are read for "
                "one."
            )
        elif len(around) > len(opened) or not set(opened).isdisjoint(
            chain.from_iterable(named)
        ):  # it may inherit its own name, which is left out
            compared += len(named)
            draws.setdefault(owner, []).extend([refer(may) for may in named])
        elif carried:  # shared with every marker that inherits the same
            draws.setdefault(owner, []).append(carried)
        if compared > _COMPARED:
            raise _leads_back()
        inside.append((owner, named, carried, opened))
        if tag == "use":
            used = True
            hrefs = {v for k, v in attributes.items() if k.rpartition(":")[2] == "href"}
            for value in hrefs:
                if "#" in value:
                    may = _names(_short(value.partition("#")[2]))
                    draws.setdefault(owner, []).append(link("use", may))
        elif tag == "set" or tag.startswith("animate"):
            changed = attributes.get("attributeName", "").strip()
            animated = animated or changed.rpartition(":")[2] == "href"

    def end(name: str) -> None:
        for word in inside.pop()[3]:
            around[word].pop()
            if not around[word]:
                del around[word]

    parser = expat.ParserCreate()
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    try:
        for at in range(0, len(data), _CHUNK):
            parser.Parse(data[at : at + _CHUNK], False)
        parser.Parse(b"", True)
    except FigureError:
        raise
    except (expat.ExpatError, LookupError, ValueError) as exc:
        raise FigureError(
            "The SVG cannot be read to its end: the file is damaged or cut off."
        ) from exc
    if used and animated:
        raise FigureError(
            "The SVG changes a link by animation, so what its <use> draws cannot be "
            "told: it is not shown."
        )

    if inner:
        by: dict[str, list[int]] = {}  # the masks and markers, by each name
        for element, ids in written.items():
            for word in {word for text in ids for word in _names(text)}:
                by.setdefault(word, []).append(element)
        compared += sum(len(by.get(word, ())) for may, _ in inner for word in may)
        if compared > _COMPARED:
            raise _leads_back()
        for (may, own), node in inner.items():
            draws[node] = [
                element
                for word in may
                for element in by.get(word, ())
                if written[element] not in own
            ]
    for text, element in zip(texts, holders, strict=True):
        for word in _names(text):
            if (name := links.get(("use", (word,)))) is not None:
                draws.setdefault(name, []).append(element)
            name = links.get(("ref", (word,)))
            if name is not None and (element in masks or element in markers):
                draws.setdefault(name, []).append(element)

    allowed = _TIMES * sum(counts) + _SPARE
    # Of each part: the elements that it is drawn as, uses and all, how many uses and
    # masks lie inside one another in it, and whether it draws a marker. One that draws
    # no other is done at once.
    drawn: list[int | None] = [
        None if one in draws or one in kinds else count
        for one, count in enumerate(counts)
    ]
    uses = [0] * len(counts)
    masked = [0] * len(counts)
    marks: set[int] = set()
    begun: set[int] = set()  # those whose parts have been asked for
    wanted = [0]
    while wanted:
        one = wanted[-1]
        if drawn[one] is not None:
            wanted.pop()
            continue
        below = draws.get(one, [])
        if first := {p for p in below if drawn[p] is None}:
            begun.add(one)
            if first & begun:
                raise _leads_back()
            wanted.extend(first)
            continue
        kind = kinds.get(one, "")
        mask = kind == "ref" and not masks.isdisjoint(below)
        if not kind:
            total = counts[one] + sum(drawn[p] or 0 for p in below)
        elif (
            kind == "ref"
        ):  # the elements of a marker or mask are counted where they are
            total = (_MASKED - 1) * mask
        else:
            total = max((drawn[p] or 0 for p in below), default=0)
        uses[one] = max((uses[p] for p in below), default=0) + (kind == "use")
        masked[one] = max((masked[p] for p in below), default=0) + mask
        if not marks.isdisjoint(below) or (
            kind == "ref" and not markers.isdisjoint(below)
        ):
            marks.add(one)
        if one in markers and one in marks:
            raise FigureError(
                "The SVG has a <marker> that draws markers of its own, so it is not "
                "drawn."
            )
        if total > allowed:
            what = "repeats its parts with <use>" if used else "masks its shapes"
            weighed = f", a masked shape counting as {_MASKED}" if masks else ""
            raise FigureError(
                f"The SVG {what} too often to be drawn: more than {allowed:,} "
                f"elements, from the {sum(counts):,} in the file{weighed}."
            )
        if uses[one] > _USES_DEEP:
            raise FigureError(
                f"The SVG has more than {_USES_DEEP} <use> inside one another, so it "
                "is not drawn."
            )
        if masked[one] > _MASKS_DEEP:
            raise FigureError(
                f"The SVG has more than {_MASKS_DEEP} masks inside one another, so it "
                "is not drawn."
            )
        drawn[one] = total
