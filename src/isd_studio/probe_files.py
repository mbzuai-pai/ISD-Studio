"""How the file of a saved probe of a project in a folder is read, by a command and by its
job (ADR 0023).

Where the file is, is what ``.isd/`` says, which is not to be taken on trust. It is read by a
process of its own (:mod:`~isd_studio.workspace.reading`), which follows no link on the
way, waits for no pipe, reads no file with a second name or larger than :data:`LIMIT`, and
drops no lock of the service when it closes what it opened.
"""

import os
from pathlib import Path
from typing import Final

from isd_studio.workspace.reader import HASH_LIMIT, NoAnswer, Reader
from isd_studio.workspace.reads import file_at
from isd_studio.workspace.registry import is_studio_database
from isd_studio.workspace.words import say

__all__ = ["LIMIT", "Unread", "probe_bytes"]

LIMIT: Final = HASH_LIMIT
"""No larger file is read as a probe."""


class Unread(ValueError):
    """The file of a probe is not read. ``code`` is the protocol's error code."""

    def __init__(self, code: str, sentence: str, artifact_id: int) -> None:
        super().__init__(say(sentence, artifact=artifact_id))
        self.code = code


def probe_bytes(
    folder: Path, data_dir: Path, artifact_id: int, storage: str, path: str
) -> bytes:
    """The file of the artifact, which its row places at ``path`` with ``storage``, as the
    project's service reads it. Raises :class:`Unread`."""
    gone = Unread("stale", "probe_gone", artifact_id)
    refused = Unread("invalid", "probe_unreadable", artifact_id)
    file = file_at(folder, storage, path, outside=True)
    if file is None:
        raise refused if os.path.lexists(folder / path) else gone
    if is_studio_database(file, data_dir):
        raise refused
    reader = Reader(file.parent)
    try:
        data = reader.content(file.name, LIMIT)
    except FileNotFoundError:
        raise gone from None
    except (OSError, NoAnswer):
        raise Unread("unavailable", "probe_no_answer", artifact_id) from None
    finally:
        reader.close()
    if data is None:
        raise refused
    return data
