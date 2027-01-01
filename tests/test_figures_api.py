"""``GET /workspace/projects/{project}/figure``: what a viewer needs of a figure file.
Every picture here is made by the test, and none is decoded."""

import base64
import gzip
import os
import struct
import threading
import time
import tracemalloc
import zlib
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from xml.parsers import expat

import pytest
import test_structures_api
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_session_access import DESKTOP, SERVICE, Studio, bearer
from test_structures_api import (
    AGENT,
    CHANGED,
    LOCAL,
    MISSING,
    PERSON,
    Lab,
    no_hazard,
    sha256,
)
from test_workspace_changes_api import until

from isd_studio import figures_api, reads_api, structures_api
from isd_studio.changes_api import Reader
from isd_studio.figures_api import figures_router
from isd_studio.policy import v1
from isd_studio.workspace import figurefiles, reads
from isd_studio.workspace.content import Content
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.words import say
from isd_workspace_protocol.figures import Figure
from isd_workspace_protocol.state import Actor

NS = "http://www.w3.org/2000/svg"
SVG = f'<svg xmlns="{NS}" width="4" height="3"/>'.encode()
lab = test_structures_api.lab  # the fixture: a project with records


def chunk(name: bytes, body: bytes) -> bytes:
    crc = struct.pack(">I", zlib.crc32(name + body))
    return struct.pack(">I", len(body)) + name + body + crc


def png(
    width: int = 4, height: int = 3, before: bytes = b"", after: bytes = b""
) -> Any:
    """A header of these sides; there are no pixels."""
    sides = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", sides)
        + before
        + chunk(b"IDAT", b"")
        + after
        + chunk(b"IEND", b"")
    )


def segment(code: int, body: bytes) -> bytes:
    return bytes([0xFF, code]) + struct.pack(">H", len(body) + 2) + body


def frame(width: int, height: int, code: int = 0xC0) -> bytes:
    return segment(code, struct.pack(">BHHB", 8, height, width, 1) + b"\x01\x11\x00")


SCAN = segment(0xDA, b"\x01\x01\x00\x00\x3f\x00") + b"\x12\xff\x00\xff\xd9"


def jpeg(
    *before: bytes,
    width: int = 4,
    height: int = 3,
    after: bytes = b"",
    code: int = 0xC0,
) -> bytes:
    head = b"\xff\xd8" + b"".join(before)
    return head + frame(width, height, code) + after + SCAN


def tiff(
    orientation: int,
    order: str = ">",
    kind: int = 3,
    magic: int = 42,
    tag: int = 0x0112,
    others: int = 1,
    counted: int | None = None,
) -> bytes:
    head = {">": b"MM", "<": b"II"}[order] + struct.pack(order + "HI", magic, 8)
    # the orientation after other entries, and the count that the directory claims
    first = struct.pack(order + "HHIHH", 0x0100, 3, 1, 4, 0)
    second = struct.pack(order + "HHIHH", tag, kind, 1, orientation, 0)
    count = struct.pack(order + "H", others + 1 if counted is None else counted)
    return head + count + first * others + second + b"\0\0\0\0"


def exif(*args: Any, **changes: Any) -> bytes:
    return segment(0xE1, b"Exif\0\0" + tiff(*args, **changes))


def ask(lab: Lab, ref: str, actor: Actor = PERSON) -> Any:
    app = FastAPI()
    app.include_router(figures_router(lab.projects, lambda: Reader(actor)))
    with TestClient(app) as client:
        path = f"/workspace/projects/{lab.number}/figure"
        reply = client.get(path, params={"ref": ref})
    assert str(lab.tmp.parent) not in reply.text, "a path of this computer"
    return reply


def shown(lab: Lab, name: str, data: bytes) -> Figure:
    ref, _ = lab.add(name, data)
    reply = ask(lab, ref)
    assert reply.status_code == 200, reply.text
    figure = Figure.model_validate(reply.json())
    assert base64.b64decode(figure.data, validate=True) == data
    return figure


def refused(lab: Lab, name: str, data: bytes) -> str:
    ref, _ = lab.add(name, data)
    reply = ask(lab, ref)
    assert reply.status_code == 422, reply.text
    (said,) = reply.json().values()
    return str(said)


def sides(figure: Figure) -> tuple[int | None, int | None]:
    return figure.width, figure.height


# What is shown ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "data", "media_type", "size"),
    [
        ("f.png", png(), "image/png", (4, 3)),
        ("f.JPG", jpeg(), "image/jpeg", (4, 3)),
        ("f.jpeg", jpeg(code=0xC2), "image/jpeg", (4, 3)),
        ("f.svg", SVG, "image/svg+xml", (None, None)),
    ],
)
def test_a_figure_of_each_format(
    lab: Lab, name: str, data: bytes, media_type: str, size: Any
) -> None:
    ref, _ = lab.add(name, data)
    reply = ask(lab, ref)
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    assert reply.json() == {
        "lineage": lab.project.store.lineage,
        "rev": lab.project.store.rev,
        "ref": {"uri": f"{ref}?v={sha256(data)}", "label": name},
        "state": "current",
        "notes": [],
        "media_type": media_type,
        "width": size[0],
        "height": size[1],
        "data": base64.b64encode(data).decode(),
    }


def test_pins_and_a_file_that_changes(lab: Lab) -> None:
    ref, file = lab.add("f.png", png())
    revision = f"r{lab.project.store.rev}.{lab.project.store.lineage}"

    def state(pin: str) -> str:
        return str(ask(lab, f"{ref}?v={pin}").json()["state"])

    assert [state(sha256(png())), state(revision)] == ["current", "current"]
    assert state("sha256:" + "0" * 64) == "gone"
    new = png(5, 6)
    file.write_bytes(new)
    answer = ask(lab, ref).json()
    assert (answer["notes"], answer["width"], answer["state"]) == (
        [CHANGED],
        5,
        "current",
    )
    assert answer["ref"]["uri"] == f"{ref}?v={sha256(new)}"
    assert [state(sha256(png())), state(sha256(new))] == ["gone", "current"]
    # The window says of a version that is gone that this is the file as it is now.
    assert ask(lab, f"{ref}?v={sha256(png())}").json()["notes"] == []
    assert ask(lab, f"{ref}?v={sha256(new)}").json()["notes"] == [CHANGED]


# JPEG and PNG headers --------------------------------------------------------------


def test_a_jpeg_with_many_segments_and_fill(lab: Lab) -> None:
    many = [segment(0xE2, b"x"), segment(0xFE, frame(9, 9))] * 2000
    tables = [segment(code, b"\x08\0\x09\0\x09") for code in (0xC4, 0xC8, 0xCC)]
    # markers that stand alone, lengths that are too short, and filling before a marker
    alone = b"\xff\x01\xff\xd0\xff\xe0\0\0\xff\xe0\0\x01" + b"\xff" * 5000
    data = jpeg(*many, *tables, alone)
    assert sides(shown(lab, "m.jpg", data)) == (4, 3)


@pytest.mark.parametrize(
    ("before", "after", "turned"),
    [
        *(([exif(n)], b"", n in (5, 6, 7, 8)) for n in range(10)),
        ([exif(6, "<")], b"", True),
        ([], exif(6), True),
        # the first Exif segment counts, as in a browser
        ([exif(1), exif(6)], b"", False),
        ([exif(6), exif(1)], b"", True),
        ([segment(0xE1, b"http://ns.adobe.com/xap/1.0/\0<x/>"), exif(6)], b"", True),
        # the directory's own count says how many entries are looked at
        ([exif(6, others=5)], b"", True),
        ([exif(6, counted=1)], b"", False),
        # "Exif" and two zero bytes
        ([segment(0xE1, b"ExifXX" + tiff(6))], b"", False),
        # Exif is looked for in APP1 alone
        ([segment(0xE2, b"Exif\0\0" + tiff(6))], b"", False),
        # what cannot be read turns nothing
        ([exif(6, kind=4)], b"", False),
        ([exif(6, magic=7)], b"", False),
        ([exif(6, tag=0x0113)], b"", False),
        ([segment(0xE1, b"Exif\0\0XX" + tiff(6)[2:])], b"", False),
        ([segment(0xE1, b"Exif\0\0MM\0\x2a\xff\xff\xff\xff")], b"", False),
        ([segment(0xE1, b"Exif\0\0" + tiff(6)[:21])], b"", False),
        ([segment(0xE1, b"Exif\0\0")], b"", False),
    ],
)
def test_the_sides_of_a_jpeg_that_is_turned(
    lab: Lab, before: list[bytes], after: bytes, turned: bool
) -> None:
    data = jpeg(*before, after=after)
    assert sides(shown(lab, "t.jpg", data)) == ((3, 4) if turned else (4, 3))


@pytest.mark.parametrize("code", [0xC1, 0xC3, 0xC5, 0xC7, 0xC9, 0xCB, 0xCD, 0xCF])
def test_every_frame_header_gives_the_size(lab: Lab, code: int) -> None:
    assert sides(shown(lab, "f.jpg", jpeg(code=code))) == (4, 3)


def test_the_limit_of_segments_before_the_picture(lab: Lab) -> None:
    empty = segment(0xE2, b"")  # and the frame header is a segment too
    assert sides(shown(lab, "a.jpg", jpeg(empty * 9_999))) == (4, 3)
    assert refused(lab, "b.jpg", jpeg(empty * 10_000)) == (
        "The JPEG has more than 10,000 segments before its picture, "
        "the most that are read."
    )


def test_a_png_is_turned_by_an_exif_chunk_before_its_pixels(lab: Lab) -> None:
    turn = chunk(b"eXIf", tiff(6))
    text = chunk(b"tEXt", b"a\0b")
    assert sides(shown(lab, "a.png", png(before=text + turn))) == (3, 4)
    for data in (
        png(after=turn),
        png(before=chunk(b"eXIf", tiff(1))),
        png(before=chunk(b"eXIf", tiff(1)) + turn),
        png(before=struct.pack(">I", 10**9) + b"tEXt"),
    ):
        assert sides(shown(lab, "b.png", data)) == (4, 3)


JPEG = jpeg(segment(0xE0, b"JFIF\0"), exif(1))


@pytest.mark.parametrize(
    ("name", "data"),
    [
        ("w.png", png(0, 3)),
        ("h.png", png(4, 0)),
        *(("c.png", png()[:n]) for n in (8, 16, 20, 24, 32)),
        ("o.png", png()[:8] + chunk(b"tEXt", b"x" * 40)),
        ("l.png", png()[:8] + b"\0\0\0\x0c" + png()[12:]),  # IHDR has 13 bytes
        # two frame headers: a window may draw the size of the second
        ("two.jpg", jpeg(after=frame(40_000, 40_000))),
        ("other.jpg", jpeg(after=frame(9, 9, 0xC2))),
        # a frame header too short for both sides
        ("four.jpg", b"\xff\xd8" + segment(0xC0, b"\x08\0\x03\x04") + SCAN),
        ("turn.jpg", b"\xff\xd8" + exif(6) + SCAN),  # turned, with no size
        ("w.jpg", jpeg(width=0)),
        ("h.jpg", jpeg(height=0)),
        # cut anywhere before the picture begins
        *(("c.jpg", JPEG[:n]) for n in range(3, JPEG.index(b"\xff\xda") + 2)),
        # the end marker ends it, whatever follows
        ("end.jpg", b"\xff\xd8\xff\xd9\0\x02" + frame(4, 3) + SCAN),
        ("early.jpg", b"\xff\xd8" + SCAN),
        ("short.jpg", b"\xff\xd8" + segment(0xC0, b"\x08\0\x04") + SCAN),
        ("eoi.jpg", b"\xff\xd8" + frame(4, 3) + b"\xff\xd9"),
        ("past.jpg", b"\xff\xd8\xff\xe0\xff\xff" + frame(4, 3) + SCAN),
    ],
)
def test_a_header_that_gives_no_size(lab: Lab, name: str, data: bytes) -> None:
    kind = "PNG" if name.endswith(".png") else "JPEG"
    assert refused(lab, name, data) == (
        f"The {kind} does not give its size: the file is damaged or cut off."
    )


def test_the_limit_of_pixels(lab: Lab) -> None:
    assert sides(shown(lab, "a.png", png(10_000, 10_000))) == (10_000, 10_000)
    assert refused(lab, "b.png", png(10_001, 10_000)) == (
        "The picture is 10,001 × 10,000 pixels, 100,010,000 in all, "
        "more than the 100,000,000 that are shown."
    )
    for name, data, size in (
        ("c.png", png(2**31, 1), "2,147,483,648 × 1"),
        ("d.png", png(2**32 - 1, 2**32 - 1), "4,294,967,295 × 4,294,967,295"),
        ("e.jpg", jpeg(exif(6), width=65535, height=2000), "2,000 × 65,535"),
    ):
        assert refused(lab, name, data).startswith(f"The picture is {size} pixels")


# The file's size and name ----------------------------------------------------------


def test_the_limit_of_bytes(lab: Lab) -> None:
    ref, file = lab.add("f.png", png())
    os.truncate(file, figurefiles.MAX_BYTES)
    assert ask(lab, ref).json()["width"] == 4
    os.truncate(file, figurefiles.MAX_BYTES + 1)
    reply = ask(lab, ref)
    file.unlink()  # no large file stays in the temporary folder
    assert (reply.status_code, reply.json()) == (
        422,
        {
            "detail": "The file has 33,554,433 bytes, more than the 33,554,432 "
            "(32 MiB) that are read as a figure."
        },
    )


def test_a_file_that_grows_while_it_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("f.png", png())
    monkeypatch.setattr(figurefiles, "MAX_BYTES", 100)
    fstat = os.fstat

    def grown(descriptor: int) -> os.stat_result:
        status = fstat(descriptor)
        if os.path.samestat(status, file.stat()):
            with file.open("ab") as stream:
                stream.write(b"#" * 500)
        return status

    monkeypatch.setattr(os, "fstat", grown)
    reply = ask(lab, ref)
    assert reply.status_code == 422
    assert reply.json()["detail"].startswith("The file grew while it was read, past")


@pytest.mark.parametrize(
    "name", ["f.pdf", "f.gif", "f.webp", "f.tif", "f.tiff", "f.svgz", "f"]
)
def test_a_name_that_is_not_shown(lab: Lab, name: str) -> None:
    assert refused(lab, name, png()) == (
        "A figure is shown from a PNG, JPEG or SVG file (.png, .jpg, .jpeg or .svg); "
        "PDF, GIF, WebP and TIFF cannot be shown yet."
    )


def declared(encoding: str) -> bytes:
    return f'<?xml version="1.0" encoding="{encoding}"?>'.encode() + SVG


@pytest.mark.parametrize(
    ("name", "data"),
    [
        ("f.png", jpeg()),
        ("f.png", SVG),
        ("f.png", b"GIF89a\x04\0\x03\0"),
        ("f.png", b""),
        ("f.jpg", png()),
        ("f.jpeg", b"%PDF-1.7\n"),
        ("f.svg", png()),
        ("f.svg", b""),
        ("f.svg", b"plain words"),
        ("f.svg", b"<!-- nothing else -->"),
        ("f.svg", b"<html><body/></html>"),
        ("f.svg", f'<g><svg xmlns="{NS}"/></g>'.encode()),
        ("f.svg", b"<s:svg/>"),
        ("f.svg", SVG[:20]),
        ("f.svg", b"\n" + declared("utf-8")),
        # the opening bytes, all of them
        ("f.png", b"\x89PNG\n\n\x1a\n" + png()[8:]),
        ("f.jpg", b"\xff\xd8\0" + jpeg()[2:]),
    ],
)
def test_a_file_that_is_not_what_its_name_says(
    lab: Lab, name: str, data: bytes
) -> None:
    suffix = Path(name).suffix
    kind = {".png": "a PNG", ".svg": "an SVG"}.get(suffix, "a JPEG")
    assert refused(lab, name, data) == (
        f"The file's name ends in {suffix}, but it is not {kind} image."
    )


# SVG -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "data",
    [
        declared("gbk"),
        declared("no-such-code"),
        declared("utf-16"),  # and written in another
        *(SVG.decode().encode(f"utf-32{end}") for end in ("", "-le", "-be")),
    ],
)
def test_an_svg_in_an_encoding_that_is_not_read(lab: Lab, data: bytes) -> None:
    assert refused(lab, "f.svg", data) == (
        "The SVG is written in a text encoding that is not read here: save it as UTF-8."
    )


def test_the_root_of_an_svg_has_to_end_early(lab: Lab) -> None:
    def long(length: int) -> bytes:
        return f'<svg xmlns="{NS}" id="{"a" * length}"/>'.encode()

    assert shown(lab, "a.svg", long((1 << 20) - 100)).media_type == "image/svg+xml"
    assert refused(lab, "b.svg", long(1 << 20)) == (
        "The SVG's opening tag does not end within the first 1 MiB of the file, "
        "which is as far as it is looked for."
    )


def test_a_namespace_is_not_written_into_each_name() -> None:
    # A parser that is told of namespaces would: 40 MB of names from 40 kB.
    names = "".join(f' p:a{i}=""' for i in range(2_000))
    data = f'<svg xmlns="{NS}" xmlns:p="{"u" * 20_000}"{names}/>'.encode()
    tracemalloc.start()
    try:
        figurefiles.read(data, ".svg")
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak < 4_000_000


def uses(body: str) -> bytes:
    xlink = "http://www.w3.org/1999/xlink"
    return f'<svg xmlns="{NS}" xmlns:xlink="{xlink}">{body}</svg>'.encode()


TOO_OFTEN = "The SVG repeats its parts with <use> too often to be drawn: "


def repeated(
    levels: int,
    use: str = "use",
    link: str = "xlink:href",
    to: str = "#a{}",
    name: str = 'id="a{}"',
    beside: str = "",
) -> bytes:
    """A group that ten uses draw again, then those ten times, and so on."""
    body = beside.format(0) + f"<g {name.format(0)}><rect/></g>"
    for level in range(1, levels + 1):
        one = f'<{use} {link}="{to.format(level - 1)}"/>'
        body += beside.format(level) + f"<g {name.format(level)}>{one * 10}</g>"
    return uses(body)


def test_an_svg_that_use_would_draw_without_measure(lab: Lab) -> None:
    assert refused(lab, "f.svg", repeated(6)) == (
        TOO_OFTEN + "more than 500,276 elements, from the 69 in the file."
    )


@pytest.mark.parametrize(
    "data",
    [
        repeated(6, link="href"),
        repeated(6, use="s:use"),
        # whatever stands before "href", and before the "#"
        repeated(6, link="x:href"),
        repeated(6, link='x:href="#none" xlink:href'),
        repeated(6, to="about:blank#a{}"),
        repeated(6, to="?#a{}"),
        # blanks, tabs and line breaks
        repeated(6, to=" #a{}\n"),
        repeated(6, to="#a&#10;{}"),
        repeated(6, to="#a&#9;{}", name='id="a&#9;{}"'),
        repeated(6, to="#a{} ", name='id="a{} "'),
        # percent signs, as UTF-8 and as Latin-1
        repeated(6, to="#%61{}"),
        repeated(6, to="#%C3%A9{}", name='id="\xe9{}"'),
        repeated(6, to="#%E9{}", name='id="\xe9{}"'),
        # ids: either name, and of all that a link may mean the largest
        repeated(6, name='xml:id="a{}"'),
        repeated(6, beside='<g xml:id="a{}"/>'),
        repeated(6, beside='<g id="a{}"/>'),
        repeated(6, to="#%61{}", beside='<g id="%61{}"/>'),
        repeated(6).decode().encode("utf-16"),
        repeated(6).decode().encode("utf-16-be"),
    ],
)
def test_a_use_counts_however_its_link_is_written(lab: Lab, data: bytes) -> None:
    assert refused(lab, "f.svg", data).startswith(TOO_OFTEN)


@pytest.mark.parametrize(
    "body",
    [
        '<use href="#n"><set attributeName="href" to="#a"/></use>',
        '<use><set attributeName="xlink:href" to="#a"/></use>',
        '<use><animate attributeName="href" values="#a;#b"/></use>',
        '<use id="u"/><set href="#u" attributeName=" xlink:href " to="#a"/>',
    ],
)
def test_a_link_that_animation_changes(lab: Lab, body: str) -> None:
    assert refused(lab, "f.svg", uses(body)) == (
        "The SVG changes a link by animation, so what its <use> draws cannot be "
        "told: it is not shown."
    )


@pytest.mark.parametrize(
    "body",
    [
        '<use id="a" href="#a"/>',
        '<g id="a"><use href="#a"/></g>',
        '<g id="a"><use href="#b"/></g><g id="b"><g><use href="#a"/></g></g>',
        '<marker id="a" marker-end="url(#b)"/><marker id="b" marker-end="url(#a)"/>',
        (
            '<mask id="a"><rect mask="url(#b)"/></mask>'
            '<mask id="b"><rect mask="url(#a)"/></mask>'
        ),
        # two that share a name, but not all their ids
        (
            '<mask id="a" xml:id="b"><rect mask="url(#a)"/></mask>'
            '<mask id="a"><rect mask="url(#a)"/></mask>'
        ),
    ],
)
def test_what_leads_back_to_itself(lab: Lab, body: str) -> None:
    assert refused(lab, "f.svg", uses(body)) == (
        "The SVG has a <use>, a marker or a mask that leads back to itself, so it is "
        "not drawn."
    )


def test_how_many_uses_may_lie_inside_one_another(lab: Lab) -> None:
    def chain(length: int) -> bytes:
        links = (
            f'<g id="a{i}"><use href="#a{i - 1}"/></g>' for i in range(1, length + 1)
        )
        return uses('<g id="a0"/>' + "".join(links))

    assert shown(lab, "a.svg", chain(20)).media_type == "image/svg+xml"
    assert refused(lab, "b.svg", chain(21)) == (
        "The SVG has more than 20 <use> inside one another, so it is not drawn."
    )


def test_how_much_use_may_draw(lab: Lab) -> None:
    # 127 elements, used n times, and 68 more: 128n + 196 drawn, of n + 196 in the file.
    # For 4,037 that is all that is allowed, 516,932.
    def used(times: int) -> bytes:
        group = '<g id="a">' + "<rect/>" * 126 + "</g>" + "<rect/>" * 68
        return uses(group + '<use href="#a"/>' * times)

    assert shown(lab, "a.svg", used(4_037)).media_type == "image/svg+xml"
    assert refused(lab, "b.svg", used(4_038)).endswith(
        "more than 516,936 elements, from the 4,234 in the file."
    )


@pytest.mark.parametrize(
    "body",
    [
        # a plot of many points, each one element, drawn once or twice over
        '<defs><path id="m"/></defs>' + '<use xlink:href="#m"/>' * 100_000,
        '<symbol id="m"><path/></symbol>' + '<use href="#m"/>' * 100_000,
        # one link written twice is one
        f'<g id="b">{"<g/>" * 100}</g>' + '<use href="#b" xlink:href="#b"/>' * 3_000,
        '<use href="#nowhere"/><use href="other.svg#a"/><use/>',
        # animation of anything else, and of a link where nothing is used
        '<use/><set attributeName="fill" to="red"/>',
        '<marker/><image><set attributeName="href" to="a.png"/></image>',
        # what is long, but is not a start tag with very many attributes
        f'<use/><image href="{"A" * 300_000}=="/><path d="{"M0 0 " * 60_000}"/>',
        f"<use/><script>{'a = 1; ' * 40_000}</script><!--{'=' * 200_000}-->",
        f"<use/><style><![CDATA[{'a{x=1}' * 40_000}]]></style>",
    ],
)
def test_the_uses_that_are_drawn(lab: Lab, body: str) -> None:
    assert shown(lab, "f.svg", uses(body)).media_type == "image/svg+xml"


def marker(name: str, content: str) -> str:
    return f'<marker id="{name}">{content}</marker>'


@pytest.mark.parametrize(
    "body",
    [
        marker("a", '<path marker-end="url(#b)"/>') + marker("b", ""),
        marker("b", "") + marker("a", "<path style=\"marker: url('#b')\"/>"),
        marker("a", '<path style="ma\\72ker-mid: u\\72l(\\23 b)"/>') + marker("b", ""),
        marker("a", '<g marker="url(#b)"><path/></g>') + marker("b", ""),
        marker("a", '<path marker-end="URL(#b)"/>') + marker("b", ""),
        # through a use, and from what stands around the marker, which it inherits
        marker("a", '<use href="#g"/>')
        + '<path id="g" marker-start="url(#b)"/>'
        + marker("b", ""),
        '<g marker-mid="url(#b)"><g>'
        + marker("a", "<path/>")
        + "</g></g>"
        + marker("b", ""),
        # and with another name in between
        '<g marker-mid="url(#b)"><g style="fill:url(#f)">'
        + marker("a", "<path/>")
        + "</g></g>"
        + marker("b", ""),
    ],
)
def test_a_marker_that_draws_markers(lab: Lab, body: str) -> None:
    assert refused(lab, "f.svg", uses(body)) == (
        "The SVG has a <marker> that draws markers of its own, so it is not drawn."
    )


def masks(number: int, refers: str = 'mask="url(#m{})"') -> bytes:
    """So many masks inside one another, and a rectangle that has the outermost."""
    body = '<mask id="m0"><rect/></mask>'
    for i in range(1, number):
        body += f'<mask id="m{i}"><rect {refers.format(i - 1)}/></mask>'
    return uses(body + f"<rect {refers.format(number - 1)}/>")


@pytest.mark.parametrize(
    "refers",
    [
        'mask="url(#m{})"',
        'style="mask:url(#m{})"',
        'style="-webkit-mask-image:url(#m{})"',
        'style="MASK:URL(#m{})"',
    ],
)
def test_how_many_masks_may_lie_inside_one_another(lab: Lab, refers: str) -> None:
    assert shown(lab, "a.svg", masks(3, refers)).media_type == "image/svg+xml"
    assert refused(lab, "b.svg", masks(4, refers)) == (
        "The SVG has more than 3 masks inside one another, so it is not drawn."
    )


OPACITY_MASK = (
    '<mask id="x"><mask id="x"/><path style="mask:url(#x)"/></mask>'
    '<path style="mask:url(#x)"/>'
)


@pytest.mark.parametrize(
    "body",
    [
        # arrowheads with a gradient, on paths and on a group of them
        '<linearGradient id="f"/>'
        + marker("a", '<path style="marker:none;fill:url(#f)"/>')
        + '<g style="fill:url(#f)"><path marker-end="url(#a)"/></g>',
        marker("a", "<path/>") + '<g marker-end="url(#a)"><path/></g>',
        # a marker or mask that names itself, and what stands in one that names it
        '<marker id="a" marker-end="url(#a)"/>',
        marker("a", '<path marker-end="url(#a)"/>') + '<path marker-end="url(#a)"/>',
        '<mask id="a"><rect mask="url(#a)"/></mask><rect mask="url(#a)"/>',
        # a mask that holds another of its name, as Illustrator writes one, and two such
        OPACITY_MASK,
        OPACITY_MASK * 2,
        # markers defined inside what has them
        '<g marker-end="url(#a)"><defs>' + marker("a", "<path/>") + "</defs></g>",
        (
            '<g style="fill:url(#f);marker-end:url(#a)"><marker id="a"><path/></marker>'
            '</g><linearGradient id="f"/>'
        ),
        # a mask on a marker, and a marker in a mask
        marker("a", '<path mask="url(#m)"/>') + '<mask id="m"><rect/></mask>',
        '<mask id="m"><path marker-end="url(#a)"/></mask>' + marker("a", "<path/>"),
        # a style names a gradient, whose id something else has too
        '<linearGradient id="a"/><g id="a"><rect style="fill:url(#a)"/></g><mask/>',
        # a gradient inside the third mask is no fourth one
        (
            '<linearGradient id="f"/><mask id="m0"><rect style="fill:url(#f)"/></mask>'
            '<mask id="m1"><rect mask="url(#m0)"/></mask>'
            '<mask id="m2"><rect mask="url(#m1)"/></mask><rect mask="url(#m2)"/>'
        ),
    ],
)
def test_the_markers_and_masks_that_are_drawn(lab: Lab, body: str) -> None:
    assert shown(lab, "f.svg", uses(body)).media_type == "image/svg+xml"


# Each mask or marker is "a", and what stands directly in it names it.
OWN = [
    '<marker id="a"><g{}><path marker-end="url(#a)"/></g></marker>',
    '<mask id="a"><g{}><rect mask="url(#a)"/></g></mask>',
]


@pytest.mark.parametrize("body", OWN)
@pytest.mark.parametrize(
    "elsewhere",
    ["", '<use href="#k"/>', '<marker id="b"><use href="#k"/></marker>'],
)
def test_a_link_is_left_out_only_where_it_stands_directly(
    lab: Lab, body: str, elsewhere: str
) -> None:
    assert shown(lab, "a.svg", uses(body.format(""))).media_type == "image/svg+xml"
    # with an id in between, it is counted
    data = uses(body.format(' id="k"') + elsewhere)
    assert refused(lab, "b.svg", data) == (
        "The SVG has a <use>, a marker or a mask that leads back to itself, so it is "
        "not drawn."
    )


def test_a_mask_with_two_ids_may_name_itself_by_either(lab: Lab) -> None:
    for name in "ab":
        body = f'<mask id="a" xml:id="b"><rect mask="url(#{name})"/></mask>'
        assert shown(lab, "a.svg", uses(body)).media_type == "image/svg+xml"


def test_a_link_that_may_mean_another_too_is_counted(lab: Lab) -> None:
    # The link is one spelling of the id of the mask it stands in, and as another it
    # names the second mask.
    first = '<mask id="%2561"><rect mask="url(#%61)"/></mask>'
    assert shown(lab, "a.svg", uses(first)).media_type == "image/svg+xml"
    assert refused(lab, "b.svg", uses(first + '<mask id="a"/>')).startswith(
        "The SVG has a <use>, a marker or a mask that leads back to itself"
    )


def test_the_ids_of_a_mask_are_read_once(monkeypatch: pytest.MonkeyPatch) -> None:
    # once for the mask, not again for each element that stands in it
    read: list[str] = []
    names = figurefiles._names

    def noted(text: str) -> tuple[str, ...]:
        read.append(text)
        return names(text)

    monkeypatch.setattr(figurefiles, "_names", noted)
    figurefiles.read(uses('<mask id="m">' + "<rect/>" * 100 + "</mask>"), ".svg")
    assert len(read) <= 3


def test_only_a_marker_with_an_id_draws_what_stands_around_it(lab: Lab) -> None:
    # Counted for any of these, the mask of the group would be too much.
    many = '<marker/><path id="p"/>' * 30_000
    body = f'<mask id="m"/><g mask="url(#m)">{many}</g>'
    assert shown(lab, "a.svg", uses(body)).media_type == "image/svg+xml"


def test_a_masked_shape_counts_as_more(lab: Lab) -> None:
    # A masked rectangle in a group that is used n times: 27n + 29 drawn, of n + 5.
    def used(times: int) -> bytes:
        group = '<mask id="m"><rect/></mask><g id="a"><rect mask="url(#m)"/></g>'
        return uses(group + '<use href="#a"/>' * times)

    assert shown(lab, "a.svg", used(21_738)).media_type == "image/svg+xml"
    assert refused(lab, "b.svg", used(21_739)) == (
        TOO_OFTEN + "more than 586,976 elements, from the 21,744 in the file, a masked "
        "shape counting as 25."
    )
    assert refused(lab, "c.svg", used(100_000)).startswith(TOO_OFTEN)


def test_how_many_masked_shapes_a_plot_may_have(lab: Lab) -> None:
    def plot(shapes: int) -> bytes:
        return uses('<mask id="m"><rect/></mask>' + '<rect mask="url(#m)"/>' * shapes)

    assert shown(lab, "a.svg", plot(3_000)).media_type == "image/svg+xml"
    # what links to something else than a mask is not a masked shape
    filled = '<rect style="fill:url(#g)"/>' * 30_000
    gradient = uses('<linearGradient id="g"/><mask/>' + filled)
    assert shown(lab, "c.svg", gradient).media_type == "image/svg+xml"
    assert refused(lab, "b.svg", plot(24_000)) == (
        "The SVG has too many masked shapes to be drawn."
    )


def test_how_many_elements_may_lie_inside_one_another(lab: Lab) -> None:
    def nested(levels: int, end: str = "</g>") -> bytes:
        return uses("<use/>" + "<g>" * levels + end * levels)

    assert shown(lab, "a.svg", nested(9_999)).media_type == "image/svg+xml"
    for name, data in (("b.svg", nested(10_000)), ("c.svg", nested(10_000, ""))):
        assert refused(lab, name, data) == (
            "The SVG has more than 10,000 levels of elements inside one another, the "
            "most that are read."
        )


def test_the_most_names_that_a_marker_may_stand_among(lab: Lab) -> None:
    def among(names: int) -> bytes:
        groups = "".join(f'<g style="fill:url(#f{i})">' for i in range(names))
        return uses(groups + '<marker id="a"/>' + "</g>" * names)

    assert shown(lab, "a.svg", among(8)).media_type == "image/svg+xml"
    # one name, however often, is one
    same = '<g style="fill:url(#f)">' * 100 + '<marker id="a"/>' + "</g>" * 100
    assert shown(lab, "c.svg", uses(same)).media_type == "image/svg+xml"
    assert refused(lab, "b.svg", among(9)) == (
        "The SVG has a <marker> that, with the elements around it, links to more than "
        "8 different names, the most that are read for one."
    )


@pytest.mark.parametrize(
    "body",
    [
        f'<use/><g id="{"a" * (1 << 20)}a"/>',
        f'<use href="#{"a" * (1 << 20)}a"/>',
        f'<mask/><g style="{"a" * (1 << 20)}a"/>',
    ],
)
def test_the_longest_id_link_or_style(lab: Lab, body: str) -> None:
    longest = f'<use/><g id="{"a" * (1 << 20)}"/>'
    assert shown(lab, "a.svg", uses(longest)).media_type == "image/svg+xml"
    assert refused(lab, "f.svg", uses(body)) == (
        "The SVG has an id, a link or a style of more than 1,048,576 characters, "
        "the most that are read."
    )


def test_the_most_names_that_links_may_give() -> None:
    # Read as they are, since the files would be 10 MB each.
    def linked(names: int) -> bytes:
        return uses("".join(f'<use href="#{i}"/>' for i in range(names)))

    figurefiles.read(linked(500_000), ".svg")
    with pytest.raises(figurefiles.FigureError) as said:
        figurefiles.read(linked(500_001), ".svg")
    assert str(said.value) == (
        "The SVG links to more than 500,000 different names, the most that are read."
    )


def test_a_long_svg_is_parsed_a_piece_at_a_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The parser holds the interpreter for as long as one piece takes it.
    pieces: list[int] = []
    create = expat.ParserCreate

    class Noted:
        def __init__(self) -> None:
            vars(self)["parser"] = create()

        def __setattr__(self, name: str, value: Any) -> None:
            setattr(vars(self)["parser"], name, value)

        def Parse(self, data: bytes, final: bool) -> None:
            pieces.append(len(data))
            vars(self)["parser"].Parse(data, final)

    monkeypatch.setattr(expat, "ParserCreate", Noted)
    data = uses(f"<use/><!--{'a' * 3_000_000}-->")
    figurefiles.read(data, ".svg")
    assert max(pieces) <= 1 << 20
    assert sum(pieces) > len(data)


def test_an_element_with_very_many_attributes_where_there_is_a_use(lab: Lab) -> None:
    def crowded(attributes: int, before: str = "<use/>") -> bytes:
        names = "".join(f' a{i}="{">" * 20}"' for i in range(attributes))
        return uses(f"{before}<g{names}/>")

    assert shown(lab, "a.svg", crowded(10_000)).media_type == "image/svg+xml"
    for name, data in (
        ("b.svg", crowded(10_001)),
        ("c.svg", crowded(10_001).decode().encode("utf-16")),
        # and after another element that is long
        ("d.svg", crowded(10_001, f'<use/><path d="{"M0 0 " * 60_000}"/>')),
    ):
        assert refused(lab, name, data) == (
            "The SVG has an element with more than 10,000 attributes, "
            "the most that are read."
        )


MATPLOTLIB = (
    b'<?xml version="1.0" encoding="utf-8" standalone="no"?>\n'
    b'<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN"\n'
    b'  "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n'
)


@pytest.mark.parametrize(
    "data",
    [
        b"\xef\xbb\xbf" + SVG,
        SVG.decode().encode("utf-16"),
        b"\xfe\xff" + SVG.decode().encode("utf-16-be"),
        declared("iso-8859-1").replace(b'height="3"', b'id="\xe9"'),
        declared("windows-1252"),
        b"<!-- a --><?xml-stylesheet href='x.css'?>\n" + SVG,
        MATPLOTLIB + b"<!-- b -->\n" + SVG,
        f'<s:svg xmlns:s="{NS}"></s:svg>'.encode(),
        # only the root's start is looked at, where nothing is used
        SVG[:-2] + b"><never closed",
        SVG[:-2] + b"><desc>reuse use </desc><never closed",
    ],
)
def test_the_ways_an_svg_begins(lab: Lab, data: bytes) -> None:
    assert shown(lab, "f.svg", data).media_type == "image/svg+xml"


@pytest.mark.parametrize(
    "subset",
    [
        '<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">',
        '<!ENTITY a SYSTEM "file:///etc/passwd">',
        '<!ENTITY % a SYSTEM "http://127.0.0.1:1/x.dtd"> %a;',
        f'<!ATTLIST svg xmlns CDATA "{NS}">',
        "",
    ],
)
def test_a_doctype_with_declarations_of_its_own(lab: Lab, subset: str) -> None:
    data = f'<!DOCTYPE svg [{subset}]><svg xmlns="{NS}" id="&b;"/>'.encode()
    assert refused(lab, "f.svg", data) == (
        "The SVG defines abbreviations of its own, which are not read here. Save it "
        'again without them: in Illustrator, turn off "Preserve Illustrator Editing '
        'Capabilities".'
    )


def test_an_svg_with_a_use_that_is_cut_off(lab: Lab) -> None:
    assert refused(lab, "f.svg", SVG[:-2] + b'><use href="#a"/><never closed') == (
        "The SVG cannot be read to its end: the file is damaged or cut off."
    )


@pytest.mark.parametrize(
    "root", ["<svg/>", '<svg xmlns="urn:other"/>', '<a:svg xmlns:a="urn:x"/>']
)
def test_an_svg_without_its_namespace(lab: Lab, root: str) -> None:
    # Were the DTD that it names read, it could give the namespace.
    dtd = lab.tmp / "ns.dtd"
    dtd.write_text(f'<!ATTLIST svg xmlns CDATA "{NS}">')
    data = f'<!DOCTYPE svg SYSTEM "{dtd.as_uri()}">{root}'.encode()
    assert refused(lab, "f.svg", data) == (
        f'The SVG\'s outermost element lacks xmlns="{NS}", '
        "without which it is not shown as a picture."
    )


def test_a_compressed_svg(lab: Lab) -> None:
    assert refused(lab, "f.svg", gzip.compress(SVG)) == (
        "A compressed SVG (.svgz) is not shown: unpack it first."
    )


# Which file, and who may read it ---------------------------------------------------


def test_what_is_not_there_or_not_the_right_thing(lab: Lab) -> None:
    ref, file = lab.add("f.png", png())
    for asked, status in (
        (f"isd://{lab.uuid}/artifact/99", 404),
        (f"{ref}/residue/A:1-2", 404),
        ("isd://00000000-0000-4000-8000-000000000000/artifact/1", 404),
        ("nonsense", 422),
        (f"isd://{lab.uuid}/dataset/1", 422),
        (lab.record("hp"), 422),
    ):
        reply = ask(lab, asked)
        assert reply.status_code == status, (asked, reply.text)
    assert ask(lab, lab.record("hp")).json() == {
        "detail": "Send the reference of a figure file."
    }
    assert ask(lab, f"isd://{lab.uuid}/artifact/99").json() == {
        "detail": say("target_not_there")
    }
    file.unlink()
    assert ask(lab, ref).json() == MISSING


def test_a_file_outside_the_folder_is_read_for_the_person_and_local_only(
    lab: Lab,
) -> None:
    ref, _ = lab.add("f.png", png(), outside=True)
    for actor in (PERSON, LOCAL):
        assert ask(lab, ref, actor).status_code == 200
    reply = ask(lab, ref, AGENT)
    assert (reply.status_code, reply.json()) == (404, MISSING)


@pytest.mark.parametrize("when", ["before", "after the check"])
def test_a_link_out_of_the_project_is_not_followed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, when: str
) -> None:
    ref, file = lab.add("f.png", png())
    target = lab.tmp / "secret.png"
    target.write_bytes(png(7, 7))
    checked = reads.located

    def exchange() -> None:
        file.unlink()
        file.symlink_to(target)

    def then_exchange(*args: Any) -> Path | None:
        found = checked(*args)
        exchange()
        return found

    if when == "before":
        exchange()
    else:
        monkeypatch.setattr(structures_api, "located", then_exchange)
    reply = ask(lab, ref)
    assert (reply.status_code, reply.json()) == (404, MISSING)


def test_a_hard_link_is_not_read(lab: Lab) -> None:
    ref, file = lab.add("f.png", png())
    os.link(file, lab.tmp / "another.png")
    reply = ask(lab, ref)
    assert reply.status_code == 422
    assert reply.json()["detail"] == (
        "The file has another name on this disk (a hard link), so it is not read. "
        "Make a copy of it and add that to the project."
    )


def test_the_policy_table_asks_what_a_read_of_one_artifact_asks() -> None:
    path = "/workspace/projects/{project}/figure"
    assert v1.PROJECT_ROUTES[("GET", path)] == "workspace.get"


def test_who_may_ask(private_data_directory: Path) -> None:
    projects = Projects(private_data_directory, port=4100, detector=no_hazard)
    try:
        studio = Studio(projects)
        file = projects.get(studio.number).folder / "f.svg"
        file.write_bytes(SVG)
        _, (artifact,) = Content(projects).save_experiment(
            studio.number, 1, "e", [("f", "report", file)], actor=LOCAL
        )
        client = TestClient(studio.app)
        path = f"/workspace/projects/{studio.number}/figure"
        query = {"ref": f"isd://{studio.uuid}/artifact/{artifact}"}

        def asked(credential: str) -> int:
            reply = client.get(path, params=query, headers=bearer(credential))
            return reply.status_code

        assert [asked(SERVICE), asked(DESKTOP)] == [200, 200]
        assert [asked(studio.token("s1")), asked(studio.token("s2"))] == [401, 401]
    finally:
        projects.close()


def test_two_are_read_at_a_time_with_no_view_of_the_project_held(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, _ = lab.add("f.png", png())
    go = threading.Event()
    begun: list[None] = []
    mine = threading.local()  # a request is one thread, from its view to its parsing
    during: list[bool] = []
    read, view_of = figurefiles.read, reads_api.view_of

    @contextmanager
    def noted(*args: Any) -> Iterator[Any]:
        with view_of(*args) as view:
            mine.held = True
            yield view
            mine.held = False

    def slow(*args: Any) -> Any:
        during.append(mine.held)
        begun.append(None)
        assert go.wait(20)
        return read(*args)

    monkeypatch.setattr(figures_api, "view_of", noted)
    monkeypatch.setattr(figurefiles, "read", slow)
    app = FastAPI()
    app.include_router(figures_router(lab.projects, lambda: Reader(PERSON)))
    replies: list[int] = []
    with TestClient(app) as client:

        def one() -> None:
            path = f"/workspace/projects/{lab.number}/figure"
            replies.append(client.get(path, params={"ref": ref}).status_code)

        threads = [threading.Thread(target=one) for _ in range(4)]
        for thread in threads:
            thread.start()
        try:
            until(lambda: len(begun) == 2)
            time.sleep(0.3)  # for a third to begin, if it could
            assert len(begun) == 2
        finally:
            go.set()
            for thread in threads:
                thread.join(20)
    assert replies == [200] * 4 and during == [False] * 4
