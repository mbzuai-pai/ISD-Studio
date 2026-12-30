"""The preview of the workspace service: off unless ``ISD_STUDIO_WORKSPACE_PREVIEW=1``, and
for development only (``docs/development/workspace-preview.md``).

With it, the service answers version 1.0's routes from project folders instead of version
1.0's database. It is not the switch of 2.0: its record says nothing of a storage
generation, and it starts only where both the data folder and the projects folder were
chosen and neither is the account's own, so that nobody's data is opened by trying it.
"""

import logging
import os
import secrets
import sqlite3
import threading
import time
import unicodedata
from functools import partial
from pathlib import Path
from typing import Final

from isd_studio import paths, service_end, workspace
from isd_studio.jobs import Jobs
from isd_studio.workspace.answering import looks
from isd_studio.workspace.projects import ProjectError, Projects
from isd_studio.workspace.registry import Registry, RegistryError

__all__ = ["VARIABLE", "Refused", "check", "open_projects", "stop", "wanted"]

VARIABLE: Final = "ISD_STUDIO_WORKSPACE_PREVIEW"
_FOLDERS: Final = ("ISD_STUDIO_DATA_DIR", "ISD_STUDIO_PROJECTS_DIR")

RUN: Final = secrets.token_hex(16)
"""What this run writes in its service record and nothing else does: how a migration tells
this service's own record from the record of a service of version 1.0."""

JOBS_WAIT: Final = 2.0
"""Seconds a stop waits for a job before it closes the projects all the same. The requests
under way have had up to four by then (``isd-studio serve``; the desktop's service gives
them two), and ``service_end.LIMIT`` ends the process after eight."""

_RECORD_SECONDS: Final = 1.0  # kept of the stop's limit for recording the jobs

log = logging.getLogger(__name__)


class Refused(RuntimeError):
    """The preview does not start; the message says why and what to do."""


def wanted() -> bool:
    return os.environ.get(VARIABLE) == "1"


def check() -> tuple[Path, Path]:
    """The data folder and the projects folder that a preview uses, or :class:`Refused`.

    Nothing is written before both folders are known to be neither of the account's own, nor
    inside one, nor around one. Then the list of projects is read, which makes it in the data
    folder where there is none, and the folders that it names are asked the same."""
    named = {variable: os.environ.get(variable) for variable in _FOLDERS}
    missing = [variable for variable, value in named.items() if not value]
    if missing:
        raise Refused(
            f"{VARIABLE}=1 starts only where {' and '.join(_FOLDERS)} are both set, so "
            f"that nobody's own data is opened by trying it. Not set: "
            f"{', '.join(missing)}. Name a folder of its own for each."
        )
    data, projects = (Path(named[variable] or "") for variable in _FOLDERS)
    for variable, folder in zip(_FOLDERS, (data, projects), strict=True):
        _refuse_the_accounts_own(folder, f"{variable} names")
    data = data.resolve()
    try:
        registry = Registry(data)
        listed = [entry.folder for entry in registry.entries()]
        chosen = registry.migration_parent()
    except (RegistryError, OSError, sqlite3.Error) as exc:
        raise Refused(f"The preview cannot read the list of projects: {exc}") from exc
    # A folder that does not answer is not waited for here: it is asked again when it is
    # first opened (``open_projects``).
    looks(
        listed,
        partial(
            _refuse_the_accounts_own, said="The list of projects in the data folder has"
        ),
        kind="preview, listed",
    )
    if chosen is not None:
        looks(
            [chosen],
            partial(
                _refuse_the_accounts_own,
                said="The data folder's choice for new projects is",
            ),
            kind="preview, chosen",
        )
    return data, projects


def open_projects(port: int | None) -> Projects:
    """The one :class:`Projects` of a preview, which everything that serves it shares."""
    data, projects = check()
    log.warning(
        "This service is a preview of the workspace, for development: data folder %s, "
        "projects folder %s.",
        data,
        projects,
    )
    return Projects(data, port=port, own_run=RUN, vet=_vet, watch=True)


def _vet(folder: Path) -> None:
    """Keep the preview off the account's own folders, at every folder it opens or makes
    a project in: one that did not answer at the start was not asked then."""
    try:
        _refuse_the_accounts_own(folder, "This is")
    except Refused as refused:
        log.warning("%s", refused)
        raise ProjectError("preview_own_data", folder=folder) from refused


def stop(jobs: Jobs) -> None:
    """End a preview's work, in order. The streams have ended by now (``runtime._Server``).

    The jobs are cancelled and waited for a little, on a thread of their own, so that
    neither a job nor the jobs' database can hold up what follows. What has not ended by
    then is logged and records nothing more of itself. The projects are closed, so that
    each is left as one file and no job that is still on its thread writes to one. Only then
    are those jobs recorded as interrupted.

    The process is ended ``service_end.LIMIT`` seconds after it was asked to end, whatever
    hangs. The projects are waited for until a second before that, so that a folder that
    does not answer leaves time to record the jobs."""
    ends = service_end.ends_at()
    if ends is None:  # not asked by a signal or a closed input: the same time from now
        ends = time.monotonic() + service_end.LIMIT
    closing = threading.Thread(target=_close, args=(jobs,), daemon=True)
    closing.start()
    closing.join(JOBS_WAIT)
    late = jobs.give_up()
    try:
        workspace.shutdown(ends - _RECORD_SECONDS)
    finally:
        try:
            jobs.record_interrupted(late)
        except Exception:  # the next start says the same of them
            log.exception("The interrupted jobs could not be recorded")


def _close(jobs: Jobs) -> None:
    try:
        jobs.close()
    except Exception:
        log.exception("The jobs could not be closed")


def _refuse_the_accounts_own(folder: Path, said: str) -> None:
    for own, called in (
        (paths.default_data_directory(), "data folder"),
        (paths.default_projects_directory(), "projects folder"),
    ):
        if _holds(own, folder) or _holds(folder, own):
            raise Refused(
                f"{said} {folder}, which is, holds or lies in {own}, the account's own "
                f"{called}. The preview opens nobody's own data: give it folders of its own."
            )


def _holds(outer: Path, inner: Path) -> bool:
    """Whether ``inner`` is ``outer`` or lies in it, by what the two paths lead to and not
    by their text: a link, another letter case or another way to the same folder is that
    folder."""
    wanted = _place(outer)
    led = Path(os.path.realpath(inner))
    return any(_place(path) == wanted for path in (led, *led.parents))


def _place(path: Path) -> tuple[int, int, tuple[str, ...]]:
    """Where a path leads: the folder that is there, by its device and number, and the names
    below it that are not there yet, as a system that matches names in any case would."""
    at = Path(os.path.realpath(path))
    missing: list[str] = []
    while True:
        try:
            found = os.stat(at)
        except (FileNotFoundError, NotADirectoryError):
            missing.append(unicodedata.normalize("NFC", at.name).casefold())
            at = at.parent
        except OSError as exc:
            raise Refused(
                f"The preview cannot tell where {path} leads ({exc.strerror or exc}), so "
                "it cannot tell that it is not the account's own. Choose another folder."
            ) from exc
        else:
            return found.st_dev, found.st_ino, tuple(reversed(missing))
