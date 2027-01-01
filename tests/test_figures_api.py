"""``GET /workspace/projects/{project}/figure``: what a viewer needs of a figure file.
Every picture here is made by the test, and none is decoded."""

import base64
import gzip
import os
import struct
import threading
import time
import zlib
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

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
) -> bytes:
    head = {">": b"MM", "<": b"II"}[order] + struct.pack(order + "HI", magic, 8)
    # two entries, the orientation after another one
    first = struct.pack(order + "HHIHH", 0x0100, 3, 1, 4, 0)
    second = struct.pack(order + "HHIHH", tag, kind, 1, orientation, 0)
    return head + struct.pack(order + "H", 2) + first + second + b"\0\0\0\0"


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
        ("f.svg", declared("no-such-code")),
        ("f.svg", declared("gbk")),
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
        SVG[:-2] + b"><never closed",  # only the root's start is looked at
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
        "The SVG's DOCTYPE has declarations of its own, such as entities, "
        "which are not read here."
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
