"""The Agent Skills that Studio's sessions get, and the folder that a session gets them from
(ADR 0022).

They are in ``skills/`` beside this file: in a checkout, in an installation and in the
desktop's service alike.
"""

import contextlib
import errno
import hashlib
import os
import re
import shutil
import tempfile
import time
from collections.abc import Mapping
from pathlib import Path

SKILLS = Path(__file__).parent / "skills"  # Studio's own
KEPT = "studio-skills"  # in the data folder
TRIES = 100  # folders of one content that something has changed, before giving up
# seconds; a folder of skills that has not been used for this long is removed
UNUSED = 30 * 24 * 3600
_OURS = re.compile(r"[0-9a-f]{16}(-\d+)?|\.new-.+")  # what may be removed there
_PASSED_OVER = (".DS_Store", "__pycache__")


def shipped(folder: Path = SKILLS) -> dict[str, bytes]:
    """Every file that a session gets, by its path from the skills folder: each skill
    without its ``tests/``."""
    files: dict[str, bytes] = {}

    def add(here: Path, path: str) -> None:
        for entry in here.iterdir():
            name = f"{path}/{entry.name}"
            if entry.name in _PASSED_OVER or name == f"{path.split('/')[0]}/tests":
                continue
            if entry.is_dir():
                add(entry, name)
            else:
                files[name] = entry.read_bytes()

    for skill in folder.iterdir():
        if skill.is_dir():
            add(skill, skill.name)
    return files


class Refused(OSError):
    """Studio itself gives no folder. The words are for the log, and have no path."""


def why(error: BaseException) -> str:
    """What a log may say of an error: Studio's own words, or its type and its errno's name,
    and no path."""
    if isinstance(error, Refused):
        return str(error)
    code = errno.errorcode.get(getattr(error, "errno", None) or 0, "")
    return f"{type(error).__name__} {code}".rstrip()


def prepare(data_dir: Path, files: Mapping[str, bytes]) -> Path:
    """A folder in the data folder that holds exactly ``files``, Studio's skills, to be
    named to a runtime.

    The folder is named after what it holds. It is written beside and renamed into place,
    so it is whole or not there, and one that no longer holds that (a session with full
    access can write anywhere) is left alone and another is used. No folder that exists is
    written to. Raises OSError where there is no file or the folder cannot be had.
    """
    if not files:
        raise Refused("there are no skills to give")
    data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    top = data_dir.resolve() / KEPT  # a runtime takes absolute paths
    top.mkdir(mode=0o700, exist_ok=True)
    if top.resolve() != top:  # what is removed in it would be removed somewhere else
        raise Refused(f"{KEPT} is a link")
    content = hashlib.sha256()
    for path, data in sorted(files.items()):
        content.update(f"{path}\0{len(data)}\0".encode())
        content.update(data)
    name = content.hexdigest()[:16]
    for number in range(1, TRIES + 1):
        folder = top / (name if number == 1 else f"{name}-{number}")
        new = not os.path.lexists(folder)
        if new:
            _write(folder, files)
        if _holds(folder, files):
            os.utime(folder)  # it is in use, so it is not one of the unused
            _remove_unused(top, keep=folder)
            return folder
        if new:  # this disk does not keep what it gets: others would fare no better
            raise Refused("a new folder of Studio's skills does not hold what it got")
    _remove_unused(top)  # the old of them go, and their names are free again
    raise Refused(f"{TRIES} folders of Studio's skills have been changed")


def _write(folder: Path, files: Mapping[str, bytes]) -> None:
    new = Path(tempfile.mkdtemp(prefix=".new-", dir=folder.parent))  # owner only
    try:
        for path, data in files.items():
            target = new / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        try:
            os.rename(new, folder)
        except OSError:
            if not os.path.lexists(folder):  # else another process has just made it
                raise
    finally:
        shutil.rmtree(new, ignore_errors=True)  # gone already where the rename held


def _holds(folder: Path, files: Mapping[str, bytes]) -> bool:
    """Whether ``folder`` has these files with this content, and no other file or link."""
    found = set()
    try:
        if folder.is_symlink():
            return False
        for here, folders, names in os.walk(folder):
            if any(os.path.islink(os.path.join(here, name)) for name in folders):
                return False
            for name in names:
                if name == ".DS_Store":  # a file browser's, and read by nothing
                    continue
                path = Path(here, name)
                relative = path.relative_to(folder).as_posix()
                data = files.get(relative)
                # the size first: what was put there may be large, or a pipe
                if (
                    data is None
                    or path.is_symlink()
                    or not path.is_file()
                    or path.stat().st_size != len(data)
                    or path.read_bytes() != data
                ):
                    return False
                found.add(relative)
    except OSError:
        return False
    return found == set(files)


def _remove_unused(top: Path, keep: Path | None = None) -> None:
    """Remove the folders that have not been used for a long time, as those of an earlier
    Studio, but never ``keep``, whatever the disk's clock says."""
    oldest = time.time() - UNUSED
    with contextlib.suppress(OSError):
        for entry in top.iterdir():
            if entry == keep or not _OURS.fullmatch(entry.name):
                continue
            if entry.lstat().st_mtime < oldest:
                shutil.rmtree(entry, ignore_errors=True)  # not through a link
