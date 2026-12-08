"""Shared provider operations and the JSON values exchanged by Studio clients."""

from collections.abc import Callable, Mapping
from typing import Literal, NotRequired, TypeAlias, TypedDict, get_args

Capability: TypeAlias = Literal["predict", "embed", "interpret", "train", "evaluate"]
JsonValue: TypeAlias = (
    str | int | float | bool | None | list["JsonValue"] | dict[str, "JsonValue"]
)


class RunRequest(TypedDict):
    inputs: dict[str, JsonValue]
    data_source: str
    parameters: dict[str, JsonValue]


class RunResult(TypedDict):
    outputs: dict[str, JsonValue]
    model_id: str
    model_revision: str
    data_source: str
    parameters: dict[str, JsonValue]
    evaluation_protocol: NotRequired[str]


Provider: TypeAlias = Mapping[Capability, Callable[[RunRequest], RunResult]]


class UnsupportedCapability(ValueError):
    """The requested operation is unavailable for this provider."""


def dispatch(
    provider: Provider, capability: Capability, request: RunRequest
) -> RunResult:
    """Call the advertised operation, leaving domain-specific checks to the provider."""
    if capability not in get_args(Capability) or capability not in provider:
        raise UnsupportedCapability(f"Unsupported capability: {capability}")
    return provider[capability](request)
