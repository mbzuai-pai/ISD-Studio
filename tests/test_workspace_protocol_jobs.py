"""The job operations' parameter models, as the protocol package holds them (#118).

``test_v1_contract.py`` holds what they accept and refuse to what version 1.0 did.
"""

from typing import get_args

from isd_studio import bench, bench_api, job_inputs, reports
from isd_studio.atlas import api as atlas_api
from isd_studio.providers import models_api
from isd_studio.runtime import JOB_HANDLERS
from isd_workspace_protocol import JOB_PARAMETERS, MODELS, Strategy


def test_every_scientific_job_operation_has_a_parameter_model() -> None:
    assert set(JOB_PARAMETERS) == set(JOB_HANDLERS) - {"runtime.check_device"}
    assert set(job_inputs.CHECKS) <= set(JOB_PARAMETERS)
    assert set(JOB_PARAMETERS.values()) <= set(MODELS)


def test_the_service_checks_a_job_with_the_protocols_model() -> None:
    assert JOB_PARAMETERS == {
        "models.predict": models_api.PredictionRequest,
        "models.embed": models_api.EmbeddingRequest,
        "atlas.inspect": atlas_api.InspectInput,
        "models.train_probe": bench_api.TrainRequest,
        "models.apply_probe": bench_api.ApplyRequest,
        "bench.compare": reports.CompareRequest,
    }


def test_the_split_strategies_are_the_ones_a_split_can_use() -> None:
    assert get_args(Strategy) == get_args(bench.Strategy)
