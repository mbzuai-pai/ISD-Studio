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


def default_projects_directory() -> Path:
    """The folder that version 1.0 projects are migrated into when the person chose none."""
    return Path.home() / "ISD Studio Projects"
