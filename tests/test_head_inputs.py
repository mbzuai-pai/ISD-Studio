"""What the prediction worker hands a released head: precision (D8), the pair map (D5),
one record per pass at BF16 (D10) and float32 without TF32 in the workers (D9).

The provider's PyTorch and RiboLoop are replaced by small stand-ins, so these run in CI.
The real-model checks are in tests/scientific/test_real_resources.py and the release gate.
"""

import io
import json
import secrets
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, ClassVar

import pytest
from pydantic import ValidationError
from typer.testing import CliRunner

from isd_studio import probe_worker
from isd_studio.cli.app import app
from isd_studio.client import StudioClient
from isd_studio.providers import (
    models,
    models_api,
    models_worker,
    predictions,
    resources,
)
from isd_studio.providers import riboloop as rl
from isd_studio.providers.strict_float32 import strict_float32

TRNA = "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"


class Matrix:
    """The few tensor operations the worker applies to a head's pair map."""

    def __init__(self, rows: list[list[Any]]) -> None:
        self.rows = [list(r) for r in rows]

    def float(self) -> "Matrix":
        return self

    def cpu(self) -> "Matrix":
        return self

    def fill_diagonal_(self, value: Any) -> "Matrix":
        for i in range(len(self.rows)):
            self.rows[i][i] = value
        return self

    def __gt__(self, cutoff: Any) -> "Matrix":
        return Matrix([[v > cutoff for v in row] for row in self.rows])

    def nonzero(self) -> "Matrix":
        return Matrix(
            [[i, j] for i, row in enumerate(self.rows) for j, v in enumerate(row) if v]
        )

    def tolist(self) -> list[list[Any]]:
        return [list(r) for r in self.rows]


def triu(mask: Matrix, diagonal: int = 0) -> Matrix:
    return Matrix(
        [
            [bool(v) and j - i >= diagonal for j, v in enumerate(row)]
            for i, row in enumerate(mask.rows)
        ]
    )


class Rows:
    def __init__(self, n: int) -> None:
        self.n = n

    def __getitem__(self, _mask: object) -> int:
        return self.n


def stand_in(monkeypatch: pytest.MonkeyPatch, pair_map: list[list[float]]) -> None:
    """Fake torch, riboloop and riboloop.heads with a structure head returning pair_map."""
    n = len(pair_map)
    encoded = SimpleNamespace(token_embeddings=[Rows(n)], nucleotide_mask=[None])
    head = SimpleNamespace(
        config={"output": {"threshold": 0.5}},
        predict=lambda states: Matrix(pair_map),
    )
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(triu=triu))
    monkeypatch.setitem(
        sys.modules,
        "riboloop",
        SimpleNamespace(extract_embeddings=lambda *a, **k: encoded),
    )
    monkeypatch.setitem(
        sys.modules,
        "riboloop.heads",
        SimpleNamespace(load_head=lambda *a, **k: head),
    )


def test_self_pairs_are_zero_and_candidate_pairs_unchanged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A head output as released: symmetric, diagonal logit 0, so sigmoid gives 0.5 there.
    pair_map = [
        [0.5, 0.9, 0.2, 0.6],
        [0.9, 0.5, 0.7, 0.1],
        [0.2, 0.7, 0.5, 0.51],
        [0.6, 0.1, 0.51, 0.5],
    ]
    stand_in(monkeypatch, pair_map)
    request = {
        "workflow": "secondary_structure",
        "device": "cpu",
        "task": "structure/bprna",
        "seed": 44,
        "depth": 12,
        "records": [{"id": "r", "sequence": "ACGU"}],
    }
    output = models_worker.predict(None, None, "10M-Alpha", Path("."), request)[0][
        "output"
    ]
    matrix = output["pair_probabilities"]
    assert [matrix[i][i] for i in range(4)] == [0.0] * 4
    # Off-diagonal probabilities and the 1-based strict upper-triangle candidates are untouched.
    assert all(
        matrix[i][j] == pair_map[i][j] for i in range(4) for j in range(4) if i != j
    )
    assert output["candidate_pairs"] == [[1, 2], [1, 4], [2, 3], [3, 4]]
    assert output["threshold"] == 0.5


class Probe:
    def __matmul__(self, _other: object) -> "Probe":
        return self

    def sum(self) -> float:
        return 8.0


def test_devices_that_cannot_compute_bfloat16_are_refused() -> None:
    def unsupported(*_a: object, **_k: object) -> None:
        raise RuntimeError("bfloat16 is not supported on this device\nmore detail")

    torch = SimpleNamespace(bfloat16="bfloat16", ones=unsupported)
    with pytest.raises(
        ValueError,
        match=r"The mps device cannot run the backbone at bfloat16 \(bfloat16 is not supported on this device\)\. Request float32",
    ):
        models_worker.check_device(torch, "mps", "bfloat16")
    old_gpu = SimpleNamespace(
        bfloat16="bfloat16", cuda=SimpleNamespace(is_bf16_supported=lambda: False)
    )
    with pytest.raises(ValueError, match="this GPU has no bfloat16 support"):
        models_worker.check_device(old_gpu, "cuda", "bfloat16")
    # FP32 needs no probe.
    models_worker.check_device(SimpleNamespace(), "cpu", "float32")


class Weights:
    def __init__(self, dtype: str) -> None:
        self.dtype = dtype


class Backbone:
    loaded: ClassVar[list[str]] = []

    def __init__(self, dtype: str) -> None:
        self.dtype = dtype

    @classmethod
    def from_pretrained(cls, _path: Path, **kwargs: Any) -> "Backbone":
        cls.loaded.append(kwargs.get("dtype", "default"))
        return cls(kwargs.get("dtype", "float32"))

    def to(self, _device: str) -> "Backbone":
        return self

    def eval(self) -> "Backbone":
        return self

    def parameters(self) -> Any:
        return iter([Weights(self.dtype)])


@pytest.mark.parametrize("precision", ["bfloat16", "float32"])
def test_backbone_loads_at_the_requested_precision(
    monkeypatch: pytest.MonkeyPatch, precision: str
) -> None:
    Backbone.loaded = []
    torch = SimpleNamespace(
        float32="float32",
        bfloat16="bfloat16",
        float16="float16",
        ones=lambda *a, **k: Probe(),
    )
    riboloop = SimpleNamespace(
        RiboLoopForMaskedLM=Backbone,
        FixedSandwichForMaskedLM=Backbone,
        RiboLoopTokenizer=SimpleNamespace(from_pretrained=lambda *a, **k: "tok"),
    )
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setitem(sys.modules, "riboloop", riboloop)
    model, _ = models_worker.load_backbone(
        "160M-Beta", Path("checkpoint"), "cpu", precision
    )
    assert Backbone.loaded == [precision]
    assert model.dtype == precision
    with pytest.raises(ValueError, match="precision"):
        models_worker.load_backbone("160M-Beta", Path("checkpoint"), "cpu", "int8")


def card(root: Path, path: str, precision: str | None) -> None:
    folder = root / rl.HEAD_REVISION / path
    folder.mkdir(parents=True, exist_ok=True)
    data: dict[str, Any] = {"model": "RiboLoop-FM-160M-Beta-Base"}
    if precision is not None:
        data["precision"] = precision
    (folder / "config.json").write_text(json.dumps({"input": data}))


@pytest.fixture
def predict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Callable[..., tuple[dict[str, Any], dict[str, Any]]]:
    """predict_batch on a 160M-Beta ncRNA head card, with the provider replaced."""
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    path = "160M-Beta/function/ncrna_class/seed-44"
    info = predictions.workflow_info(rl.data_root(), "160M-Beta", "rna_classification")
    assert info["head_path"] == path
    monkeypatch.setattr(
        predictions, "workflow_info", lambda *a, **k: {**info, "ready": True}
    )

    def run(
        declared: str | None, ran: dict[str, Any] | None = None, **options: Any
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        """``ran`` stands for what the worker reports about the run (a fallback)."""
        card(rl.data_root(), path, declared)
        sent: dict[str, Any] = {}

        def run_model(
            op: str,
            model: str,
            records: Any,
            device: str,
            depth: Any,
            worker: dict[str, Any],
            context: Any,
        ) -> dict[str, Any]:
            sent.update(worker)
            return {"model": model, "records": [], **({"worker": ran} if ran else {})}

        monkeypatch.setattr(models, "run_model", run_model)
        result = predictions.predict_batch(
            "rna_classification",
            "160M-Beta",
            [{"id": "t", "sequence": TRNA}],
            **options,
        )
        return sent, result

    return run


HEAD = "160M-Beta/function/ncrna_class/seed-44"


def test_the_defaults_are_the_maintainers_choice() -> None:
    # Accelerators follow the head card; CPU runs FP32 unless the request asks.
    assert predictions.FOLLOW_HEAD_CARD is True
    assert predictions.FOLLOW_HEAD_CARD_ON_CPU is False


@pytest.mark.parametrize("device", ["cpu", "mps", "cuda"])
@pytest.mark.parametrize("follow", [True, False])
@pytest.mark.parametrize("declared", ["bfloat16", "float32", None])
def test_default_precision_is_one_switch_per_kind_of_device(
    predict: Callable[..., tuple[dict[str, Any], dict[str, Any]]],
    monkeypatch: pytest.MonkeyPatch,
    device: str,
    follow: bool,
    declared: str | None,
) -> None:
    switch = "FOLLOW_HEAD_CARD_ON_CPU" if device == "cpu" else "FOLLOW_HEAD_CARD"
    monkeypatch.setattr(predictions, switch, follow)
    # The other switch is set the other way, to show it does not apply on this device.
    other = "FOLLOW_HEAD_CARD" if device == "cpu" else "FOLLOW_HEAD_CARD_ON_CPU"
    monkeypatch.setattr(predictions, other, not follow)
    sent, result = predict(declared, device=device)
    used = (declared or "float32") if follow else "float32"
    # The worker loads the backbone at this precision, and the result records it.
    assert sent["precision"] == result["precision"] == used
    assert result["precision_source"] == "default"
    assert result["declared_precision"] == declared
    if declared in (None, used):
        assert result["warnings"] == []
    else:
        where = f"Studio's default on {device.upper()}"
        assert result["warnings"] == [
            (
                f"The head card of {HEAD} declares {declared} input states, but this "
                f"prediction ran the backbone at float32 ({where}), so its outputs can "
                "differ from those at the card's precision by up to about 0.02; request "
                f'precision "{declared}" to use the card\'s precision.'
            )
        ]


@pytest.mark.parametrize("device", ["cpu", "mps"])
@pytest.mark.parametrize("requested", ["bfloat16", "float32"])
def test_requested_precision_overrides_the_default(
    predict: Callable[..., tuple[dict[str, Any], dict[str, Any]]],
    device: str,
    requested: str,
) -> None:
    sent, result = predict("bfloat16", precision=requested, device=device)
    assert sent["precision"] == result["precision"] == requested
    assert result["precision_source"] == "requested"
    assert result["declared_precision"] == "bfloat16"
    if requested == "bfloat16":
        assert result["warnings"] == []
    else:
        assert len(result["warnings"]) == 1
        assert "ran the backbone at float32 (as requested)" in result["warnings"][0]
        assert 'request precision "bfloat16"' in result["warnings"][0]


def test_precisions_a_head_was_not_released_at_are_refused(
    predict: Callable[..., tuple[dict[str, Any], dict[str, Any]]],
) -> None:
    rule = "A head can run at float32 or at the precision its card declares"
    with pytest.raises(
        ValueError, match=f"{rule}; .* declares float32, so request float32"
    ):
        predict("float32", precision="bfloat16")
    with pytest.raises(
        ValueError, match=f"{rule}; .* declares no precision, so request float32"
    ):
        predict(None, precision="bfloat16")
    with pytest.raises(ValueError, match="Choose precision float32 or bfloat16"):
        predict("bfloat16", precision="float16")
    with pytest.raises(ValueError, match="Mutation scoring has no head card"):
        predictions.predict_batch(
            "mutation_effect",
            "10M-Alpha",
            [
                {
                    "id": "t",
                    "sequence": "ACGU",
                    "variants": [{"position": 1, "ref": "A", "alt": "G"}],
                }
            ],
            precision="bfloat16",
        )


def test_a_default_the_device_cannot_run_falls_back_to_float32(
    predict: Callable[..., tuple[dict[str, Any], dict[str, Any]]],
) -> None:
    reason = "bfloat16 is not supported on MPS before macOS 14"
    sent, result = predict(
        "bfloat16",
        ran={"precision": "float32", "fallback_reason": reason},
        device="mps",
    )
    # Studio offers the fallback for its own default, and records that it was used.
    assert sent["precision"] == "bfloat16"
    assert sent["fallback_precision"] == "float32"
    assert result["precision"] == "float32"
    assert result["precision_source"] == "fallback"
    assert result["declared_precision"] == "bfloat16"
    assert result["warnings"] == [
        (
            f"The head card of {HEAD} declares bfloat16 input states, but the mps device "
            f"cannot run the backbone at bfloat16 ({reason}), so this prediction ran it at "
            "float32 and its outputs can differ from those at the card's precision by up "
            "to about 0.02."
        )
    ]
    # When the device can run the default, the worker says so and nothing changes.
    _, normal = predict(
        "bfloat16", ran={"precision": "bfloat16", "fallback_reason": None}, device="mps"
    )
    assert (normal["precision"], normal["precision_source"]) == ("bfloat16", "default")
    assert normal["warnings"] == []


def test_a_requested_precision_is_never_replaced(
    predict: Callable[..., tuple[dict[str, Any], dict[str, Any]]],
) -> None:
    # No fallback is offered: the worker's device check refuses it instead.
    for device in ("mps", "cpu"):
        sent, _ = predict("bfloat16", precision="bfloat16", device=device)
        assert "fallback_precision" not in sent
    # Nor for an FP32 default.
    sent, _ = predict("bfloat16", device="cpu")
    assert "fallback_precision" not in sent


def test_the_worker_falls_back_only_when_offered_and_needed() -> None:
    def unsupported(*_a: object, **_k: object) -> None:
        raise RuntimeError("bfloat16 is not supported on this device")

    old = SimpleNamespace(bfloat16="bfloat16", ones=unsupported)
    able = SimpleNamespace(bfloat16="bfloat16", ones=lambda *a, **k: Probe())
    assert models_worker.choose_precision(old, "mps", "bfloat16", "float32") == (
        "float32",
        "bfloat16 is not supported on this device",
    )
    assert models_worker.choose_precision(able, "mps", "bfloat16", "float32") == (
        "bfloat16",
        None,
    )
    # A requested precision has no fallback: the device check refuses it.
    assert models_worker.choose_precision(old, "mps", "bfloat16", None) == (
        "bfloat16",
        None,
    )
    with pytest.raises(ValueError, match="Request float32 or choose another device"):
        models_worker.check_device(old, "mps", "bfloat16")


def test_run_model_passes_on_what_the_worker_reports(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_studio.providers import resources

    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(rl, "runtime_ready", lambda _: True)
    monkeypatch.setattr(resources, "has_files", lambda *a: True)
    rows = [{"id": "t", "sequence": "ACGU", "output": {}}]

    class Context:
        device = "mps"

        def __init__(self, stdout: str) -> None:
            self.stdout = stdout

        def progress(self, fraction: float, message: str = "") -> None:
            pass

        def run_process(self, argv: list[str], **_: Any) -> str:
            return self.stdout

    plain = models.run_model(
        "predict", "160M-Beta", [], "mps", None, {}, Context(json.dumps(rows))
    )
    assert plain["records"] == rows and "worker" not in plain
    reported = models.run_model(
        "predict",
        "160M-Beta",
        [],
        "mps",
        None,
        {},
        Context(
            json.dumps(
                {"records": rows, "precision": "float32", "fallback_reason": "old"}
            )
        ),
    )
    assert reported["records"] == rows
    assert reported["worker"] == {"precision": "float32", "fallback_reason": "old"}


def test_the_request_field_is_validated_for_every_interface() -> None:
    # REST, the SDK, the CLI and MCP all submit models.predict through this model.
    base = {
        "model": "160M-Beta",
        "workflow": "rna_classification",
        "records": [{"id": "t", "sequence": TRNA}],
    }
    assert models_api.PredictionRequest.model_validate(base).precision is None
    request = models_api.PredictionRequest.model_validate(
        {**base, "precision": "bfloat16"}
    )
    assert request.precision == "bfloat16"
    with pytest.raises(ValidationError):
        models_api.PredictionRequest.model_validate({**base, "precision": "fp8"})


def test_unknown_declared_precisions_are_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    root = rl.data_root()
    assert predictions.declared_precision(root, None) is None
    card(root, "160M-Beta/structure/bprna/seed-44", "int4")
    with pytest.raises(ValueError, match="unrecognized input precision: int4"):
        predictions.declared_precision(root, "160M-Beta/structure/bprna/seed-44")


def test_bf16_runs_one_record_per_forward_pass() -> None:
    # FP32: input order, four records to a pass (their effect on each other is ~2e-5).
    assert models_worker.batches(7, "float32") == [[0, 1, 2, 3], [4, 5, 6]]
    # BF16: one record per pass, even for records of equal length (D10).
    assert models_worker.batches(3, "bfloat16") == [[0], [1], [2]]
    assert models_worker.batches(0, "bfloat16") == []


@pytest.mark.parametrize(
    ("precision", "passes"),
    [("bfloat16", [[100]] * 5), ("float32", [[100] * 4, [100]])],
)
def test_no_bf16_forward_pass_holds_more_than_one_record(
    monkeypatch: pytest.MonkeyPatch, precision: str, passes: list[list[int]]
) -> None:
    # Five records of equal length, as in the PUM2 fixture: at BF16 they used to share
    # a pass, and on Linux CPU and CUDA each then changed the others' outputs (D10).
    stand_in(monkeypatch, [[0.5]])
    seen: list[list[int]] = []

    def extract(_model: Any, _tok: Any, sequences: list[str], **_: Any) -> Any:
        seen.append([len(s) for s in sequences])
        return SimpleNamespace(
            token_embeddings=[Rows(len(s)) for s in sequences],
            nucleotide_mask=[None] * len(sequences),
        )

    monkeypatch.setitem(
        sys.modules, "riboloop", SimpleNamespace(extract_embeddings=extract)
    )
    head = sys.modules["riboloop.heads"].load_head()
    head.predict = lambda n: Matrix([[0.9] * n for _ in range(n)])
    records = [{"id": f"r{i}", "sequence": "A" * 100} for i in range(5)]
    request = {
        "workflow": "secondary_structure",
        "device": "cpu",
        "task": "structure/bprna",
        "seed": 44,
        "depth": None,
        "precision": precision,
        "records": records,
    }
    rows = models_worker.predict(None, None, "160M-Beta", Path("."), request)
    assert seen == passes
    assert [r["id"] for r in rows] == ["r0", "r1", "r2", "r3", "r4"]


def tf32_allowed() -> Any:
    """A stand-in torch with PyTorch's CUDA defaults: TF32 allowed in cuDNN and matmul.

    It also accepts the workers' first MKL call (D13), which comes before TF32 is set.
    """
    return SimpleNamespace(
        float32="float32",
        arange=lambda *_, **__: None,
        sin=lambda *_: None,
        backends=SimpleNamespace(
            cudnn=SimpleNamespace(allow_tf32=True),
            cuda=SimpleNamespace(matmul=SimpleNamespace(allow_tf32=True)),
        ),
    )


def tf32_flags(torch: Any) -> tuple[bool, bool]:
    return (
        torch.backends.cudnn.allow_tf32,
        torch.backends.cuda.matmul.allow_tf32,
    )


def test_prediction_worker_turns_tf32_off_before_loading_the_backbone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    torch = tf32_allowed()
    monkeypatch.setitem(sys.modules, "torch", torch)
    at_load: list[tuple[bool, bool]] = []

    def load_backbone(*_: Any) -> Any:
        at_load.append(tf32_flags(torch))
        raise SystemExit(0)

    monkeypatch.setattr(models_worker, "load_backbone", load_backbone)
    monkeypatch.setattr(
        sys, "argv", ["models_worker.py", "predict", "160M-Beta", "model", "heads"]
    )
    monkeypatch.setattr(
        sys, "stdin", io.StringIO(json.dumps({"device": "cuda", "records": []}))
    )
    with pytest.raises(SystemExit):
        models_worker.main()
    assert at_load == [(False, False)]


def test_probe_worker_turns_tf32_off_before_fitting_or_applying(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    torch = tf32_allowed()
    monkeypatch.setitem(sys.modules, "torch", torch)
    seen: list[tuple[bool, bool]] = []

    def run(*_: Any) -> list[float]:
        seen.append(tf32_flags(torch))
        return []

    monkeypatch.setattr(probe_worker, "fit", run)
    monkeypatch.setattr(probe_worker, "apply", run)
    for operation in ("train", "apply"):
        monkeypatch.setattr(sys, "argv", ["probe_worker.py", operation])
        monkeypatch.setattr(
            sys,
            "stdin",
            io.StringIO(json.dumps({"head": {}, "vectors": [], "device": "cuda"})),
        )
        probe_worker.main()
    assert seen == [(False, False), (False, False)]
    assert capsys.readouterr().out == "[]\n[]\n"


def test_strict_float32_sets_pytorchs_own_tf32_switches() -> None:
    torch = pytest.importorskip("torch")
    before = (torch._C._get_cudnn_allow_tf32(), torch._C._get_cublas_allow_tf32())
    try:
        assert strict_float32(torch) is torch
        assert torch._C._get_cudnn_allow_tf32() is False
        assert torch._C._get_cublas_allow_tf32() is False
    finally:
        torch.backends.cudnn.allow_tf32, torch.backends.cuda.matmul.allow_tf32 = before


def catalog(root: Path) -> None:
    """Three 160M-Beta heads: a BF16 card, a card declaring none, one not downloaded."""
    rows: list[dict[str, Any]] = [
        {
            "model": "160M-Beta",
            "path": f"160M-Beta/{task}/seed-44",
            "seed": 44,
            "title": task,
            "output": "multiclass",
        }
        for task in (
            "function/ncrna_class",
            "structure/bprna",
            "interaction/rbp/PUM2_K562",
        )
    ]
    manifest = resources.catalog_path(root)
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text(json.dumps({"heads": rows}))
    card(root, rows[0]["path"], "bfloat16")
    card(root, rows[1]["path"], None)


def test_head_and_workflow_listings_carry_the_declared_precision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    root = rl.data_root()
    catalog(root)
    heads = resources.list_heads(root, "160M-Beta", None, None, 0, 10)["heads"]
    # None for a card that declares none, and for a head not downloaded (ready: false).
    assert [h["declared_precision"] for h in heads] == ["bfloat16", None, None]
    listed = {
        w["id"]: w["declared_precision"]
        for w in (
            predictions.workflow_info(root, "160M-Beta", name)
            for name in predictions.WORKFLOWS
        )
    }
    assert listed == {
        "rna_classification": "bfloat16",
        "secondary_structure": None,
        "mutation_effect": None,
        "rna_protein_binding": None,
        "molecular_interface": None,
    }
    refused_seed = predictions.workflow_info(root, "160M-Beta", "rna_classification", 7)
    assert refused_seed["declared_precision"] is None


def test_rest_sdk_and_cli_list_the_declared_precision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("ISD_STUDIO_PORT", "0")
    catalog(rl.data_root())
    with subprocess.Popen(
        [sys.executable, "-m", "isd_studio.runtime"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as process:
        assert process.stdout is not None and process.stdin is not None
        try:
            # As the desktop shell does: the service's per-launch secret on stdin.
            process.stdin.write(secrets.token_hex(32) + "\n")
            process.stdin.flush()
            url = f"http://127.0.0.1:{int(process.stdout.readline())}"
            sdk = StudioClient(url)
            workflows = sdk.workflows("160M-Beta")["workflows"]
            assert workflows[0]["id"] == "rna_classification"
            assert workflows[0]["declared_precision"] == "bfloat16"
            heads = sdk.heads(model="160M-Beta", task="ncrna")["heads"]
            assert [h["declared_precision"] for h in heads] == ["bfloat16"]
            cli = CliRunner()
            shown = cli.invoke(app, ["--url", url, "workflows", "--model", "160M-Beta"])
            assert shown.exit_code == 0, shown.output
            assert json.loads(shown.stdout) == sdk.workflows("160M-Beta")
            listed = cli.invoke(
                app, ["--url", url, "heads", "--model", "160M-Beta", "--limit", "2"]
            )
            assert listed.exit_code == 0, listed.output
            assert json.loads(listed.stdout) == sdk.heads(model="160M-Beta", limit=2)
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
