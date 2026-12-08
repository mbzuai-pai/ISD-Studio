from typing import cast

import pytest

from isd_studio.core.provider import (
    Capability,
    Provider,
    RunRequest,
    RunResult,
    UnsupportedCapability,
    dispatch,
)


def length_embedding(request: RunRequest) -> RunResult:
    sequence = request["inputs"]["sequence"]
    if not isinstance(sequence, str):
        raise TypeError("sequence must be a string")
    return {
        "outputs": {"id": request["inputs"]["id"], "vector": [len(sequence)]},
        "model_id": "example/sequence-length",
        "model_revision": "1",
        "data_source": request["data_source"],
        "parameters": request["parameters"],
    }


provider: Provider = {"embed": length_embedding}
request: RunRequest = {
    "inputs": {"id": "s1", "sequence": "ABCD"},
    "data_source": "typed example",
    "parameters": {},
}


def test_dispatch_preserves_sequence_identity_and_run_context() -> None:
    assert set(provider) == {"embed"}
    assert dispatch(provider, "embed", request) == {
        "outputs": {"id": "s1", "vector": [4]},
        "model_id": "example/sequence-length",
        "model_revision": "1",
        "data_source": "typed example",
        "parameters": {},
    }


def test_dispatch_rejects_unavailable_capability() -> None:
    with pytest.raises(UnsupportedCapability, match="predict"):
        dispatch(provider, "predict", request)


@pytest.mark.parametrize("name", ["generate", "intervene"])
def test_reserved_operations_are_unavailable_even_if_supplied(name: str) -> None:
    capability = cast(Capability, name)  # A name arriving from an untyped caller.
    with pytest.raises(UnsupportedCapability, match=name):
        dispatch({capability: length_embedding}, capability, request)


def test_provider_input_error_remains_distinguishable() -> None:
    invalid: RunRequest = {**request, "inputs": {"id": "s1", "sequence": 4}}
    with pytest.raises(TypeError, match="sequence must be a string"):
        dispatch(provider, "embed", invalid)
