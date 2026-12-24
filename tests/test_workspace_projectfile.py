"""The ``.isd/`` folder and project.json (ADR 0003, section 2)."""

import errno
import json
import os
import stat
from pathlib import Path
from typing import Any

import pytest

from isd_studio.workspace import projectfile
from isd_studio.workspace.projectfile import (
    ProjectFileError,
    create_layout,
    project_json,
    read_info,
    remove_leftovers,
    update_info,
    write_info,
)

UUID = "6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"
OTHER = "9a0b1c2d-3e4f-4a5b-8c6d-7e8f90a1b2c3"
INSTALLATION = "11111111-2222-4333-8444-555555555555"


def make(folder: Path, **keys: Any) -> projectfile.ProjectInfo:
    return write_info(
        folder, uuid=UUID, name="Alpha", installation=INSTALLATION, **keys
    )


def test_a_new_layout_has_a_gitignore_that_ignores_everything(tmp_path: Path) -> None:
    root = create_layout(tmp_path)
    assert root == tmp_path / ".isd"
    assert (root / ".gitignore").read_text() == "*\n"


def test_an_existing_gitignore_is_left_alone(tmp_path: Path) -> None:
    (tmp_path / ".isd").mkdir()
    (tmp_path / ".isd" / ".gitignore").write_text("custom\n")
    create_layout(tmp_path)
    assert (tmp_path / ".isd" / ".gitignore").read_text() == "custom\n"


def test_a_folder_without_the_file_has_no_info(tmp_path: Path) -> None:
    assert read_info(tmp_path) is None
    create_layout(tmp_path)
    assert read_info(tmp_path) is None


def test_the_first_write_is_read_back(tmp_path: Path) -> None:
    written = make(tmp_path, legacy_id=3)
    assert read_info(tmp_path) == written
    assert written.format == 1 and not written.newer
    assert (written.uuid, written.name, written.legacy_id) == (UUID, "Alpha", 3)
    assert written.copied_from is None and written.installation == INSTALLATION
    assert [
        p.name for p in (tmp_path / ".isd").iterdir() if p.name != ".gitignore"
    ] == ["project.json"]


def test_the_first_write_never_replaces_a_file(tmp_path: Path) -> None:
    make(tmp_path)
    before = project_json(tmp_path).read_bytes()
    with pytest.raises(ProjectFileError) as refused:
        write_info(tmp_path, uuid=OTHER, name="Beta", installation=INSTALLATION)
    assert refused.value.code == "identity_exists"
    assert project_json(tmp_path).read_bytes() == before


def test_a_change_sets_its_keys_and_keeps_every_other_key(tmp_path: Path) -> None:
    make(tmp_path)
    document = json.loads(project_json(tmp_path).read_text())
    document.update(
        layout={"panes": [1, 2, {"deep": [None, 1.5, "é"]}]}, note="from a newer Studio"
    )
    project_json(tmp_path).write_text(json.dumps(document))
    changed = update_info(tmp_path, name="Gamma", copied_from=OTHER)
    assert (changed.name, changed.copied_from) == ("Gamma", OTHER)
    after = json.loads(project_json(tmp_path).read_text())
    assert after == {**document, "name": "Gamma", "copied_from": OTHER}
    assert list(after) == list(document)  # the order of keys is kept too
    assert read_info(tmp_path) == changed


def test_a_folder_a_newer_studio_made_is_read_and_not_changed(tmp_path: Path) -> None:
    make(tmp_path)
    document = json.loads(project_json(tmp_path).read_text())
    document["format"] = 2
    project_json(tmp_path).write_text(json.dumps(document))
    info = read_info(tmp_path)
    assert info is not None and info.newer
    before = project_json(tmp_path).read_bytes()
    with pytest.raises(ProjectFileError) as refused:
        update_info(tmp_path, name="Gamma")
    assert refused.value.code == "identity_newer"
    assert project_json(tmp_path).read_bytes() == before


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"uuid": "6F1E2A40-3C5B-4D7E-8A19-0B2C4D6E8F10"}, "uuid"),
        ({"uuid": None}, "uuid"),
        ({"name": 7}, "name"),
        ({"format": "1"}, "format"),
        ({"format": 0}, "format"),
        ({"format": True}, "format"),
        ({"installation": None}, "installation"),
        ({"legacy_id": "3"}, "legacy_id"),
        ({"copied_from": "nope"}, "copied_from"),
    ],
)
def test_a_file_that_is_not_what_it_says_is_reported_and_left_alone(
    tmp_path: Path, change: dict[str, object], message: str
) -> None:
    make(tmp_path)
    document = {**json.loads(project_json(tmp_path).read_text()), **change}
    project_json(tmp_path).write_text(json.dumps(document))
    before = project_json(tmp_path).read_bytes()
    with pytest.raises(ProjectFileError) as refused:
        read_info(tmp_path)
    assert refused.value.code == "identity_damaged"
    assert message in (refused.value.detail or "")  # what was found, for the log
    with pytest.raises(ProjectFileError):
        update_info(tmp_path, name="Gamma")
    assert project_json(tmp_path).read_bytes() == before


@pytest.mark.parametrize("content", [b"", b"[]", b"{", b"\xff\xfe"])
def test_text_that_is_not_a_json_object_is_reported(
    tmp_path: Path, content: bytes
) -> None:
    create_layout(tmp_path)
    project_json(tmp_path).write_bytes(content)
    with pytest.raises(ProjectFileError):
        read_info(tmp_path)
    assert project_json(tmp_path).read_bytes() == content


def test_a_change_that_would_make_the_file_invalid_is_refused(tmp_path: Path) -> None:
    make(tmp_path)
    before = project_json(tmp_path).read_bytes()
    with pytest.raises(ProjectFileError) as refused:
        update_info(tmp_path, uuid="not-a-uuid")
    assert "uuid" in (refused.value.detail or "")
    assert project_json(tmp_path).read_bytes() == before


def test_a_crash_while_writing_leaves_the_old_file_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    make(tmp_path)
    before = project_json(tmp_path).read_bytes()

    def die(*args: object) -> None:
        raise KeyboardInterrupt

    monkeypatch.setattr(os, "replace", die)
    with pytest.raises(KeyboardInterrupt):
        update_info(tmp_path, name="Gamma")
    assert project_json(tmp_path).read_bytes() == before
    assert not list((tmp_path / ".isd").glob(".project-*.tmp"))


def test_the_temporary_file_a_hard_crash_leaves_is_removed(tmp_path: Path) -> None:
    make(tmp_path)
    leftover = tmp_path / ".isd" / ".project-0123456789abcdef.tmp"
    leftover.write_text("{")
    assert remove_leftovers(tmp_path) == [leftover]
    assert not leftover.exists() and read_info(tmp_path) is not None
    assert remove_leftovers(tmp_path) == []


@pytest.mark.skipif(os.name == "nt", reason="links need privileges on Windows")
def test_a_link_in_place_of_the_folder_or_the_file_is_refused(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    project = tmp_path / "project"
    project.mkdir()
    (project / ".isd").symlink_to(outside, target_is_directory=True)
    with pytest.raises(ProjectFileError) as refused:
        create_layout(project)
    assert refused.value.code == "isd_not_a_folder"
    with pytest.raises(ProjectFileError) as refused:
        write_info(project, uuid=UUID, name="A", installation=INSTALLATION)
    assert refused.value.code == "isd_not_a_folder"
    assert list(outside.iterdir()) == []
    other = tmp_path / "other"
    create_layout(other)
    real = tmp_path / "real.json"
    real.write_text("{}")
    project_json(other).symlink_to(real)
    with pytest.raises(ProjectFileError) as refused:
        read_info(other)
    assert "not a regular file" in (refused.value.detail or "")
    assert real.read_text() == "{}"


class FakeStatus:
    """Stands in for the ``os.lstat`` result of a Windows folder: nobody can run one here."""

    def __init__(
        self, *, attributes: int | None = None, tag: int | None = None
    ) -> None:
        self.st_mode = stat.S_IFDIR | 0o755  # a junction is a folder to ``S_ISLNK``
        if attributes is not None:
            self.st_file_attributes = attributes
        if tag is not None:
            self.st_reparse_tag = tag


# The names are Python's (``stat`` documents IO_REPARSE_TAG_SYMLINK, IO_REPARSE_TAG_MOUNT_POINT
# and IO_REPARSE_TAG_APPEXECLINK, and FILE_ATTRIBUTE_REPARSE_POINT); a Windows run gives the
# real values, and here they are only distinct numbers.
REPARSE = 0x400
SYMLINK_TAG, MOUNT_POINT_TAG, APPEXEC_TAG, CLOUD_TAG, WSL_LINK_TAG = (
    0xA000000C,
    0xA0000003,
    0x8000001B,
    0x9000001A,
    0xA000001D,
)


@pytest.fixture
def windows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(projectfile, "_WINDOWS", True)
    monkeypatch.setattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", REPARSE, raising=False)


@pytest.mark.parametrize(
    ("status", "refused"),
    [
        (FakeStatus(attributes=REPARSE, tag=MOUNT_POINT_TAG), True),  # a junction
        (FakeStatus(attributes=REPARSE, tag=SYMLINK_TAG), True),  # a link to a folder
        (FakeStatus(attributes=REPARSE, tag=WSL_LINK_TAG), True),  # a WSL link
        (FakeStatus(attributes=REPARSE, tag=0x2000FFFF), True),  # any name surrogate
        (FakeStatus(attributes=REPARSE, tag=CLOUD_TAG), False),  # a cloud placeholder
        (
            FakeStatus(attributes=REPARSE, tag=APPEXEC_TAG),
            False,
        ),  # another reparse point
        (FakeStatus(attributes=REPARSE), False),  # no tag to read
        (
            FakeStatus(attributes=0, tag=MOUNT_POINT_TAG),
            False,
        ),  # a tag without the flag
        (FakeStatus(), False),  # an ordinary folder
        (FakeStatus(attributes=REPARSE, tag=0x1FFFFFFF), False),  # no bit 29: any other
        (FakeStatus(attributes=REPARSE, tag=0xDFFFFFFF), False),  # every bit but 29
    ],
)
def test_on_windows_only_a_junction_or_a_link_is_not_a_folder_to_use(
    windows: None, status: FakeStatus, refused: bool
) -> None:
    """A cloud folder's placeholders are reparse points too: a project in one stays usable."""
    assert projectfile.is_link_or_junction(status) is refused  # type: ignore[arg-type]


def test_the_link_test_comes_first_whatever_the_platform_says_of_the_rest(
    windows: None,
) -> None:
    """``S_ISLNK`` is true for a link whether or not a reparse tag can be read."""
    link = FakeStatus()
    link.st_mode = stat.S_IFLNK | 0o777
    assert projectfile.is_link_or_junction(link) is True  # type: ignore[arg-type]


def test_a_name_surrogate_is_the_bit_that_lstat_itself_refuses() -> None:
    """Python opens a reparse point that is a name surrogate itself (3.8 on): the bit is 29,
    and the tags of the two kinds the code knew of have it."""
    assert projectfile._NAME_SURROGATE == 1 << 29 == 0x20000000
    for tag in (SYMLINK_TAG, MOUNT_POINT_TAG, WSL_LINK_TAG):
        assert tag & projectfile._NAME_SURROGATE
    for tag in (CLOUD_TAG, APPEXEC_TAG):
        assert not tag & projectfile._NAME_SURROGATE


def test_off_windows_a_reparse_point_means_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(projectfile, "_WINDOWS", False)
    junction = FakeStatus(attributes=REPARSE, tag=MOUNT_POINT_TAG)
    assert projectfile.is_link_or_junction(junction) is False  # type: ignore[arg-type]
    link = os.lstat(".")  # a real status: a folder, not a link
    assert projectfile.is_link_or_junction(link) is False


def test_a_junction_where_the_isd_folder_belongs_is_refused_by_the_writer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / ".isd").mkdir()  # a folder to ``S_ISDIR``, as a junction is
    monkeypatch.setattr(projectfile, "is_link_or_junction", lambda status: True)
    with pytest.raises(ProjectFileError) as refused:
        create_layout(tmp_path)
    assert refused.value.code == "isd_not_a_folder"
    with pytest.raises(ProjectFileError) as refused:
        write_info(tmp_path, uuid=UUID, name="A", installation=INSTALLATION)
    assert refused.value.code == "isd_not_a_folder"


def test_a_file_where_the_folder_should_be_is_refused(tmp_path: Path) -> None:
    (tmp_path / ".isd").write_text("not a folder")
    with pytest.raises(ProjectFileError) as refused:
        create_layout(tmp_path)
    assert refused.value.code == "isd_not_a_folder"
    assert (tmp_path / ".isd").read_text() == "not a folder"


def test_a_second_first_write_between_the_check_and_the_rename_is_not_overwritten(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    create_layout(tmp_path)
    real_fsync = os.fsync
    other = b'{"uuid": "the other writer won"}\n'

    def a_second_writer_gets_in(descriptor: int) -> None:
        real_fsync(descriptor)
        if not project_json(tmp_path).exists():  # after this writer's own check
            project_json(tmp_path).write_bytes(other)

    monkeypatch.setattr(os, "fsync", a_second_writer_gets_in)
    with pytest.raises(ProjectFileError) as refused:
        make(tmp_path)
    assert refused.value.code == "identity_exists"
    assert project_json(tmp_path).read_bytes() == other
    assert not list((tmp_path / ".isd").glob(".project-*.tmp"))


def test_a_file_system_without_hard_links_still_writes_the_first_file_exclusively(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def no_links(source: object, target: object) -> None:
        raise OSError(errno.ENOTSUP, "Operation not supported")

    monkeypatch.setattr(os, "link", no_links)
    info = make(tmp_path)
    assert read_info(tmp_path) == info
    assert not list((tmp_path / ".isd").glob(".project-*.tmp"))
    before = project_json(tmp_path).read_bytes()
    project_json(tmp_path).unlink()
    real_exists = Path.exists
    # The first-write check passes, then another writer creates the file.
    monkeypatch.setattr(
        Path,
        "exists",
        lambda self: False if self == project_json(tmp_path) else real_exists(self),
    )
    project_json(tmp_path).write_bytes(before)
    with pytest.raises(ProjectFileError) as refused:
        make(tmp_path)
    assert refused.value.code == "identity_exists"
    assert project_json(tmp_path).read_bytes() == before


def test_a_write_syncs_the_new_file_and_then_the_folder_that_names_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from durable_calls import recorded

    create_layout(tmp_path)
    root = tmp_path / ".isd"
    with recorded(monkeypatch) as first:
        make(tmp_path)
    after_first_write = project_json(tmp_path).stat()
    with recorded(monkeypatch) as second:
        update_info(tmp_path, name="Gamma")
    after_change = project_json(tmp_path).stat()
    folder = root.stat()
    for events, file, step in (
        (first, after_first_write, "link"),
        (second, after_change, "replace"),
    ):
        kinds = [(kind, ino) for kind, dev, ino in events if dev == folder.st_dev]
        assert ("file", file.st_ino) in kinds
        assert kinds.index(("folder", folder.st_ino)) > kinds.index((step, file.st_ino))


@pytest.mark.skipif(
    os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="needs an account that permissions apply to",
)
def test_an_isd_that_cannot_be_looked_into_is_a_project_file_error(
    tmp_path: Path,
) -> None:
    make(tmp_path)
    (tmp_path / ".isd").chmod(0o000)
    try:
        with pytest.raises(ProjectFileError) as refused:
            read_info(tmp_path)
        assert refused.value.code == "identity_unread"
    finally:
        (tmp_path / ".isd").chmod(0o755)
    assert read_info(tmp_path) is not None
