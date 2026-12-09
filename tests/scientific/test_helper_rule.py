"""The release gate's rule for Studio's SAE activations against the released helper (D11).

The bound comes from FP32 rounding of the helper's encode, not from observed differences:
two evaluations that differ only in summation order must pass, and wrong answers (another
feature, a shifted track, BF16-rounded inputs) must fail.
"""

import importlib.util
from typing import Any

import pytest

from . import gate

GATE = gate.load()


def test_identical_tracks_pass() -> None:
    result = GATE.helper_agreement(
        [0.0, 2.0, 5.0], [0.0, 2.0, 5.0], [1e-6] * 3, [False] * 3
    )
    assert result["ok"] and result["ratio"] == 0 and result["violations"] == 0


def test_a_gap_within_the_bound_passes_and_beyond_it_fails() -> None:
    bound = [1e-4, 1e-4, 1e-4]
    within = GATE.helper_agreement(
        [1.0, 2.0, 3.0], [1.0, 2.00005, 3.0], bound, [False] * 3
    )
    assert within["ok"] and within["ratio"] == pytest.approx(0.5, rel=1e-3)
    beyond = GATE.helper_agreement(
        [1.0, 2.0, 3.0], [1.0, 2.0002, 3.0], bound, [False] * 3
    )
    assert not beyond["ok"] and beyond["violations"] == 1 and beyond["ratio"] > 1


def test_a_topk_swap_is_allowed_only_at_the_selection_boundary() -> None:
    bound = [1e-6, 1e-6]
    at_boundary = GATE.helper_agreement([0.0, 4.0], [0.3, 4.0], bound, [True, False])
    assert at_boundary["ok"] and at_boundary["boundary_swaps"] == 1
    elsewhere = GATE.helper_agreement([0.0, 4.0], [0.3, 4.0], bound, [False, False])
    assert not elsewhere["ok"]
    # A swap means one side is 0; two different nonzero values are not a swap.
    both_kept = GATE.helper_agreement([0.2, 4.0], [0.3, 4.0], bound, [True, False])
    assert not both_kept["ok"]


def test_tracks_of_different_length_fail() -> None:
    result = GATE.helper_agreement([1.0, 2.0], [1.0], [1.0, 1.0], [False, False])
    assert not result["ok"] and result["ratio"] is None


def _reference() -> Any:
    spec = importlib.util.spec_from_file_location(
        "check_scientific_reference", gate.REFERENCE
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _encode(
    torch: Any, x: Any, weights: dict[str, Any], k: int, chunk: int | None = None
) -> Any:
    """The released helper's encode, whole or in row chunks (as Studio runs it)."""

    def one(rows: Any) -> Any:
        pre = (rows - weights["b_dec"]) @ weights["W_enc"] + weights["b_enc"]
        values, indices = pre.topk(k, dim=-1, sorted=False)
        return torch.zeros_like(pre).scatter_(-1, indices, values.relu())

    if chunk is None:
        return one(x)
    return torch.cat([one(rows) for rows in x.split(chunk)])


@pytest.fixture(scope="module")
def sae() -> dict[str, Any]:
    torch = pytest.importorskip("torch")
    generator = torch.Generator().manual_seed(0)
    n, features, length, k = 1280, 4096, 600, 32
    hidden = (
        (torch.randn(length, n, generator=generator) * 2).to(torch.bfloat16).float()
    )
    weights = {
        "W_enc": torch.randn(n, features, generator=generator) / n**0.5,
        "b_dec": torch.randn(n, generator=generator) * 0.1,
        "b_enc": torch.randn(features, generator=generator) * 0.1,
    }
    codes = _encode(torch, hidden, weights, k)
    feature = int(codes.max(dim=0).values.argmax())
    terms = _reference().rounding_terms(torch, hidden, weights, k, [feature])[feature]
    return {
        "torch": torch,
        "hidden": hidden,
        "weights": weights,
        "k": k,
        "feature": feature,
        "codes": codes,
        "bound": terms["bound"],
        "flip": terms["flip"],
    }


def _check(sae: dict[str, Any], track: Any) -> dict[str, Any]:
    reference = sae["codes"][:, sae["feature"]].tolist()
    result: dict[str, Any] = GATE.helper_agreement(
        track.tolist(), reference, sae["bound"], sae["flip"]
    )
    return result


def test_a_different_summation_order_passes(sae: dict[str, Any]) -> None:
    torch, f = sae["torch"], sae["feature"]
    chunked = _encode(torch, sae["hidden"], sae["weights"], sae["k"], chunk=128)[:, f]
    # The same products summed in reverse order, then the exact (float64) value rounded once.
    reversed_weights = {
        **sae["weights"],
        "W_enc": sae["weights"]["W_enc"].flip(0),
        "b_dec": sae["weights"]["b_dec"].flip(0),
    }
    reversed_order = _encode(torch, sae["hidden"].flip(-1), reversed_weights, sae["k"])[
        :, f
    ]
    exact = _encode(
        torch,
        sae["hidden"].double(),
        {name: w.double() for name, w in sae["weights"].items()},
        sae["k"],
    )[:, f].float()
    for track in (chunked, reversed_order, exact):
        assert _check(sae, track)["ok"]


def test_wrong_answers_fail(sae: dict[str, Any]) -> None:
    torch, f, codes = sae["torch"], sae["feature"], sae["codes"]
    peak = int(codes[:, f].argmax())
    others = codes[peak].clone()
    others[f] = -torch.inf
    other_feature = codes[:, int(others.argmax())]
    shifted = torch.cat([codes[1:, f], codes[:1, f] * 0])
    # Hidden states 1% away (relative L2): lead 1 measured 0.5-1.6% between the BF16 and
    # FP32 backbones at the SAE sites. The gate's own control row runs the real backbone.
    noise = torch.randn(sae["hidden"].shape, generator=torch.Generator().manual_seed(1))
    perturbed = sae["hidden"] * (1 + 0.01 * noise)
    precision = _encode(torch, perturbed, sae["weights"], sae["k"])[:, f]
    for track in (other_feature, shifted, precision):
        assert not _check(sae, track)["ok"]
