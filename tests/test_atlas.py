import json
from pathlib import Path

import pytest

from isd_studio.atlas import library
from isd_studio.atlas.api import base_pairs


def test_bracket_annotation_preserves_one_based_coordinates() -> None:
    assert base_pairs("([.)].", 6) == [[1, 4], [2, 5]]
    assert base_pairs(None, 8) == []
    for invalid in ("(()", ").(", "x.."):
        with pytest.raises(ValueError):
            base_pairs(invalid, 3)
    with pytest.raises(ValueError, match="per nucleotide"):
        base_pairs("()", 3)


def test_concept_search_and_details_use_the_correct_sae_and_heldout_split(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    root = library.root()
    root.mkdir()
    sae = "RiboLoop-SAE-10M16X-Final"
    idx = {
        "concepts": [
            {
                "concept_id": "loop",
                "kind": "binary",
                "name": "Loop",
                "definition": "Single nucleotide test label",
                "unit": "nucleotide",
            },
            {"kind": "scalar"},
        ],
        "fits": {sae: {"loop": [3, 0.25]}},
        "fit_columns": ["feature", "test_auprc"],
    }
    (root / "index.json").write_text(json.dumps(idx))
    dictionaries = library.inventory()["saes"]
    assert isinstance(dictionaries, list) and len(dictionaries) == 11
    assert [c["id"] for c in library.concepts()] == ["loop"]
    assert library.search(sae, "loop", 0, 10) == {
        "evidence_expected": 1,
        "evidence_reports": 0,
        "evidence_complete": False,
        "total": 1,
        "features": [{"index": 3, "concepts": [{"id": "loop", "name": "Loop"}]}],
    }
    assert library.associations(sae)[3][0]["examples"] == []
    reports = root / "concepts" / sae
    reports.mkdir(parents=True)
    row = {
        "feature": 3,
        "train_auprc": 0.91,
        "test_auprc": 0.2499,
        "test_auroc": 0.6,
        "examples": [
            {"key": "RNA1", "title": "One", "split": "test", "argmax": 0, "peak": 2.5}
        ],
    }
    (reports / "loop.json").write_text(json.dumps({"features": [row]}))
    evidence = library.associations(sae)[3][0]
    assert evidence["value"] == 0.2499 and evidence["examples"][0]["position"] == 1
    assert library.search(sae, "4", 0, 1) == {
        "evidence_expected": 1,
        "evidence_reports": 1,
        "evidence_complete": True,
        "total": 1,
        "features": [{"index": 4, "concepts": []}],
    }


def test_catalog_offline_and_dict_dimensions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    assert library.concepts() == []
    sae = "RiboLoop-SAE-100M16X-Final"
    assert library.search(sae, "", 0, 2) == {
        "evidence_expected": 72,
        "evidence_reports": 0,
        "evidence_complete": False,
        "total": 32768,
        "features": [{"index": 0, "concepts": []}, {"index": 1, "concepts": []}],
    }
    with pytest.raises(ValueError, match="Unknown SAE"):
        library.search("other", "", 0, 2)


def test_empty_environment_is_not_compute_ready(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_studio.providers import riboloop

    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    py = riboloop.python_path(riboloop.data_root())
    py.parent.mkdir(parents=True)
    py.touch()
    sae = "RiboLoop-SAE-10M16X-Final"
    for folder, files in [
        (library.checkpoint(sae), riboloop.MODEL_FILES),
        (library.weights(sae), ("config.json", "model.safetensors", "infer_sae.py")),
    ]:
        folder.mkdir(parents=True)
        for file in files:
            (folder / file).touch()
    assert not library.ready(sae)


def test_install_can_initialize_missing_provider_on_explicit_opt_in(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_studio.atlas import acquire
    from isd_studio.providers import riboloop

    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    source = tmp_path / "source"
    source.mkdir()
    (source / "index.json").write_text(
        json.dumps({"version": "v2.1", "fits": {"test": {}}, "concepts": []})
    )
    calls: list[str] = []
    monkeypatch.setattr(
        riboloop, "ensure_runtime", lambda root: calls.append("runtime")
    )
    monkeypatch.setattr(
        riboloop, "download_files", lambda *args: calls.append("resource")
    )
    args = ["install", "RiboLoop-SAE-10M16X-Final", "--source-directory", str(source)]
    monkeypatch.setattr("builtins.input", lambda prompt: "n")
    acquire.resource_cli(args)
    assert calls == [] and not library.root().exists()
    monkeypatch.setattr("builtins.input", lambda prompt: "y")
    acquire.resource_cli(args)
    assert calls == ["runtime", "resource", "resource"]
