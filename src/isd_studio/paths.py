"""Platform-local storage shared by the Studio runtime and its providers."""

import os
import sys
from pathlib import Path


def data_directory() -> Path:
    override = os.environ.get("ISD_STUDIO_DATA_DIR")
    if override:
        return Path(override)
    return default_data_directory()


def default_data_directory() -> Path:
    """The data folder used when ISD_STUDIO_DATA_DIR is not set."""
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/ISD Studio"
    if sys.platform == "win32":
        return Path(os.environ["LOCALAPPDATA"]) / "ISD Studio"
    return (
        Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
        / "isd-studio"
    )


def projects_directory() -> Path:
    """Where project folders are made when the person chose no folder: version 1.0's
    projects migrate into it, and a project made through a v1 route is created in it.

    ``ISD_STUDIO_PROJECTS_DIR`` names another folder, as ``ISD_STUDIO_DATA_DIR`` does for the
    data folder; a service and the programs that start it share the variable.
    """
    return chosen_projects_directory() or default_projects_directory()


def chosen_projects_directory() -> Path | None:
    """The folder ``ISD_STUDIO_PROJECTS_DIR`` names, or None. It is somebody's choice, so
    Studio does not make it when it is not there (``ready_projects_folder``)."""
    override = os.environ.get("ISD_STUDIO_PROJECTS_DIR")
    return Path(override) if override else None


def default_projects_directory() -> Path:
    """The folder used when ISD_STUDIO_PROJECTS_DIR is not set: ``ISD Studio Projects`` in
    the home folder."""
    return Path.home() / "ISD Studio Projects"
