"""Read the optional, separately acquired RiboLoop SAE Concept Atlas v2.1."""

import json
import shlex
import sys
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import quote

from isd_studio.atlas.release import DICTIONARIES, Dictionary
from isd_studio.paths import data_directory

SOURCE = "https://riboloop-sae-atlas.hf.space/data"
CATALOG_SOURCE = "https://huggingface.co/datasets/mbzuai-pai-lab/RiboLoop-SAE-Concepts"


def root() -> Path:
    return data_directory() / "atlas"


def dictionary(sae: str) -> Dictionary:
    try:
        return DICTIONARIES[sae]
    except KeyError as exc:
        raise ValueError(f"Unknown SAE: {sae}") from exc


@lru_cache(maxsize=100)
def _json_at(path: Path, modified_ns: int) -> dict[str, Any]:
    return dict(json.loads(path.read_text(encoding="utf-8")))


def read(path: Path) -> dict[str, Any]:
    return _json_at(path, path.stat().st_mtime_ns)


def setup_command(*args: str) -> str:
    command = [sys.executable]
    if not getattr(sys, "frozen", False):
        command.extend(["-m", "isd_studio.runtime"])
    command.extend(["--atlas-resources", *args])
    if sys.platform == "win32":
        return "& " + " ".join("'" + s.replace("'", "''") + "'" for s in command)
    return shlex.join(command)


def checkpoint(sae: str) -> Path:
    from isd_studio.providers import resources, riboloop

    spec = dictionary(sae)
    return resources.checkpoint_path(
        riboloop.data_root(), spec.model, spec.backbone_revision
    )


def weights(sae: str) -> Path:
    return root() / "dictionaries" / dictionary(sae).revision


def ready(sae: str) -> bool:
    from isd_studio.providers import riboloop

    return (
        riboloop.runtime_ready(riboloop.data_root())
        and all(
            (weights(sae) / f).is_file()
            for f in ("config.json", "model.safetensors", "infer_sae.py")
        )
        and all((checkpoint(sae) / f).is_file() for f in riboloop.MODEL_FILES)
    )


def concepts() -> list[dict[str, Any]]:
    file = root() / "index.json"
    if not file.is_file():
        return []
    return [
        {
            "id": c["concept_id"],
            "name": c["name"],
            "definition": c["definition"],
            "unit": c["unit"],
            "source": CATALOG_SOURCE,
            "family": c.get("family"),
        }
        for c in read(file)["concepts"]
        if c.get("kind") == "binary"
    ]


def evidence_status(sae: str) -> dict[str, int | bool]:
    ids = {c["id"] for c in concepts()}
    cached = {p.stem for p in (root() / "concepts" / sae).glob("*.json")}
    return {
        "evidence_expected": len(ids) if ids else 72,
        "evidence_reports": len(ids & cached),
        "evidence_complete": bool(ids) and ids <= cached,
    }


def inventory() -> dict[str, object]:
    saes = []
    for name, spec in DICTIONARIES.items():
        saes.append(
            {
                "id": name,
                "model": spec.model,
                "stage": spec.stage,
                "revision": spec.revision,
                "backbone_revision": spec.backbone_revision,
                "feature_count": spec.features,
                "attention_calls": spec.calls,
                "attention_heads": spec.heads,
                "stages": list(range(1, 13))
                if "Alpha" in spec.model
                else list(range(7)),
                "source": f"https://huggingface.co/mbzuai-pai-lab/{name}/tree/{spec.revision}",
                "license": "CC-BY-NC-4.0",
                "ready": ready(name),
                **evidence_status(name),
                "setup_command": setup_command("install", name),
            }
        )
    return {
        "methods": ["sae"],
        "saes": saes,
        "concepts": concepts(),
        "catalog_setup_command": setup_command("catalog"),
    }


def _rank(fit: dict[str, Any]) -> int | None:
    rank = fit.get("rank")
    return rank if isinstance(rank, int) and not isinstance(rank, bool) else None


def _feature_number(value: Any) -> int | None:
    return (
        int(value) if isinstance(value, int | float) and value == int(value) else None
    )


def associations(sae: str) -> dict[int, list[dict[str, Any]]]:
    """Published concept evidence per feature, selected fits first.

    The Atlas reports choosing each concept's selected (aligned) fit as the best of the top 20
    features by training AUPRC on validation AUPRC, with the test set read once. A per-concept
    report lists the selected fit as rank 1 and further candidates in rank order; the catalog's
    index holds the selected fit only. Each row carries ``rank``, ``selected`` (rank 1), the number
    of ``candidates`` in the report, the ``selected_feature`` and the training and validation AUPRC
    next to the test value. A field the source lacks is ``None`` (unknown). A report that names
    more than one rank-1 feature leaves the selection unknown: none of them is marked selected.
    """
    dictionary(sae)
    index = root() / "index.json"
    annotated: dict[int, list[dict[str, Any]]] = {}
    if not index.is_file():
        return annotated
    data = read(index)
    for concept in concepts():
        key = concept["id"]
        source = f"{SOURCE}/concepts/{quote(sae)}/{quote(key)}.json"
        file = root() / "concepts" / sae / (key + ".json")
        if file.is_file():
            features = read(file)["features"]
            ranks = [_rank(f) for f in features]
            candidates: int | None = len(features)
        else:
            values = data.get("fits", {}).get(sae, {}).get(key)
            features = (
                [dict(zip(data["fit_columns"], values, strict=True))] if values else []
            )
            source = SOURCE + "/index.json"
            # The index keeps one fit per concept, the protocol's aligned feature: rank 1.
            ranks = [1] * len(features)
            candidates = None
        top = [f for f, r in zip(features, ranks, strict=True) if r == 1]
        chosen = _feature_number(top[0]["feature"]) if len(top) == 1 else None
        for fit, rank in zip(features, ranks, strict=True):
            examples = [
                {
                    "id": e["key"],
                    "title": e.get("title", e["key"]),
                    "split": e["split"],
                    "position": e["argmax"] + 1,
                    "peak": e["peak"],
                }
                for e in fit.get("examples", [])
            ]
            annotated.setdefault(fit["feature"], []).append(
                {
                    "concept": concept["name"],
                    "concept_id": key,
                    "unit": concept["unit"],
                    "definition": concept["definition"],
                    "metric": "test_auprc",
                    "value": fit.get("test_auprc"),
                    "test_auroc": fit.get("test_auroc"),
                    "source": source,
                    "examples": examples,
                    "rank": rank,
                    "selected": None
                    if rank is None or (rank == 1 and len(top) != 1)
                    else rank == 1,
                    "candidates": candidates,
                    "selected_feature": chosen,
                    "train_auprc": fit.get("train_auprc"),
                    "validation_auprc": fit.get("validation_auprc"),
                }
            )
    for rows in annotated.values():
        rows.sort(key=lambda r: (r["rank"] is None, r["rank"] or 0))
    return annotated


def search(sae: str, q: str, offset: int, limit: int) -> dict[str, object]:
    spec = dictionary(sae)
    annotated = associations(sae)
    query = q.strip().lower()
    if query.isdecimal():
        indices = [int(query)] if int(query) < spec.features else []
    elif query:
        indices = sorted(
            i
            for i, rows in annotated.items()
            if any(
                query
                in " ".join((c["concept_id"], c["concept"], c["definition"])).lower()
                for c in rows
            )
        )
    else:
        # Surface fitted features first; the complete dictionary remains addressable by index.
        indices = sorted(annotated) + [
            i for i in range(spec.features) if i not in annotated
        ]
    return {
        **evidence_status(sae),
        "total": len(indices),
        "features": [
            {
                "index": i,
                "concepts": [
                    {"id": c["concept_id"], "name": c["concept"]}
                    for c in annotated.get(i, [])
                ],
            }
            for i in indices[offset : offset + limit]
        ],
    }
