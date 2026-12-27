"""Opening a project: identity, owner and store (ADR 0003, section 2)."""

import errno
import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
import subprocess
import sys
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from isd_studio.workspace import lock as lock_module
from isd_studio.workspace import projects as project_module
from isd_studio.workspace import registry as registry_module
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.installation import installation_id
from isd_studio.workspace.lock import (
    IdentityLock,
    NotOwner,
    Owner,
    OwnerLock,
    read_owner,
)
from isd_studio.workspace.projectfile import (
    ProjectFileError,
    create_layout,
    project_json,
    read_info,
    write_info,
)
from isd_studio.workspace.projects import (
    ProjectError,
    ProjectMissing,
    Projects,
    ProjectTooNew,
    RegistryTooNew,
    folder_name,
    unique_folder,
)
from isd_studio.workspace.registry import (
    FolderTaken,
    Registry,
    RegistryBusy,
    RegistryError,
    RegistryReadOnly,
    UnknownProject,
)
from isd_studio.workspace.store import (
    NeedsMigration,
    ProjectStore,
    StoreReadOnly,
    peek,
)

STUDIO = {"kind": "studio"}


def no_hazard(folder: Path) -> list[Hazard]:
    return []


@pytest.fixture
def data_dir(tmp_path: Path) -> Path:
    return tmp_path / "data"


@pytest.fixture
def work(tmp_path: Path) -> Path:
    path = tmp_path / "work"
    path.mkdir()
    return path


@pytest.fixture
def projects(data_dir: Path) -> Iterator[Projects]:
    service = Projects(data_dir, port=4100, detector=no_hazard)
    yield service
    service.close()


def commit(project: project_module.Project, op: str = "files.changed") -> None:
    with project.store.transaction(STUDIO, op):
        pass


def tree_digest(folder: Path, *, skip: tuple[str, ...] = ()) -> dict[str, str]:
    """Every file under ``folder`` (links as links) with a digest of its content.

    ``skip`` names files, exactly, whose content may change (the lock's text, a store that
    its owner writes). They are still listed, so a name that appears next to one (a ``-wal``
    or a ``-shm``) or goes is a difference.
    """
    found = {}
    for path in sorted(folder.rglob("*")):
        relative = path.relative_to(folder).as_posix()
        if relative in skip:
            found[relative] = "skipped"
        elif path.is_symlink():
            found[relative] = f"link:{path.readlink()}"
        elif path.is_file():
            found[relative] = hashlib.sha256(path.read_bytes()).hexdigest()
        else:
            found[relative] = "dir"
    return found


def persons(tree: dict[str, str]) -> dict[str, str]:
    """A tree without ``.isd/``, which is Studio's and not the person's."""
    return {k: v for k, v in tree.items() if k != ".isd" and not k.startswith(".isd/")}


def person_files(folder: Path) -> Path:
    """Put some of the person's own files in a folder."""
    (folder / "analysis").mkdir(parents=True, exist_ok=True)
    (folder / "analysis" / "notes.md").write_text("# my notes\n", encoding="utf-8")
    (folder / "data.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    return folder


# Making and registering -------------------------------------------------------------------


def test_a_new_project_is_a_folder_with_a_store_and_a_registration(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    project = projects.create("Whale songs", work)
    assert project.folder == work.resolve() / "Whale songs"
    assert project.owner and project.read_only_reason is None
    assert project.events == ["created"] and project.warnings == []
    info = read_info(project.folder)
    assert info is not None
    assert (info.uuid, info.name, info.installation) == (
        project.uuid,
        "Whale songs",
        installation_id(data_dir),
    )
    assert info.legacy_id is None and info.copied_from is None
    assert (project.folder / ".isd" / ".gitignore").read_text() == "*\n"
    assert project.project_id == 1 and project.entry.lineage == project.store.lineage
    assert read_owner(project.folder) is not None
    assert [e.project_id for e in projects.entries()] == [1]
    with closing(sqlite3.connect(data_dir / "workspace.sqlite3")) as db:
        assert db.execute("SELECT id, name FROM projects").fetchall() == [
            (1, "Whale songs")
        ]


def test_a_second_project_of_the_same_name_gets_its_own_folder(
    projects: Projects, work: Path
) -> None:
    first = projects.create("Lab", work)
    second = projects.create("Lab", work)
    assert (first.folder.name, second.folder.name) == ("Lab", "Lab 2")
    assert (first.project_id, second.project_id) == (1, 2)


def test_an_existing_folder_is_registered_and_the_persons_files_are_not_touched(
    projects: Projects, work: Path
) -> None:
    folder = person_files(work / "thesis")
    before = tree_digest(folder)
    project = projects.open(folder)
    assert project.events == ["created"] and project.info.name == "thesis"
    assert persons(tree_digest(folder)) == before
    assert (folder / "data.csv").read_text() == "a,b\n1,2\n"
    projects.close()
    assert persons(tree_digest(folder)) == before


def test_a_folder_is_opened_once_and_keeps_its_identity_across_opens(
    projects: Projects, work: Path
) -> None:
    folder = person_files(work / "thesis")
    first = projects.open(folder)
    commit(first)
    assert projects.open(folder) is first and projects.get(first.project_id) is first
    uuid, lineage, project_id = first.uuid, first.entry.lineage, first.project_id
    projects.close()
    assert read_owner(folder) is None
    again = projects.open(folder)
    assert (again.uuid, again.entry.lineage, again.project_id) == (
        uuid,
        lineage,
        project_id,
    )
    assert again.events == [] and again.store.rev == 1 and again.entry.last_rev == 1


def test_closing_leaves_the_store_as_one_file_and_releases_the_lock(
    projects: Projects, work: Path
) -> None:
    project = projects.create("p", work)
    for _ in range(5):
        commit(project)
    projects.close()
    names = sorted(
        p.name for p in (project.folder / ".isd").iterdir() if "studio" in p.name
    )
    assert names == ["studio.sqlite3"]
    assert read_owner(project.folder) is None


def test_a_commit_is_followed_by_the_registry_after_it(
    projects: Projects, work: Path
) -> None:
    project = projects.create("p", work)
    assert projects.registry.entry(project.project_id).last_rev == 0  # type: ignore[union-attr]
    commit(project)
    commit(project)
    entry = projects.registry.entry(project.project_id)
    assert entry is not None and entry.last_rev == 2


def test_a_registry_that_is_behind_the_store_catches_up_without_a_new_lineage(
    projects: Projects, work: Path
) -> None:
    project = projects.create("p", work)
    commit(project)
    commit(project)
    lineage, project_id = project.entry.lineage, project.project_id
    projects.close()
    # A crash between the store's commit and the registry's note leaves the registry behind.
    projects.registry.set_lineage(project_id, lineage, 0)
    again = projects.open(project.folder)
    assert again.events == ["caught_up"]
    assert again.entry.lineage == lineage and again.entry.last_rev == 2


def test_a_folder_that_is_not_there_is_refused(projects: Projects, work: Path) -> None:
    with pytest.raises(ProjectError) as refused:
        projects.open(work / "missing")
    assert refused.value.code == "folder_gone"
    (work / "file").write_text("x")
    with pytest.raises(ProjectError) as refused:
        projects.open(work / "file")
    assert refused.value.code == "folder_is_a_file"
    assert projects.entries() == [] and not (work / "missing").exists()


@pytest.mark.parametrize("restarted", [False, True], ids=["running", "restarted"])
def test_a_new_project_does_not_take_the_name_of_one_whose_folder_is_gone(
    projects: Projects, data_dir: Path, work: Path, tmp_path: Path, restarted: bool
) -> None:
    """The list still has a project whose folder was moved or deleted. A new folder of its
    name would be taken for that project's: the person was handed the old project, empty."""
    first = projects.create("Alpha", work)
    number, folder = first.project_id, first.folder
    if restarted:
        projects.close()
    moved = tmp_path / "elsewhere"
    folder.rename(moved)
    later = Projects(data_dir, port=4100, detector=no_hazard) if restarted else projects
    again = later.create("Alpha", work)
    assert again.project_id != number and again.folder.name == "Alpha 2"
    assert not folder.exists(), "no .isd is left behind under the old name"
    with pytest.raises(ProjectMissing):
        later.get(number)
    assert later.open(moved).project_id == number
    if later is not projects:
        later.close()


def test_a_name_the_list_has_is_not_free_however_it_is_written(
    data_dir: Path, work: Path, tmp_path: Path
) -> None:
    """``alpha`` beside a listed ``Alpha`` is the same folder on macOS and Windows, and so
    is a name in the other Unicode form, and a path through a link. None of the listed
    folders is on the disk, so the disk says each name is free."""
    registry = Registry(data_dir)
    for number, name in enumerate(("Alpha", "Caf\u00e9")):
        registry.new_project(name, f"uuid-{number}", work / name, "lineage")
    spelled = ["alpha", "ALPHA", "Cafe\u0301", "CAF\u00c9", "Beta"]
    assert next(registry.free_folders(work, spelled)) == work / "Beta"
    link = tmp_path / "link"
    try:
        link.symlink_to(work, target_is_directory=True)
        (tmp_path / "pointer").parent.mkdir(exist_ok=True)
        registry.new_project("Delta", "uuid-2", tmp_path / "pointer", "lineage")
        (tmp_path / "pointer").symlink_to(work / "Delta", target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("this account may not make links")
    assert next(registry.free_folders(link, ["alpha", "Beta"])) == link / "Beta"
    assert next(registry.free_folders(work, ["Delta", "Beta"])) == work / "Beta"


def test_a_new_project_needs_a_parent_that_is_there(
    projects: Projects, work: Path
) -> None:
    (work / "file").write_text("x")
    for parent, code in (
        (work / "no" / "such", "parent_missing"),
        (work / "file", "folder_is_a_file"),
    ):
        with pytest.raises(ProjectError) as refused:
            projects.create("Thesis", parent)
        assert refused.value.code == code
    assert projects.entries() == [] and not (work / "no").exists()


@pytest.mark.skipif(
    os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="needs an account that permissions apply to",
)
def test_a_new_project_needs_a_parent_it_can_write(
    projects: Projects, work: Path
) -> None:
    parent = work / "locked"
    parent.mkdir()
    parent.chmod(0o555)
    try:
        with pytest.raises(ProjectError) as refused:
            projects.create("Thesis", parent)
    finally:
        parent.chmod(0o755)
    assert refused.value.code == "parent_not_writable"
    assert projects.entries() == [] and list(parent.iterdir()) == []


def test_a_project_json_that_cannot_be_read_is_refused_and_left_alone(
    projects: Projects, work: Path
) -> None:
    folder = work / "broken"
    (folder / ".isd").mkdir(parents=True)
    project_json(folder).write_text("{ this is not json")
    before = tree_digest(folder)
    with pytest.raises(ProjectError) as refused:
        projects.open(folder)
    assert refused.value.code == "setup_unfinished"
    assert tree_digest(folder) == before and projects.entries() == []


def test_an_isd_that_is_a_link_is_refused_and_nothing_is_written_through_it(
    projects: Projects, work: Path
) -> None:
    elsewhere = work / "elsewhere"
    elsewhere.mkdir()
    folder = work / "linked"
    folder.mkdir()
    (folder / ".isd").symlink_to(elsewhere, target_is_directory=True)
    with pytest.raises(ProjectError) as refused:
        projects.open(folder)
    assert refused.value.code == "isd_not_a_folder"
    assert list(elsewhere.iterdir()) == []


def test_project_names_become_safe_folder_names(work: Path, data_dir: Path) -> None:
    assert folder_name("Whale songs") == "Whale songs"
    assert folder_name("a/b\\c:d*e?") == "a-b-c-d-e-"
    assert folder_name("  .hidden. ") == "hidden"
    assert folder_name("CON") == "Project" and folder_name("lpt1.txt") == "Project"
    assert folder_name("///") == "-" and folder_name("") == "Project"
    assert folder_name("é" * 200) == "é" * 80
    first, second = (
        unique_folder(work, "x", Registry(data_dir)),
        unique_folder(work, "x", Registry(data_dir)),
    )
    assert (first.name, second.name) == ("x", "x 2") and second.is_dir()


def test_a_folder_name_fits_in_the_bytes_a_linux_file_system_allows(
    work: Path, data_dir: Path
) -> None:
    """ext4, XFS and Btrfs take 255 bytes in a name; 80 four-byte characters are 320."""
    four_bytes = "\U0001f9ec" * 80  # a DNA emoji
    assert len(four_bytes.encode()) == 320
    name = folder_name(four_bytes)
    assert name == "\U0001f9ec" * 50 and len(name.encode()) == 200
    cjk = folder_name("\u8c03" * 80)  # three bytes each: 240
    assert cjk == "\u8c03" * 66 and len(cjk.encode()) == 198
    mixed = folder_name("a" * 79 + "\U0001f9ec" * 10)  # cut inside the emoji's budget
    assert mixed.encode().decode() == mixed and len(mixed.encode()) <= 200
    assert (
        folder_name("\u00e9" * 200) == "\u00e9" * 80
    )  # 160 bytes: the 80 characters rule
    first, second = (
        unique_folder(work, four_bytes, Registry(data_dir)),
        unique_folder(work, four_bytes, Registry(data_dir)),
    )
    assert second.name == name + " 2" and len(second.name.encode()) <= 255
    assert first.is_dir() and second.is_dir()


def test_a_name_with_nothing_to_see_is_blank(work: Path, data_dir: Path) -> None:
    for invisible in ("\u200b", "\u200b\u200d\ufeff", " \t\u00a0", "\u2028", "\x7f"):
        assert folder_name(invisible) == "Project"
        assert unique_folder(work, invisible, Registry(data_dir)).name.startswith(
            "Project"
        )
    assert folder_name("\u200bA") == "\u200bA"  # a name with something to see is kept


def test_a_name_that_is_nothing_to_see_once_it_is_cut_is_blank(
    work: Path, data_dir: Path
) -> None:
    """``_visible`` is asked of the text that is left: a dot, or dots and a space, in front
    of a character that cannot be seen leave a folder that cannot be seen."""
    for name in (
        "\u200b.",
        "....\u200b",
        "\u200b.",
        ". \u200b",
        ". \u200b ",
        "..\u200b.. ",
    ):
        assert folder_name(name) == "Project", repr(name)
        assert unique_folder(work, name, Registry(data_dir)).name.startswith("Project")
    assert folder_name(".\u200bA") == "\u200bA"  # something to see after the dot stays
    woman_scientist = "\U0001f469\u200d\U0001f52c"
    cut = folder_name(
        woman_scientist * 20
    )  # a cut may split the sequence: it is not kept whole
    assert cut and len(cut.encode()) <= 200


# Identity ---------------------------------------------------------------------------------


def test_a_moved_folder_keeps_its_project(projects: Projects, work: Path) -> None:
    project = projects.create("lab", work)
    commit(project)
    uuid, project_id, lineage = project.uuid, project.project_id, project.entry.lineage
    projects.close()
    moved = work / "elsewhere"
    project.folder.rename(moved)
    (work / "lab").mkdir()  # a new, empty folder where it used to be
    again = projects.open(moved)
    assert again.events == ["moved"]
    assert (again.uuid, again.project_id, again.entry.lineage) == (
        uuid,
        project_id,
        lineage,
    )
    assert again.entry.folder == moved.resolve() and len(projects.entries()) == 1


def test_a_copy_of_a_project_is_a_new_project(projects: Projects, work: Path) -> None:
    original = projects.create("lab", work)
    commit(original)
    commit(original)
    projects.close()
    copy_folder = work / "lab copy"
    shutil.copytree(original.folder, copy_folder)
    before = tree_digest(original.folder)
    copy = projects.open(copy_folder)
    assert copy.events == ["copied"]
    assert copy.uuid != original.uuid and copy.project_id != original.project_id
    assert copy.entry.lineage != original.entry.lineage
    assert copy.info.copied_from == original.uuid and copy.info.legacy_id is None
    assert copy.store.rev == 2 and copy.entry.last_rev == 2  # its history came with it
    assert copy.store.lineage == copy.entry.lineage
    assert tree_digest(original.folder) == before  # the original is untouched
    # and the original is still the original, with its own lineage
    projects.close()
    again = projects.open(original.folder)
    assert again.events == [] and again.uuid == original.uuid
    assert again.project_id == original.project_id
    assert again.entry.lineage == original.entry.lineage


def test_two_copies_of_one_folder_are_two_projects(
    projects: Projects, work: Path
) -> None:
    original = projects.create("lab", work)
    projects.close()
    for name in ("one", "two"):
        shutil.copytree(original.folder, work / name)
    one, two = projects.open(work / "one"), projects.open(work / "two")
    assert len({original.uuid, one.uuid, two.uuid}) == 3
    assert len({original.project_id, one.project_id, two.project_id}) == 3
    assert len({original.entry.lineage, one.entry.lineage, two.entry.lineage}) == 3
    assert one.info.copied_from == original.uuid == two.info.copied_from


def test_an_interrupted_copy_is_finished_by_the_next_open(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = projects.create("lab", work)
    commit(original)
    projects.close()
    copy_folder = work / "copy"
    shutil.copytree(original.folder, copy_folder)

    real = Registry.new_project

    def die(self: Registry, *args: object, **kwargs: object) -> None:
        raise OSError("the process died here")

    monkeypatch.setattr(Registry, "new_project", die)
    with pytest.raises(OSError, match="died"):
        projects.open(copy_folder)
    # On disk now: the copy has a new lineage and a new UUID, and the registry has not heard.
    info = read_info(copy_folder)
    assert info is not None and info.uuid != original.uuid
    assert info.copied_from == original.uuid
    assert read_owner(copy_folder) is None  # the lock is not kept
    assert len(projects.entries()) == 1
    monkeypatch.setattr(Registry, "new_project", real)

    again = projects.open(copy_folder)
    assert again.uuid == info.uuid and again.events == ["registered"]
    assert again.info.copied_from == original.uuid
    assert again.entry.lineage != original.entry.lineage and again.store.rev == 1
    assert len(projects.entries()) == 2


def test_a_restored_isd_starts_a_new_lineage(projects: Projects, work: Path) -> None:
    project = projects.create("lab", work)
    commit(project)
    projects.close()
    backup = work / "backup"
    shutil.copytree(project.folder / ".isd", backup)  # the person's backup, at rev 1
    again = projects.open(project.folder)
    commit(again)
    commit(again)
    commit(again)
    old_lineage = again.entry.lineage
    projects.close()
    shutil.rmtree(project.folder / ".isd")
    shutil.copytree(
        backup, project.folder / ".isd"
    )  # restored: rev 1, the registry saw 4
    restored = projects.open(project.folder)
    assert restored.events == ["restored"]
    assert restored.entry.lineage != old_lineage
    assert restored.store.lineage == restored.entry.lineage
    assert restored.store.rev == 1 and restored.entry.last_rev == 1
    assert (restored.uuid, restored.project_id) == (again.uuid, again.project_id)
    commit(restored)  # it goes on in the new lineage
    assert projects.registry.entry(restored.project_id).last_rev == 2  # type: ignore[union-attr]
    assert restored.store.revisions()[-1].version.endswith(restored.entry.lineage)


def test_a_store_that_was_deleted_starts_a_new_lineage(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    commit(project)
    lineage = project.entry.lineage
    projects.close()
    for path in (project.folder / ".isd").glob("studio.sqlite3*"):
        path.unlink()
    again = projects.open(project.folder)
    assert again.events == ["restored"] and again.entry.lineage != lineage
    assert again.store.rev == 0 and again.entry.last_rev == 0


def test_an_interrupted_restore_is_repeated(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = projects.create("lab", work)
    commit(project)
    commit(project)
    lineage = project.entry.lineage
    projects.close()
    for path in (project.folder / ".isd").glob("studio.sqlite3*"):
        path.unlink()

    def die(self: Registry, *args: object) -> None:
        raise OSError("the process died here")

    monkeypatch.setattr(Registry, "set_lineage", die)
    with pytest.raises(OSError, match="died"):
        projects.open(project.folder)
    monkeypatch.undo()
    # The store has a fresh lineage that the registry never heard of. It was never handed
    # out, so it is followed as it is, and the lineage the registry left is remembered.
    again = projects.open(project.folder)
    assert again.events == ["followed"]
    assert again.entry.lineage == again.store.lineage != lineage
    assert projects.registry.followed(again.project_id, lineage)


def test_a_folder_from_another_installation_keeps_its_uuid_and_gets_a_new_integer(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    other = Projects(tmp_path / "other-data", detector=no_hazard)
    foreign = other.create("shared", work)
    commit(foreign)
    other.close()
    # Its legacy_id is some other installation's integer and means nothing here.
    from isd_studio.workspace.projectfile import update_info

    update_info(foreign.folder, legacy_id=7)
    mine = projects.create("mine", work)  # takes the integer 1
    opened = projects.open(foreign.folder)
    assert opened.events == ["registered"]
    assert opened.uuid == foreign.uuid and opened.project_id == mine.project_id + 1
    assert opened.info.legacy_id == 7  # recorded as it was, and ignored
    assert opened.entry.lineage == foreign.entry.lineage  # accepted as it is
    assert opened.entry.last_rev == 1 and opened.store.rev == 1


def test_a_registration_that_was_lost_is_made_again_under_the_integer_v1_gave(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    from isd_studio.workspace.projectfile import update_info, write_info

    registry = Registry(data_dir)
    registry.entries()  # makes the v1 tables
    with closing(
        sqlite3.connect(data_dir / "workspace.sqlite3", isolation_level=None)
    ) as db:
        db.execute("INSERT INTO projects(id, name) VALUES (5, 'from v1')")
    folder = person_files(work / "migrated")
    write_info(
        folder,
        uuid="0e5c6b0a-2d7d-4f0b-9a3e-5d6f7a8b9c0d",
        name="from v1",
        installation=installation_id(data_dir),
        legacy_id=5,
    )
    opened = projects.open(folder)
    assert opened.events == ["registered"] and opened.project_id == 5
    assert opened.uuid == "0e5c6b0a-2d7d-4f0b-9a3e-5d6f7a8b9c0d"
    # and where that integer is already taken by another project, a new one is issued
    other = work / "other"
    write_info(
        other,
        uuid="1f6d7c1b-3e8e-4a1c-8b4f-6e7a8b9c0d1e",
        name="x",
        installation=installation_id(data_dir),
        legacy_id=5,
    )
    taken = projects.open(other)
    assert taken.project_id == 6
    assert update_info(other, name="x").legacy_id == 5


def test_a_forgotten_project_comes_back_under_the_same_integer(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    project = person_files(work / "lab")
    opened = projects.open(project)
    commit(opened)
    project_id, uuid = opened.project_id, opened.uuid
    projects.close()
    before = tree_digest(project)
    entry = projects.forget(project_id)
    assert entry.forgotten and projects.entries() == []
    assert tree_digest(project) == before  # the folder is not touched
    with closing(sqlite3.connect(data_dir / "workspace.sqlite3")) as db:
        assert db.execute("SELECT COUNT(*) FROM projects").fetchone()[0] == 1
    with pytest.raises(UnknownProject):
        projects.get(project_id)
    back = projects.open(project)
    assert back.events == ["reregistered"]
    assert (back.project_id, back.uuid) == (project_id, uuid)
    assert back.entry.lineage == opened.entry.lineage


def test_forgetting_closes_the_project_here(projects: Projects, work: Path) -> None:
    project = projects.create("lab", work)
    projects.forget(project.project_id)
    assert read_owner(project.folder) is None
    assert project.store.read_only_reason == "closed"


def test_a_folder_registered_as_another_project_is_refused(
    projects: Projects, work: Path
) -> None:
    first = projects.create("one", work)
    second = projects.create("two", work)
    projects.close()
    # project.json of "two" replaced by the one of "one": two UUIDs claim one folder
    shutil.copyfile(project_json(first.folder), project_json(second.folder))
    before = tree_digest(second.folder)
    with pytest.raises(ProjectError) as refused:
        projects.open(second.folder)
    assert refused.value.code == "other_project_here"
    assert tree_digest(second.folder) == before


def test_a_project_json_the_person_deleted_is_made_again_from_the_registry(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    uuid = project.uuid
    projects.close()
    project_json(project.folder).unlink()
    again = projects.open(project.folder)
    assert again.uuid == uuid and again.info.name == "lab" and again.events == []


def test_locating_a_moved_folder(projects: Projects, work: Path) -> None:
    project = projects.create("lab", work)
    projects.close()
    moved = work / "moved"
    project.folder.rename(moved)
    with pytest.raises(ProjectMissing) as missing:
        projects.get(project.project_id)
    assert missing.value.entry.project_id == project.project_id
    entry = projects.locate(project.project_id, moved)
    assert entry.folder == moved.resolve()
    assert projects.get(project.project_id).events == []  # a locate, not a move at open


def test_locating_a_folder_that_is_another_project_changes_nothing(
    projects: Projects, work: Path
) -> None:
    one = projects.create("one", work)
    two = projects.create("two", work)
    projects.close()
    with pytest.raises(ProjectError) as refused:
        projects.locate(one.project_id, two.folder)
    assert refused.value.code == "wrong_folder"
    with pytest.raises(ProjectError) as refused:
        projects.locate(one.project_id, work)
    assert refused.value.code == "wrong_folder"
    with pytest.raises(UnknownProject):
        projects.locate(99, one.folder)
    entry = projects.registry.entry(one.project_id)
    assert entry is not None and entry.folder == one.folder


def test_a_folder_cannot_be_located_where_another_project_is_registered(
    projects: Projects, work: Path
) -> None:
    one = projects.create("one", work)
    two = projects.create("two", work)
    projects.close()
    # two's folder now says it holds project "one": two is registered there
    shutil.copyfile(project_json(one.folder), project_json(two.folder))
    one.folder.rename(work / "one, moved away")  # or it would not have moved at all
    with pytest.raises(FolderTaken):
        projects.locate(one.project_id, two.folder)
    entry = projects.registry.entry(one.project_id)
    assert entry is not None and entry.folder == one.folder and not entry.forgotten


def test_renaming_changes_project_json_and_the_registry_and_keeps_unknown_keys(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    document = json.loads(project_json(project.folder).read_text())
    document["from_the_future"] = {"keep": ["me"]}
    project_json(project.folder).write_text(json.dumps(document))
    renamed = projects.rename(project.project_id, "  The lab  ")
    assert renamed.entry.name == "The lab" and renamed.info.name == "The lab"
    after = json.loads(project_json(project.folder).read_text())
    assert after["name"] == "The lab" and after["from_the_future"] == {"keep": ["me"]}
    assert projects.registry.entry(project.project_id).name == "The lab"  # type: ignore[union-attr]
    with pytest.raises(ValueError, match="required"):
        projects.rename(project.project_id, "  ")
    assert projects.get(project.project_id).info.name == "The lab"


def test_a_name_the_person_edited_in_project_json_reaches_the_registry(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    projects.close()
    document = json.loads(project_json(project.folder).read_text())
    document["name"] = "Edited by hand"
    project_json(project.folder).write_text(json.dumps(document))
    again = projects.open(project.folder)
    assert again.entry.name == "Edited by hand"


# Warnings ---------------------------------------------------------------------------------


def test_a_cloud_synced_folder_is_warned_about_once_per_project(
    data_dir: Path, work: Path, caplog: pytest.LogCaptureFixture
) -> None:
    cloud = [Hazard("cloud", "Dropbox")]
    service = Projects(data_dir, detector=lambda folder: cloud)
    with caplog.at_level(logging.WARNING, logger=project_module.__name__):
        first = service.create("lab", work)
    assert first.hazards == cloud and len(first.warnings) == 1
    assert "Dropbox" in first.warnings[0] and "Dropbox" in caplog.text
    assert first.entry.hazard_warned is False  # the snapshot from before it was marked
    assert service.registry.entry(first.project_id).hazard_warned is True  # type: ignore[union-attr]
    service.close()
    second = service.open(first.folder)
    assert second.hazards == cloud and second.warnings == []  # said once
    assert (
        second.store.journal_mode == "wal"
    )  # a sync client is not a network file system
    service.close()


def test_a_network_folder_gets_a_rollback_journal(data_dir: Path, work: Path) -> None:
    service = Projects(data_dir, detector=lambda folder: [Hazard("network", "nfs4")])
    project = service.create("lab", work)
    assert (
        project.store.journal_mode == "delete" and "one computer" in project.warnings[0]
    )
    commit(project)
    assert not (project.folder / ".isd" / "studio.sqlite3-wal").exists()
    service.close()


# Newer folders ----------------------------------------------------------------------------


def edit_project_json(folder: Path, **keys: object) -> None:
    document = json.loads(project_json(folder).read_text())
    document.update(keys)
    project_json(folder).write_text(json.dumps(document, indent=2))


def test_a_folder_a_newer_studio_made_is_read_and_never_written(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    commit(project)
    projects.close()
    edit_project_json(project.folder, format=2, sub_projects=["x"])
    before = tree_digest(project.folder, skip=(".isd/lock",))
    again = projects.open(project.folder)
    assert not again.owner and again.read_only_reason == "newer" and again.lock is None
    assert [warning.code for warning in again.warnings] == ["newer"]
    assert again.why_read_only() == again.warnings[0]
    assert again.store.rev == 1 and again.events == []
    # Every file, the store's bytes included, and no name beside it: a read made no -wal.
    assert tree_digest(project.folder, skip=(".isd/lock",)) == before
    with pytest.raises(ProjectError) as refused:
        projects.rename(project.project_id, "x")
    assert refused.value.code == "newer"
    assert json.loads(project_json(project.folder).read_text())["sub_projects"] == ["x"]


def test_a_newer_folder_that_is_not_registered_is_not_registered(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    other = Projects(tmp_path / "other", detector=no_hazard)
    foreign = other.create("lab", work)
    other.close()
    edit_project_json(foreign.folder, format=2)
    before = tree_digest(foreign.folder)
    with pytest.raises(ProjectTooNew):
        projects.open(foreign.folder)
    assert tree_digest(foreign.folder) == before and projects.entries() == []


def test_a_store_a_newer_studio_made_opens_read_only_and_is_not_changed(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    commit(project)
    projects.close()
    with closing(sqlite3.connect(project.folder / ".isd" / "studio.sqlite3")) as db, db:
        db.execute("PRAGMA user_version = 9")
        db.execute("UPDATE meta SET value = '9' WHERE key = 'writers_from'")
    before = hashlib.sha256(
        (project.folder / ".isd" / "studio.sqlite3").read_bytes()
    ).digest()
    again = projects.open(project.folder)
    assert not again.owner and again.read_only_reason == "newer" and again.lock is None
    assert [warning.code for warning in again.warnings] == ["newer"]
    assert again.why_read_only() == again.warnings[0]
    assert again.store.rev == 1 and again.events == []  # nothing was reconciled
    assert read_owner(project.folder) is None  # and the project is not held
    newer = OwnerLock(project.folder)  # a newer Studio on this computer may own it
    newer.acquire(port=4300)
    newer.release()
    projects.close()
    after = hashlib.sha256(
        (project.folder / ".isd" / "studio.sqlite3").read_bytes()
    ).digest()
    assert after == before


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
def test_a_lock_file_shared_with_another_copy_is_refused_and_says_what_to_do(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    """A snapshot whose ``.isd/lock`` is a link to the original's shares that file with the
    original folder. It is neither "owned by another Studio" nor a read-only open without
    a reason: the person is told which file, why, and what to do. (The store and
    ``project.json`` are copies: when they are shared too, the folder is another case.)"""
    made = projects.create("lab", work)
    projects.close()
    snapshot = tmp_path / "snapshot"
    shutil.copytree(made.folder, snapshot)
    lock_file = snapshot / ".isd" / "lock"
    lock_file.unlink()
    os.link(made.folder / ".isd" / "lock", lock_file)  # the one file the copy shares
    assert lock_file.stat().st_nlink == 2
    before = tree_digest(snapshot)
    with pytest.raises(ProjectError) as refused:
        projects.open(snapshot)
    assert not isinstance(refused.value, NotOwner)
    assert refused.value.code == "lock_shared" and refused.value.folder == snapshot
    assert "Delete .isd/lock in this folder, and open it again" in str(refused.value)
    assert tree_digest(snapshot) == before  # nothing written, nothing made
    # The original shares the file as much as the snapshot does, and is refused the same
    # way until one of the two names goes: the message is right for either folder.
    with pytest.raises(ProjectError) as refused:
        projects.open(made.folder)
    assert refused.value.code == "lock_shared"
    lock_file.unlink()  # what the message says
    assert (
        made.folder / ".isd" / "lock"
    ).stat().st_nlink == 1  # the original is its own
    opened = projects.open(snapshot)
    assert opened.owner and "copied" in opened.events  # it opens now, as the copy it is
    projects.close()


def link_into(copy: Path, original: Path, *names: str) -> None:
    """Replace files of ``copy``'s ``.isd/`` by hard links to those of ``original``."""
    for name in names:
        target = copy / ".isd" / name
        target.unlink(missing_ok=True)
        try:
            os.link(original / ".isd" / name, target)
        except OSError as exc:
            pytest.skip(f"hard links are not available here: {exc}")


def a_closed_project_and_its_copy(
    projects: Projects, work: Path, tmp_path: Path
) -> tuple[Path, Path]:
    made = projects.create("lab", work)
    commit(made)
    folder = made.folder
    projects.close()
    copy = tmp_path / "copy"
    shutil.copytree(folder, copy)  # real copies of every file
    return folder, copy


def refused_as_shared(refused: pytest.ExceptionInfo[ProjectError]) -> str:
    message = str(refused.value)
    assert refused.value.code == "shared_files"
    assert "hard links" in message and "copy it back under its old name" in message
    assert not re.search(r"delet|remov|erase", message, re.IGNORECASE)  # of nothing
    return refused.value.detail or ""


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
def test_a_folder_copied_with_hard_links_is_refused_and_told_to_make_a_real_copy(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    """The reviewer followed "delete .isd/lock" in such a copy and wrote three revisions
    into the original's store: the two names are one file."""
    made = projects.create("lab", work)
    commit(made)
    projects.close()
    copy = tmp_path / "Thesis copy"
    shutil.copytree(made.folder, copy, copy_function=os.link)  # as cp -al does
    assert (copy / ".isd" / "studio.sqlite3").stat().st_nlink == 2
    assert (copy / ".isd" / "project.json").stat().st_nlink == 2
    assert (copy / ".isd" / "lock").stat().st_nlink == 2  # the lock too
    before = (tree_digest(copy), os.stat(copy / ".isd" / "studio.sqlite3").st_mtime_ns)
    for folder in (copy, made.folder):  # the original shares as much as the copy
        with pytest.raises(ProjectError) as refused:
            projects.open(folder)
        found = refused_as_shared(refused)
        assert ".isd/studio.sqlite3" in found  # what it met
        assert "lock" not in str(refused.value)  # not what the person is to do about
    after = (tree_digest(copy), os.stat(copy / ".isd" / "studio.sqlite3").st_mtime_ns)
    assert after == before  # nothing written in either
    assert [e.project_id for e in projects.entries()] == [1]  # nothing registered
    # What the message says to do works: a real copy opens, as the copy it is.
    real = tmp_path / "real copy"
    shutil.copytree(made.folder, real)
    opened = projects.open(real)
    assert opened.owner and "copied" in opened.events
    projects.close()


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
@pytest.mark.parametrize(
    ("shared", "listed"),
    [
        (("studio.sqlite3",), ".isd/studio.sqlite3"),
        (("project.json",), ".isd/project.json"),
        (("project.json", "lock"), ".isd/project.json"),
    ],
)
def test_a_folder_that_shares_only_its_store_or_its_project_json_is_refused_too(
    projects: Projects, work: Path, tmp_path: Path, shared: tuple[str, ...], listed: str
) -> None:
    original, copy = a_closed_project_and_its_copy(projects, work, tmp_path)
    link_into(copy, original, *shared)
    before = tree_digest(copy)
    with pytest.raises(ProjectError) as refused:
        projects.open(copy)
    assert listed in refused_as_shared(refused)
    assert tree_digest(copy) == before  # the lock's text included
    if "lock" not in shared:  # (a shared lock file cannot be read, nor can it be held)
        assert read_owner(copy) is None  # and no lock is kept
    assert projects.entries() == [] or all(e.folder != copy for e in projects.entries())


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
def test_a_store_with_other_names_is_refused_before_the_lock_is_taken(
    projects: Projects,
    work: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    original, copy = a_closed_project_and_its_copy(projects, work, tmp_path)
    link_into(copy, original, "studio.sqlite3")
    taken: list[Path] = []
    real = OwnerLock.acquire

    def watch(self: OwnerLock, *, port: int | None = None) -> None:
        taken.append(self.folder)
        real(self, port=port)

    monkeypatch.setattr(OwnerLock, "acquire", watch)
    with pytest.raises(ProjectError):
        projects.open(copy)
    assert taken == []  # not even to write the owner's text into the lock file


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
def test_a_reader_of_a_store_with_other_names_is_refused_the_same_way(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    """Another service owns the project, so this one only reads: a read through a name
    that has another name is the store's own refusal, said as the folder's."""
    original, copy = a_closed_project_and_its_copy(projects, work, tmp_path)
    projects.open(copy)  # registered here, as the copy it is
    projects.close()
    link_into(copy, original, "studio.sqlite3")
    holder = OwnerLock(copy)
    holder.acquire(port=4300)
    try:
        with pytest.raises(ProjectError) as refused:
            projects.open(copy)
        refused_as_shared(refused)
    finally:
        holder.release()


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
def test_a_lock_file_alone_with_other_names_keeps_its_own_advice_and_names_the_holder(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    original, copy = a_closed_project_and_its_copy(projects, work, tmp_path)
    (copy / ".isd" / "lock").unlink(missing_ok=True)
    holder = OwnerLock(original)
    holder.acquire(port=4301)  # a Studio holds the original, and the lock is shared
    try:
        link_into(copy, original, "lock")
        with pytest.raises(ProjectError) as refused:
            projects.open(copy)
        message = str(refused.value)
        assert refused.value.code == "lock_shared_held"
        assert f"process {os.getpid()}" in message
        assert "close the project there, then delete .isd/lock" in message
    finally:
        holder.release()


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
def test_the_second_name_a_first_project_json_has_for_a_moment_is_not_a_shared_file(
    projects: Projects, work: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A first ``project.json`` is a link to a temporary file until that is removed, so it
    has two names while another Studio creates the project. The check that counts it is made
    only by the one that holds the lock and has removed the leftovers, and where no one can
    hold it; a reader does not count it. Here a second service opens the folder in that
    very moment."""
    from isd_studio.workspace import projectfile

    other = Projects(tmp_path / "other-data", port=4200, detector=no_hazard)
    seen: list[str] = []
    real_unlink = Path.unlink

    def unlink_then_look(self: Path, missing_ok: bool = False) -> None:
        if self.name.startswith(".project-") and not seen:
            assert (self.parent / "project.json").stat().st_nlink == 2  # the moment
            seen.append("moment")
            try:
                other.open(self.parent.parent)
            except (ProjectError, NotOwner) as exc:
                seen.append(exc.code)
        real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", unlink_then_look)
    try:
        project = projects.create("lab", work)
    finally:
        monkeypatch.undo()
        other.close()
    assert seen[0] == "moment" and len(seen) == 2  # the second service was refused...
    assert seen[1] == "add_open_elsewhere"  # ...for the reason it should be
    assert (
        project.owner
        and (project.folder / ".isd" / "project.json").stat().st_nlink == 1
    )
    assert projectfile.leftover_names(project.folder) == []


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
@pytest.mark.parametrize("lock_shared", [False, True])
def test_a_temporary_name_a_killed_writer_left_is_not_another_copy(
    projects: Projects, work: Path, tmp_path: Path, lock_shared: bool
) -> None:
    """Killed between the link and the removal, a writer leaves ``project.json`` with two
    names for good. The owner removes the leftover before it counts; where it cannot take
    the lock it does not count the leftover as a copy."""
    original, copy = a_closed_project_and_its_copy(projects, work, tmp_path)
    leftover = copy / ".isd" / ".project-0123456789abcdef.tmp"
    os.link(copy / ".isd" / "project.json", leftover)
    assert (copy / ".isd" / "project.json").stat().st_nlink == 2
    if lock_shared:
        link_into(copy, original, "lock")
        (original / ".isd" / "lock").touch()
        with pytest.raises(ProjectError) as refused:
            projects.open(copy)
        assert refused.value.code == "lock_shared"
        assert leftover.exists()  # the lock was not taken, so nothing was removed
    else:
        opened = projects.open(copy)
        assert opened.owner and "copied" in opened.events
        assert not leftover.exists()  # removed under the lock, then counted
        assert (copy / ".isd" / "project.json").stat().st_nlink == 1


@pytest.mark.skipif(not hasattr(os, "link"), reason="needs hard links")
def test_a_reader_does_not_count_the_names_of_project_json(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    """Reading is safe through any number of names, and while another Studio creates the
    project the count is two for a moment: only an owner or a folder whose lock is refused
    looks at it."""
    _original, copy = a_closed_project_and_its_copy(projects, work, tmp_path)
    projects.open(copy)
    projects.close()
    holder = OwnerLock(copy)
    holder.acquire(port=4302)
    other_name = tmp_path / "another-name.json"
    try:
        os.link(copy / ".isd" / "project.json", other_name)
        opened = projects.open(copy)
        assert not opened.owner and opened.owner_info is not None
        assert opened.read_only_reason == "not_owner"
    finally:
        holder.release()


def test_a_project_json_that_cannot_be_read_says_what_to_do_by_what_is_beside_it(
    projects: Projects, work: Path
) -> None:
    """Where there are no hard links the first ``project.json`` is written in place, and a
    crash leaves half of it. Deleting it is right when no store is beside it (the folder
    never became a project) and wrong when one is."""
    never = work / "never"
    never.mkdir()
    create_layout(never)
    project_json(never).write_text('{"uuid": "6f1e2a40-3c5b-4d7e-8a1', encoding="utf-8")
    before = tree_digest(never)
    with pytest.raises(ProjectError) as refused:
        projects.open(never)
    assert refused.value.code == "setup_unfinished"
    assert "Delete the hidden .isd folder" in str(refused.value)
    assert "open the folder again" in str(refused.value)
    assert tree_digest(never) == before
    made = projects.create("lab", work)
    projects.close()
    good = project_json(made.folder).read_text(encoding="utf-8")
    project_json(made.folder).write_text(good[:20], encoding="utf-8")
    before = tree_digest(made.folder)
    asks: list[Callable[[], object]] = [
        lambda: projects.open(made.folder),
        lambda: projects.get(made.project_id),
    ]
    for ask in asks:
        with pytest.raises(ProjectError) as refused:
            ask()
        message = str(refused.value)
        assert refused.value.code == "identity_damaged_listed"
        assert "Restore that file from a backup" in message
        assert "delete that one file and open the folder again" in message
        assert "Delete the hidden" not in message
    assert tree_digest(made.folder) == before
    project_json(made.folder).write_text(good, encoding="utf-8")  # the backup
    assert projects.open(made.folder).owner


def test_another_project_at_a_listed_folder_is_not_to_lose_its_project_json(
    projects: Projects, work: Path
) -> None:
    """Round 5, C. ``Thesis`` was renamed ``Thesis (old)`` and ``Thesis final`` took its
    name. Following the advice to delete the damaged file wrote the first project's UUID
    and number onto the second one's database, with no warning."""
    first = projects.create("Thesis", work)
    second = projects.create("Thesis final", work)
    folder, other = first.folder, second.folder
    projects.close()
    folder.rename(work / "Thesis (old)")
    other.rename(folder)
    project_json(folder).write_text('{"uuid": "6f1e2a40', encoding="utf-8")
    before = tree_digest(folder)
    asks: list[Callable[[], object]] = [
        lambda: projects.open(folder),
        lambda: projects.get(first.project_id),
        lambda: projects.locate(first.project_id, folder),
    ]
    for ask in asks:
        with pytest.raises(ProjectError) as refused:
            ask()
        assert refused.value.code == "identity_damaged_keep"
        assert "Do not delete it" in str(refused.value)
    assert tree_digest(folder) == before
    # A database that cannot say what it is gets the same advice, and no error of its own.
    (folder / ".isd" / "studio.sqlite3").write_bytes(b"not a database" * 100)
    with pytest.raises(ProjectError) as refused:
        projects.open(folder)
    assert refused.value.code == "identity_damaged_keep"


def cannot_use_permissions() -> bool:
    return os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0)


WORDS_THAT_SEND_A_PERSON_TO_DELETE = re.compile(
    r"delet|remov|trash|restore|create the project", re.IGNORECASE
)


@pytest.mark.skipif(
    cannot_use_permissions(), reason="needs an account that permissions bind"
)
@pytest.mark.parametrize("unreadable", [".isd", "project.json"])
def test_a_project_this_account_cannot_read_is_not_advised_away(
    projects: Projects, work: Path, unreadable: str
) -> None:
    """The reviewer's third case: ``.isd/`` with mode 000 and a store inside was told "this
    folder never became a project: delete the .isd folder". A folder whose permissions came
    from another account (a copy from another computer, a restore under another user ID)
    looks like this and holds a real project."""
    made = projects.create("lab", work)
    commit(made)
    projects.close()
    target = made.folder / ".isd" if unreadable == ".isd" else project_json(made.folder)
    target.chmod(0o000)
    try:
        asks: list[Callable[[], object]] = [
            lambda: projects.open(made.folder),
            lambda: projects.get(made.project_id),
        ]
        for ask in asks:
            with pytest.raises(ProjectError) as refused:
                ask()
            assert refused.value.code == "identity_no_access"
            assert not WORDS_THAT_SEND_A_PERSON_TO_DELETE.search(str(refused.value))
    finally:
        target.chmod(0o700 if unreadable == ".isd" else 0o600)
    assert projects.open(made.folder).owner  # nothing was changed in it


def test_an_isd_that_is_a_file_is_to_be_moved_aside_and_not_deleted(
    projects: Projects, work: Path
) -> None:
    folder = work / "odd"
    folder.mkdir()
    (folder / ".isd").write_text("a file of the person's own")
    before = tree_digest(folder)
    with pytest.raises(ProjectError) as refused:
        projects.open(folder)
    assert refused.value.code == "isd_not_a_folder"
    assert not WORDS_THAT_SEND_A_PERSON_TO_DELETE.search(str(refused.value))
    assert tree_digest(folder) == before and projects.entries() == []


def test_any_other_error_on_reading_project_json_gives_no_advice(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = projects.create("lab", work)
    projects.close()

    def broken(folder: Path) -> object:
        raise ProjectFileError(
            "identity_unread", folder=folder, detail="[Errno 5] Input/output error"
        ) from OSError(errno.EIO, "Input/output error")

    monkeypatch.setattr(project_module, "read_info", broken)
    with pytest.raises(ProjectError) as refused:
        projects.open(made.folder)
    assert refused.value.code == "identity_unread"  # and no advice
    assert "Input/output error" in (refused.value.detail or "")
    assert "Errno" not in str(refused.value)  # that is for the log
    assert not WORDS_THAT_SEND_A_PERSON_TO_DELETE.search(str(refused.value))


def test_a_damaged_file_with_a_store_that_cannot_be_looked_at_gives_no_advice(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """ "No store" is what ``lstat`` of the store says with ``FileNotFoundError``, and only
    that: another error says nothing about whether there is one."""
    made = projects.create("lab", work)
    commit(made)
    projects.close()
    project_json(made.folder).write_text('{"uuid": "6f1e', encoding="utf-8")
    store_file = made.folder / ".isd" / "studio.sqlite3"
    real = os.lstat

    def lstat(path: object, *args: object, **kwargs: object) -> os.stat_result:
        if str(path) == str(store_file):
            raise OSError(errno.EIO, "Input/output error")
        return real(path, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(os, "lstat", lstat)
    with pytest.raises(ProjectError) as refused:
        projects.open(made.folder)
    assert refused.value.code == "identity_damaged"
    assert not WORDS_THAT_SEND_A_PERSON_TO_DELETE.search(str(refused.value))


# An owner that stays open while a newer Studio upgrades the registry -----------------------


def test_an_owner_that_stays_open_through_a_registry_upgrade_says_so_once_and_writes_safely(
    projects: Projects, work: Path, data_dir: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """It opened its project before a newer Studio raised ``writers_from``. It keeps the
    project until it closes, and what it writes is safe: the newer Studio catches up from the
    store. The registry refuses to be told, which is logged once for the project, as a
    warning, and not at every commit with a traceback."""
    made = projects.create("lab", work)
    other = projects.create("other", work)
    commit(made)
    upgrade_registry_past_this_studio(data_dir)
    with caplog.at_level(logging.DEBUG):
        for _ in range(3):
            commit(made)
        commit(other)
    assert made.store.rev == 4 and other.store.rev == 1  # the writes were made
    assert made.owner and projects.get(made.project_id) is made  # and it is still open
    reports = [
        r for r in caplog.records if "newer Studio upgraded the registry" in r.message
    ]
    assert len(reports) == 2  # one for each project, and no more
    assert {r.getMessage().split(": a newer Studio")[0] for r in reports} == {
        str(made.folder),
        str(other.folder),
    }
    assert all(r.levelno == logging.WARNING and r.exc_info is None for r in reports)
    assert "stays open and writable until it is closed" in reports[0].getMessage()
    assert not [r for r in caplog.records if "was not reported" in r.getMessage()]
    assert not [r for r in caplog.records if r.exc_info]  # no traceback anywhere
    with closing(sqlite3.connect(data_dir / "workspace.sqlite3")) as db:
        assert db.execute(
            "SELECT last_rev FROM project_registry WHERE project_id = ?",
            (made.project_id,),
        ).fetchone() == (1,)  # the registry was not written, and catches up later


# A registry that a newer Studio upgraded ------------------------------------------------------


def upgrade_registry_past_this_studio(data_dir: Path) -> bytes:
    """Do what a newer Studio does to the registry; return the file's bytes afterwards."""
    registry_file = data_dir / "workspace.sqlite3"
    with closing(sqlite3.connect(registry_file)) as db, db:
        db.execute("UPDATE registry_meta SET value = '99' WHERE key = 'schema'")
        db.execute("UPDATE registry_meta SET value = '99' WHERE key = 'writers_from'")
    return registry_file.read_bytes()


def test_a_registry_a_newer_studio_upgraded_opens_its_projects_for_reading_only(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    made = projects.create("lab", work)
    commit(made)
    projects.close()
    after_upgrade = upgrade_registry_past_this_studio(data_dir)
    before = tree_digest(made.folder, skip=(".isd/lock",))
    here = Projects(data_dir, detector=no_hazard)
    for seen in (here.open(made.folder), here.get(made.project_id)):
        assert not seen.owner and seen.lock is None and seen.owner_info is None
        assert seen.read_only_reason == "registry_newer"
        assert seen.store.rev == 1 and seen.events == []  # read, not reconciled
        (warning,) = seen.warnings  # at every open, because nothing is remembered
        assert warning.code == "registry_newer"
        with pytest.raises(StoreReadOnly):
            commit(seen)
    newer = OwnerLock(made.folder)  # the newer Studio on this computer may own it
    newer.acquire(port=4300)
    newer.release()
    assert [e.project_id for e in here.entries()] == [made.project_id]
    here.close()
    assert tree_digest(made.folder, skip=(".isd/lock",)) == before
    assert (data_dir / "workspace.sqlite3").read_bytes() == after_upgrade


def test_a_registry_a_newer_studio_upgraded_registers_nothing_and_makes_nothing(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    made = projects.create("lab", work)
    projects.close()
    after_upgrade = upgrade_registry_past_this_studio(data_dir)
    here = Projects(data_dir, detector=no_hazard)
    stranger = person_files(work / "stranger")
    before = tree_digest(stranger)
    with pytest.raises(ProjectError) as refused:
        here.open(stranger)
    assert refused.value.code == "cannot_add"
    assert tree_digest(stranger) == before  # no .isd in it
    with pytest.raises(RegistryTooNew) as refused:
        here.create("another", work)
    assert refused.value.code == "registry_newer"
    assert not (work / "another").exists()
    with pytest.raises(RegistryTooNew) as refused:
        here.rename(made.project_id, "renamed")
    assert refused.value.code == "registry_newer"
    with pytest.raises(RegistryTooNew) as refused:
        here.forget(made.project_id)
    assert refused.value.code == "registry_newer"
    with pytest.raises(RegistryTooNew) as refused:
        here.locate(made.project_id, made.folder)
    assert refused.value.code == "registry_newer"
    assert (data_dir / "workspace.sqlite3").read_bytes() == after_upgrade
    info = read_info(made.folder)
    assert info is not None and info.name == "lab"
    assert [e.name for e in here.entries()] == ["lab"]
    here.close()


def test_a_registry_upgraded_while_a_folder_is_being_opened_is_refused_by_name(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The check before the open and the write it guards are two moments."""

    def upgraded_meanwhile(*args: object, **kwargs: object) -> None:
        raise RegistryReadOnly(99, 2)

    monkeypatch.setattr(Registry, "new_project", upgraded_meanwhile)
    with pytest.raises(RegistryTooNew) as refused:
        projects.create("lab", work)
    assert refused.value.code == "registry_newer"


# Two owners -------------------------------------------------------------------------------


def test_a_second_service_on_the_same_project_reads_and_writes_nothing(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    project = projects.create("lab", work)
    commit(project)
    other = Projects(data_dir, port=4200, detector=no_hazard)
    reader = other.open(project.folder)
    assert not reader.owner and reader.read_only_reason == "not_owner"
    assert reader.owner_info is not None and reader.owner_info.port == 4100
    assert reader.store.rev == 1 and reader.project_id == project.project_id
    assert other.get(project.project_id).owner is False
    with pytest.raises(NotOwner):
        other.rename(project.project_id, "no")
    before = tree_digest(project.folder, skip=(".isd/studio.sqlite3",))
    other.close()
    assert tree_digest(project.folder, skip=(".isd/studio.sqlite3",)) == before
    commit(project)  # the owner is not disturbed
    assert reader.store.rev == 2  # and the reader sees it
    projects.close()
    assert other.open(project.folder).owner  # once the owner closes, the other may own


def test_an_unregistered_folder_someone_else_owns_is_refused(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    other = Projects(tmp_path / "other", port=4300, detector=no_hazard)
    foreign = other.create("lab", work)
    with pytest.raises(NotOwner) as refused:
        projects.open(foreign.folder)
    assert refused.value.owner.port == 4300
    assert projects.entries() == []
    other.close()


SERVE = """
import sys
from pathlib import Path
from isd_studio.workspace.projects import Projects
service = Projects(Path(sys.argv[1]), port=4400, detector=lambda folder: [])
project = service.open(Path(sys.argv[2]))
print("ready", project.project_id, flush=True)
sys.stdin.readline()
service.close()
print("closed", flush=True)
"""


def serve(data_dir: Path, folder: Path) -> subprocess.Popen[str]:
    process = subprocess.Popen(
        [sys.executable, "-c", SERVE, str(data_dir), str(folder)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    assert process.stdout is not None
    assert process.stdout.readline().startswith("ready")
    return process


def test_a_service_in_another_process_owns_the_project_and_reads_stay_possible(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    folder = person_files(work / "lab")
    owner = serve(data_dir, folder)
    try:
        seen = projects.open(folder)
        assert not seen.owner and seen.owner_info is not None
        assert seen.owner_info.port == 4400 and seen.owner_info.pid == owner.pid
        assert seen.store.rev == 0 and seen.project_id == 1
        before = tree_digest(folder, skip=(".isd/studio.sqlite3",))
        projects.close()
        assert tree_digest(folder, skip=(".isd/studio.sqlite3",)) == before
        assert owner.stdin is not None and owner.stdout is not None
        owner.stdin.write("\n")
        owner.stdin.flush()
        assert owner.stdout.readline().startswith("closed")
    finally:
        owner.kill()
        owner.wait()
    assert projects.open(folder).owner  # released on a clean close


def test_a_service_that_was_killed_leaves_a_project_anyone_can_own(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    folder = person_files(work / "lab")
    owner = serve(data_dir, folder)
    owner.kill()
    owner.wait()
    assert read_owner(folder) is None
    taken = projects.open(folder)
    assert taken.owner and taken.project_id == 1 and taken.events == []
    commit(taken)
    assert taken.store.rev == 1


def test_the_leftovers_of_a_crash_in_isd_are_removed_by_the_owner(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    projects.close()
    leftover = project.folder / ".isd" / ".project-0123456789abcdef.tmp"
    leftover.write_text("{")
    projects.open(project.folder)
    assert not leftover.exists()


def test_projects_need_a_data_directory_and_never_look_for_one() -> None:
    with pytest.raises(TypeError):
        Projects()  # type: ignore[call-arg]
    assert not hasattr(project_module, "data_directory")


def test_the_registry_hears_of_a_copys_commits_under_the_copys_uuid(
    projects: Projects, work: Path
) -> None:
    original = projects.create("lab", work)
    projects.close()
    shutil.copytree(original.folder, work / "copy")
    copy = projects.open(work / "copy")
    commit(copy)
    seen = {e.project_id: e.last_rev for e in projects.entries()}
    assert seen == {original.project_id: 0, copy.project_id: 1}


def test_the_new_modules_do_not_replace_the_names_v1_exports() -> None:
    """Importing a submodule sets an attribute of the package: ``workspace.project`` is a
    function of v1 and must stay one."""
    import importlib

    import isd_studio.workspace as package

    names = {
        name: getattr(package, name)
        for name in (
            "NotFound",
            "Record",
            "artifact",
            "create_project",
            "dataset_source",
            "import_dataset",
            "list_projects",
            "project",
            "records",
            "save_experiment",
        )
    }
    for module in (
        "installation",
        "registry",
        "projectfile",
        "lock",
        "store",
        "hazard",
        "projects",
    ):
        importlib.import_module(f"isd_studio.workspace.{module}")
    for name, value in names.items():
        assert getattr(package, name) is value
    assert callable(package.project) and callable(package.records)


@pytest.mark.skipif(os.name == "nt", reason="the POSIX lock")
def test_a_folder_whose_file_system_has_no_locks_opens_for_reading_only_and_says_so(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import fcntl

    made = projects.create("lab", work)
    folder = made.folder
    projects.close()
    before = tree_digest(folder)

    def refuse(descriptor: int, operation: int) -> None:
        raise OSError(errno.ENOTSUP, os.strerror(errno.ENOTSUP))

    monkeypatch.setattr(fcntl, "flock", refuse)
    seen = projects.open(folder)
    assert not seen.owner and seen.owner_info is None and seen.lock is None
    assert seen.read_only_reason == "no_lock" and seen.store.rev == 0
    assert [warning.code for warning in seen.warnings] == ["no_lock"]
    assert projects.open(folder).warnings  # every open says it, not once
    with pytest.raises(StoreReadOnly):
        commit(seen)
    projects.close()
    assert tree_digest(folder) == before  # not one byte, not one new name


@pytest.mark.skipif(os.name == "nt", reason="the POSIX lock")
def test_a_folder_that_is_not_registered_and_cannot_be_locked_is_refused_by_name(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import fcntl

    def refuse(descriptor: int, operation: int) -> None:
        raise OSError(errno.ENOLCK, os.strerror(errno.ENOLCK))

    monkeypatch.setattr(fcntl, "flock", refuse)
    with pytest.raises(ProjectError) as refused:
        projects.open(person_files(work / "net"))
    assert refused.value.code == "cannot_add"


# A folder that two installations open in turn, and lineages that come back ---------------


def restore_isd(folder: Path, backup: Path) -> None:
    shutil.rmtree(folder / ".isd")
    shutil.copytree(backup, folder / ".isd")


def test_two_installations_opening_a_folder_in_turn_do_not_start_a_lineage_at_every_open(
    data_dir: Path, work: Path, tmp_path: Path
) -> None:
    one = Projects(data_dir, detector=no_hazard)
    two = Projects(tmp_path / "other-data", detector=no_hazard)
    try:
        first = one.create("shared", work)
        for _ in range(5):
            commit(first)
        folder, original = first.folder, first.entry.lineage
        one.close()
        backup = work / "backup"
        shutil.copytree(folder / ".isd", backup)  # at revision 5
        second = two.open(folder)
        for _ in range(3):
            commit(second)  # revision 8 here
        two.close()
        restore_isd(folder, backup)  # a real restore, for the second installation
        events = []
        lineages = []
        for service in (two, one, two, one, two, one):
            opened = service.open(folder)
            events.append(opened.events)
            lineages.append(opened.entry.lineage)
            assert opened.store.lineage == opened.entry.lineage
            service.close()
        assert events == [["restored"], ["followed"], [], [], [], []]
        assert len(set(lineages)) == 1 and lineages[0] != original
        assert one.registry.entry(first.project_id).last_rev == 5  # type: ignore[union-attr]
        assert one.registry.followed(first.project_id, original)
    finally:
        one.close()
        two.close()


def test_a_lineage_this_installation_left_that_comes_back_is_a_restore(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    commit(project)
    first = project.entry.lineage
    projects.close()
    backup = work / "backup"
    shutil.copytree(project.folder / ".isd", backup)  # the first lineage, at revision 1
    for path in (project.folder / ".isd").glob("studio.sqlite3*"):
        path.unlink()  # a deleted store: a restore, and the first lineage is left
    second = projects.open(project.folder)
    assert second.events == ["restored"] and second.entry.lineage != first
    projects.close()
    restore_isd(project.folder, backup)  # the lineage this installation left, again
    third = projects.open(project.folder)
    assert third.events == ["restored"]
    assert third.entry.lineage not in (first, second.entry.lineage)
    assert third.entry.lineage == third.store.lineage


def test_the_registry_remembers_the_lineages_it_left(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    commit(project)
    commit(project)
    registry, number = projects.registry, project.project_id
    first = project.entry.lineage
    assert registry.followed(number, first) and not registry.followed(
        number, "k7m2q9xd"
    )
    registry.set_lineage(number, "k7m2q9xd", 0)
    assert registry.followed(number, first) and registry.followed(number, "k7m2q9xd")
    assert not registry.followed(number + 1, first)  # by project
    assert registry.entry(number).lineage == "k7m2q9xd"  # type: ignore[union-attr]
    with closing(sqlite3.connect(projects.registry.path)) as db:
        rows = db.execute("SELECT lineage, last_rev FROM project_lineages").fetchall()
    assert rows == [(first, 2)]  # where it was left


def test_a_copy_that_has_no_project_json_does_not_keep_the_originals_lineage(
    projects: Projects, work: Path
) -> None:
    original = projects.create("lab", work)
    for _ in range(3):
        commit(original)
    projects.close()
    copy_folder = work / "copy"
    shutil.copytree(original.folder, copy_folder)
    (copy_folder / ".isd" / "project.json").unlink()  # the file did not come along
    copy = projects.open(copy_folder)
    assert copy.events == ["created"] and copy.uuid != original.uuid
    assert copy.entry.lineage != original.entry.lineage
    assert copy.entry.lineage == copy.store.lineage and copy.store.rev == 3
    commit(copy)
    again = projects.open(original.folder)
    commit(again)
    assert copy.store.lineage != again.store.lineage  # no version names two states
    assert (copy.store.rev, again.store.rev) == (4, 4)


def test_the_new_lineage_is_made_before_project_json_and_survives_a_crash_after_it(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = projects.create("lab", work)
    commit(original)
    projects.close()
    copy_folder = work / "copy"
    shutil.copytree(original.folder, copy_folder)
    (copy_folder / ".isd" / "project.json").unlink()

    def die(*args: object, **kwargs: object) -> None:
        raise OSError("the process died here")

    monkeypatch.setattr(project_module, "write_info", die)
    with pytest.raises(OSError, match="died"):
        projects.open(copy_folder)
    monkeypatch.undo()
    assert read_info(copy_folder) is None  # project.json was not written
    stored = peek(copy_folder)
    assert stored is not None and stored.lineage != original.entry.lineage
    assert read_owner(copy_folder) is None  # and the lock is not kept
    again = projects.open(copy_folder)
    assert again.events == ["created"] and again.entry.lineage == again.store.lineage
    assert again.entry.lineage != original.entry.lineage


@pytest.mark.parametrize("how", ["rename", "in_place"])
def test_a_restore_made_while_the_project_is_open_is_found_without_a_restart(
    projects: Projects, work: Path, how: str
) -> None:
    project = projects.create("lab", work)
    commit(project)
    projects.close()
    backup = work / "backup.sqlite3"
    shutil.copy2(project.folder / ".isd" / "studio.sqlite3", backup)  # revision 1
    live = projects.open(project.folder)
    for _ in range(3):
        commit(live)
    old_lineage = live.entry.lineage
    target = live.folder / ".isd" / "studio.sqlite3"
    if how == "rename":
        copy = work / "restoring.sqlite3"
        shutil.copy2(backup, copy)
        copy.replace(target)
    else:
        with backup.open("rb") as source, target.open("r+b") as out:
            out.write(source.read())
            out.truncate()
    assert live.store.check() is not None and not live.owner
    again = projects.open(project.folder)
    assert again is not live and again.owner and again.events == ["restored"]
    assert again.store.rev == 1 and again.entry.lineage != old_lineage
    assert projects.get(project.project_id) is again  # and it is the one kept open
    kept = list((live.folder / ".isd").glob("studio.sqlite3-wal.replaced-*"))
    assert len(kept) == 1  # what the replaced owner had not written is kept aside
    commit(again)  # it goes on in the new lineage
    assert again.store.rev == 2


# The ways the owner lock can fail ---------------------------------------------------------


def lock_path(folder: Path) -> Path:
    return folder / ".isd" / "lock"


def test_a_lock_file_that_is_a_link_is_refused_by_name_and_nothing_follows_it(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    project = projects.create("lab", work)
    projects.close()
    target = tmp_path / "somebody-elses-file"
    target.write_text("not a lock", encoding="utf-8")
    lock_path(project.folder).unlink()
    lock_path(project.folder).symlink_to(target)
    with pytest.raises(ProjectError) as refused:
        projects.open(project.folder)
    assert refused.value.code == "lock_is_a_link"
    assert target.read_text(encoding="utf-8") == "not a lock"  # not opened for writing


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="needs named pipes")
def test_a_lock_file_that_is_a_pipe_is_refused_by_name_and_does_not_hang(
    projects: Projects, work: Path
) -> None:
    import threading

    project = projects.create("lab", work)
    projects.close()
    lock_path(project.folder).unlink()
    os.mkfifo(lock_path(project.folder))
    outcome: list[ProjectError | None] = []

    def attempt() -> None:
        try:
            projects.open(project.folder)
            outcome.append(None)
        except ProjectError as exc:
            outcome.append(exc)

    thread = threading.Thread(target=attempt, daemon=True)
    thread.start()
    thread.join(10)
    assert not thread.is_alive(), "opening waited for a pipe"
    assert isinstance(outcome[0], ProjectError)
    assert outcome[0].code == "lock_not_a_file"


def make_unwritable(folder: Path, *, files_too: bool) -> None:
    if files_too:
        for each in (folder / ".isd").iterdir():
            each.chmod(0o444)
    (folder / ".isd").chmod(0o555)
    folder.chmod(0o555)


def make_writable(folder: Path) -> None:
    folder.chmod(0o755)
    if (folder / ".isd").exists():
        (folder / ".isd").chmod(0o755)
        for each in (folder / ".isd").iterdir():
            each.chmod(0o644)


@pytest.mark.skipif(
    os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="needs an account that permissions apply to",
)
@pytest.mark.parametrize(
    ("lock_file", "files_too", "wal"),
    [
        ("missing", False, False),
        ("present", True, False),
        ("missing", True, False),
        ("present", True, True),
        ("present", False, True),
    ],
)
def test_a_folder_this_account_cannot_write_opens_for_reading_with_its_own_reason(
    projects: Projects, work: Path, lock_file: str, files_too: bool, wal: bool
) -> None:
    project = projects.create("lab", work)
    commit(project)
    projects.close()
    if wal:  # a store a killed owner left in WAL mode, without its -wal and -shm
        with closing(sqlite3.connect(project.folder / ".isd" / "studio.sqlite3")) as db:
            db.execute("PRAGMA journal_mode = wal")
    if lock_file == "missing":
        lock_path(project.folder).unlink()
    before = tree_digest(project.folder)
    make_unwritable(project.folder, files_too=files_too)
    try:
        seen = projects.open(project.folder)
        assert not seen.owner and seen.owner_info is None and seen.lock is None
        assert seen.read_only_reason == "read_only_folder"
        assert [warning.code for warning in seen.warnings] == ["read_only_folder"]
        assert seen.store.rev == 1 and seen.project_id == project.project_id
        assert projects.open(project.folder).warnings  # at every open
        with pytest.raises(StoreReadOnly):
            commit(seen)
        projects.close()
    finally:
        make_writable(project.folder)
    assert tree_digest(project.folder) == before


@pytest.mark.skipif(
    os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="needs an account that permissions apply to",
)
def test_a_folder_that_is_not_registered_and_cannot_be_written_is_refused_by_name(
    projects: Projects, work: Path
) -> None:
    folder = person_files(work / "read-only")
    folder.chmod(0o555)
    try:
        with pytest.raises(ProjectError) as refused:
            projects.open(folder)  # no .isd/ to make
        assert refused.value.code == "cannot_write_folder"
    finally:
        folder.chmod(0o755)
    other = projects.create("other", work)
    projects.close()
    shutil.rmtree(
        other.folder / ".isd" / ".." / ".isd"
    )  # a project folder with no .isd/
    projects.forget(other.project_id)
    other.folder.chmod(0o555)
    try:
        with pytest.raises(ProjectError) as refused:
            projects.open(other.folder)
        assert refused.value.code == "cannot_write_folder"
    finally:
        other.folder.chmod(0o755)


def test_a_detector_that_fails_does_not_keep_a_project_from_opening(
    data_dir: Path, work: Path, caplog: pytest.LogCaptureFixture
) -> None:
    def broken(folder: Path) -> list[Hazard]:
        raise OSError("a mount that does not answer")

    service = Projects(data_dir, port=4100, detector=broken)
    try:
        with caplog.at_level(logging.WARNING, logger="isd_studio.workspace.projects"):
            project = service.create("lab", work)
        assert project.owner and project.hazards == [] and project.warnings == []
        assert any("synced or on a network" in r.getMessage() for r in caplog.records)
        assert service.open(project.folder).owner
    finally:
        service.close()


@pytest.mark.skipif(
    os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="needs an account that permissions apply to",
)
def test_a_copy_opens_when_the_originals_isd_cannot_be_looked_into(
    projects: Projects, work: Path
) -> None:
    original = projects.create("lab", work)
    commit(original)
    projects.close()
    copy_folder = work / "copy"
    shutil.copytree(original.folder, copy_folder)
    (original.folder / ".isd").chmod(0o000)
    try:
        copy = projects.open(copy_folder)
        # The original cannot be told from a project that is still there, so this is a copy.
        assert copy.events == ["copied"] and copy.uuid != original.uuid
        assert copy.info.copied_from == original.uuid
        projects.close()
        with pytest.raises(ProjectError) as refused:
            projects.open(original.folder)
        assert refused.value.code == "identity_no_access"
    finally:
        (original.folder / ".isd").chmod(0o755)
    again = projects.open(original.folder)  # nothing was changed in it
    assert again.events == [] and again.uuid == original.uuid


# What the first tests did not pin down ----------------------------------------------------

OTHER_INSTALLATION = "11111111-2222-4333-8444-555555555555"


def move_aside(folder: Path, to: Path) -> Path:
    """The folder where a person's project was, moved to another place."""
    folder.rename(to)
    return to


def test_the_legacy_id_of_another_installation_is_ignored_even_when_the_integer_is_free(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    projects.registry.entries()  # makes the v1 tables
    with closing(
        sqlite3.connect(data_dir / "workspace.sqlite3", isolation_level=None)
    ) as db:
        db.execute("INSERT INTO projects(id, name) VALUES (5, 'from v1')")  # free here
    folder = person_files(work / "foreign")
    write_info(
        folder,
        uuid="0e5c6b0a-2d7d-4f0b-9a3e-5d6f7a8b9c0d",
        name="foreign",
        installation=OTHER_INSTALLATION,
        legacy_id=5,
    )
    opened = projects.open(folder)
    assert opened.events == ["registered"] and opened.project_id != 5
    assert projects.registry.entry(5) is None  # v1's project 5 is not taken over
    assert opened.info.legacy_id == 5  # recorded as it was


def test_a_project_is_checkpointed_before_its_lock_is_given_up(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = projects.create("lab", work)
    order: list[str] = []
    close, release = ProjectStore.close, OwnerLock.release

    def closing_store(self: ProjectStore) -> None:
        order.append("checkpoint")
        close(self)

    def releasing(self: OwnerLock) -> None:
        order.append(f"release {type(self).__name__}")
        release(self)

    monkeypatch.setattr(ProjectStore, "close", closing_store)
    monkeypatch.setattr(OwnerLock, "release", releasing)
    projects.close()
    assert order == ["checkpoint", "release IdentityLock", "release OwnerLock"]
    assert project.lock is not None and not project.lock.held


def test_a_copy_is_made_even_when_the_originals_project_json_is_garbage(
    projects: Projects, work: Path
) -> None:
    original = projects.create("lab", work)
    projects.close()
    copy_folder = work / "copy"
    shutil.copytree(original.folder, copy_folder)
    project_json(original.folder).write_text(
        "{ not json"
    )  # cannot be told from a project
    copy = projects.open(copy_folder)
    assert copy.events == ["copied"] and copy.project_id != original.project_id
    entry = projects.registry.entry(original.project_id)
    assert (
        entry is not None and entry.folder == original.folder
    )  # nothing was taken over


def test_a_folder_that_now_holds_another_project_is_not_the_one_that_was_moved(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    moved = projects.create("lab", work)
    commit(moved)
    projects.close()
    old = moved.folder
    new = move_aside(old, work / "moved")
    other = Projects(tmp_path / "other-data", detector=no_hazard)
    try:
        stranger = other.create("stranger", tmp_path)
        other.close()
        shutil.move(stranger.folder, old)  # another project at the old path
        again = projects.open(new)
        assert again.events == ["moved"] and again.uuid == moved.uuid
        assert (
            again.project_id == moved.project_id and again.entry.folder == new.resolve()
        )
        found = projects.open(old)
        assert found.uuid == stranger.uuid and found.project_id != moved.project_id
        assert found.events == ["registered"]
    finally:
        other.close()


@pytest.mark.parametrize("opened_first", ["the copy", "the original"])
def test_whichever_folder_of_a_forgotten_project_is_opened_first_keeps_the_identity(
    projects: Projects, work: Path, opened_first: str
) -> None:
    original = projects.create("lab", work)
    commit(original)
    projects.close()
    projects.forget(original.project_id)
    copy_folder = work / "copy"
    shutil.copytree(original.folder, copy_folder)
    first, second = (
        (copy_folder, original.folder)
        if opened_first == "the copy"
        else (original.folder, copy_folder)
    )
    kept = projects.open(first)
    assert kept.uuid == original.uuid and kept.project_id == original.project_id
    assert kept.events == (["moved"] if first == copy_folder else ["reregistered"])
    projects.close()
    later = projects.open(second)  # the other one is a copy of what was opened first
    assert later.events == ["copied"] and later.uuid != original.uuid
    assert later.project_id != original.project_id
    assert later.info.copied_from == original.uuid


def test_a_reader_does_not_tell_the_person_about_a_folders_risk_for_the_owner(
    data_dir: Path, work: Path
) -> None:
    owner = Projects(data_dir, port=4100, detector=no_hazard)
    cloud = [Hazard("cloud", "Dropbox")]
    reader = Projects(data_dir, port=4200, detector=lambda folder: cloud)
    try:
        project = owner.create("lab", work)
        seen = reader.open(project.folder)
        assert not seen.owner and seen.hazards == cloud and seen.warnings == []
        entry = reader.registry.entry(project.project_id)
        assert entry is not None and entry.hazard_warned is False  # not told yet
        owner.close()
        assert reader.open(project.folder).warnings  # the owner's first open says it
    finally:
        reader.close()
        owner.close()


def test_a_reader_of_a_folder_that_moved_does_not_pretend_it_is_the_registered_one(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    projects.close()
    moved = work / "moved"
    shutil.copytree(project.folder, moved)  # as if it were moved, and someone owns it
    holder = OwnerLock(moved)
    holder.acquire(port=4200)
    try:
        with pytest.raises(NotOwner):
            projects.open(moved)
    finally:
        holder.release()
    entry = projects.registry.entry(project.project_id)
    assert entry is not None and entry.folder == project.folder  # nothing was moved


def test_a_newer_folder_that_moved_does_not_pretend_it_is_the_registered_one(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    projects.close()
    moved = work / "moved"
    shutil.copytree(project.folder, moved)
    edit_project_json(moved, format=2)
    with pytest.raises(ProjectTooNew):
        projects.open(moved)
    entry = projects.registry.entry(project.project_id)
    assert entry is not None and entry.folder == project.folder


def test_a_name_edited_in_project_json_does_not_reach_the_registry_of_a_read_only_open(
    projects: Projects, work: Path
) -> None:
    project = projects.create("lab", work)
    commit(project)
    projects.close()
    with closing(sqlite3.connect(project.folder / ".isd" / "studio.sqlite3")) as db, db:
        db.execute("PRAGMA user_version = 9")
        db.execute("UPDATE meta SET value = '9' WHERE key = 'writers_from'")
    edit_project_json(project.folder, name="Edited by hand")
    again = projects.open(project.folder)
    assert not again.owner and again.read_only_reason == "newer"
    entry = projects.registry.entry(project.project_id)
    assert entry is not None and entry.name == "lab"  # a read-only open writes nothing


def test_a_rename_that_dies_after_project_json_leaves_the_registry_to_the_next_open(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = projects.create("lab", work)
    died = OSError("the process died here")

    def die(*args: object, **kwargs: object) -> None:
        raise died

    monkeypatch.setattr(Registry, "rename", die)
    with pytest.raises(OSError, match="died"):
        projects.rename(project.project_id, "The lab")
    monkeypatch.undo()
    assert read_info(project.folder).name == "The lab"  # type: ignore[union-attr]
    stale = projects.registry.entry(project.project_id)
    assert (
        stale is not None and stale.name == "lab"
    )  # the registry is behind, never ahead
    projects.close()
    assert (
        projects.open(project.folder).entry.name == "The lab"
    )  # and the open catches up
    # and the other order: a project.json that cannot be written leaves the registry alone
    monkeypatch.setattr(project_module, "update_info", die)
    with pytest.raises(OSError, match="died"):
        projects.rename(project.project_id, "Never")
    entry = projects.registry.entry(project.project_id)
    assert entry is not None and entry.name == "The lab"


def test_a_copy_of_another_installations_project_belongs_to_this_one_and_has_no_legacy_id(
    projects: Projects, work: Path
) -> None:
    folder = person_files(work / "foreign")
    write_info(
        folder,
        uuid="0e5c6b0a-2d7d-4f0b-9a3e-5d6f7a8b9c0d",
        name="foreign",
        installation=OTHER_INSTALLATION,
        legacy_id=9,
    )
    original = projects.open(folder)
    projects.close()
    copy_folder = work / "copy"
    shutil.copytree(folder, copy_folder)
    copy = projects.open(copy_folder)
    assert copy.events == ["copied"] and original.info.legacy_id == 9
    assert copy.info.legacy_id is None
    assert copy.info.installation == projects.installation != OTHER_INSTALLATION


def test_a_folder_that_holds_another_project_than_the_one_registered_there_says_so(
    projects: Projects, work: Path, tmp_path: Path
) -> None:
    moved = projects.create("lab", work)
    projects.close()
    old = moved.folder
    move_aside(old, work / "moved")  # the registry still says: at the old path
    other = Projects(tmp_path / "other-data", detector=no_hazard)
    try:
        stranger = other.create("stranger", tmp_path)
        other.close()
        shutil.move(stranger.folder, old)
        with pytest.raises(ProjectError) as refused:
            projects.open(old)
        assert refused.value.code == "other_project_here"
        assert refused.value.name == "lab"  # the project that used to be here
        assert projects.registry.entry(moved.project_id).folder == old.resolve()  # type: ignore[union-attr]
        assert projects.open(work / "moved").events == ["moved"]  # clears it
        assert projects.open(old).events == ["registered"]
    finally:
        other.close()


@pytest.mark.parametrize("opened_first", ["the backup", "the moved folder"])
def test_when_a_backup_and_the_moved_project_are_both_opened_the_first_one_keeps_the_identity(
    projects: Projects, work: Path, opened_first: str
) -> None:
    """Case G of the review: a project at revision 5 is moved, and a backup of it at
    revision 2 is restored into another folder. Nothing is lost in either order."""
    project = projects.create("lab", work)
    for _ in range(2):
        commit(project)
    projects.close()
    backup = work / "backup"
    shutil.copytree(project.folder / ".isd", backup)  # revision 2
    again = projects.open(project.folder)
    for _ in range(3):
        commit(again)  # revision 5
    projects.close()
    moved = move_aside(project.folder, work / "moved")
    restored = work / "restored"
    shutil.copytree(moved, restored, ignore=shutil.ignore_patterns(".isd"))
    shutil.copytree(backup, restored / ".isd")
    first, second = (
        (restored, moved) if opened_first == "the backup" else (moved, restored)
    )
    kept = projects.open(first)
    assert kept.uuid == project.uuid and kept.project_id == project.project_id
    expected = ["moved", "restored"] if first == restored else ["moved"]
    assert kept.events == expected
    projects.close()
    later = projects.open(second)  # the one opened second is the copy
    assert later.events == ["copied"] and later.uuid != project.uuid
    assert later.project_id != project.project_id
    assert later.info.copied_from == project.uuid
    closed = peek(first)  # ``kept`` was closed, and a closed store is not read
    assert closed is not None
    assert {closed.rev, later.store.rev} <= {2, 5}  # nothing was lost or changed
    assert (closed.rev, later.store.rev) == ((2, 5) if first == restored else (5, 2))


def test_a_copy_opened_while_the_original_is_out_of_reach_takes_its_identity(
    projects: Projects, work: Path
) -> None:
    """An unplugged drive reads as a folder that is gone, which is what a move looks like."""
    original = projects.create("lab", work)
    projects.close()
    copy_folder = work / "copy"
    shutil.copytree(original.folder, copy_folder)
    away = move_aside(original.folder, work / "unplugged")
    taken = projects.open(copy_folder)  # the original is not there to compare with
    assert taken.events == ["moved"] and taken.project_id == original.project_id
    projects.close()
    move_aside(away, original.folder)  # the drive is back
    back = projects.open(original.folder)
    assert back.events == ["copied"] and back.project_id != original.project_id


def test_one_project_that_cannot_be_closed_does_not_keep_the_others_open(
    projects: Projects,
    work: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    first = projects.create("one", work)
    second = projects.create("two", work)
    third = projects.create("three", work)
    close = ProjectStore.close

    def fail_for_the_first(self: ProjectStore) -> None:
        close(self)
        if self.folder == first.folder:
            raise OSError("the disk went away")

    monkeypatch.setattr(ProjectStore, "close", fail_for_the_first)
    with (
        caplog.at_level(logging.ERROR, logger="isd_studio.workspace.projects"),
        pytest.raises(OSError, match="disk went away"),
    ):
        projects.close()
    assert [r for r in caplog.records if "could not be closed" in r.getMessage()]
    for project in (first, second, third):  # every lock was given up
        assert read_owner(project.folder) is None
    monkeypatch.undo()
    assert projects.open(second.folder).events == []  # and nothing is left half open


# What a person is told (part 3 review, section 3) -----------------------------------------


def test_a_number_studio_does_not_have_says_so(projects: Projects) -> None:
    with pytest.raises(UnknownProject) as refused:
        projects.get(99)
    assert refused.value.code == "unknown_project"
    assert "Studio has no project 99 in its list" in str(refused.value)


def test_a_damaged_database_is_said_in_words_and_left_alone(
    projects: Projects, work: Path
) -> None:
    made = projects.create("lab", work)
    commit(made)
    projects.close()
    store_file = made.folder / ".isd" / "studio.sqlite3"
    store_file.write_bytes(b"not a database" * 100)
    before = tree_digest(made.folder, skip=(".isd/lock",))
    asks: list[Callable[[], object]] = [
        lambda: projects.open(made.folder),
        lambda: projects.get(made.project_id),
    ]
    for ask in asks:
        with pytest.raises(ProjectError) as refused:
            ask()
        assert refused.value.code in ("store_damaged", "store_unusable")
        assert refused.value.folder == made.folder and refused.value.detail
        if refused.value.code == "store_damaged":
            assert (
                "put the .isd folder from a backup made while the project was closed "
                "in its place"
            ) in str(refused.value)
    assert tree_digest(made.folder, skip=(".isd/lock",)) == before


def test_two_adds_of_one_folder_at_once_are_said_in_words(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def already(*args: object, **kwargs: object) -> None:
        raise RegistryError("Project 1 or UUID x is already registered")

    monkeypatch.setattr(Registry, "new_project", already)
    with pytest.raises(ProjectError) as refused:
        projects.create("lab", work)
    assert refused.value.code == "cannot_add"
    assert "open the folder again" in str(refused.value)
    assert read_owner(work / "lab") is None  # and the folder is not held


@pytest.mark.parametrize("held", [True, False])
def test_a_store_only_its_owner_can_update_is_said_by_who_holds_it(
    projects: Projects,
    work: Path,
    monkeypatch: pytest.MonkeyPatch,
    held: bool,
) -> None:
    made = projects.create("lab", work)
    projects.close()

    def older(folder: Path) -> ProjectStore:
        raise NeedsMigration(f"{folder}: schema 0")

    monkeypatch.setattr(ProjectStore, "open_reader", older)
    holder = OwnerLock(made.folder)
    if held:
        holder.acquire(port=4300)
    else:
        monkeypatch.setattr(os, "access", lambda *args, **kwargs: False)
    try:
        with pytest.raises(ProjectError) as refused:
            projects.open(made.folder)
    finally:
        holder.release()
    assert refused.value.code == ("older_elsewhere" if held else "needs_update")
    assert refused.value.name == "lab"


# Two owners of one project (part 3 review, M1) --------------------------------------------


def a_thesis_and_its_copy(projects: Projects, work: Path) -> tuple[int, Path, Path]:
    """A closed project and a whole copy of its folder, not yet opened."""
    made = projects.create("Thesis", work)
    commit(made)
    projects.close()
    copy = work / "Thesis copy"
    shutil.copytree(made.folder, copy)
    return made.project_id, made.folder, copy


@pytest.fixture
def other(data_dir: Path) -> Iterator[Projects]:
    """A second service on the same data directory, as the desktop and ``serve`` are."""
    service = Projects(data_dir, port=4200, detector=no_hazard)
    yield service
    service.close()


def revisions_name_one_state(*opened: project_module.Project) -> None:
    lineages = [project.store.lineage for project in opened]
    assert len(set(lineages)) == len(lineages), "two owners write one lineage"


def test_a_copy_cannot_be_located_while_another_service_owns_the_project(
    projects: Projects, other: Projects, work: Path
) -> None:
    """The reviewer's first way in: both services owned, and each wrote a revision 3 of the
    same lineage."""
    project_id, folder, copy = a_thesis_and_its_copy(projects, work)
    first = projects.open(folder)
    before = tree_digest(copy)
    with pytest.raises(ProjectError) as refused:
        other.locate(project_id, copy)
    assert refused.value.code == "still_at_its_folder"
    assert tree_digest(copy) == before
    assert other.registry.entry(project_id).folder == folder  # type: ignore[union-attr]
    assert first.owner


def test_locate_is_refused_while_another_service_holds_a_project_that_moved(
    projects: Projects, other: Projects, work: Path
) -> None:
    project_id, folder, copy = a_thesis_and_its_copy(projects, work)
    first = projects.open(folder)
    shutil.rmtree(folder)  # gone, and the service that has it open has not noticed
    with pytest.raises(NotOwner) as refused:
        other.locate(project_id, copy)
    assert refused.value.code == "locate_open_elsewhere"
    assert refused.value.name == "Thesis"
    assert other.registry.entry(project_id).folder == folder  # type: ignore[union-attr]
    assert first.lock is not None


def test_a_copy_opened_after_another_service_forgot_the_project_is_a_new_project(
    projects: Projects, other: Projects, work: Path
) -> None:
    """The second way in: the copy took the integer, the UUID and the lineage."""
    project_id, folder, copy = a_thesis_and_its_copy(projects, work)
    first = projects.open(folder)
    other.forget(project_id)
    second = other.open(copy)
    assert second.owner and second.events == ["copied"]
    assert second.uuid != first.uuid and second.project_id != project_id
    assert second.info.copied_from == first.uuid
    commit(first)
    commit(second)
    revisions_name_one_state(first, second)


def test_two_copies_opened_at_once_do_not_both_become_the_moved_project(
    projects: Projects, other: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The third way in, with the second open run inside the first, at its ``relocate``."""
    project_id, folder, copy = a_thesis_and_its_copy(projects, work)
    second_copy = work / "Thesis backup"
    shutil.copytree(folder, second_copy)
    shutil.rmtree(folder)
    inside: list[project_module.Project] = []
    relocate = Registry.relocate

    def relocate_while_another_opens(
        self: Registry, number: int, where: Path, *, forgets: int | None = None
    ) -> object:
        if not inside:
            monkeypatch.setattr(Registry, "relocate", relocate)
            inside.append(other.open(second_copy))
        return relocate(self, number, where, forgets=forgets)

    monkeypatch.setattr(Registry, "relocate", relocate_while_another_opens)
    first = projects.open(copy)
    (second,) = inside
    assert first.events == ["moved"] and first.project_id == project_id
    assert second.events == ["copied"] and second.uuid != first.uuid
    assert first.owner and second.owner
    commit(first)
    commit(second)
    revisions_name_one_state(first, second)


def test_the_project_lock_is_held_as_long_as_the_folders(
    projects: Projects, other: Projects, work: Path, data_dir: Path
) -> None:
    project = projects.create("lab", work)
    identity = IdentityLock(data_dir, project.uuid, project.folder)
    with pytest.raises(NotOwner):
        identity.acquire()
    projects.close()
    identity.acquire()
    identity.release()
    # Between holders the file says which project it is for: not empty, not like another.
    assert project.uuid in (data_dir / "locks" / f"{project.uuid}.lock").read_text()


def test_a_project_whose_own_lock_cannot_be_had_opens_for_reading(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    project = projects.create("lab", work)
    commit(project)
    projects.close()
    shutil.rmtree(data_dir / "locks")
    (data_dir / "locks").write_text("not a folder")
    before = tree_digest(project.folder, skip=(".isd/lock",))
    seen = projects.open(project.folder)
    assert not seen.owner and seen.read_only_reason == "no_lock_data"
    assert [warning.code for warning in seen.warnings] == ["no_lock_data"]
    assert read_owner(project.folder) is None  # and the folder's lock is not kept
    projects.close()
    assert tree_digest(project.folder, skip=(".isd/lock",)) == before
    with pytest.raises(ProjectError) as refused:
        projects.open(person_files(work / "new"))
    assert refused.value.code == "cannot_add"
    assert read_info(work / "new") is None and len(projects.entries()) == 1


def test_a_project_that_is_still_where_it_was_is_not_located_elsewhere(
    projects: Projects, work: Path
) -> None:
    project_id, folder, copy = a_thesis_and_its_copy(projects, work)
    before = (tree_digest(folder), tree_digest(copy))
    with pytest.raises(ProjectError) as refused:
        projects.locate(project_id, copy)
    assert refused.value.code == "still_at_its_folder"
    assert str(folder) in str(refused.value) and str(copy) in str(refused.value)
    assert (tree_digest(folder), tree_digest(copy)) == before
    folder.rename(work / "Thesis old")  # what the message says to do
    assert projects.locate(project_id, copy).folder == copy


def test_locate_says_what_to_do_about_a_damaged_project_json(
    projects: Projects, work: Path
) -> None:
    project_id, _folder, copy = a_thesis_and_its_copy(projects, work)
    project_json(copy).write_text("{ damaged")
    with pytest.raises(ProjectError) as refused:
        projects.locate(project_id, copy)
    assert refused.value.code == "identity_damaged_keep"


@pytest.mark.skipif(os.name == "nt", reason="Windows does not rename an open folder")
def test_a_project_renamed_while_it_is_open_opens_at_its_new_place(
    projects: Projects, work: Path
) -> None:
    """S1: it was told that it is owned by a process, and the process was Studio itself."""
    project = projects.create("lab", work)
    commit(project)
    renamed = work / "renamed"
    project.folder.rename(renamed)
    again = projects.open(renamed)
    assert again.owner and again.events == ["moved"]
    assert again.project_id == project.project_id and again.store.rev == 1


@pytest.mark.parametrize("how", ["forgotten", "located"])
def test_a_project_another_service_took_off_the_list_is_not_handed_out_again(
    projects: Projects, other: Projects, work: Path, how: str
) -> None:
    """S2: the live object was returned without a look at the registry."""
    project_id, folder, copy = a_thesis_and_its_copy(projects, work)
    held = projects.open(folder)
    if how == "forgotten":
        other.forget(project_id)
        with pytest.raises(UnknownProject):
            projects.get(project_id)
    else:
        other.registry.relocate(project_id, copy)
        assert projects.get(project_id).folder == copy
    assert not held.lock.held  # type: ignore[union-attr]


# A copy that is damaged, and a log that was set aside (part 3 review) ----------------------


def a_project_with_pages(projects: Projects, work: Path) -> Path:
    """A closed project whose database has many pages."""
    made = projects.create("lab", work)
    for number in range(60):
        with made.store.change_state() as change:
            change.put(f"k{number:03}", {"v": "x" * 500})
    folder = made.folder
    projects.close()
    return folder


def damage(folder: Path) -> None:
    """A page of the database written over, as a copy made during a write can leave it."""
    database = folder / ".isd" / "studio.sqlite3"
    data = bytearray(database.read_bytes())
    size = int.from_bytes(data[16:18], "big")
    assert len(data) >= size * 6
    data[size * 4 : size * 6] = b"\xa5" * (size * 2)
    database.write_bytes(bytes(data))


@pytest.mark.parametrize("identity", [True, False])
def test_a_damaged_copy_is_refused_and_nothing_is_registered(
    projects: Projects, work: Path, identity: bool
) -> None:
    """A copy of an open project can be a file and a log that do not belong together. It
    opened as a writable project, and its first read said "database disk image is
    malformed"."""
    original = a_project_with_pages(projects, work)
    copy = work / "lab copy"
    shutil.copytree(original, copy)
    if not identity:
        project_json(copy).unlink()
    damage(copy)
    database = (copy / ".isd" / "studio.sqlite3").read_bytes()
    with pytest.raises(ProjectError) as refused:
        projects.open(copy)
    error = refused.value
    # With no project.json and no entry, Studio does not know that it is a copy.
    assert error.code == ("copy_damaged" if identity else "database_damaged")
    assert error.name == ("lab" if identity else "lab copy") and error.folder == copy
    assert (copy / ".isd" / "studio.sqlite3").read_bytes() == database
    assert project_json(copy).exists() is identity
    assert [entry.folder for entry in projects.entries()] == [original]
    assert read_owner(copy) is None
    assert projects.open(original).owner  # as the message says


@pytest.mark.parametrize("where", ["the_original_is_gone", "on_another_computer"])
def test_a_damaged_database_that_is_new_at_its_path_is_refused(
    projects: Projects, work: Path, tmp_path: Path, where: str
) -> None:
    """Round 2, F3 and N2. The check ran only beside the original, or with no project.json:
    a torn copy that had been moved, or brought to another computer, opened for writing
    with no warning and failed at its first read."""
    original = a_project_with_pages(projects, work)
    copy = work / "lab copy"
    shutil.copytree(original, copy)
    damage(copy)
    info = read_info(copy)
    assert info is not None
    service = projects
    if where == "the_original_is_gone":
        shutil.rmtree(original)
    else:
        service = Projects(tmp_path / "another-computer", detector=no_hazard)
    database = (copy / ".isd" / "studio.sqlite3").read_bytes()
    listed = service.entries()
    with pytest.raises(ProjectError) as refused:
        service.open(copy)
    assert refused.value.code == "database_damaged" and refused.value.folder == copy
    assert (copy / ".isd" / "studio.sqlite3").read_bytes() == database
    assert service.entries() == listed and read_owner(copy) is None
    again = IdentityLock(service.data_dir, info.uuid, copy)
    again.acquire(port=1)  # the refusal let go of the project's lock
    again.release()
    service.close()


def test_a_copy_stays_a_copy_when_the_original_is_moved_while_it_is_opened(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Round 5, L5. Whether the original was elsewhere was asked twice. Moved between the
    two, the copy was taken for the moved project, and owned without that project's
    lock."""
    made = projects.create("lab", work)
    original, uuid, number = made.folder, made.uuid, made.project_id
    projects.close()
    copy = work / "lab copy"
    shutil.copytree(original, copy)
    real = Projects._is_elsewhere

    def then_it_is_moved(self: Projects, *args: object) -> bool:
        found = real(self, *args)  # type: ignore[arg-type]
        if original.is_dir():
            original.rename(work / "lab moved")
        return found

    monkeypatch.setattr(Projects, "_is_elsewhere", then_it_is_moved)
    opened = projects.open(copy)
    assert opened.uuid != uuid and opened.project_id != number
    assert [(e.project_id, e.folder) for e in projects.entries()] == [
        (number, original),
        (opened.project_id, copy),
    ]


def state_rows(folder: Path) -> list[tuple[str, str]]:
    """The workspace state as the database of a closed project holds it."""
    with closing(sqlite3.connect(folder / ".isd" / "studio.sqlite3")) as db:
        return sorted(db.execute("SELECT key, value FROM state"))


def disorder(folder: Path) -> None:
    """One key of the state written as another, so that its page is out of order: damage
    that ``integrity_check`` looks for and ``quick_check`` does not."""
    database = folder / ".isd" / "studio.sqlite3"
    data = database.read_bytes()
    assert data.count(b"k005") == 1
    database.write_bytes(data.replace(b"k005", b"k905"))


@pytest.mark.parametrize("log_beside_it", [True, False])
def test_a_database_that_arrives_with_a_log_gets_the_full_check(
    projects: Projects, work: Path, log_beside_it: bool
) -> None:
    """Round 5, A. A log that does not fit the database can leave rows out of their index
    while ``quick_check`` says ok. Without a log the check stays ``quick_check``."""
    original = a_project_with_pages(projects, work)
    copy = work / "lab copy"
    live = projects.open(original)
    with live.store.change_state() as change:
        change.put("zz", {"v": 1})  # the last page: the log holds nothing of the first
    if log_beside_it:
        shutil.copytree(original, copy)  # while it is open: the log comes along
        projects.close()
    else:
        projects.close()
        shutil.copytree(original, copy)
    assert (copy / ".isd" / "studio.sqlite3-wal").exists() is log_beside_it
    disorder(copy)
    if not log_beside_it:
        assert projects.open(copy).owner
        return
    with pytest.raises(ProjectError) as refused:
        projects.open(copy)
    assert refused.value.code == "copy_damaged"
    assert [entry.folder for entry in projects.entries()] == [original]


def test_recovering_after_more_work_never_adds_a_project_that_fails_its_check(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Round 5, A. The steps of the recovery taken after more work had been done. At some
    sizes, of which this is one, the copy was added as a healthy project with rows gone
    that were there before any of it: ``quick_check`` said ok."""
    made = projects.create("lab", work)
    for number in range(200):
        with made.store.change_state() as change:
            change.put(f"k{number:03}", {"v": "x" * 100})
    folder = made.folder
    projects.close()
    live = projects.open(folder)
    for number in range(5):
        with live.store.change_state() as change:
            change.put(f"late{number}", {"v": "y" * 100})

    def unreadable(self: ProjectStore) -> str | None:
        raise OSError(errno.EIO, "Input/output error")

    with monkeypatch.context() as broken:
        broken.setattr(ProjectStore, "_find_replacement", unreadable)
        broken.setattr("isd_studio.workspace.store._LOOK_PAUSE", 0)
        projects.close()
    again = projects.open(folder)
    for number in range(20):  # the person went on working
        with again.store.change_state() as change:
            change.put(f"m{number:03}", {"v": "z" * 100})
    projects.close()
    rescue = work / "rescue"
    shutil.copytree(folder, rescue)
    (kept,) = (rescue / ".isd").glob("studio.sqlite3-wal.replaced-*")
    kept.rename(rescue / ".isd" / "studio.sqlite3-wal")
    probe = work / "probe"
    shutil.copytree(rescue, probe)
    with closing(sqlite3.connect(probe / ".isd" / "studio.sqlite3")) as db:
        sound = [row[0] for row in db.execute("PRAGMA integrity_check")] == ["ok"]
    try:
        projects.open(rescue)
        added = True
    except ProjectError as refused:
        assert refused.code == "copy_damaged"
        added = False
    assert added is sound


@pytest.mark.parametrize("changes", [5, 40, 400])
def test_a_damaged_project_is_got_back_with_the_isd_folder_of_a_backup(
    projects: Projects, work: Path, changes: int
) -> None:
    """Round 5, B. The sentence said to restore ``.isd/studio.sqlite3`` alone. The old log
    stayed beside the restored file: the project was the backup with the old log on it, or
    a good backup still read as damaged."""
    original = a_project_with_pages(projects, work)
    backup = work / "backup"
    shutil.copytree(original, backup)
    of_the_backup = state_rows(backup)
    live = projects.open(original)
    for number in range(changes):
        with live.store.change_state() as change:
            change.put(f"late{number:03}", {"v": "y" * 500})
    copy = work / "lab copy"
    shutil.copytree(original, copy)  # made while it was open: the log comes along
    projects.close()
    shutil.rmtree(original)
    damage(copy)
    with pytest.raises(ProjectError) as refused:
        projects.open(copy)
    assert refused.value.code == "database_damaged"
    assert (
        "move its .isd folder aside, keep it, and put the .isd folder from a backup "
        "made while the project was closed in its place"
    ) in str(refused.value)
    (copy / ".isd").rename(copy / "damaged .isd")
    shutil.copytree(backup / ".isd", copy / ".isd")
    assert projects.open(copy).warnings == []
    projects.close()
    assert state_rows(copy) == of_the_backup


@pytest.mark.skipif(os.name == "nt", reason="the POSIX lock")
@pytest.mark.parametrize(
    "fault", ["a_disk_with_no_locks", "studios_own_folder", "too_many_open_files"]
)
def test_a_project_that_could_not_be_made_leaves_no_folder(
    projects: Projects,
    work: Path,
    data_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
    fault: str,
) -> None:
    """Round 2, N1. The folder and its ``.isd/`` stayed behind a sentence that said nothing
    was changed, and the next try made "Thesis 2"."""
    import fcntl

    def refuse(descriptor: int, operation: int) -> None:
        raise OSError(errno.ENOTSUP, os.strerror(errno.ENOTSUP))

    real_open = lock_module._open

    def too_many(path: Path, flags: int) -> int:
        if path.name == "lock":
            raise OSError(errno.EMFILE, os.strerror(errno.EMFILE))
        return real_open(path, flags)

    if fault == "studios_own_folder":
        data_dir.mkdir(exist_ok=True)
        (data_dir / "locks").write_text("not a folder")
    elif fault == "a_disk_with_no_locks":
        monkeypatch.setattr(fcntl, "flock", refuse)
    else:
        monkeypatch.setattr(lock_module, "_open", too_many)
    for _ in range(2):
        with pytest.raises(ProjectError) as refused:
            projects.create("Thesis", work)
        code = "lock_unusable" if fault == "too_many_open_files" else "cannot_add"
        assert refused.value.code == code
        assert "Your files were not changed." in str(refused.value)
        assert list(work.iterdir()) == []
    assert projects.entries() == []


@pytest.mark.parametrize("when", ["before_it_is_registered", "another_studio_has_it"])
def test_taking_back_a_new_folder_removes_only_what_studio_wrote(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch, when: str
) -> None:
    def fail(
        self: Projects, folder: Path, name: str, hazards: list[Hazard], asked: object
    ) -> None:
        create_layout(folder)
        (folder / "notes.md").write_text("mine")
        (folder / ".isd" / "mine.txt").write_text("mine")
        if when == "another_studio_has_it":
            raise NotOwner(folder, Owner(), code="add_open_elsewhere")
        raise ProjectError("lock_unusable", folder=folder)

    monkeypatch.setattr(Projects, "_open_folder", fail)
    with pytest.raises((ProjectError, NotOwner)):
        projects.create("Thesis", work)
    left = set(tree_digest(work / "Thesis"))
    mine = {".isd", ".isd/mine.txt", "notes.md"}
    if when == "another_studio_has_it":
        assert left == mine | {".isd/.gitignore"}
    else:
        assert left == mine


def test_a_failure_after_a_project_was_registered_keeps_its_folder(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail(self: Projects, folder: Path, name: str) -> list[object]:
        raise OSError(errno.EIO, "Input/output error")

    monkeypatch.setattr(Projects, "_left_behind", fail)
    with pytest.raises(OSError, match="Input/output"):
        projects.create("Thesis", work)
    (entry,) = projects.entries()
    assert read_info(entry.folder) is not None and peek(entry.folder) is not None


@pytest.mark.parametrize(
    ("at", "error"),
    [
        ("create_layout", errno.EROFS),
        ("create_layout", errno.ENOSPC),
        ("write_info", errno.ENOSPC),
        ("write_info", errno.EDQUOT),  # an account's quota is a full disk too
        ("open_owner", "database or disk is full"),
    ],
)
def test_a_disk_that_cannot_be_written_is_said_in_a_sentence(
    projects: Projects,
    work: Path,
    monkeypatch: pytest.MonkeyPatch,
    at: str,
    error: int | str,
) -> None:
    """Round 2, N4: a read-only or full disk left ``open`` as a bare ``OSError``."""
    folder = person_files(work / "stranger")

    def fail(*args: object, **kwargs: object) -> None:
        if isinstance(error, int):
            raise OSError(error, os.strerror(error))
        full = sqlite3.OperationalError(error)
        full.sqlite_errorname = "SQLITE_FULL"
        raise full

    if at == "open_owner":
        monkeypatch.setattr(ProjectStore, at, fail)
    else:
        monkeypatch.setattr(project_module, at, fail)

    def the_persons() -> dict[str, str]:
        return {
            k: v for k, v in tree_digest(folder).items() if k.split("/")[0] != ".isd"
        }

    before = the_persons()
    with pytest.raises(ProjectError) as refused:
        projects.open(folder)
    assert refused.value.code == "cannot_write_disk"
    assert refused.value.folder == folder
    assert the_persons() == before
    assert projects.entries() == []


@pytest.mark.parametrize("listed", [True, False])
def test_a_damaged_project_json_is_advised_by_what_the_list_knows(
    projects: Projects, work: Path, listed: bool
) -> None:
    """Round 2, N3: for a project in the list, deleting the file is safe, and it is the only
    way out without a backup."""
    made = projects.create("lab", work)
    commit(made)
    number, uuid, folder = made.project_id, made.uuid, made.folder
    projects.close()
    if not listed:
        projects.forget(number)
    project_json(folder).write_text("{ damaged")
    with pytest.raises(ProjectError) as refused:
        projects.open(folder)
    code = "identity_damaged_listed" if listed else "identity_damaged_keep"
    assert refused.value.code == code
    if listed:
        assert refused.value.name == "lab"
        project_json(folder).unlink()  # what the sentence says
        again = projects.open(folder)
        assert (again.project_id, again.uuid) == (number, uuid)


def test_a_folder_that_the_list_still_has_says_how_to_free_it(
    projects: Projects, work: Path
) -> None:
    """Round 2, N5: "choose a different folder" was said of the only folder that holds the
    project."""
    first = projects.create("A", work)
    second = projects.create("B", work)
    number, old, taken = first.project_id, first.folder, second.folder
    other_number = second.project_id
    projects.close()
    shutil.rmtree(taken)
    old.rename(taken)
    with pytest.raises(FolderTaken) as refused:
        projects.locate(number, taken)
    assert (refused.value.code, refused.value.name) == ("folder_taken", "B")
    assert "remove it from the project list" in str(refused.value)
    projects.forget(other_number)  # what the sentence says
    assert projects.locate(number, taken).folder == taken


@pytest.mark.parametrize("cause", ["no_write_access", "a_linked_lock_file"])
def test_a_data_folder_that_cannot_lock_is_named(
    projects: Projects,
    work: Path,
    data_dir: Path,
    tmp_path: Path,
    cause: str,
) -> None:
    """Round 2, N6."""
    made = projects.create("lab", work)
    number, uuid = made.project_id, made.uuid
    projects.close()
    lock_file = data_dir / "locks" / f"{uuid}.lock"
    if cause == "no_write_access":
        shutil.rmtree(data_dir / "locks")
        (data_dir / "locks").write_text("not a folder")
        code, named = "no_lock_data", str(data_dir)
    else:
        os.link(lock_file, tmp_path / "linked")
        code, named = "no_lock_data_linked", str(lock_file)
    seen = projects.get(number)
    assert seen.read_only_reason == "no_lock_data"
    (warning,) = seen.warnings
    assert warning.code == code and named in warning
    why = seen.why_read_only()
    assert why is not None and (why.code, str(why)) == (code, str(warning))
    with pytest.raises(ProjectError) as refused:
        projects.rename(number, "other")
    assert (refused.value.code, str(refused.value)) == (code, str(warning))
    if cause == "no_write_access":
        with pytest.raises(ProjectError) as refused:
            projects.open(person_files(work / "new"))
        assert refused.value.code == "cannot_add" and named in str(refused.value)


def test_a_file_replaced_before_anything_was_written_keeps_no_log(
    projects: Projects, work: Path
) -> None:
    """Round 2: an empty log was kept, and every later open warned of changes that did not
    exist."""
    folder = a_project_with_pages(projects, work)
    database = folder / ".isd" / "studio.sqlite3"
    backup = database.read_bytes()
    opened = projects.open(folder)
    database.write_bytes(backup)  # a backup copied over, nothing written since the open
    again = projects.get(opened.project_id)
    assert again is not opened and again.warnings == []
    assert list((folder / ".isd").glob("*replaced*")) == []
    projects.close()
    # One that an earlier Studio kept is not counted either.
    (folder / ".isd" / "studio.sqlite3-wal.replaced-20260101T000000000000Z").touch()
    assert projects.open(folder).warnings == []


@pytest.mark.skipif(os.name == "nt", reason="Windows does not delete an open file")
@pytest.mark.parametrize("ask", ["get", "open"])
def test_a_project_whose_own_lock_file_was_deleted_takes_a_new_one(
    projects: Projects, other: Projects, work: Path, data_dir: Path, ask: str
) -> None:
    """Round 2: with the file gone, another Studio made a new one and owned the same
    project, under the same UUID."""
    made = projects.create("lab", work)
    number, uuid, folder = made.project_id, made.uuid, made.folder
    lock_file = data_dir / "locks" / f"{uuid}.lock"
    lock_file.unlink()
    again = projects.get(number) if ask == "get" else projects.open(folder)
    assert again is not made and again.owner and lock_file.is_file()
    other.forget(number)
    copy = work / "copy"
    shutil.copytree(folder, copy)
    assert other.open(copy).uuid != uuid


def test_a_locate_made_while_another_folder_is_opened_is_not_undone(
    projects: Projects, other: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Round 2: the list was read before the project's lock was held."""
    made = projects.create("lab", work)
    number, uuid = made.project_id, made.uuid
    projects.close()
    first, second = work / "first", work / "second"
    shutil.copytree(made.folder, first)
    made.folder.rename(second)  # the project was moved, after a copy of it was made
    claim = projects._claim

    def locate_meanwhile(wanted: str, folder: Path) -> IdentityLock:
        monkeypatch.setattr(projects, "_claim", claim)
        other.locate(number, second)
        return claim(wanted, folder)

    monkeypatch.setattr(projects, "_claim", locate_meanwhile)
    opened = projects.open(first)
    entry = projects.registry.entry(number)
    assert entry is not None and entry.folder == second.resolve()
    assert opened.uuid != uuid and "copied" in opened.events


@pytest.mark.skipif(
    cannot_use_permissions(), reason="needs an account that permissions bind"
)
@pytest.mark.parametrize("says", ["the_disk", "the_lock"])
def test_a_read_only_disk_is_not_answered_with_advice_about_access(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch, says: str
) -> None:
    """Round 2: asking for write access does not help on a disk that is read-only."""
    made = projects.create("lab", work)
    folder = made.folder
    projects.close()
    stranger = work / "stranger"
    shutil.copytree(folder, stranger)  # not in the list, so it cannot be read either
    if says == "the_disk":
        mounted = SimpleNamespace(f_flag=os.ST_RDONLY)
        monkeypatch.setattr(os, "statvfs", lambda path: mounted)
        (folder / ".isd").chmod(0o555)
        (stranger / ".isd").chmod(0o555)
    else:
        real_open = lock_module._open

        def refuse(path: Path, flags: int) -> int:
            if path.name == "lock":
                raise OSError(errno.EROFS, os.strerror(errno.EROFS))
            return real_open(path, flags)

        monkeypatch.setattr(lock_module, "_open", refuse)
    try:
        seen = projects.open(folder)
        assert seen.read_only_reason == "read_only_folder"
        (warning,) = seen.warnings
        why = seen.why_read_only()
        assert why is not None and why.code == warning.code == "read_only_disk"
        assert "disk it is on is read-only" in warning
        with pytest.raises(ProjectError) as refused:
            projects.open(stranger)
        assert refused.value.code == "cannot_add"
        assert "disk it is on is read-only" in str(refused.value)
    finally:
        (folder / ".isd").chmod(0o755)
        (stranger / ".isd").chmod(0o755)


def set_a_log_aside(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> Path:
    """A project whose close could not read its database, with commits that were only in
    the log: the file is as it was, and the log is set aside."""
    folder = a_project_with_pages(projects, work)
    project = projects.open(folder)
    for number in range(5):
        with project.store.change_state() as change:
            change.put(f"late{number}", {"v": "y" * 500})

    def unreadable(self: ProjectStore) -> str | None:
        raise OSError(errno.EIO, "Input/output error")

    with monkeypatch.context() as broken:
        broken.setattr(ProjectStore, "_find_replacement", unreadable)
        broken.setattr("isd_studio.workspace.store._LOOK_PAUSE", 0)
        projects.close()
    return folder


def test_a_log_that_was_set_aside_is_said_at_every_open(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = set_a_log_aside(projects, work, monkeypatch)
    (kept,) = (folder / ".isd").glob("studio.sqlite3-wal.replaced-*")
    for _ in range(2):
        project = projects.open(folder)
        (warning,) = project.warnings
        assert warning.code == "log_kept" and f".isd/{kept.name}" in warning
        projects.close()
    holder = OwnerLock(folder)  # a reader is told too
    holder.acquire(port=4300)
    try:
        assert [w.code for w in projects.open(folder).warnings] == ["log_kept"]
    finally:
        holder.release()
    kept.unlink()  # what the message says, when nothing is missing
    assert projects.open(folder).warnings == []


def test_the_documented_recovery_of_a_set_aside_log_brings_the_changes_back(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The steps written for the Troubleshooting page (in docs/development/project-store.md),
    after the person has opened the project once, saw the warning and changed nothing."""
    folder = set_a_log_aside(projects, work, monkeypatch)
    opened = projects.open(folder)
    assert "late4" not in opened.store.snapshot().state
    projects.close()
    rescue = work / "rescue"
    shutil.copytree(folder, rescue)  # 1. a copy of the closed project
    (kept,) = (rescue / ".isd").glob("studio.sqlite3-wal.replaced-*")
    kept.rename(rescue / ".isd" / "studio.sqlite3-wal")  # 2. the log gets its name back
    recovered = projects.open(rescue)  # 3. open the copy
    state = recovered.store.snapshot().state
    assert {f"late{n}" for n in range(5)} <= set(state) and "k059" in state
    assert recovered.warnings == []
    projects.close()
    # 4. To keep the project's number and links: the same steps under the old name.
    number, uuid = opened.project_id, opened.uuid
    folder.rename(work / "lab before recovery")
    shutil.copytree(work / "lab before recovery", folder)
    (kept,) = (folder / ".isd").glob("studio.sqlite3-wal.replaced-*")
    kept.rename(folder / ".isd" / "studio.sqlite3-wal")
    again = projects.open(folder)
    assert (again.project_id, again.uuid) == (number, uuid)
    assert {f"late{n}" for n in range(5)} <= set(again.store.snapshot().state)


def sqlite_says(name: str) -> sqlite3.OperationalError:
    error = sqlite3.OperationalError("disk I/O error")
    error.sqlite_errorname = name
    return error


@pytest.mark.parametrize("how", ["create", "open"])
@pytest.mark.parametrize(
    "name, a_full_disk",
    [
        ("SQLITE_IOERR_SHMSIZE", True),
        ("SQLITE_CANTOPEN", True),
        ("SQLITE_IOERR_READ", False),
    ],
)
def test_the_full_disk_that_sqlite_calls_an_io_error_is_said(
    projects: Projects,
    work: Path,
    monkeypatch: pytest.MonkeyPatch,
    how: str,
    name: str,
    a_full_disk: bool,
) -> None:
    """Round 5, D. A full disk is met first where the log's index cannot be grown. A disk
    that dropped is an I/O error too, and is not called full."""
    folder = None
    if how == "open":
        folder = projects.create("lab", work).folder
        projects.close()

    def no_room(*args: object, **kwargs: object) -> ProjectStore:
        raise sqlite_says(name)

    monkeypatch.setattr(ProjectStore, "open_owner", no_room)
    ask: Callable[[], object] = (
        (lambda: projects.create("lab", work))
        if folder is None
        else (lambda: projects.open(folder))
    )
    if a_full_disk:
        with pytest.raises(ProjectError) as refused:
            ask()
        assert refused.value.code == "cannot_write_disk"
    else:
        with pytest.raises(sqlite3.OperationalError):
            ask()


@pytest.mark.parametrize("name", ["SQLITE_FULL", "SQLITE_CANTOPEN"])
@pytest.mark.parametrize("what", ["a_copy", "a_restore"])
def test_a_full_disk_at_the_lineage_of_a_copy_or_a_restore_is_said(
    projects: Projects,
    work: Path,
    monkeypatch: pytest.MonkeyPatch,
    what: str,
    name: str,
) -> None:
    made = projects.create("lab", work)
    commit(made)
    folder = made.folder
    projects.close()
    if what == "a_copy":
        asked = work / "lab copy"
        shutil.copytree(folder, asked)
    else:
        asked = folder
        shutil.copytree(folder / ".isd", work / "backup")
        later = projects.open(folder)
        commit(later)
        projects.close()
        shutil.rmtree(folder / ".isd")
        shutil.copytree(work / "backup", folder / ".isd")

    def full(self: ProjectStore, lineage: str) -> None:
        raise sqlite_says(name)

    monkeypatch.setattr(ProjectStore, "set_lineage", full)
    with pytest.raises(ProjectError) as refused:
        projects.open(asked)
    assert refused.value.code == "cannot_write_disk"
    assert refused.value.folder == asked


def test_a_full_disk_at_a_rename_is_said(
    projects: Projects, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = projects.create("lab", work)

    def full(folder: Path, **keys: object) -> None:
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(project_module, "update_info", full)
    with pytest.raises(ProjectError) as refused:
        projects.rename(made.project_id, "another")
    assert refused.value.code == "cannot_write_disk"
    assert made.entry.name == "lab"


def test_a_registry_on_a_full_disk_says_that_it_is_full(projects: Projects) -> None:
    """Round 5, D. SQLite had rolled back already, the ROLLBACK that followed failed, and
    its "no transaction is active" was what arrived."""
    projects.registry.entries()
    with closing(sqlite3.connect(projects.registry.path)) as db:
        db.execute("CREATE TABLE filler(b BLOB)")
    with (
        pytest.raises(sqlite3.OperationalError) as raised,
        projects.registry._connect(write=True) as db,
    ):
        pages = db.execute("PRAGMA page_count").fetchone()[0]
        db.execute(f"PRAGMA max_page_count = {pages}")  # no room for one page more
        db.execute("INSERT INTO filler VALUES (zeroblob(1000000))")
    assert raised.value.sqlite_errorname == "SQLITE_FULL"


@contextmanager
def held_by_another_program(data_dir: Path) -> Iterator[None]:
    """Version 1.0's database, which holds the list too, locked against every reader."""
    with closing(
        sqlite3.connect(data_dir / "workspace.sqlite3", isolation_level=None)
    ) as other:
        other.execute("BEGIN EXCLUSIVE")
        try:
            yield
        finally:
            other.execute("ROLLBACK")


def test_a_list_that_another_program_holds_is_said_to_be_in_use(
    data_dir: Path, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every one of these raised a raw "database is locked", a 500 on the routes."""
    monkeypatch.setattr(registry_module, "_BUSY_SECONDS", 0.05)
    first = Projects(data_dir, port=4100, detector=no_hazard)
    made = first.create("lab", work)
    number, folder = made.project_id, made.folder
    asks: list[tuple[str, Callable[[], object]]] = [
        ("registry_busy", lambda: first.use(number)),  # it is open here already
        ("registry_busy", lambda: first.get(number)),
        ("registry_busy", first.entries),
        ("registry_busy", lambda: first.create("more", work)),
        ("registry_busy", lambda: first.rename(number, "another name")),
        ("registry_busy", lambda: first.forget(number)),
    ]
    with held_by_another_program(data_dir):
        for code, ask in asks:
            with pytest.raises(RegistryBusy) as busy:
                ask()
            assert busy.value.code == code and "program is using" in str(busy.value)
    first.close()
    later = Projects(data_dir, port=4200, detector=no_hazard)
    with held_by_another_program(data_dir):
        with pytest.raises(RegistryBusy) as busy:
            later.use(number)  # the first thing a version 1.0 client asks
        assert busy.value.code == "project_busy"
        assert "Nothing was changed" in str(busy.value)
        with pytest.raises(RegistryBusy):  # not "added at the same moment"
            later.open(folder)
    assert later.use(number).owner  # nothing is left behind by any of it
    assert [e.name for e in later.entries()] == ["lab"]
    assert sorted(p.name for p in work.iterdir()) == ["lab"]
    later.close()


def with_the_database_of_another(
    projects: Projects, work: Path
) -> tuple[project_module.Project, project_module.Project]:
    """Two closed projects, ``thesis`` holding the database of ``final``."""
    thesis = projects.create("thesis", work)
    final = projects.create("final", work)
    commit(thesis)
    commit(final)
    commit(final)
    projects.close()
    shutil.copyfile(
        final.folder / ".isd" / "studio.sqlite3",
        thesis.folder / ".isd" / "studio.sqlite3",
    )
    return thesis, final


@pytest.mark.parametrize("identity", ["its_own", "deleted"])
def test_the_database_of_another_project_is_not_taken_for_a_restore(
    projects: Projects, work: Path, identity: str
) -> None:
    """It was followed without a warning: one project's name, number and links then led to
    the other's work."""
    thesis, final = with_the_database_of_another(projects, work)
    listed = projects.entries()
    if identity == "deleted":
        project_json(thesis.folder).unlink()
    before = tree_digest(thesis.folder, skip=(".isd/lock",))
    with pytest.raises(ProjectError) as refused:
        projects.open(thesis.folder)
    assert refused.value.code == "another_projects_database"
    assert "'final'" in str(refused.value)
    assert tree_digest(thesis.folder, skip=(".isd/lock",)) == before
    assert projects.entries() == listed
    assert projects.open(final.folder).warnings == []
    # What the sentence says for a person with no backup, done as it says.
    assert "rename the folder" in str(refused.value)
    rescued = thesis.folder.rename(work / "rescued")
    if identity == "its_own":
        (rescued / ".isd" / "project.json").rename(work / "project.json.aside")
    added = projects.open(rescued)
    assert added.entry.name == "rescued" and added.store.rev == 2
    assert added.entry.project_id not in (thesis.project_id, final.project_id)


def test_a_new_folder_with_the_database_of_a_listed_project_and_no_number_of_ours(
    projects: Projects, work: Path
) -> None:
    final = projects.create("final", work)
    commit(final)
    projects.close()
    stray = work / "stray"
    shutil.copytree(final.folder, stray)
    project_json(stray).unlink()
    write_info(
        stray,
        uuid="0f8fad5b-d9cb-469f-a165-70867728950e",
        name="stray",
        installation="elsewhere",
    )
    listed = projects.entries()
    with pytest.raises(ProjectError) as refused:
        projects.open(stray)
    assert refused.value.code == "another_projects_database"
    assert projects.entries() == listed


def test_the_database_of_another_project_from_before_its_restore_is_refused_too(
    projects: Projects, work: Path
) -> None:
    thesis = projects.create("thesis", work)
    final = projects.create("final", work)
    commit(final)
    projects.close()
    old = (final.folder / ".isd" / "studio.sqlite3").read_bytes()
    commit(projects.open(final.folder))  # a revision the old file has not seen
    projects.close()
    (final.folder / ".isd" / "studio.sqlite3").write_bytes(old)
    assert projects.open(final.folder).events == ["restored"]  # a lineage is left
    projects.close()
    (thesis.folder / ".isd" / "studio.sqlite3").write_bytes(old)
    with pytest.raises(ProjectError) as refused:
        projects.open(thesis.folder)
    assert refused.value.code == "another_projects_database"


@pytest.mark.parametrize(
    "number, code",
    [
        (errno.ENOSPC, "no_room_for_a_folder"),
        (errno.EDQUOT, "no_room_for_a_folder"),
        (errno.EIO, "no_new_folder"),
    ],
)
def test_a_new_folder_that_cannot_be_made_on_a_full_disk_says_so(
    projects: Projects,
    work: Path,
    monkeypatch: pytest.MonkeyPatch,
    number: int,
    code: str,
) -> None:
    real = Path.mkdir

    def mkdir(path: Path, *args: object, **kwargs: object) -> None:
        if path == work.resolve() / "lab":
            raise OSError(number, os.strerror(number))
        real(path, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(Path, "mkdir", mkdir)
    with pytest.raises(ProjectError) as refused:
        projects.create("lab", work)
    assert refused.value.code == code
    assert ("the disk is full" in str(refused.value)) == (number != errno.EIO)


def test_the_list_failing_while_a_project_is_opened_does_not_keep_its_lock(
    data_dir: Path, work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The second look at the list is made with the project's lock held. It was kept until
    the service stopped, and every later write was told that another Studio, with this
    one's process number, had the project open."""
    first = Projects(data_dir, port=4100, detector=no_hazard)
    made = first.create("lab", work)
    number, folder = made.project_id, made.folder
    first.close()
    second = Projects(data_dir, port=4100, detector=no_hazard)
    looks: list[str] = []
    by_uuid = Registry.by_uuid

    def fails_the_second_time(self: Registry, uuid: str) -> Any:
        looks.append(uuid)
        if len(looks) == 2:
            raise RegistryBusy("registry_busy", detail="database is locked")
        return by_uuid(self, uuid)

    with monkeypatch.context() as patch:
        patch.setattr(Registry, "by_uuid", fails_the_second_time)
        with pytest.raises(RegistryBusy):
            second.open(folder)
    opened = second.use(number)
    assert opened.store.owner, opened.read_only_reason
    second.close()


def test_after_a_shutdown_nothing_is_opened(
    projects: Projects, work: Path, data_dir: Path
) -> None:
    made = projects.create("lab", work)
    number, folder = made.project_id, made.folder
    projects.close()
    assert projects.get(number).owner  # a close alone lets the next call open again
    projects.shutdown()
    calls: list[Callable[[], object]] = [
        lambda: projects.use(number),
        lambda: projects.get(number),
        lambda: projects.open(folder),
        lambda: projects.create("more", work),
        lambda: projects.rename(number, "another name"),
    ]
    for call in calls:
        with pytest.raises(ProjectError) as refused:
            call()
        assert refused.value.code == "studio_closing"
    assert sorted(p.name for p in work.iterdir()) == ["lab"]  # none was made
    other = Projects(data_dir, port=4200, detector=no_hazard)
    try:
        assert other.get(number).owner  # and nothing is held behind the shutdown
    finally:
        other.close()


def test_a_close_on_a_full_disk_gives_the_project_up(
    projects: Projects, work: Path, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    number = projects.create("lab", work).project_id

    def full(*args: object) -> None:
        raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC))

    with monkeypatch.context() as patch:
        patch.setattr(os, "ftruncate", full)
        projects.close()
    other = Projects(data_dir, port=4200, detector=no_hazard)
    try:
        assert other.get(number).owner
    finally:
        other.close()
