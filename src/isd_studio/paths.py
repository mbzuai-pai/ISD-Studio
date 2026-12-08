"""Platform-local storage shared by the Studio runtime and its providers."""

import os
import sys
from pathlib import Path


def data_directory() -> Path:
    override = os.environ.get("ISD_STUDIO_DATA_DIR")
    if override:
        return Path(override)
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/ISD Studio"
    if sys.platform == "win32":
        return Path(os.environ["LOCALAPPDATA"]) / "ISD Studio"
    return (
        Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
        / "isd-studio"
    )
