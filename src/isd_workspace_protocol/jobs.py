"""The parameters of the scientific job operations (ADR 0003, section 7).

A job is asked for as an operation and its ``parameters``. The service checks them
against the operation's model here when the job is submitted and again when it runs,
and another client of the service can take the operation's input schema from the same
model. These are version 1.0's requests, unchanged: what they accept, their defaults and
the words of a refusal are part of its contract (``tests/test_v1_contract.py``). A
docstring on one of these classes would change its schema, so they carry comments.
"""

from collections.abc import Mapping
from types import MappingProxyType
from typing import Final, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from isd_workspace_protocol.base import RequestModel

__all__ = [
    "JOB_PARAMETERS",
    "ApplyRequest",
    "CompareRequest",
    "EmbeddingRequest",
    "InspectInput",
    "PredictionRecord",
    "PredictionRequest",
    "SequenceInput",
    "SequenceRecord",
    "SplitOptions",
    "Strategy",
    "Substitution",
    "Task",
    "TrainRequest",
    "UnitChoice",
]

Strategy = Literal["random", "group", "similarity", "predefined"]
"""How a dataset is split; the same set as ``isd_studio.bench.Strategy``."""
Task = Literal["classification", "regression"]
UnitChoice = Literal["split", "record", "group"]


class SequenceRecord(RequestModel):
    id: str = Field(min_length=1)
    sequence: str = Field(max_length=16384)


# models.embed
class EmbeddingRequest(RequestModel):
    model: str
    records: list[SequenceRecord] = Field(min_length=1)
    level: Literal["sequence", "nucleotide", "both"] = "both"
    depth: int | None = None


class Substitution(RequestModel):
    position: int = Field(ge=1, strict=True)
    ref: str = Field(min_length=1, max_length=1)
    alt: str = Field(min_length=1, max_length=1)


class PredictionRecord(SequenceRecord):
    variants: list[Substitution] | None = None


# models.predict
class PredictionRequest(RequestModel):
    model: str
    workflow: str
    records: list[PredictionRecord] = Field(min_length=1)
    seed: int | None = None
    depth: int | None = None
    # Backbone precision; omitted means the default, which the chosen head's card gives.
    precision: Literal["float32", "bfloat16"] | None = None


# atlas.inspect
class InspectInput(RequestModel):
    model_config = ConfigDict(strict=True)
    sae: str
    feature: int = Field(ge=0)
    sequence: str = Field(max_length=16384)
    stages: list[int] | None = None
    attention_layer: int = Field(default=0, ge=0)
    attention_head: int = Field(default=0, ge=0)
    structure: str | None = None


class SplitOptions(RequestModel):
    strategy: Strategy = "random"
    seed: int = 42
    train_fraction: float = 0.7
    validation_fraction: float = 0.15
    similarity_threshold: float = Field(
        default=0.8,
        description="Similarity split: link records whose aligned identity over the "
        "shorter sequence is at least this value.",
    )
    kmer_size: int | None = Field(
        default=None,
        ge=1,
        description="Ignored. Accepted for requests written for Studio 0.5, whose "
        "similarity split compared k-mer sets; a similarity split that receives it "
        "says so in its warnings.",
        json_schema_extra={"deprecated": True},
    )
    similarity_work_limit: int | None = Field(
        default=None,
        ge=1,
        description="Similarity split in a training job: the most alignment work to "
        "accept, in dynamic-programming cells (default 300000000000, about a minute "
        "on one fast core). A split whose work is larger is refused before it "
        "starts. Raising it accepts a proportionally longer job, which reports its "
        "progress and can be cancelled. The split preview always uses the default.",
    )


# models.train_probe
class TrainRequest(RequestModel):
    dataset_id: int
    model: str = "10M-Alpha"
    depth: int | None = None
    task: Task
    architecture: Literal["linear", "mlp"] = "linear"
    split: SplitOptions = Field(default_factory=SplitOptions)
    epochs: int = Field(default=50, ge=1)
    learning_rate: float = Field(default=0.01, gt=0, allow_inf_nan=False)
    hidden_size: int = Field(default=32, ge=1)
    name: str = "Custom probe"


# A record given to a saved probe. Not a RequestModel: version 1.0 drops what such a
# record holds beyond these two.
class SequenceInput(BaseModel):
    id: str = Field(min_length=1)
    sequence: str = Field(min_length=1)


# models.apply_probe
class ApplyRequest(RequestModel):
    artifact_id: int
    records: list[SequenceInput] = Field(min_length=1)


# bench.compare
class CompareRequest(RequestModel):
    job_ids: list[int] = Field(min_length=2)
    name: str = Field(default="Held-out comparison", min_length=1)
    # The analysis unit. "split" (the default) follows the units the heads' split kept
    # together, or records when it kept none; "record" treats every held-out record as
    # independent; "group" uses the imported group labels.
    unit: UnitChoice | None = None
    # Seeds the random sign patterns of the test when it is not exact.
    seed: int | None = None
    # Names used before the analysis unit followed the split, still accepted:
    # bootstrap_unit is an explicit unit choice, bootstrap_seed the seed.
    bootstrap_unit: Literal["record", "group"] | None = None
    bootstrap_seed: int | None = None

    @model_validator(mode="after")
    def _one_value_each(self) -> Self:
        if (
            None not in (self.unit, self.bootstrap_unit)
            and self.unit != self.bootstrap_unit
        ):
            raise ValueError("unit and bootstrap_unit disagree; send unit only")
        if (
            None not in (self.seed, self.bootstrap_seed)
            and self.seed != self.bootstrap_seed
        ):
            raise ValueError("seed and bootstrap_seed disagree; send seed only")
        return self

    @property
    def analysis_unit(self) -> UnitChoice:
        return self.unit or self.bootstrap_unit or "split"

    @property
    def random_seed(self) -> int:
        for seed in (self.seed, self.bootstrap_seed):
            if seed is not None:
                return seed
        return 42


JOB_PARAMETERS: Final[Mapping[str, type[BaseModel]]] = MappingProxyType(
    {
        "models.predict": PredictionRequest,
        "models.embed": EmbeddingRequest,
        "atlas.inspect": InspectInput,
        "models.train_probe": TrainRequest,
        "models.apply_probe": ApplyRequest,
        "bench.compare": CompareRequest,
    }
)
"""The model of each scientific job operation's parameters. ``runtime.check_device``, the
desktop's look at a computing device, is a job too and has no model here: it reads its
one value, ``dtype``, itself."""
