"""The ``.isd/`` folder of a project and its ``project.json`` (ADR 0003, section 2).

Only the owning service writes ``.isd/``; the person and agents own the rest of the
folder. ``project.json`` holds the project's UUID, its name, the format version, the
installation that made it, ``legacy_id`` (the integer a v1.0 project had) and
``copied_from`` (the UUID of the project this folder was copied from).

A change to the file sets the keys it names and keeps every other key as it was, those
this Studio does not know included: a newer Studio may have written them, and an older
one must not erase them. The write is atomic: the new text is written whole beside the
file and renamed over it, so a reader sees the old file or the new one and a crash leaves
the old one.
"""

import json
import os
import re
import secrets
import stat
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from isd_studio.workspace.durable import sync_file, sync_folder
from isd_studio.workspace.words import Said

__all__ = [
    "FORMAT",
    "GITIGNORE",
    "ISD_FOLDER",
    "ProjectFileError",
    "ProjectInfo",
    "create_layout",
    "is_link_or_junction",
    "isd_folder",
    "leftover_names",
    "project_json",
    "read_info",
    "remove_leftovers",
    "update_info",
    "write_info",
]

ISD_FOLDER: Final = ".isd"
FORMAT: Final = 1
"""The folder format this Studio writes. A folder with a higher one is read-only here."""
GITIGNORE: Final = "*\n"
_UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_TEMPORARY = ".project-*.tmp"
_NAME_SURROGATE: Final = 0x20000000
"""Bit 29 of a reparse tag: the object is another name for a file or folder elsewhere."""
_WINDOWS: Final = sys.platform == "win32"  # a name of its own, so a test can say it is


class ProjectFileError(Said, RuntimeError):
    """``.isd/`` or ``project.json`` cannot be used, and is left as it is."""


@dataclass(frozen=True, slots=True)
class ProjectInfo:
    """What ``project.json`` says."""

    uuid: str
    name: str
    format: int
    installation: str
    legacy_id: int | None = None
    copied_from: str | None = None
    raw: dict[str, Any] = field(default_factory=dict, compare=False, repr=False)
    """The whole document as read, keys this Studio does not know included."""

    @property
    def newer(self) -> bool:
        """Whether a newer Studio made the folder format: read it, do not write it."""
        return self.format > FORMAT


def isd_folder(folder: Path) -> Path:
    return folder / ISD_FOLDER


def project_json(folder: Path) -> Path:
    return isd_folder(folder) / "project.json"


def create_layout(folder: Path) -> Path:
    """Make ``.isd/`` and its ``.gitignore`` where they are missing; return ``.isd/``.

    An existing ``.gitignore`` stays as it is. A ``.isd`` that is not a real folder (a
    link or a file) is refused: a write through a link would leave the project folder.
    """
    root = isd_folder(folder)
    try:
        root.mkdir(parents=True, exist_ok=True)
    except FileExistsError as exc:
        raise ProjectFileError("isd_not_a_folder", folder=folder) from exc
    _require_folder(root)
    ignore = root / ".gitignore"
    try:
        with ignore.open("x", encoding="utf-8") as file:
            file.write(GITIGNORE)
    except FileExistsError:
        pass
    return root


def is_link_or_junction(status: os.stat_result) -> bool:
    """Whether an ``lstat`` result is a symbolic link, or on Windows another name for a
    folder: a junction, or any reparse point that is a name surrogate.

    Python 3.11 reports a junction as a folder: ``S_ISLNK`` is false for it, and that test
    stays first so that the function is right whichever way a Python version reports one.
    On Windows the tag of the reparse point says what it is (``st_reparse_tag``, which is
    there when ``st_file_attributes`` has ``FILE_ATTRIBUTE_REPARSE_POINT``). Bit 29 of a tag
    (``0x20000000``) says that the object is another name for something else in the system,
    which is what a symbolic link, a junction and a WSL link are, and what ``os.lstat`` itself
    treats as a link since Python 3.8. A cloud folder's placeholders and an app execution
    alias are reparse points too, with tags that lack the bit, and a project in a cloud
    folder must stay usable. This branch is written to Python's documentation and Microsoft's
    for reparse tags, and has not been executed on Windows: the tests give it a stand-in for
    the result.
    """
    if stat.S_ISLNK(status.st_mode):
        return True
    if not _WINDOWS:
        return False
    attributes = getattr(status, "st_file_attributes", 0)
    if not attributes & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0):
        return False
    tag = getattr(status, "st_reparse_tag", None)
    return tag is not None and bool(tag & _NAME_SURROGATE)


def _require_folder(root: Path) -> None:
    status = root.lstat()
    if not stat.S_ISDIR(status.st_mode) or is_link_or_junction(status):
        raise ProjectFileError("isd_not_a_folder", folder=root.parent)


def read_info(folder: Path) -> ProjectInfo | None:
    """The folder's ``project.json``, or None when it has none."""
    path = project_json(folder)
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return None
    except OSError as exc:  # an ``.isd/`` this account may not look into, say
        raise ProjectFileError(
            "identity_unread", folder=folder, detail=f"{path}: {exc}"
        ) from exc
    if not stat.S_ISREG(mode):
        raise ProjectFileError(
            "identity_damaged", folder=folder, detail=f"{path} is not a regular file"
        )
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ProjectFileError(
            "identity_unread", folder=folder, detail=f"{path}: {exc}"
        ) from exc
    except ValueError as exc:
        raise ProjectFileError(
            "identity_damaged", folder=folder, detail=f"{path}: {exc}"
        ) from exc
    return _info(path, document)


def _info(path: Path, document: object) -> ProjectInfo:
    def damaged(what: str) -> ProjectFileError:
        return ProjectFileError(
            "identity_damaged", folder=path.parent.parent, detail=f"{path}: {what}"
        )

    if not isinstance(document, dict):
        raise damaged("does not hold a JSON object")
    uuid = document.get("uuid")
    name = document.get("name")
    version = document.get("format")
    installation = document.get("installation")
    legacy = document.get("legacy_id")
    copied = document.get("copied_from")
    if not (isinstance(uuid, str) and _UUID_RE.fullmatch(uuid)):
        raise damaged("uuid is not a lowercase UUID")
    if not isinstance(name, str):
        raise damaged("name is not text")
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        raise damaged("format is not a version number")
    if not isinstance(installation, str):
        raise damaged("installation is not text")
    if legacy is not None and (not isinstance(legacy, int) or isinstance(legacy, bool)):
        raise damaged("legacy_id is not an integer")
    if copied is not None and not (
        isinstance(copied, str) and _UUID_RE.fullmatch(copied)
    ):
        raise damaged("copied_from is not a lowercase UUID")
    return ProjectInfo(uuid, name, version, installation, legacy, copied, document)


def write_info(
    folder: Path,
    *,
    uuid: str,
    name: str,
    installation: str,
    legacy_id: int | None = None,
    copied_from: str | None = None,
) -> ProjectInfo:
    """Write the first ``project.json`` of a folder; refuse to replace one.

    The refusal is made by the file system, not by a check before the write: the finished
    file is linked into place, which fails if another writer got there first.
    """
    create_layout(folder)
    document: dict[str, Any] = {
        "uuid": uuid,
        "name": name,
        "format": FORMAT,
        "installation": installation,
        "legacy_id": legacy_id,
        "copied_from": copied_from,
    }
    info = _info(project_json(folder), document)
    if project_json(folder).exists():
        raise ProjectFileError("identity_exists", folder=folder)
    _replace(folder, document, replace=False)
    return info


def update_info(folder: Path, **keys: Any) -> ProjectInfo:
    """Set the named keys of ``project.json`` and keep every other key as it was."""
    current = read_info(folder)
    if current is None:
        raise ProjectFileError("identity_gone", folder=folder)
    if current.newer:
        raise ProjectFileError(
            "identity_newer", folder=folder, detail=f"format {current.format}"
        )
    document = {**current.raw, **keys}
    info = _info(project_json(folder), document)
    _replace(folder, document)
    return info


def _replace(folder: Path, document: dict[str, Any], *, replace: bool = True) -> None:
    root = isd_folder(folder)
    _require_folder(root)
    text = json.dumps(document, indent=2, ensure_ascii=False) + "\n"
    temporary = root / f".project-{secrets.token_hex(8)}.tmp"
    try:
        with temporary.open("x", encoding="utf-8") as file:
            file.write(text)
            file.flush()
            sync_file(file.fileno())
        if replace:
            os.replace(temporary, project_json(folder))
        else:
            _link(temporary, project_json(folder), text)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    temporary.unlink(missing_ok=True)  # after a link, the temporary name remains
    sync_folder(root)


def _link(temporary: Path, target: Path, text: str) -> None:
    """Put a finished file in place if, and only if, nothing is there.

    On a file system that has no hard links (exFAT, for one) the file is created exclusively
    and written in place. That is the price of refusing a second writer without ``link``, and
    its one gap is a crash in the middle of the write: a half-written ``project.json`` stays
    and every later open refuses the folder as unreadable. What the person does about it
    depends on what is in ``.isd/`` (the caller says so): with no store the folder never became
    a project, and with one the file is restored from a backup, never simply deleted.
    """
    try:
        os.link(temporary, target)
    except FileExistsError as exc:
        raise ProjectFileError("identity_exists", folder=target.parent.parent) from exc
    except OSError:
        # A file system without hard links: create the file exclusively. A reader that
        # sees it half written reports it and leaves it alone.
        try:
            with target.open("x", encoding="utf-8") as file:
                file.write(text)
                file.flush()
                sync_file(file.fileno())
        except FileExistsError as exc:
            raise ProjectFileError(
                "identity_exists", folder=target.parent.parent
            ) from exc


def leftover_names(folder: Path) -> list[Path]:
    """The temporary names in ``.isd/`` that a write of ``project.json`` has made.

    A first ``project.json`` is a link to one of them, so for a moment, or for good when the
    writer was killed between the link and the removal, the file has two names.
    """
    return list(isd_folder(folder).glob(_TEMPORARY))


def remove_leftovers(folder: Path) -> list[Path]:
    """Delete temporary files that a crash left in ``.isd/``; return what was removed.

    Only the holder of the owner lock may call this. From any other process it deletes the
    temporary file the owner is writing, and the owner's rename then fails.
    """
    removed = []
    for path in leftover_names(folder):
        path.unlink(missing_ok=True)
        removed.append(path)
    return removed
