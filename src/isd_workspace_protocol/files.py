"""What ``GET …/files`` answers: one folder of the project, or the files that a search of
the whole folder finds (ADR 0003, section 6). No file is opened for either.
"""

from typing import Literal

from isd_workspace_protocol.base import Lineage, ProtocolModel
from isd_workspace_protocol.refs import ResourceRef

__all__ = [
    "FileKind",
    "FileList",
    "FileMatches",
    "FileViewer",
    "FoundFile",
    "ListedFile",
]

FileKind = Literal["folder", "file", "link", "other"]
"""``link`` is a symbolic link or a junction, which is never followed; ``other`` is what
is neither, such as a pipe."""

FileViewer = Literal[
    "table", "text", "document", "figure", "arrays", "structure", "sequences"
]


class ListedFile(ProtocolModel):
    """One entry of a folder."""

    name: str
    """As the disk has it. Bytes that are no text show as U+FFFD; ``ref`` is then null."""
    ref: ResourceRef | None
    """``isd://<project>/file/<path>``, unpinned, with the name to show. Null where no
    reference can hold the name: bytes that are no text, a backslash, or a drive letter at
    the start of the path."""
    kind: FileKind | str
    size: int | None
    """Bytes of a file; null for what is no file."""
    changed_at: str | None
    """When a file was last written, as ``…+00:00``; null for what is no file, and where
    the disk says a time that no date holds."""
    viewer: FileViewer | str | None
    """Which viewer opens a file, by the suffix of its name; null where none does. A
    viewer that a newer Studio added is any string: the window shows the file's details."""
    hidden: bool
    """The name begins with a dot."""
    artifact: ResourceRef | None
    """The artifact that is registered at this path, pinned at its latest, with its
    label; the newest where several are."""


class FoundFile(ListedFile):
    folder: str
    """The folder that it is in, from the top, with ``/``; empty at the top."""


class FileList(ProtocolModel):
    """One folder."""

    lineage: Lineage
    rev: int
    """The answer is no older than this revision."""
    folder: str
    """As it was asked for; empty for the top."""
    total: int
    """Entries of the folder, those of other pages too."""
    left_out: int
    """Entries that are not listed, here or on another page: what the watcher does not
    look at, such as ``.git``."""
    items: list[ListedFile]
    """Folders first, then by name."""
    next: str | None
    """Send as ``after`` for the next page; null at the end."""


class FileMatches(ProtocolModel):
    """The files of the whole folder whose path has every word that was looked for."""

    lineage: Lineage
    rev: int
    total: int
    """Files that were found, of which ``items`` are the best."""
    whole: bool
    """False where not all of the folder was looked through, for its size or for a folder
    in it that could not be read."""
    items: list[FoundFile]
    """Best first."""
