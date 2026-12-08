from importlib.metadata import distribution
from pathlib import Path

import isd_studio


def test_installed_package_matches_distribution() -> None:
    dist = distribution("isd-studio")
    assert dist.metadata["Name"] == "isd-studio"
    assert Path(isd_studio.__file__).is_file()
