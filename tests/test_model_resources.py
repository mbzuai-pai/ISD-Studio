import json
from pathlib import Path
from typing import Any

import pytest

from isd_studio.providers import models, resources
from isd_studio.providers import riboloop as rl


def test_checkpoint_registry_and_actionable_offline_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    index = resources.model_list(rl.data_root())
    assert [r["width"] for r in index["models"]] == [640, 2048, 768, 1280]
    assert all(
        not r["ready"] and len(r["revision"]) == 40 and r["license"] == "CC-BY-NC-4.0"
        for r in index["models"]
    )
    # The message names the exact command that downloads the missing checkpoint.
    command = rl.setup_command(
        "--model-resources", "download", "10M-Alpha", index["models"][0]["revision"]
    )
    with pytest.raises(FileNotFoundError) as missing:
        models.embed_batch("10M-Alpha", [{"id": "a", "sequence": "ACGU"}])
    assert str(missing.value).endswith(f"Run in a terminal:\n  {command}")
    with pytest.raises(ValueError, match="full Hugging Face"):
        resources.checkpoint_path(tmp_path, "10M-Alpha", "../local")


def test_download_update_select_and_remove(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(rl, "runtime_ready", lambda _: True)
    monkeypatch.setattr("builtins.input", lambda _: "y")

    def fetch(_root: Path, _repo: str, _rev: str, dest: Path, files: list[str]) -> None:
        dest.mkdir(parents=True, exist_ok=True)
        for f in files:
            (dest / f).write_bytes(b"model fixture")

    monkeypatch.setattr(rl, "download_files", fetch)
    model = "10M-Alpha"
    root = rl.data_root()
    alt = "a" * 40
    resources.resource_cli(["download", model])
    resources.resource_cli(["download", model, alt])
    assert set(resources.cached_revisions(root, model)) == {alt, rl.MODEL_REVISION}
    resources.resource_cli(["select", model, rl.MODEL_REVISION])
    assert resources.active_revision(root, model) == rl.MODEL_REVISION
    resources.resource_cli(["remove", model, alt])
    assert resources.cached_revisions(root, model) == [rl.MODEL_REVISION]
    assert resources.model_list(root)["models"][0]["ready"]


def test_head_catalog_matches_paths_and_training_seeds(tmp_path: Path) -> None:
    path = resources.catalog_path(tmp_path)
    path.parent.mkdir()
    row: dict[str, Any] = {
        "model": "10M-Alpha",
        "path": "10M-Alpha/interaction/rbp/PUM2_K562/seed-44",
        "task": "rbp_pum2_k562",
        "seed": 44,
        "title": "PUM2 binding",
        "output": "multiclass",
    }
    path.write_text(json.dumps({"heads": [row]}))
    found = resources.list_heads(
        tmp_path, "10M-Alpha", "interaction/rbp/PUM2_K562", 44, 0, 10
    )
    assert found["total"] == 1 and found["heads"][0]["depth"] == 12
    assert found["heads"][0]["ready"] is False
    beta = {
        **row,
        "model": "33M-Beta",
        "path": row["path"].replace("10M-Alpha", "33M-Beta"),
    }
    path.write_text(json.dumps({"heads": [row, beta]}))
    beta_head = resources.list_heads(tmp_path, "33M-Beta", None, None, 0, 1)["heads"][0]
    assert beta_head["depth"] is None and beta_head["fixed_depth"] == 5
    assert resources.list_heads(tmp_path, None, None, 43, 0, 10)["total"] == 0
    assert resources.list_heads(tmp_path, None, None, None, 2, 10)["heads"] == []


def test_pretrained_head_depth_and_sequence_boundary() -> None:
    assert models.model_depth("10M-Alpha", 4) == 4
    assert models.model_depth("100M-Alpha", None, pretrained_head=True) == 12
    with pytest.raises(ValueError, match="K=12"):
        models.model_depth("10M-Alpha", 4, pretrained_head=True)
    with pytest.raises(ValueError, match="fixed depth"):
        models.model_depth("33M-Beta", 12)
    records = [{"id": "sample", "sequence": "a" * 1022}]
    assert models.mapped_records(records)[0]["sequence"] == "A" * 1022
    with pytest.raises(ValueError, match="1,022"):
        models.mapped_records([{"id": "sample", "sequence": "A" * 1023}])
    with pytest.raises(ValueError, match="unique"):
        models.mapped_records(records * 2)
