"""Which of Studio's viewers opens a file of the project folder, by the suffix of its name.

One table for every route that has to say so. The suffixes are those that the reader of
each kind takes; a file that none takes and that is not text by its suffix has no viewer,
and the window shows its details. Capitals are the same, as in the routes.
"""

from pathlib import PurePosixPath
from typing import Final

from isd_studio.workspace import (
    arrayfiles,
    figurefiles,
    modelfiles,
    sequencefiles,
    structurefiles,
    tablefiles,
)

__all__ = ["TEXT", "viewer_of"]

DOCUMENTS: Final = (".md",)
TEXT: Final = (
    ".txt", ".log", ".out", ".err",
    ".py", ".r", ".js", ".ts", ".sh", ".sbatch",
    ".json", ".jsonl", ".yaml", ".yml", ".toml", ".ini", ".cfg",
    ".html", ".htm", ".css", ".xml", ".tex", ".bib",
)  # fmt: skip
"""The text route reads any file with no NUL; these are the ones that say by their name
that they are text."""

_VIEWERS: Final = {
    suffix: viewer
    for viewer, suffixes in (
        ("text", TEXT),
        ("document", DOCUMENTS),
        ("table", tablefiles.SUFFIXES),
        ("figure", figurefiles.SUFFIXES),
        ("arrays", arrayfiles.SUFFIXES),
        ("structure", (*structurefiles.SUFFIXES, *modelfiles.SUFFIXES)),
        ("sequences", sequencefiles.SUFFIXES),
    )
    for suffix in suffixes
}


def viewer_of(name: str) -> str | None:
    """The viewer of a file called ``name``, or None."""
    return _VIEWERS.get(PurePosixPath(name).suffix.lower())
