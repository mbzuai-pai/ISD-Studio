from pathlib import Path

import pytest
from pydantic import ValidationError

from isd_studio.providers import models_api, predictions


def test_workflow_constraints_come_from_training_families(tmp_path: Path) -> None:
    interface = predictions.workflow_info(tmp_path, "10M-Alpha", "molecular_interface")
    assert interface["seed"] == 0
    assert interface["available_seeds"] == [0, 1, 2, 3, 4]
    assert interface["head_path"] == "10M-Alpha/interaction/interface"
    assert not predictions.workflow_info(
        tmp_path, "10M-Alpha", "molecular_interface", 44
    )["ready"]
    structure = predictions.workflow_info(tmp_path, "10M-Alpha", "secondary_structure")
    assert structure["head_path"] == "10M-Alpha/structure/bprna/seed-44"
    assert structure["max_length"] == 499
    protein = predictions.workflow_info(tmp_path, "10M-Alpha", "rna_protein_binding")
    assert protein["min_length"] == protein["max_length"] == 100
    mutation = predictions.workflow_info(tmp_path, "33M-Beta", "mutation_effect")
    assert mutation["head_path"] is None and mutation["seed"] is None
    assert mutation["depth"] is None and mutation["fixed_depth"] == 5


def test_pretrained_head_constraints_checked_before_inference() -> None:
    with pytest.raises(ValueError, match="K=12"):
        predictions.predict_batch(
            "rna_classification",
            "10M-Alpha",
            [{"id": "r", "sequence": "ACGU"}],
            depth=4,
        )
    with pytest.raises(ValueError, match="499"):
        predictions.predict_batch(
            "secondary_structure", "10M-Alpha", [{"id": "r", "sequence": "A" * 500}]
        )
    with pytest.raises(ValueError, match="100"):
        predictions.predict_batch(
            "rna_protein_binding", "10M-Alpha", [{"id": "r", "sequence": "A" * 99}]
        )
    with pytest.raises(ValidationError):
        models_api.PredictionRequest.model_validate(
            {
                "model": "10M-Alpha",
                "workflow": "rna_classification",
                "records": [{"id": "a", "sequence": "ACGU"}],
                "head_path": "/arbitrary/file",
            }
        )


def test_mutations_need_explicit_matching_reference_and_coordinates() -> None:
    assert predictions.checked_variants(
        "ACGU", [{"position": 4, "ref": "u", "alt": "a"}]
    ) == [{"position": 4, "ref": "U", "alt": "A"}]
    for variants in (
        [],
        [{"position": 0, "ref": "A", "alt": "G"}],
        [{"position": 1, "ref": "U", "alt": "G"}],
        [{"position": 3, "ref": "G", "alt": "G"}],
    ):
        with pytest.raises(ValueError):
            predictions.checked_variants("ACGU", variants)
    with pytest.raises(ValueError, match="no trained head"):
        predictions.predict_batch(
            "mutation_effect", "10M-Alpha", [{"id": "r", "sequence": "ACGU"}], seed=44
        )
