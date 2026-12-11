"""A test never reaches the data folder of the account that runs it."""

from pathlib import Path

import pytest

from isd_studio.paths import data_directory


def test_a_test_has_a_private_data_folder(private_data_directory: Path) -> None:
    assert data_directory() == private_data_directory


def test_a_test_without_a_data_folder_fails_instead_of_using_the_real_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("ISD_STUDIO_DATA_DIR")
    with pytest.raises(AssertionError, match="real data folder"):
        data_directory()
