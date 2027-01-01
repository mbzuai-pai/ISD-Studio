"""``GET /workspace/projects/{project}/picture``: a picture that a document names by a
path. Every picture here is made by the test, and none is decoded."""

import base64
import contextlib
import os
import stat
import threading
import time
import unicodedata
from pathlib import Path
from typing import Any

import pytest
import test_structures_api
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_figures_api import SVG, jpeg, png
from test_session_access import DESKTOP, SERVICE, Studio, bearer
from test_structures_api import AGENT, LOCAL, MISSING, PERSON, Lab, no_hazard, sha256
from test_workspace_changes_api import until

from isd_studio import figures_api, structures_api
from isd_studio.changes_api import Reader
from isd_studio.figures_api import figures_router
from isd_studio.policy import v1
from isd_studio.workspace import figurefiles, reads
from isd_studio.workspace.content import Content
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.words import say
from isd_workspace_protocol.figures import Picture
from isd_workspace_protocol.state import Actor

NO_FILE = {"detail": "There is no such file."}
OUTSIDE = {"detail": "The file is not in the project's folder."}
KEPT = {"detail": "No file is shown from .git or from a folder that is Studio's own."}
KIND = {
    "detail": "A picture is shown from a PNG, JPEG or SVG file (.png, .jpg, .jpeg or "
    ".svg), and from no other kind."
}
lab = test_structures_api.lab  # the fixture: a project with records


class Report:
    """A document of the project, and what is asked in its name."""

    def __init__(self, lab: Lab, *, outside: bool = False) -> None:
        self.lab = lab
        self.ref, self.file = lab.add("report.md", b"# A run\n", outside=outside)
        self.folder = self.file.parent
        self.top = lab.project.folder

    def put(self, name: str, data: bytes | None = None) -> Path:
        """A file that is named ``name`` from the document's folder."""
        file = self.folder / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(png() if data is None else data)
        return file

    def ask(self, path: str | Path, actor: Actor = PERSON, ref: str = "") -> Any:
        app = FastAPI()
        app.include_router(
            figures_router(self.lab.projects, lambda: Reader(actor)),
        )
        with TestClient(app) as client:
            reply = client.get(
                f"/workspace/projects/{self.lab.number}/picture",
                params={"ref": ref or self.ref, "path": str(path)},
            )
        assert str(self.lab.tmp.parent) not in reply.text, "a path of this computer"
        return reply

    def shown(self, path: str | Path, actor: Actor = PERSON, ref: str = "") -> Picture:
        reply = self.ask(path, actor, ref)
        assert reply.status_code == 200, (str(path), reply.text)
        return Picture.model_validate(reply.json())

    def said(self, path: str | Path, status: int = 404) -> Any:
        reply = self.ask(path)
        assert reply.status_code == status, (str(path), reply.text)
        return reply.json()

    def artifact(self, file: Path) -> str:
        """Register ``file``, and give the artifact's reference."""
        self.lab.made += 1
        _, (number,) = self.lab.content.save_experiment(
            self.lab.number,
            1,
            f"e{self.lab.made}",
            [(file.name, "report", file)],
            actor=LOCAL,
        )
        return f"isd://{self.lab.uuid}/artifact/{number}"


def data_of(picture: Picture) -> bytes:
    return base64.b64decode(picture.data, validate=True)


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
def test_a_picture_of_each_kind(
    lab: Lab, name: str, data: bytes, media_type: str, size: Any
) -> None:
    report = Report(lab)
    report.put(name, data)
    reply = report.ask(name)
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    assert reply.json() == {
        "media_type": media_type,
        "width": size[0],
        "height": size[1],
        "data": base64.b64encode(data).decode(),
        "ref": None,
    }


@pytest.mark.parametrize(
    "path",
    [
        "figures/loss.png",
        "./figures/loss.png",
        "figures//loss.png",
        "figures/./loss.png",
        "figures/more/../loss.png",
        "none/../figures/loss.png",  # as in a link: nothing of that name is looked for
    ],
)
def test_a_path_from_the_documents_folder(lab: Lab, path: str) -> None:
    report = Report(lab)
    report.put("figures/loss.png")
    assert data_of(report.shown(path)) == png()


def test_other_places_in_the_project(lab: Lab) -> None:
    report = Report(lab)
    beside = report.top / "plots"
    beside.mkdir()
    (beside / "a.png").write_bytes(png(5, 5))
    assert report.shown("../plots/a.png").width == 5
    assert report.shown(beside / "a.png").width == 5  # an absolute path
    # out of the project and in again is in the project
    assert report.shown(f"../../{report.top.name}/plots/a.png").width == 5


@pytest.mark.parametrize(
    "name", ["Loss of run 3.png", "a#1?.png", "50%.png", "%41.png", "+&=.png", "图.png"]
)
def test_a_name_is_taken_as_it_is_sent(lab: Lab, name: str) -> None:
    report = Report(lab)
    report.put(name)
    assert data_of(report.shown(name)) == png()


def test_a_backslash_parts_names_only_where_the_system_does(lab: Lab) -> None:
    report = Report(lab)
    report.put("figures/loss.png")
    if os.name == "nt":
        assert data_of(report.shown("figures\\loss.png")) == png()
        return
    assert report.said("figures\\loss.png") == NO_FILE
    report.put("figures\\loss.png", png(9, 9))  # one name with a backslash in it
    assert report.shown("figures\\loss.png").width == 9


def test_capitals_and_composed_letters_are_as_the_disk_has_them(lab: Lab) -> None:
    report = Report(lab)
    composed = unicodedata.normalize("NFC", "é.png")
    decomposed = unicodedata.normalize("NFD", "é.png")
    assert composed != decomposed
    file = report.put("Figures/Loss.png")
    first = report.artifact(file)
    one = report.put(composed, png(5, 5))
    second = report.artifact(one)
    two = report.put(f"sub/{decomposed}", png(6, 6))
    third = report.artifact(two)
    for asked, written, ref, data in (
        ("figures/loss.PNG", "Figures/Loss.png", first, png()),
        (decomposed, composed, second, png(5, 5)),
        (f"sub/{composed}", f"sub/{decomposed}", third, png(6, 6)),
    ):
        assert report.shown(written).ref is not None
        if (report.folder / asked).exists():  # as macOS and Windows have it
            picture = report.shown(asked)
            assert data_of(picture) == data
            assert picture.ref is not None
            assert picture.ref.uri == f"{ref}?v={sha256(data)}"
        else:  # as Linux has it: another name is another file
            assert report.said(asked) == NO_FILE
            report.put(asked, data)  # which is no artifact
            assert report.shown(asked).ref is None
    # the project's own folder in other capitals, in an absolute path
    respelled = report.top.parent / report.top.name.upper() / "files1/Figures/Loss.png"
    assert respelled != file
    if respelled.exists():
        assert data_of(report.shown(respelled)) == png()
    else:
        assert report.said(respelled) == OUTSIDE


def test_a_disk_that_keeps_capitals_apart(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # stood in for here, since not every system that runs these tests has such a disk
    monkeypatch.setattr(figures_api, "_same", lambda one, other: str(one) == str(other))
    root = lab.project.folder.resolve()
    other = root.parent / root.name.upper() / "a.png"
    assert figures_api._under(other, root, root) is None
    report = Report(lab)
    first = report.artifact(report.put("loss.png"))
    report.put("LOSS.png")
    assert report.shown("LOSS.png").ref is None
    ref = report.shown("loss.png").ref
    assert ref is not None and ref.uri.startswith(first)


# The artifact that it is -----------------------------------------------------------


def test_the_artifact_whose_file_it_is(lab: Lab) -> None:
    report = Report(lab)
    file = report.put("loss.png")
    assert report.shown("loss.png").ref is None
    first = report.artifact(file)
    ref = report.shown("loss.png").ref
    assert ref is not None
    assert (ref.uri, ref.label) == (f"{first}?v={sha256(png())}", "loss.png")
    second = report.artifact(file)
    assert second != first
    file.write_bytes(png(7, 7))
    changed = report.shown("loss.png")
    assert changed.ref is not None
    assert changed.ref.uri == f"{second}?v={sha256(png(7, 7))}"
    # by a link in the project it is the same file
    (report.folder / "latest.png").symlink_to(file)
    assert report.shown("latest.png").ref == changed.ref
    # another file of the same name, and one outside, are not it
    report.put("other/loss.png")
    assert report.shown("other/loss.png").ref is None
    outside = lab.tmp / "apart" / "loss.png"
    outside.parent.mkdir()
    outside.write_bytes(png())
    report.artifact(outside)
    assert report.shown("other/loss.png").ref is None


# What is not shown -----------------------------------------------------------------


@pytest.mark.parametrize("there", [True, False])
def test_nothing_outside_the_project(lab: Lab, there: bool) -> None:
    report = Report(lab)
    secret = lab.tmp / "secret.png"
    if there:
        secret.write_bytes(png())
    (report.folder / "out.png").symlink_to(secret)
    (report.folder / "away").symlink_to(lab.tmp, target_is_directory=True)
    up = os.path.relpath(secret, report.folder)
    assert up.startswith("..")
    # the same sentence whether there is such a file or not
    for path in (up, str(secret), "out.png", "away/secret.png", "/dev/null", "/"):
        assert report.said(path) == OUTSIDE, path


def test_a_link_inside_the_project_is_followed(lab: Lab) -> None:
    report = Report(lab)
    report.put("real/a.png")
    (report.folder / "b.png").symlink_to("real/a.png")
    (report.folder / "same").symlink_to("real", target_is_directory=True)
    for path in ("b.png", "same/a.png"):
        assert data_of(report.shown(path)) == png()


def looked_up(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Every path that is looked at from here on."""
    asked: list[str] = []
    lstat, readlink = os.lstat, os.readlink
    for name in ("stat", "lstat", "readlink"):
        real = getattr(os, name)

        def noted(
            path: Any,
            *args: Any,
            _real: Any = real,
            _follows: bool = name == "stat",
            **kwargs: Any,
        ) -> Any:
            asked.append(str(path))
            if _follows and kwargs.get("follow_symlinks", True):
                # where it is a link, what it leads to is looked at too
                with contextlib.suppress(OSError, TypeError, ValueError):
                    if stat.S_ISLNK(lstat(path).st_mode):
                        asked.append(readlink(path))
            return _real(path, *args, **kwargs)

        monkeypatch.setattr(os, name, noted)
    return asked


def test_nothing_else_is_looked_up(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    report = Report(lab)
    asked = looked_up(monkeypatch)
    for path in (
        "/nowhere-else/share/a.png",
        "//nowhere-else/share/a.png",
        "../../../../../../../../../../nowhere-else/a.png",
        f"{report.top}/../nowhere-else/a.png",
        f"{report.top}-nowhere-else/a.png",
    ):
        assert report.said(path) == OUTSIDE, path
    assert asked and not [path for path in asked if "nowhere-else" in path]


def test_a_link_out_of_the_project_is_not_looked_past(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = Report(lab)
    far = "/nowhere-else/share"
    for name, target in (
        ("x.png", f"{far}/a.png"),
        ("y.png", "../" * 30 + "nowhere-else/a.png"),
        ("z", far),
        ("w.png", "x.png"),  # a link to such a link
        ("v.png", f"{report.top}/../nowhere-else/a.png"),
    ):
        (report.folder / name).symlink_to(target)
    asked = looked_up(monkeypatch)
    for path in ("x.png", "y.png", "z/a.png", "w.png", "v.png"):
        assert report.said(path) == OUTSIDE, path
    assert asked and not [path for path in asked if "nowhere-else" in path]


def test_a_link_that_ends_above_the_folder(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = Report(lab)
    up = report.folder.resolve() / "up"
    within = report.folder.relative_to(report.top)
    up.symlink_to("../" * (len(within.parts) + 1), target_is_directory=True)
    above = {str(folder) for folder in report.top.resolve().parents}
    asked = looked_up(monkeypatch)
    assert report.said("up") == OUTSIDE  # and not that there is no such file
    # the folders above are looked at on the way to the project, never for the link
    assert not above & set(asked[asked.index(str(up)) :])


def test_what_a_link_says_is_followed_as_the_disk_would(lab: Lab) -> None:
    report = Report(lab)
    report.put("a.png", png(5, 5))
    report.put("sub/a.png", png(7, 7))
    (report.folder / "sub" / "deeper").mkdir()
    (report.folder / "link").symlink_to("sub/deeper", target_is_directory=True)
    within = report.folder.relative_to(report.top)
    for name, target, width in (
        ("absolute.png", str(report.folder / "a.png"), 5),
        # out of the project and back in by its own name
        (
            "round.png",
            f"{'../' * (len(within.parts) + 1)}{report.top.name}/{within}/a.png",
            5,
        ),
        # the two dots of a link go up from where the names before them lead
        ("up.png", "link/../a.png", 7),
    ):
        (report.folder / name).symlink_to(target)
        assert report.shown(name).width == width, name
    # those that the document writes take away the name before them, as in a URL
    assert report.shown("link/../a.png").width == 5
    (report.folder / "through.png").symlink_to("a.png/../a.png")
    (report.folder / "gone.png").symlink_to("none/../a.png")
    for path in ("through.png", "gone.png"):
        assert report.said(path) == NO_FILE, path


def test_so_many_links_are_followed_and_no_more(lab: Lab) -> None:
    report = Report(lab)
    report.put("0.png")
    for number in range(1, 42):
        (report.folder / f"{number}.png").symlink_to(f"{number - 1}.png")
    assert data_of(report.shown("40.png")) == png()
    assert report.said("41.png") == MISSING


def test_what_may_not_be_read_is_not_said_to_be_absent(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = Report(lab)
    report.put("locked/a.png")
    real = os.lstat

    def locked(path: Any, *args: Any, **kwargs: Any) -> os.stat_result:
        if str(path).endswith(os.path.join("locked", "a.png")):
            raise PermissionError(13, "Permission denied")
        return real(path, *args, **kwargs)

    monkeypatch.setattr(os, "lstat", locked)
    assert report.said("locked/a.png") == MISSING


def test_what_is_no_file(lab: Lab) -> None:
    report = Report(lab)
    report.put("loss.png")
    (report.folder / "folder.png").mkdir()
    (report.folder / "loop.png").symlink_to("loop.png")
    for path in ("none.png", "none/loss.png", "loss.png/a.png", "folder.png", "."):
        assert report.said(path) == NO_FILE, path
    for path in ("loop.png", "a\0.png", "a" * 1000 + ".png"):
        assert report.said(path) == MISSING, path


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="no pipes here")
def test_a_pipe_is_not_opened(lab: Lab) -> None:
    report = Report(lab)
    os.mkfifo(report.folder / "pipe.png")
    assert report.said("pipe.png") == NO_FILE


def test_the_folders_that_nothing_is_shown_from(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = Report(lab)
    kept = [
        report.top / ".git" / "a.png",
        report.top / ".isd" / "a.png",
        report.folder / "sub" / ".git" / "objects" / "a.png",
        report.folder / "sub" / ".isd" / "a.png",
        report.folder / "studio-data" / "cache" / "a.png",
    ]
    monkeypatch.setattr(lab.projects, "data_dir", report.folder / "studio-data")
    for number, file in enumerate(kept):
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(png())
        (report.folder / f"to{number}.png").symlink_to(file)
        (report.folder / f"in{number}").symlink_to(
            file.parent, target_is_directory=True
        )
    for number, file in enumerate(kept):
        for path in (str(file), f"to{number}.png", f"in{number}/a.png"):
            assert report.said(path) == KEPT, path
    assert report.said("../.git/a.png") == KEPT
    assert report.said("sub/.git/objects/a.png") == KEPT
    # in other capitals it is the same folder on some disks, and no folder on others
    for path in ("../.GIT/a.png", "sub/.Git/objects/a.png"):
        assert report.said(path) in (KEPT, NO_FILE), path
    # a name that only begins like one of them is an ordinary one
    report.put(".github/a.png")
    assert data_of(report.shown(".github/a.png")) == png()
    # and nothing at all is shown where the project's folder is Studio's data folder
    monkeypatch.setattr(lab.projects, "data_dir", report.top)
    assert report.said(".github/a.png") == KEPT


def test_what_is_there_and_what_is_not_is_answered_alike(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = Report(lab)
    monkeypatch.setattr(lab.projects, "data_dir", report.folder / "studio-data")
    for folder in (report.top / ".git", report.top / ".isd", lab.projects.data_dir):
        folder.mkdir(exist_ok=True)
        (folder / "there.png").write_bytes(png())
        (folder / "there.txt").write_bytes(b"x")
    (report.folder / "kept").symlink_to(report.top / ".git", target_is_directory=True)
    (report.folder / "one.png").symlink_to(report.top / ".git" / "none.png")
    for folder in ("../.git", "../.isd", "studio-data", "kept"):
        for name in ("there.png", "there.txt", "none.png", "none.txt", "no/a.png"):
            assert report.said(f"{folder}/{name}") == KEPT, (folder, name)
    assert report.said("one.png") == KEPT


def test_a_hidden_name_is_refused_also_where_there_is_none(lab: Lab) -> None:
    report = Report(lab)
    report.put("sub/a.png")
    for path in ("sub/.git/a.png", "sub/.isd/a.png", "sub/.GIT/a.png"):
        assert report.said(path) == KEPT, path
    report.put("sub/.git/a.png")
    assert report.said("sub/.git/a.png") == KEPT


def test_a_git_link_out_of_the_project_is_not_looked_past(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = Report(lab)
    report.put("a.png")
    (report.folder / ".git").symlink_to("/nowhere-else/git")
    asked = looked_up(monkeypatch)
    assert data_of(report.shown("a.png")) == png()
    assert asked and not [path for path in asked if "nowhere-else" in path]


def test_a_git_folder_that_is_a_link(lab: Lab) -> None:
    report = Report(lab)
    report.put("store/a.png")
    (report.folder / "sub").mkdir()
    (report.folder / "sub" / ".git").symlink_to("../store", target_is_directory=True)
    for path in ("sub/.git/a.png", "sub/.git/none.png", "sub/.GIT/a.png"):
        assert report.said(path) == KEPT, path
    assert data_of(report.shown("store/a.png")) == png()  # by a name of its own
    # what the .git of the same folder leads to is that folder's .git
    (report.folder / ".git").symlink_to("store", target_is_directory=True)
    for path in ("store/a.png", "sub/.git/a.png", ".git/a.png"):
        assert report.said(path) == KEPT, path


def test_a_folder_is_known_by_what_it_is(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # a disk may have other names for one, as Windows has GIT~1: stood in for here
    report = Report(lab)
    (report.top / ".git").mkdir()
    (report.top / ".git" / "a.png").write_bytes(png())
    real = os.lstat

    def aliased(path: Any, *args: Any, **kwargs: Any) -> os.stat_result:
        return real(str(path).replace("GIT~1", ".git"), *args, **kwargs)

    monkeypatch.setattr(os, "lstat", aliased)
    for path in ("../GIT~1/a.png", "../GIT~1/none.png"):
        assert report.said(path) == KEPT, path


def test_a_path_by_the_projects_registered_spelling(tmp_path: Path) -> None:
    (tmp_path / "real" / "files").mkdir(parents=True)
    root, folder = (tmp_path / "real").resolve(), tmp_path / "project"
    folder.symlink_to(root, target_is_directory=True)
    file = root / "files" / "a.png"
    file.write_bytes(png())
    (root / "files" / "to.png").symlink_to(folder / "files" / "a.png")
    # the document's folder and what it writes come in the spelling that is registered
    for path in ("a.png", "to.png", str(folder / "files" / "a.png"), str(file)):
        named = figures_api._named(folder, folder / "files", path, tmp_path / "data")
        assert named == (file, root), path


def test_the_folder_by_either_of_its_spellings(tmp_path: Path) -> None:
    root, folder = tmp_path / "real", tmp_path / "project"
    root.mkdir()
    folder.symlink_to(root, target_is_directory=True)
    for base in (root, folder):
        assert figures_api._under(base / "a.png", folder, root) == root / "a.png"
    assert figures_api._under(tmp_path / "other" / "a.png", folder, root) is None
    assert figures_api._under(tmp_path, folder, root) is None


@pytest.mark.parametrize("name", ["a.gif", "a.pdf", "a.txt", "png", "a.png.bak"])
def test_another_kind_is_not_opened(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    report = Report(lab)
    report.put(name)
    (report.folder / "link.png").symlink_to(name)  # what it really is counts

    def unopened(*args: Any) -> int:
        raise AssertionError("opened")

    monkeypatch.setattr(structures_api, "_opened", unopened)
    for path in (name, "link.png"):
        assert report.said(path, 422) == KIND


def test_damaged_and_too_large(lab: Lab) -> None:
    report = Report(lab)
    report.put("bad.png", b"GIF89a")
    assert report.said("bad.png", 422) == {
        "detail": "The file's name ends in .png, but it is not a PNG image."
    }
    report.put("cut.svg", b"<svg")
    assert report.said("cut.svg", 422) == {
        "detail": "The file's name ends in .svg, but it is not an SVG image."
    }
    report.put("wide.png", png(20_000, 20_000))
    assert "400,000,000 in all" in report.said("wide.png", 422)["detail"]
    large = report.put("large.png")
    with large.open("r+b") as stream:
        stream.truncate(figurefiles.MAX_BYTES + 1)
    try:
        assert report.said("large.png", 422) == {
            "detail": figurefiles.too_large(figurefiles.MAX_BYTES + 1)
        }
    finally:
        large.unlink()  # no large file stays in the temporary folder


def test_a_hard_link_is_not_read(lab: Lab) -> None:
    report = Report(lab)
    file = report.put("a.png")
    os.link(file, lab.tmp / "another.png")
    assert report.said("a.png", 422) == {
        "detail": "The file has another name on this disk (a hard link), so it is not "
        "read. Put a copy of it in its place."
    }


# A file that is exchanged while it is asked for ------------------------------------


@pytest.mark.parametrize("walks", [True, False])
@pytest.mark.parametrize("when", ["before it is located", "before it is opened"])
@pytest.mark.parametrize(
    "exchanged",
    ["file for a link", "folder for a link", "folder for a link into .git"],
)
def test_what_is_exchanged_after_the_check(
    lab: Lab,
    monkeypatch: pytest.MonkeyPatch,
    exchanged: str,
    when: str,
    walks: bool,
) -> None:
    if walks and not structures_api._WALKS:
        pytest.skip("no folder can be walked from here")
    monkeypatch.setattr(structures_api, "_WALKS", walks)
    report = Report(lab)
    file = report.put("figures/a.png")
    secret = lab.tmp / "a.png"
    secret.write_bytes(png(7, 7))
    hidden = report.top / ".git" / "a.png"
    hidden.parent.mkdir()
    hidden.write_bytes(png(8, 8))
    checked = reads.located
    done: list[None] = []

    def exchange() -> None:
        done.append(None)
        if exchanged == "file for a link":
            file.unlink()
            file.symlink_to(secret)
        else:
            file.parent.rename(report.folder / "moved")
            to = hidden.parent if "git" in exchanged else lab.tmp
            file.parent.symlink_to(to, target_is_directory=True)

    def located(*args: Any) -> Path | None:
        if not done and when == "before it is located":
            exchange()
        found = checked(*args)
        if not done:
            exchange()
        return found

    monkeypatch.setattr(structures_api, "located", located)
    reply = report.ask("figures/a.png")
    assert reply.status_code == 404, reply.text
    # A folder of .git is reached where it was a link when the file was located, and
    # where no folder can be walked and the link is followed at the opening.
    reached = "git" in exchanged and (when == "before it is located" or not walks)
    assert reply.json() == (KEPT if reached else MISSING)


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="no pipes here")
def test_a_file_exchanged_for_a_pipe(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    report = Report(lab)
    file = report.put("a.png")
    checked = reads.located

    def then_exchange(*args: Any) -> Path | None:
        found = checked(*args)
        file.unlink()
        os.mkfifo(file)
        return found

    monkeypatch.setattr(structures_api, "located", then_exchange)
    assert report.said("a.png") == MISSING


# Which document, and who may ask ---------------------------------------------------


def test_a_document_outside_the_project(lab: Lab) -> None:
    report = Report(lab, outside=True)
    report.put("a.png")  # beside the document, and so outside too
    inside = report.top / "a.png"
    inside.write_bytes(png(5, 5))
    for path in ("a.png", "../a.png", report.folder / "a.png"):
        assert report.said(path) == OUTSIDE, path
    # what it names inside the project is found, from where its file lies too
    for actor in (PERSON, LOCAL):
        for path in (inside, os.path.relpath(inside, report.folder)):
            assert report.shown(path, actor).width == 5
    reply = report.ask(inside, AGENT)  # who does not see where the document is
    assert (reply.status_code, reply.json()) == (404, MISSING)


def test_a_document_that_is_known_by_other_capitals(lab: Lab) -> None:
    report = Report(lab)
    report.put("figures/a.png")
    within = report.file.relative_to(report.top)
    other = report.top.parent / report.top.name.upper() / within
    if not other.exists():
        pytest.skip("this disk keeps capitals apart, and has no such spelling")
    ref = report.artifact(other)
    # which is kept as a file outside the folder, and so not an agent's to see
    assert report.ask("figures/a.png", AGENT, ref=ref).status_code == 404
    assert data_of(report.shown("figures/a.png", ref=ref)) == png()


def test_an_older_version_of_the_document_gets_todays_picture(lab: Lab) -> None:
    report = Report(lab)
    report.put("a.png")
    old = f"{report.ref}?v={sha256(report.file.read_bytes())}"
    report.file.write_bytes(b"# Another run\n")
    report.put("a.png", png(8, 8))
    assert report.shown("a.png", ref=old).width == 8


def test_what_is_no_document(lab: Lab) -> None:
    report = Report(lab)
    report.put("a.png")
    for ref, status, said in (
        (f"isd://{lab.uuid}/artifact/99", 404, say("target_not_there")),
        (f"isd://{lab.uuid}/dataset/1", 422, "Send the reference of a document."),
        (lab.record("hp"), 422, "Send the reference of a document."),
    ):
        reply = report.ask("a.png", ref=ref)
        assert (reply.status_code, reply.json()) == (status, {"detail": said}), ref
    assert report.ask("a.png", ref="nonsense").status_code == 422
    assert report.ask("").status_code == 422
    assert report.ask("a" * 2001).status_code == 422
    # a document whose file is gone still has a folder
    report.file.unlink()
    assert data_of(report.shown("a.png")) == png()


def test_the_policy_table_asks_what_a_read_of_one_artifact_asks() -> None:
    path = "/workspace/projects/{project}/picture"
    assert v1.PROJECT_ROUTES[("GET", path)] == "workspace.get"


def test_who_may_ask(private_data_directory: Path) -> None:
    projects = Projects(private_data_directory, port=4100, detector=no_hazard)
    try:
        studio = Studio(projects)
        folder = projects.get(studio.number).folder
        (folder / "report.md").write_bytes(b"![](f.svg)\n")
        (folder / "f.svg").write_bytes(SVG)
        _, (artifact,) = Content(projects).save_experiment(
            studio.number,
            1,
            "e",
            [("report", "report", folder / "report.md")],
            actor=LOCAL,
        )
        client = TestClient(studio.app)
        path = f"/workspace/projects/{studio.number}/picture"
        query = {"ref": f"isd://{studio.uuid}/artifact/{artifact}", "path": "f.svg"}

        def asked(credential: str) -> int:
            reply = client.get(path, params=query, headers=bearer(credential))
            return reply.status_code

        assert [asked(SERVICE), asked(DESKTOP)] == [200, 200]
        assert [asked(studio.token("s1")), asked(studio.token("s2"))] == [401, 401]
    finally:
        projects.close()


def test_pictures_have_two_places_of_their_own(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = Report(lab)
    report.put("a.png")
    figure, _ = lab.add("f.png", png())
    go = threading.Event()
    begun: list[None] = []
    read = figurefiles.read

    def slow(*args: Any) -> Any:
        begun.append(None)
        assert go.wait(20)
        return read(*args)

    monkeypatch.setattr(figurefiles, "read", slow)
    app = FastAPI()
    app.include_router(figures_router(lab.projects, lambda: Reader(PERSON)))
    base = f"/workspace/projects/{lab.number}"
    picture = (f"{base}/picture", {"ref": report.ref, "path": "a.png"})
    replies: list[int] = []
    with TestClient(app) as client:

        def one(path: str, query: dict[str, str]) -> None:
            replies.append(client.get(path, params=query).status_code)

        def asked(times: int, path: str, query: dict[str, str]) -> None:
            for _ in range(times):
                thread = threading.Thread(target=one, args=(path, query))
                threads.append(thread)
                thread.start()

        threads: list[threading.Thread] = []
        try:
            asked(3, *picture)
            until(lambda: len(begun) == 2)
            # a figure that someone opens does not wait behind them
            asked(3, f"{base}/figure", {"ref": figure})
            until(lambda: len(begun) == 4)
            time.sleep(0.3)  # for a third of either to begin, if it could
            assert len(begun) == 4
        finally:
            go.set()
            for thread in threads:
                thread.join(20)
    assert replies == [200] * 6
