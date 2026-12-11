"""Folders where SQLite is at risk: cloud-synced and network folders (ADR 0003, section 2).

A project is a folder with a database in it. A sync client can copy ``studio.sqlite3``
while it is being written and leave conflicted copies; a network file system may not lock
or share memory the way WAL needs. Studio recognises what it can, warns once per project,
offers another folder, and never refuses: version 1.0 projects migrated into one must keep
opening, detection can only be best effort, and refusing would lock people out of their
own data. On a network file system the store uses a rollback journal instead of WAL.

``detect`` looks at the path (the names that sync clients give their folders, and every
folder under macOS's ``Library/CloudStorage/``, which is where File Provider clients put
theirs), at marker files, at the sync roots Windows names in the environment, and at the mount
table. It changes nothing. Every source it reads can be passed in, so the tests read none of
this computer's, and the marker search can be told where to stop.

What it does not recognise, because the path does not say: iCloud's Desktop and Documents
sync, whose folders stay ``~/Desktop`` and ``~/Documents``; FUSE on macOS (``macfuse``); and
any client that puts its folder somewhere it does not name. Those open without a warning.
"""

import os
import re
import subprocess
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path, PurePath
from typing import Final, Literal

__all__ = [
    "Hazard",
    "Mount",
    "detect",
    "mount_table",
    "network_mounts",
    "parse_mount_output",
    "parse_mountinfo",
    "uses_network_journal",
]

NETWORK_FILE_SYSTEMS: Final = frozenset(
    {
        "nfs",
        "nfs4",
        "cifs",
        "smb",
        "smb2",
        "smb3",
        "smbfs",
        "afpfs",
        "afs",
        "9p",
        "ncpfs",
        "ceph",
        "glusterfs",
        "lustre",
        "gpfs",
        "beegfs",
        "orangefs",
        "webdav",
        "davfs",
    }
)
_NETWORK_FUSE: Final = ("sshfs", "rclone", "s3fs", "gcsfuse", "davfs", "gvfs")
_MARKERS: Final = {".dropbox": "Dropbox", ".dropbox.cache": "Dropbox"}
_FOLDER_NAMES: Final = (
    (re.compile(r"dropbox( \(.*\))?"), "Dropbox"),
    (re.compile(r"onedrive([ -].*)?"), "OneDrive"),
    (re.compile(r"icloud ?drive|com~apple~clouddocs"), "iCloud Drive"),
    (re.compile(r"google ?drive(-.*)?|my drive"), "Google Drive"),
    (re.compile(r"box sync|box-box"), "Box"),  # a folder that is only named box is not
    (re.compile(r"pcloud( drive)?"), "pCloud"),
    (re.compile(r"nextcloud"), "Nextcloud"),
)
_SYNC_ENVIRONMENT: Final = (
    ("OneDrive", "OneDrive"),
    ("OneDriveConsumer", "OneDrive"),
    ("OneDriveCommercial", "OneDrive"),
)


@dataclass(frozen=True, slots=True)
class Mount:
    """One entry of the mount table."""

    point: str
    fstype: str


@dataclass(frozen=True, slots=True)
class Hazard:
    """A reason to warn about a folder."""

    kind: Literal["cloud", "network"]
    name: str
    """The sync client (``Dropbox``) or the file system type (``nfs4``)."""

    @property
    def warning(self) -> str:
        """What to say to the person, once per project."""
        if self.kind == "cloud":
            return (
                f"This folder is synced by {self.name}. The sync client can copy the "
                "project's database while it is being written and leave conflicted "
                "copies. A folder that is not synced is safer; Studio does not move the "
                "project for you."
            )
        return (
            f"This folder is on a network file system ({self.name}). Studio keeps the "
            "project's database in a mode that suits it, but open the project on one "
            "computer at a time."
        )


def uses_network_journal(hazards: Sequence[Hazard]) -> bool:
    """Whether the store should use a rollback journal rather than WAL."""
    return any(h.kind == "network" for h in hazards)


def detect(
    folder: Path,
    *,
    mounts: Sequence[Mount] | None = None,
    environment: Mapping[str, str] | None = None,
    stop_at: Path | None = None,
) -> list[Hazard]:
    """Every hazard Studio recognises for ``folder``, cloud first. Best effort.

    ``mounts`` and ``environment`` default to this computer's; tests pass their own.
    The search for marker files stops at ``stop_at`` when that is an ancestor of the
    folder, and goes to the root otherwise.
    """
    found: list[Hazard] = []
    cloud = _cloud(folder, os.environ if environment is None else environment, stop_at)
    if cloud is not None:
        found.append(Hazard("cloud", cloud))
    network = _network(folder, mount_table() if mounts is None else mounts)
    if network is not None:
        found.append(Hazard("network", network))
    return found


def _cloud(
    folder: Path, environment: Mapping[str, str], stop_at: Path | None
) -> str | None:
    paths = {folder, folder.resolve()}
    for path in paths:
        parts = path.parts
        for index, part in enumerate(parts):
            lowered = part.lower()
            for pattern, name in _FOLDER_NAMES:
                if pattern.fullmatch(lowered):
                    return name
            if index > 0 and parts[index - 1] == "Library":
                if lowered == "mobile documents":
                    return "iCloud Drive"
                if lowered == "cloudstorage" and index + 1 < len(parts):
                    # File Provider clients each get a folder here, named
                    # ``<Provider>-<account>``: every one of them is synced.
                    return _provider(parts[index + 1])
        for ancestor in (path, *path.parents):
            for marker, name in _MARKERS.items():
                if (ancestor / marker).exists():
                    return name
            if stop_at is not None and ancestor == stop_at:
                break
    for variable, name in _SYNC_ENVIRONMENT:
        root = environment.get(variable)
        if root and _inside(folder.resolve(), Path(root)):
            return name
    return None


def _provider(name: str) -> str:
    """The provider of a ``Library/CloudStorage/<Provider>-<account>`` folder."""
    provider = name.partition("-")[0].strip() or name
    for pattern, known in _FOLDER_NAMES:
        if pattern.fullmatch(provider.lower()):
            return known
    return provider


def _inside(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root.resolve())
    except ValueError:
        return False
    return True


def _network(folder: Path, mounts: Sequence[Mount]) -> str | None:
    resolved = folder.resolve()
    if sys.platform == "win32":
        return _network_windows(resolved)
    best: Mount | None = None
    for mount in mounts:
        # By the text of the mount point, never by resolving it: that would ask the file
        # system, and a mount whose server is gone does not answer.
        point = PurePath(mount.point)
        if resolved.is_relative_to(point) and (
            best is None or len(point.parts) > len(PurePath(best.point).parts)
        ):
            best = mount
    if best is not None and _is_network(best.fstype):
        return best.fstype
    return None


def _is_network(fstype: str) -> bool:
    lowered = fstype.lower()
    if lowered in NETWORK_FILE_SYSTEMS:
        return True
    return lowered.startswith("fuse.") and any(
        name in lowered for name in _NETWORK_FUSE
    )


def network_mounts(mounts: Sequence[Mount]) -> list[Mount]:
    """The entries of a mount table that are network file systems."""
    return [m for m in mounts if _is_network(m.fstype)]


def _network_windows(path: Path) -> str | None:  # pragma: no cover - Windows only
    text = str(path)
    if text.startswith("\\\\") and not text.startswith(("\\\\?\\", "\\\\.\\")):
        return "UNC"
    if text.startswith("\\\\?\\UNC\\"):
        return "UNC"
    import ctypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
    anchor = PurePath(text).anchor
    if kernel.GetDriveTypeW(anchor) == 4:  # DRIVE_REMOTE
        return "a network drive"
    return None


def parse_mountinfo(text: str) -> list[Mount]:
    """The mounts of Linux's ``/proc/self/mountinfo``."""
    mounts = []
    for line in text.splitlines():
        head, separator, tail = line.partition(" - ")
        fields = head.split()
        rest = tail.split()
        if not separator or len(fields) < 5 or not rest:
            continue
        mounts.append(Mount(_unescape(fields[4]), rest[0]))
    return mounts


def _unescape(text: str) -> str:
    return re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), text)


def parse_mount_output(text: str) -> list[Mount]:
    """The mounts that macOS's ``mount`` prints: ``<source> on <point> (<type>, <flags>)``."""
    mounts = []
    for line in text.splitlines():
        match = re.fullmatch(r".* on (/.*?) \(([^,)]+)[,)].*", line)
        if match:
            mounts.append(Mount(match.group(1), match.group(2)))
    return mounts


def mount_table() -> list[Mount]:
    """This computer's mount table, or nothing where it cannot be read."""
    try:
        if sys.platform.startswith("linux"):
            with open(
                "/proc/self/mountinfo", encoding="utf-8", errors="replace"
            ) as file:
                return parse_mountinfo(file.read())
        if sys.platform == "darwin":
            output = subprocess.run(
                ["/sbin/mount"], capture_output=True, text=True, timeout=10, check=False
            )
            return parse_mount_output(output.stdout)
    except (OSError, subprocess.SubprocessError):
        return []
    return []
