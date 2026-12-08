from pathlib import Path

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from isd_studio.providers import riboloop
from isd_studio.runtime import PredictionInput, predict_rna, riboloop_status


def test_unconfigured_provider_stays_offline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = tmp_path / "data"
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(data))
    assert riboloop_status()["ready"] is False
    assert "--install-riboloop" in str(riboloop_status()["setup_command"])
    with pytest.raises(HTTPException) as error:
        predict_rna(PredictionInput(sequence="acgu"))
    assert error.value.status_code == 503
    assert not data.exists()


def test_sequence_mapping_and_model_limit() -> None:
    assert riboloop.normalize_sequence(" au\nCC g ") == "AUCCG"
    assert riboloop.normalize_sequence("a" * 1022) == "A" * 1022
    for sequence in ("", "ACGT", "A" * 1023, ">seq\nAUCG"):
        with pytest.raises(HTTPException) as error:
            predict_rna(PredictionInput(sequence=sequence))
        assert error.value.status_code == 422


def test_request_has_no_executable_or_path_fields() -> None:
    with pytest.raises(ValidationError):
        PredictionInput.model_validate({"sequence": "ACGU", "model_path": "/other"})


def test_declining_download_changes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    target = tmp_path / "data"
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(target))
    monkeypatch.setattr("builtins.input", lambda _: "n")
    riboloop.install()
    assert not target.exists()
