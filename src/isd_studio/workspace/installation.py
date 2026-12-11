"""The installation ID: one UUID for a data directory (ADR 0003, section 2).

It names the Studio data directory a project was made in, so that a folder written by
another installation can be told from one this registry issued (``project.json`` keeps
it). The file is written once and never changed. A damaged file is reported and left as
it is: making a new ID would turn every project of this installation into a stranger's.
"""

import json
import os
import re
import secrets
import time
import uuid
from pathlib import Path
from typing import Final

from isd_studio.workspace.durable import sync_file, sync_folder

__all__ = ["FILE", "InstallationError", "installation_id"]

FILE: Final = "installation.json"
FORMAT: Final = 1
_ID_RE = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
)
_WAIT: Final = 2.0  # seconds a reader waits for a file that another process is writing


class InstallationError(RuntimeError):
    """The installation file exists and cannot be used."""


def installation_id(data_dir: Path) -> str:
    """The ID of the installation whose data directory is ``data_dir``, made on first use.

    Two processes that call this at once get the same ID: the file is created whole in a
    temporary name and linked into place, which fails for the second.
    """
    path = data_dir / FILE
    if not path.exists():
        data_dir.mkdir(parents=True, exist_ok=True)
        _create(path)
    return _read(path)


def _create(path: Path) -> None:
    content = json.dumps({"format": FORMAT, "id": str(uuid.uuid4())}).encode()
    temporary = path.with_name(f".installation-{secrets.token_hex(8)}.tmp")
    try:
        with temporary.open("xb") as file:
            file.write(content)
            file.flush()
            sync_file(file.fileno())
        try:
            os.link(temporary, path)
        except FileExistsError:
            return  # another process was first
        except OSError:
            # A file system without hard links: create the file exclusively. A reader
            # that sees it half written waits, as it does for any other process.
            try:
                with path.open("xb") as file:
                    file.write(content)
                    file.flush()
                    sync_file(file.fileno())
            except FileExistsError:
                return
        sync_folder(path.parent)  # the new name, or the ID could be made again
    finally:
        temporary.unlink(missing_ok=True)


def _read(path: Path) -> str:
    deadline = time.monotonic() + _WAIT
    while True:
        try:
            document = json.loads(path.read_text(encoding="utf-8"))
            value = document["id"] if isinstance(document, dict) else None
        except (OSError, ValueError, KeyError) as exc:
            problem: Exception = exc
        else:
            if isinstance(value, str) and _ID_RE.fullmatch(value):
                return value
            problem = ValueError("it holds no installation ID")
        if time.monotonic() >= deadline:
            raise InstallationError(
                f"{path} is not a usable installation file ({problem}). Studio leaves "
                "it as it is; restore it from a backup, or remove it and accept that "
                "projects made here will be treated as another installation's."
            ) from problem
        time.sleep(0.05)
