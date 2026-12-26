"""Scientific release gate: compare ISD Studio with named upstream references on real resources.

This is a manual release check. It needs the separately installed RiboLoop provider, the four
foundation checkpoints, the default-seed heads of the five workflows and the 11 released SAEs
with their concept reports, all in one Studio data directory. Run from a checkout:

    ISD_STUDIO_DATA_DIR=/path/to/data uv run --no-sync --with scikit-learn --with scipy \
        --with pyarrow python packaging/check_scientific_validation.py --output OUT

Each check is recorded with its reference, fixture, tolerance, measured value and status in
``OUT/results.json`` and ``OUT/results.md``. Status ``known`` marks an expected failure that is
listed in docs/development/validation/discrepancies.md; a known failure that unexpectedly passes is
reported as ``unexpected-pass``. The exit status is nonzero when any check fails.

``--areas`` selects a subset: models, embeddings, predictions, atlas, evidence, probes,
interfaces, determinism.
"""

import argparse
import asyncio
import functools
import hashlib
import http.client
import json
import math
import os
import random
import secrets
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
from functools import partial
from pathlib import Path
from typing import Any

REFERENCE = Path(__file__).with_name("check_scientific_reference.py")
MODELS = ["10M-Alpha", "100M-Alpha", "33M-Beta", "160M-Beta"]
# Released head of each workflow and its default seed, from the head card (not from Studio).
HEAD_TASKS = {
    "rna_classification": ("function/ncrna_class", 44),
    "secondary_structure": ("structure/bprna", 44),
    "rna_protein_binding": ("interaction/rbp/PUM2_K562", 44),
    "molecular_interface": ("interaction/interface", 0),
}
WORKFLOWS = [
    "rna_classification",
    "secondary_structure",
    "mutation_effect",
    "rna_protein_binding",
    "molecular_interface",
]
# Yeast tRNA-Phe (PDB 1EHZ), as on the upstream head card.
TRNA = "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"
# NCBI RefSeq NR_027451.2 (human NORAD), 1-based windows 2601-2700 and 2701-2800.
NORAD = [
    "AUUGUGUAUAUGUUACAUGCAUUUCAUUUAACUUUGCUAUACUGUAUAUAUUGUAUAUAUAACGGACAAAUUAGUCCCGAUUUUAUAAUAUCUAGUCUCU",
    "AGAUAUUAAAGAGGUUGCCAAUGUAUGACAGAAGUAGAGUUAGUAAACUAACACAUUUUGUACACUUUGUUAAAAUUUGUAGAAAGGCUGUCUUCUGAAA",
]
# Pinned public fixtures fetched at validation time (never committed: CC BY-NC 4.0).
CONCEPTS_DATASET = "mbzuai-pai-lab/RiboLoop-SAE-Concepts"
CONCEPTS_REVISION = "fb569579817795c4470fe3339a8a19073a792074"
EXAMPLE_CONCEPTS = ["function_gene_tRNA_anticodon", "function_gene_ARE_AUUUA_3UTR"]
# Hidden states reach |80| (160M-Beta); 2e-4 absolute is about 3e-6 relative at the largest values.
FLOAT32_TOLERANCE = 2e-4
# Probabilities and log-odds: observed batch-vs-single and CPU-vs-MPS gaps reach 1.9e-5.
PREDICTION_TOLERANCE = 5e-5
ATLAS_TOLERANCE = 1e-5
PUBLISHED_PEAK_TOLERANCE = 0.03
# Studio's SAE activations against the released helper's (D11): the FP32 rounding bound
# of the helper's encode, per position, computed by the reference (`rounding_terms`).
HELPER_RULE = (
    "within the FP32 rounding bound at every position: 2·γ(n+1)·(|x − b_dec|·|W_enc| + "
    "|b_enc|), n = SAE input width, γ(m) = m·u/(1 − m·u), u = 2^-24; a TopK swap "
    "allowed only where the feature is within that bound of the selection boundary (D11)"
)


def helper_agreement(
    studio: list[float], helper: list[float], bound: list[float], flip: list[bool]
) -> dict[str, Any]:
    """Whether two SAE activation tracks differ only by FP32 rounding of the helper's encode.

    ``bound`` and ``flip`` come from the reference (``rounding_terms``). At each position the
    tracks may differ by at most ``bound``, or, where ``flip`` marks the feature as within
    rounding of the TopK selection boundary, one track may be 0 while the other is not.
    ``ratio`` is the largest difference as a fraction of its position's bound; any value
    above 1 is a violation.
    """
    if not len(studio) == len(helper) == len(bound) == len(flip):
        return {
            "ok": False,
            "max_abs": None,
            "ratio": None,
            "violations": max(len(studio), len(helper)),
            "boundary_swaps": 0,
        }
    max_abs = ratio = 0.0
    violations = swaps = 0
    for a, h, b, f in zip(studio, helper, bound, flip, strict=True):
        gap = abs(a - h)
        max_abs = max(max_abs, gap)
        if gap <= b:
            ratio = max(ratio, gap / b if b > 0 else 0.0)
        elif f and (a == 0.0) != (h == 0.0):
            swaps += 1
        else:
            violations += 1
            ratio = max(ratio, gap / b if b > 0 else math.inf)
    return {
        "ok": violations == 0,
        "max_abs": max_abs,
        "ratio": ratio,
        "violations": violations,
        "boundary_swaps": swaps,
    }


def _ratio_text(ratio: float | None) -> str:
    return "n/a (lengths differ)" if ratio is None else f"{ratio:.2g}"


def random_rna(length: int, seed: int) -> str:
    rng = random.Random(seed)
    return "".join(rng.choice("ACGU") for _ in range(length))


R64, R256, R499, R1022 = (random_rna(n, n) for n in (64, 256, 499, 1022))


def gc_dataset(count: int = 60, seed: int = 2026) -> list[tuple[str, str, str, str]]:
    """The synthetic GC-fraction panel of the Train example (identical generator)."""
    rng = random.Random(seed)
    rows = []
    for i in range(count):
        length = rng.randint(20, 40)
        p = rng.uniform(0.1, 0.9)
        sequence = "".join(
            rng.choice("GC") if rng.random() < p else rng.choice("AU")
            for _ in range(length)
        )
        gc = sum(base in "GC" for base in sequence) / length
        rows.append((f"syn-{i + 1:02d}", sequence, f"{gc:.6f}"))
    splits = ["train"] * int(count * 2 / 3) + ["validation"] * (count // 6)
    splits += ["test"] * (count - len(splits))
    rng.shuffle(splits)
    return [(*row, split) for row, split in zip(rows, splits, strict=True)]


def family_dataset(
    families: int = 12, members: int = 5, length: int = 60, seed: int = 7
) -> list[dict[str, str]]:
    """Synthetic families: each member is its family's root with 5% substitutions."""
    rng = random.Random(seed)
    rows = []
    for f in range(families):
        root = [rng.choice("ACGU") for _ in range(length)]
        for m in range(members):
            seq = [
                rng.choice([b for b in "ACGU" if b != base])
                if rng.random() < 0.05
                else base
                for base in root
            ]
            sequence = "".join(seq)
            gc = sum(b in "GC" for b in sequence) / length
            rows.append(
                {
                    "id": f"fam{f:02d}-m{m}",
                    "sequence": sequence,
                    "label": "even" if f % 2 == 0 else "odd",
                    "gc": f"{gc:.6f}",
                    "group": f"fam{f:02d}",
                    "split": "train"
                    if f < families - 4
                    else ("validation" if f < families - 2 else "test"),
                }
            )
    return rows


def aligned_identity(a: str, b: str) -> float:
    """Studio's similarity rule, implemented a second time by plain dynamic programming.

    An independent implementation of the same definition, not an independent
    specification: 1 - (fewest substitutions and indels turning the shorter sequence
    into a stretch of the longer) / (shorter length); upper case, T as U, only ACGU
    can match, and sequences that are then identical have identity 1.
    """
    a, b = a.upper().replace("T", "U"), b.upper().replace("T", "U")
    if a == b:
        return 1.0

    def edits(pattern: str, text: str) -> int:
        column = list(range(len(pattern) + 1))
        best = column[-1]
        for c in text:
            diagonal, column[0] = column[0], 0
            for i, x in enumerate(pattern, 1):
                cell = min(
                    column[i] + 1,
                    column[i - 1] + 1,
                    diagonal + (0 if x == c and x in "ACGU" else 1),
                )
                diagonal, column[i] = column[i], cell
            best = min(best, column[-1])
        return best

    if len(a) > len(b):
        a, b = b, a
    distance = edits(a, b)
    if len(a) == len(b):
        distance = min(distance, edits(b, a))
    return (len(a) - distance) / len(a)


def leakage(
    rows: list[dict[str, str]], assignments: dict[str, str], threshold: float = 0.8
) -> dict[str, int]:
    """Independent brute-force leakage counts across train/validation/test."""
    by_id = {r["id"]: r for r in rows}
    ids = sorted(assignments)
    group_cross = similar_cross = 0
    for i, a in enumerate(ids):
        for b in ids[i + 1 :]:
            if assignments[a] == assignments[b]:
                continue
            if by_id[a].get("group") and by_id[a]["group"] == by_id[b].get("group"):
                group_cross += 1
            if (
                aligned_identity(by_id[a]["sequence"], by_id[b]["sequence"])
                >= threshold
            ):
                similar_cross += 1
    return {
        "cross_partition_group_pairs": group_cross,
        "cross_partition_similar_pairs": similar_cross,
    }


@dataclass
class Row:
    area: str
    check: str
    reference: str
    fixture: str
    tolerance: str
    measured: str
    status: str
    note: str = ""


@dataclass
class Ledger:
    rows: list[Row] = field(default_factory=list)
    data: dict[str, Any] = field(default_factory=dict)

    def add(
        self,
        area: str,
        check: str,
        *,
        reference: str,
        fixture: str,
        tolerance: str,
        measured: object,
        ok: bool | None,
        known: str | None = None,
        note: str = "",
        not_run: str | None = None,
        not_verified: str | None = None,
    ) -> bool:
        """Record one check.

        ``ok=None`` is a characterisation without a pass criterion. ``not_run`` marks a
        check that could not run (counted as a failure unless allowed by name);
        ``not_verified`` marks an optional leg that is allowed to be unavailable.
        """
        if not_run is not None:
            status = "not run"
            measured = f"not run: {not_run}"
        elif not_verified is not None:
            status = "not verified (allowed)"
            measured = f"not verified: {not_verified}"
        elif ok is None:
            status = "info"
        elif known:
            status = f"known ({known})" if not ok else f"unexpected-pass ({known})"
        else:
            status = "pass" if ok else "fail"
        text = measured if isinstance(measured, str) else _fmt(measured)
        row = Row(
            area, check, reference, fixture, tolerance, scrub(text), status, scrub(note)
        )
        self.rows.append(row)
        print(f"[{status:>12}] {area} · {check}: {text}", flush=True)
        return bool(ok)

    def error(self, area: str, check: str, exc: BaseException) -> None:
        self.add(
            area,
            check,
            reference="-",
            fixture="-",
            tolerance="-",
            measured=f"error: {type(exc).__name__}: {str(exc).splitlines()[-1][:300] if str(exc) else ''}",
            ok=False,
        )


def scrub(text: str) -> str:
    """Remove the local data directory and home directory from recorded text."""
    data = os.environ.get("ISD_STUDIO_DATA_DIR")
    if data:
        text = text.replace(str(Path(data).expanduser()), "$ISD_STUDIO_DATA_DIR")
    text = text.replace(str(Path(tempfile.gettempdir()).resolve()), "$TMPDIR")
    text = text.replace(tempfile.gettempdir(), "$TMPDIR")
    return text.replace(str(Path.home()), "~")


def _fmt(value: object) -> str:
    if isinstance(value, float):
        return "0" if value == 0 else f"{value:.3g}"
    if isinstance(value, dict):
        return ", ".join(f"{k} {_fmt(v)}" for k, v in value.items())
    if isinstance(value, list | tuple):
        return "[" + ", ".join(_fmt(v) for v in value) + "]"
    return str(value)


STATUSES = ("pass", "fail", "unexpected", "known", "info", "not run", "not verified")


def status_counts(rows: list[Row]) -> dict[str, int]:
    return {s: sum(r.status.startswith(s) for r in rows) for s in STATUSES}


def render(ledger: Ledger, environment: dict[str, Any]) -> str:
    areas: dict[str, list[Row]] = {}
    for row in ledger.rows:
        areas.setdefault(row.area, []).append(row)
    lines = ["# Scientific validation results", ""]
    lines += [f"- {k}: {v}" for k, v in environment.items()]
    lines += [
        "",
        "| Area | Checks | Pass | Fail | Known discrepancy | Characterisation | Not run | Not verified (allowed) |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for area, rows in areas.items():
        count = status_counts(rows)
        lines.append(
            f"| {area} | {len(rows)} | {count['pass']} | {count['fail'] + count['unexpected']} | {count['known']} | {count['info']} | {count['not run']} | {count['not verified']} |"
        )
    pending = [
        r for r in ledger.rows if r.status in ("not run", "not verified (allowed)")
    ]
    lines += ["", "## Checks that did not run", ""]
    lines += [
        f"- {r.area} · {r.check}: {r.status} ({r.measured})" for r in pending
    ] or ["None."]
    for area, rows in areas.items():
        lines += [
            "",
            f"## {area}",
            "",
            "| Check | Reference | Fixture | Tolerance | Measured | Status |",
            "| --- | --- | --- | --- | --- | --- |",
        ]
        for r in rows:
            cells = [r.check, r.reference, r.fixture, r.tolerance, r.measured, r.status]
            lines.append(
                "| "
                + " | ".join(c.replace("|", "\\|").replace("\n", " ") for c in cells)
                + " |"
            )
    return "\n".join(lines) + "\n"


# --- Studio and provider plumbing -------------------------------------------------------


def provider_python() -> Path:
    from isd_studio.providers import riboloop

    return riboloop.python_path(riboloop.data_root())


def reference(request: dict[str, Any], timeout: float = 3600) -> Any:
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"}
    env.pop("PYTHONPATH", None)
    result = subprocess.run(
        [str(provider_python()), "-I", str(REFERENCE)],
        input=json.dumps(request),
        capture_output=True,
        text=True,
        check=False,
        env=env,
        timeout=timeout,
    )
    if result.returncode:
        raise RuntimeError(
            result.stderr.strip().splitlines()[-1]
            if result.stderr
            else "reference failed"
        )
    return json.loads(result.stdout)


def write_json(folder: Path, name: str, value: Any) -> Path:
    path = folder / name
    path.write_text(json.dumps(value, allow_nan=False), encoding="utf-8")
    return path


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def hub_lfs_sha(
    repo: str, revision: str, filename: str, kind: str = "models"
) -> str | None:
    """SHA-256 the Hub records for a pinned file, or None offline."""
    url = f"https://huggingface.co/api/{kind}/{repo}/tree/{revision}"
    try:
        with urllib.request.urlopen(url, timeout=30) as response:
            entries = json.load(response)
    except OSError:
        return None
    for entry in entries:
        if entry.get("path") == filename and entry.get("lfs"):
            return str(entry["lfs"]["oid"])
    return None


def fetch_fixture(relative: str, destination: Path, kind: str = "datasets") -> Path:
    """A small pinned public file, cached in the data directory's validation folder."""
    target = destination / relative.replace("/", "__")
    if not target.is_file():
        repo, revision, path = relative.split("@", 2)
        prefix = "" if kind == "models" else f"{kind}/"
        url = f"https://huggingface.co/{prefix}{repo}/resolve/{revision}/{path}"
        with urllib.request.urlopen(url, timeout=60) as response:
            data = response.read()
        destination.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    return target


def expect_refusal(call: Callable[[], object]) -> str:
    try:
        call()
    except (ValueError, TypeError) as error:
        return f"refused: {str(error)[:90]}"
    except FileNotFoundError as error:
        return f"accepted (then missing resource: {str(error)[:60]})"
    return "accepted"


# --- Areas ------------------------------------------------------------------------------


def area_models(ledger: Ledger, work: Path, models: list[str]) -> None:
    from isd_studio.providers import models as studio_models
    from isd_studio.providers import resources, riboloop

    root = riboloop.data_root()
    info = reference(
        {
            "op": "checkpoint_info",
            "checkpoints": {
                m: str(
                    resources.checkpoint_path(
                        root, m, resources.active_revision(root, m)
                    )
                )
                for m in models
            },
        }
    )
    ledger.data["checkpoints"] = info
    for model in models:
        revision, width, kmax = resources.MODELS[model]
        row = info[model]
        config = row["config"]
        ledger.add(
            "models",
            f"{model} revision",
            reference="Registry pin = active local revision",
            fixture="Studio data directory",
            tolerance="exact",
            measured=resources.active_revision(root, model)[:12],
            ok=resources.active_revision(root, model) == revision,
        )
        hub = hub_lfs_sha(resources.model_id(model), revision, "model.safetensors")
        ledger.add(
            "models",
            f"{model} weights checksum",
            reference=f"Hub LFS SHA-256 at {revision[:8]}",
            fixture="model.safetensors",
            tolerance="exact",
            measured=row["weights_sha256"][:16],
            ok=hub == row["weights_sha256"],
            not_run=None if hub else "the Hugging Face Hub was unreachable",
        )
        ledger.add(
            "models",
            f"{model} embedding width",
            reference="Upstream config.json hidden_size and a 1,022-nt forward",
            fixture="ACGU repeat, 1,022 nt",
            tolerance="exact",
            measured=f"registry {width}, config {config['hidden_size']}, states {row['state_shape_1022']}",
            ok=width == config["hidden_size"] == row["state_shape_1022"][1]
            and row["state_shape_1022"][0] == 1022,
        )
        ledger.add(
            "models",
            f"{model} native length",
            reference="Upstream max_position_embeddings (tokens incl. CLS/EOS)",
            fixture="1,022 and 1,023 nt",
            tolerance="exact",
            measured=f"max positions {config['max_position_embeddings']}, 1,022 nt → {row['tokens_for_1022_nt']} tokens, upstream 1,023 nt {row['upstream_1023_nt']}, Studio 1,023 nt {expect_refusal(partial(studio_models.mapped_records, [{'id': 'x', 'sequence': 'A' * 1023}])).split(':')[0]}",
            ok=config["max_position_embeddings"] == 1024
            and row["tokens_for_1022_nt"] == 1024
            and row["upstream_1023_nt"].startswith("refused"),
        )
        if model.endswith("Alpha"):
            accepted = [
                d
                for d in range(1, 30)
                if expect_refusal(partial(studio_models.model_depth, model, d))
                == "accepted"
            ]
            ledger.add(
                "models",
                f"{model} Alpha depth range",
                reference="Upstream config k_min/k_max (training range)",
                fixture="K = 1..29",
                tolerance="exact",
                measured=f"config K {config['k_min']}–{config['k_max']} (default {config['inference_k']}); Studio accepts {accepted[0]}–{accepted[-1]}",
                ok=accepted == list(range(config["k_min"], config["k_max"] + 1))
                and kmax == config["k_max"],
            )
            head = expect_refusal(
                partial(studio_models.model_depth, model, 8, pretrained_head=True)
            )
            ledger.add(
                "models",
                f"{model} released heads need K=12",
                reference="Head config input.depth = 'K = 12'",
                fixture="K = 8 with a released head",
                tolerance="refused",
                measured=head,
                ok=head.startswith("refused"),
            )
        else:
            refused = expect_refusal(partial(studio_models.model_depth, model, 6))
            ledger.add(
                "models",
                f"{model} fixed depth T=5",
                reference="Upstream FixedSandwichConfig requires inference_k = 5",
                fixture="depth 6, depth 5",
                tolerance="6 refused, 5 accepted",
                measured=f"config layout P{config['num_prelude_layers']}/R{config['num_recurrent_layers']}/C{config['num_coda_layers']}, T={config['inference_k']}; depth 6 {refused.split(':')[0]}; depth 5 {expect_refusal(partial(studio_models.model_depth, model, 5))}",
                ok=refused.startswith("refused") and config["inference_k"] == 5,
            )
    for bad, label in (
        ("ACGT", "T"),
        ("ACGN", "N"),
        ("", "empty"),
        ("A" * 1023, "1,023 nt"),
    ):
        result = expect_refusal(
            partial(studio_models.mapped_records, [{"id": "x", "sequence": bad}])
        )
        ledger.add(
            "models",
            f"input refused: {label}",
            reference="Documented alphabet ACGU and 1–1,022 nt",
            fixture=label,
            tolerance="refused before inference",
            measured=result,
            ok=result.startswith("refused"),
        )
    dup = expect_refusal(
        partial(
            studio_models.mapped_records,
            [{"id": "a", "sequence": "ACGU"}, {"id": "a", "sequence": "ACGU"}],
        )
    )
    ledger.add(
        "models",
        "input refused: duplicate IDs",
        reference="Documented unique record IDs",
        fixture="two records with ID a",
        tolerance="refused",
        measured=dup,
        ok=dup.startswith("refused"),
    )
    # The SAE backbones are separate pinned revisions of the same checkpoints.
    from isd_studio.atlas.release import DICTIONARIES

    seen = set()
    for spec in DICTIONARIES.values():
        if (spec.model, spec.backbone_revision) in seen:
            continue
        seen.add((spec.model, spec.backbone_revision))
        path = (
            resources.checkpoint_path(root, spec.model, spec.backbone_revision)
            / "model.safetensors"
        )
        if not path.is_file():
            continue
        same = sha256(path) == sha256(
            resources.checkpoint_path(root, spec.model, resources.MODELS[spec.model][0])
            / "model.safetensors"
        )
        ledger.add(
            "models",
            f"{spec.model} SAE backbone {spec.backbone_revision[:8]} vs model pin",
            reference="SHA-256 of both pinned weight files",
            fixture="model.safetensors",
            tolerance="informational",
            measured="identical weights" if same else "different weights",
            ok=None,
        )


EMBED_RECORDS = [
    {"id": "short", "sequence": "ac guacgu"},
    {"id": "trna", "sequence": TRNA},
    {"id": "r64", "sequence": R64},
    {"id": "r256", "sequence": R256},
    {"id": "r1022", "sequence": R1022},
    {"id": "one", "sequence": "G"},
]


def area_embeddings(ledger: Ledger, work: Path, models: list[str], device: str) -> None:
    from isd_studio.providers import models as studio_models
    from isd_studio.providers import resources, riboloop

    root = riboloop.data_root()
    for model in models:
        depths: list[int | None] = [None]
        if model.endswith("Alpha"):
            depths += [4, resources.MODELS[model][2]]
        for depth in depths:
            records = (
                EMBED_RECORDS
                if depth is None
                else EMBED_RECORDS[:2] + EMBED_RECORDS[4:5]
            )
            try:
                studio = studio_models.embed_batch(
                    model,
                    [dict(r) for r in records],
                    device=device,
                    depth=depth,
                    level="both",
                )
                path = write_json(work, f"embed-{model}-{depth}-{device}.json", studio)
                applied = studio["depth"]
                if depth is not None and applied != depth:
                    raise ValueError(
                        f"Studio applied depth {applied}, requested {depth}"
                    )
                if studio["model_revision"] != resources.MODELS[model][0]:
                    raise ValueError("Studio used an unpinned checkpoint revision")
                result = reference(
                    {
                        "op": "embed",
                        "model": model,
                        "checkpoint": str(
                            resources.checkpoint_path(
                                root, model, studio["model_revision"]
                            )
                        ),
                        "depth": applied,
                        "records": records,
                        "studio_path": str(path),
                    }
                )
            except Exception as error:  # noqa: BLE001 - recorded as a failed check
                ledger.error("embeddings", f"{model} K={depth} {device}", error)
                continue
            label = f"{model} K={applied if applied is not None else 'T5'}"
            lengths = [len("".join(r["sequence"].split())) for r in records]
            fixture = f"{len(records)} records, {min(lengths)}–{max(lengths)} nt, Studio batches of 4"
            ledger.add(
                "embeddings",
                f"{label} nucleotide rows ({device})",
                reference="Upstream single-record forward, states 1..L (no CLS/EOS)",
                fixture=fixture,
                tolerance=f"max abs {FLOAT32_TOLERANCE:g} (FP32; hidden states up to |80|, about 3e-6 relative)",
                measured=result["nucleotide"],
                ok=result["rows_per_record"] == lengths
                and result["nucleotide"]["max_abs"] <= FLOAT32_TOLERANCE
                and studio["width"] == result["width"],
            )
            ledger.add(
                "embeddings",
                f"{label} sequence mean ({device})",
                reference="Mean of upstream single-record nucleotide states",
                fixture=fixture,
                tolerance=f"max abs {FLOAT32_TOLERANCE:g}",
                measured=result["sequence"],
                ok=result["sequence"]["max_abs"] <= FLOAT32_TOLERANCE,
            )
            ledger.add(
                "embeddings",
                f"{label} pooling consistency ({device})",
                reference="Studio sequence vector = mean of Studio nucleotide rows",
                fixture=fixture,
                tolerance="max abs 1e-5",
                measured=result["pooling_consistency"],
                ok=result["pooling_consistency"]["max_abs"] <= 1e-5,
            )


def prediction_records(workflow: str) -> list[dict[str, Any]]:
    if workflow == "rna_protein_binding":
        return [
            {"id": "NORAD-2601", "sequence": NORAD[0]},
            {"id": "NORAD-2701", "sequence": NORAD[1]},
            {"id": "r100a", "sequence": random_rna(100, 1)},
            {"id": "r100b", "sequence": random_rna(100, 2)},
            {"id": "r100c", "sequence": random_rna(100, 3)},
        ]
    base = [
        {"id": "trna", "sequence": TRNA},
        {"id": "trna-42", "sequence": TRNA[:42]},
        {"id": "r64", "sequence": R64},
        {"id": "r256", "sequence": R256},
        {
            "id": "r-long",
            "sequence": R499 if workflow == "secondary_structure" else R1022,
        },
    ]
    if workflow == "mutation_effect":
        variants = []
        for r in base:
            s = r["sequence"]
            chosen = [(1, s[0]), (len(s), s[-1]), (len(s) // 2, s[len(s) // 2 - 1])]
            variants.append(
                {
                    **r,
                    "variants": [
                        {
                            "position": p,
                            "ref": ref,
                            "alt": next(b for b in "ACGU" if b != ref),
                        }
                        for p, ref in chosen
                    ]
                    + [
                        {
                            "position": 1,
                            "ref": s[0],
                            "alt": [b for b in "ACGU" if b != s[0]][-1],
                        }
                    ],
                }
            )
        return variants
    return base


def area_predictions(
    ledger: Ledger, work: Path, models: list[str], device: str
) -> None:
    from isd_studio.providers import predictions, resources, riboloop

    root = riboloop.data_root()
    manifest = {
        row["path"]: row
        for row in json.loads(resources.catalog_path(root).read_text())["heads"]
    }
    by_task = {
        (
            row["model"],
            resources.head_task(row["path"], row["model"]),
            row["seed"],
        ): row["path"]
        for row in manifest.values()
    }
    pin = {m: resources.MODELS[m][0] for m in models}
    for model in models:
        for workflow in WORKFLOWS:
            info = predictions.workflow_info(root, model, workflow)
            records = prediction_records(workflow)
            label = f"{model} {workflow}"
            task = HEAD_TASKS.get(workflow)
            head_path = by_task.get((model, task[0], task[1])) if task else None
            if info["head_path"]:
                row = manifest.get(info["head_path"])
                files = {f["name"]: f["sha256"] for f in row["files"]} if row else {}
                local = (
                    root
                    / riboloop.HEAD_REVISION
                    / info["head_path"]
                    / "model.safetensors"
                )
                ledger.add(
                    "predictions",
                    f"{label} head identity",
                    reference="Pinned head manifest: path for the default seed, training seed, SHA-256",
                    fixture=f"manifest {head_path}",
                    tolerance="exact",
                    measured=f"Studio {info['head_path']}, seed {row['seed'] if row else '?'} (Studio {info['seed']}), sha256 {'match' if local.is_file() and files.get('model.safetensors') == sha256(local) else 'MISMATCH'}",
                    ok=row is not None
                    and info["head_path"] == head_path
                    and row["seed"] == info["seed"]
                    and files.get("model.safetensors") == sha256(local),
                )
            try:
                single = predictions.predict_batch(
                    workflow, model, [dict(r) for r in records[:1]], device=device
                )
                batch = predictions.predict_batch(
                    workflow, model, [dict(r) for r in records], device=device
                )
            except Exception as error:  # noqa: BLE001 - recorded as a failed check
                ledger.error("predictions", label, error)
                continue
            # The backbone precision the head card declares, read here from the card, not
            # from Studio, and the precision Studio should use by default on this device.
            # Reduced-precision references run on Studio's device: BF16 results
            # legitimately differ between devices (lead 1).
            card = (
                json.loads(
                    (
                        root / riboloop.HEAD_REVISION / head_path / "config.json"
                    ).read_text()
                )["input"].get("precision")
                if head_path
                else None
            )
            declared = default_precision(card, device)
            ref_device = device if declared != "float32" else "cpu"
            for name, result, used in (
                ("single", single, records[:1]),
                ("batch", batch, records),
            ):
                path = write_json(
                    work, f"predict-{model}-{workflow}-{name}-{device}.json", result
                )
                request = {
                    "op": "predict",
                    "model": model,
                    "workflow": workflow,
                    "checkpoint": str(
                        resources.checkpoint_path(root, model, pin[model])
                    ),
                    "heads_dir": str(root / riboloop.HEAD_REVISION),
                    "head_path": head_path,
                    "depth": result["depth"],
                    "records": used,
                    "studio_path": str(path),
                    "dtype": declared,
                    "device": ref_device,
                }
                try:
                    ref = reference(request)
                except Exception as error:  # noqa: BLE001 - recorded as a failed check
                    ledger.error("predictions", f"{label} {name}", error)
                    continue
                head = ref["head"]
                settings_ok = (
                    result["model_revision"] == pin[model]
                    and result.get("precision") == declared
                    and result.get("precision_source") == "default"
                    and result.get("declared_precision") == card
                    and (not head or head["precision"] == card)
                    and len(result.get("warnings", [None]))
                    == (card is not None and card != declared)
                    and result["head"] == head_path
                    and result["depth"] == (12 if model.endswith("Alpha") else None)
                    and result["seed"] == info["seed"]
                    and (not head or head["training_seed"] == info["seed"])
                    and (
                        not head
                        or head["input_model"]
                        == resources.model_id(model).split("/")[1]
                    )
                    and (
                        not head
                        or head["input_depth"] in ("K = 12", "T = 5", None)
                        or not model.endswith("Alpha")
                    )
                )
                ledger.add(
                    "predictions",
                    f"{label} {name} ({device})",
                    reference="Upstream backbone + released head network + config activation, one record per forward"
                    + (
                        f"; backbone at {declared} on {ref_device}"
                        if card is not None and card != "float32"
                        else ""
                    ),
                    fixture=f"{len(used)} record(s), {min(len(r['sequence']) for r in used)}–{max(len(r['sequence']) for r in used)} nt",
                    tolerance=f"max abs {PREDICTION_TOLERANCE:g} (FP32 batch vs single and CPU vs MPS; observed up to 1.9e-5); IDs, labels, pairs, variants exact",
                    measured={
                        **ref["max"],
                        "mismatches": len(ref["mismatches"]),
                        "borderline pairs": ref["borderline_pairs"],
                    },
                    ok=ref["max"]["max_abs"] <= PREDICTION_TOLERANCE
                    and not ref["mismatches"]
                    and settings_ok,
                    note="; ".join(ref["mismatches"])
                    + (
                        f" first record {ref['first_record']}"
                        if name == "single"
                        else ""
                    ),
                )
                if card == "bfloat16" and name == "batch":
                    # The same output against the upstream result at the other precision.
                    # On tRNA-Phe alone the ncRNA head's BF16 and FP32 probabilities differ
                    # by only 6-7e-6, below the tolerance, so these rows use all records.
                    other = "float32" if declared == "bfloat16" else "bfloat16"
                    alt = reference(
                        {
                            **request,
                            "dtype": other,
                            "device": device if other == "bfloat16" else "cpu",
                        }
                    )
                    # Closer to the reference at the default precision than to the other:
                    # Studio used the default.
                    near, far = ref["max"]["max_abs"], alt["max"]["max_abs"]
                    ledger.add(
                        "predictions",
                        f"{label} default precision: the card's BF16 on accelerators, FP32 on CPU ({device})",
                        reference="Head card input.precision = bfloat16; upstream backbone at BF16 and at FP32, one record per forward",
                        fixture=f"{len(used)} records, {min(len(r['sequence']) for r in used)}–{max(len(r['sequence']) for r in used)} nt",
                        tolerance=f"Studio closer to the {declared} reference than to the {other} one; precision, source and a warning when it is not the card's recorded (resolved D8)",
                        measured=f"Studio {result.get('precision')} ({result.get('precision_source')}, {len(result.get('warnings', []))} warning); max abs to {declared} reference {near:.3g}; to {other} reference {far:.3g}",
                        ok=near < far and settings_ok,
                        note="The distances separate the two precisions only where the references differ by more than the 5e-5 tolerance."
                        + (
                            " On tRNA-Phe alone this head's BF16 and FP32 probabilities differ by only 6-7e-6, so the row uses all five records."
                            if workflow == "rna_classification"
                            else ""
                        ),
                    )
                    ledger.add(
                        "predictions",
                        f"{label} size of the BF16 input effect ({device})",
                        reference=f"Upstream backbone at {other} with the released head, against Studio at {declared}",
                        fixture=f"{len(used)} records",
                        tolerance="characterisation",
                        measured={
                            **alt["max"],
                            "top-label changes": alt["top_label_changes"],
                            "pair changes": alt["pair_changes"],
                        },
                        ok=None,
                    )
                    if name == "batch" and device == "cpu":
                        # A user can ask for the card's precision on CPU.
                        asked = predictions.predict_batch(
                            workflow,
                            model,
                            [dict(r) for r in used],
                            device="cpu",
                            precision="bfloat16",
                        )
                        asked_path = write_json(
                            work, f"predict-{model}-{workflow}-bf16-cpu.json", asked
                        )
                        exact = reference(
                            {
                                **request,
                                "studio_path": str(asked_path),
                                "dtype": "bfloat16",
                                "device": "cpu",
                            }
                        )
                        ledger.add(
                            "predictions",
                            f"{label} requested bfloat16 on CPU equals upstream BF16 (cpu)",
                            reference="Upstream backbone at BF16 on CPU + released head, one record per forward",
                            fixture=f"{len(used)} records, request precision bfloat16",
                            tolerance=f"max abs {PREDICTION_TOLERANCE:g}; labels, pairs exact; precision bfloat16 (requested), no warning",
                            measured={
                                **exact["max"],
                                "mismatches": len(exact["mismatches"]),
                                "precision": f"{asked.get('precision')} ({asked.get('precision_source')})",
                                "warnings": len(asked.get("warnings", [None])),
                            },
                            ok=exact["max"]["max_abs"] <= PREDICTION_TOLERANCE
                            and not exact["mismatches"]
                            and asked.get("precision") == "bfloat16"
                            and asked.get("precision_source") == "requested"
                            and asked.get("warnings") == [],
                        )
                if workflow == "secondary_structure" and name == "batch":
                    diagonal = sorted(
                        {
                            row["output"]["pair_probabilities"][i][i]
                            for row in result["records"]
                            for i in range(len(row["sequence"]))
                        }
                    )
                    ledger.add(
                        "predictions",
                        f"{model} secondary_structure self-pairs ({device})",
                        reference="A nucleotide cannot pair with itself; the head card zeroes the diagonal logit",
                        fixture=f"{len(used)} records",
                        tolerance="diagonal probability exactly 0 (resolved D5)",
                        measured=f"diagonal values {diagonal}",
                        ok=diagonal == [0.0],
                    )
                if name == "single" and model == models[0]:
                    ledger.data.setdefault("prediction_first_records", {})[
                        f"{model} {workflow}"
                    ] = ref["first_record"]
                    ledger.data.setdefault("head_cards", {})[f"{model} {workflow}"] = (
                        head
                    )
        # Input constraints for this model.
        constraints = [
            (
                "secondary_structure 500 nt",
                lambda m=model: predictions.predict_batch(
                    "secondary_structure", m, [{"id": "a", "sequence": "A" * 500}]
                ),
            ),
            (
                "rna_protein_binding 99 nt",
                lambda m=model: predictions.predict_batch(
                    "rna_protein_binding", m, [{"id": "a", "sequence": "A" * 99}]
                ),
            ),
            (
                "rna_protein_binding 101 nt",
                lambda m=model: predictions.predict_batch(
                    "rna_protein_binding", m, [{"id": "a", "sequence": "A" * 101}]
                ),
            ),
            (
                "classification seed 41",
                lambda m=model: predictions.predict_batch(
                    "rna_classification", m, [{"id": "a", "sequence": TRNA}], seed=41
                ),
            ),
            (
                "interface seed 44",
                lambda m=model: predictions.predict_batch(
                    "molecular_interface", m, [{"id": "a", "sequence": TRNA}], seed=44
                ),
            ),
            (
                "mutation with a seed",
                lambda m=model: predictions.predict_batch(
                    "mutation_effect",
                    m,
                    [
                        {
                            "id": "a",
                            "sequence": TRNA,
                            "variants": [{"position": 1, "ref": "G", "alt": "A"}],
                        }
                    ],
                    seed=44,
                ),
            ),
            (
                "mutation ref mismatch",
                lambda m=model: predictions.predict_batch(
                    "mutation_effect",
                    m,
                    [
                        {
                            "id": "a",
                            "sequence": TRNA,
                            "variants": [{"position": 1, "ref": "C", "alt": "A"}],
                        }
                    ],
                ),
            ),
            (
                "mutation position 0",
                lambda m=model: predictions.predict_batch(
                    "mutation_effect",
                    m,
                    [
                        {
                            "id": "a",
                            "sequence": TRNA,
                            "variants": [{"position": 0, "ref": "G", "alt": "A"}],
                        }
                    ],
                ),
            ),
            (
                "variants on a non-mutation workflow",
                lambda m=model: predictions.predict_batch(
                    "rna_classification",
                    m,
                    [
                        {
                            "id": "a",
                            "sequence": TRNA,
                            "variants": [{"position": 1, "ref": "G", "alt": "A"}],
                        }
                    ],
                ),
            ),
        ]
        if model.endswith("Alpha"):
            constraints.append(
                (
                    "head with K=8",
                    lambda m=model: predictions.predict_batch(
                        "rna_classification",
                        m,
                        [{"id": "a", "sequence": TRNA}],
                        depth=8,
                    ),
                )
            )
        refused = {name: expect_refusal(call) for name, call in constraints}
        ledger.add(
            "predictions",
            f"{model} input constraints",
            reference="Head card max_nt (499 bpRNA, 100 PUM2), released seeds, K=12, 1-based matching variants",
            fixture=", ".join(refused),
            tolerance="all refused before inference",
            measured=f"{sum(v.startswith('refused') for v in refused.values())}/{len(refused)} refused",
            ok=all(v.startswith("refused") for v in refused.values()),
            note="; ".join(
                f"{k}: {v}" for k, v in refused.items() if not v.startswith("refused")
            ),
        )
        # Seed folders in the manifest for every released seed Studio offers.
        missing = []
        for workflow in WORKFLOWS:
            info = predictions.workflow_info(root, model, workflow)
            for seed in info["available_seeds"]:
                path = predictions.workflow_info(root, model, workflow, seed)[
                    "head_path"
                ]
                if path not in manifest or manifest[path]["seed"] != seed:
                    missing.append(f"{workflow}/{seed}")
        ledger.add(
            "predictions",
            f"{model} seed paths",
            reference="Head manifest path and training seed",
            fixture="every seed Studio offers for four head workflows",
            tolerance="exact",
            measured="all resolve" if not missing else f"missing {missing}",
            ok=not missing,
        )


def area_published_ncrna(ledger: Ledger, work: Path, device: str) -> None:
    """Studio's 160M-Beta ncRNA head on the head card's published test examples."""
    from isd_studio.providers import predictions, riboloop

    root = riboloop.data_root()
    rel = f"mbzuai-pai-lab/RiboLoop-Heads@{riboloop.HEAD_REVISION}@160M-Beta/function/ncrna_class/test_examples.json"
    path = fetch_fixture(rel, root.parent.parent / "validation-fixtures", kind="models")
    manifest = {
        row["path"]: row
        for row in json.loads(
            (root / riboloop.HEAD_REVISION / "manifest.json").read_text()
        )["heads"]
    }
    expected = {
        f["name"]: f["sha256"]
        for f in manifest["160M-Beta/function/ncrna_class"]["files"]
    }
    if sha256(path) != expected.get("test_examples.json"):
        raise ValueError("Published test examples checksum mismatch")
    rows = json.loads(path.read_text())["rows"]
    records = [
        {"id": r["id"], "sequence": r["sequence"]}
        for r in rows
        if len(r["sequence"]) <= 1022
    ]
    result = predictions.predict_batch(
        "rna_classification", "160M-Beta", records, seed=44, device=device
    )
    truth = {r["id"]: r["measured"] for r in rows}
    correct = sum(
        r["output"]["scores"][0]["label"] == truth[r["id"]] for r in result["records"]
    )
    n = len(records)
    head = json.loads(
        (
            root
            / riboloop.HEAD_REVISION
            / "160M-Beta/function/ncrna_class/seed-44/config.json"
        ).read_text()
    )
    published = head["training"]["test"]["accuracy"]
    # Exact binomial lower tail: probability of this few correct at the published accuracy.
    tail = sum(
        math.comb(n, k) * published**k * (1 - published) ** (n - k)
        for k in range(correct + 1)
    )
    ledger.add(
        "predictions",
        "160M-Beta ncRNA head on published test examples",
        reference=f"Head card test accuracy {published:.4f} (n = {head['training']['test']['n']:,})",
        fixture=f"{n} published test RNAs (test_examples.json, SHA-256 checked)",
        tolerance="binomial P(X ≤ observed) ≥ 0.01",
        measured=f"{correct}/{n} correct ({correct / n:.3f}); P = {tail:.3g}",
        ok=tail >= 0.01,
        note="Biological sanity check of the end-to-end path, not a re-estimate of accuracy.",
    )


def _studio_inspect(params: dict[str, Any], device: str) -> dict[str, Any]:
    from isd_studio.atlas import api
    from isd_studio.jobs import JobContext

    result = api.inspect_job(params, JobContext(device, None, lambda _f, _m: None))
    assert isinstance(result, dict)
    return result


def area_atlas(ledger: Ledger, work: Path, device: str, saes: list[str]) -> None:
    from isd_studio.atlas import library
    from isd_studio.atlas.release import DICTIONARIES

    index = json.loads((library.root() / "index.json").read_text())
    for sae in saes:
        spec = DICTIONARIES[sae]
        if not library.ready(sae):
            ledger.add(
                "atlas",
                sae,
                reference="-",
                fixture="-",
                tolerance="-",
                measured="resources missing",
                ok=False,
            )
            continue
        fit = index["fits"][sae].get("function_gene_tRNA_anticodon")
        feature = int(fit[0]) if fit else 0
        stages = list(range(1, 13)) if "Alpha" in spec.model else list(range(7))
        cases = [
            ("trna", TRNA, 0, 0),
            ("trna last call/head", TRNA, spec.calls - 1, spec.heads - 1),
        ]
        if sae in ("RiboLoop-SAE-10M16X-Final", "RiboLoop-SAE-33M16X-T5"):
            cases.append(("1,022 nt", R1022, spec.calls // 2, spec.heads // 2))
        # A densely firing published feature, so that long random inputs exercise nonzero values.
        dense = max(
            (
                entry
                for report in (library.root() / "concepts" / sae).glob("*.json")
                for entry in json.loads(report.read_text())["features"][:1]
            ),
            key=lambda entry: entry.get("density", 0.0),
        )["feature"]
        for name, sequence, call, head in cases:
            params = {
                "sae": sae,
                "feature": dense if name == "1,022 nt" else feature,
                "sequence": sequence,
                "stages": stages,
                "attention_layer": call,
                "attention_head": head,
                "structure": None,
            }
            try:
                studio = _studio_inspect(params, device)
                path = write_json(
                    work,
                    f"atlas-{sae}-{name.replace(' ', '_').replace('/', '-')}-{device}.json",
                    studio,
                )
                ref = reference(
                    {
                        "op": "atlas",
                        "sae_dir": str(library.weights(sae)),
                        "backbone": str(library.checkpoint(sae)),
                        "studio_path": str(path),
                        "device": device,
                        "dtype": "bfloat16",
                        "params": {
                            "sequence": sequence,
                            "feature": params["feature"],
                            "call": call,
                            "head": head,
                            "stages": stages,
                        },
                    }
                )
            except Exception as error:  # noqa: BLE001 - recorded as a failed check
                ledger.error("atlas", f"{sae} {name}", error)
                continue
            fixture = f"{name} ({len(sequence)} nt), feature {params['feature']}, call {call}, head {head}"
            rule = helper_agreement(
                studio["activations"],
                ref["helper_track"],
                ref["helper_bound"],
                ref["helper_flip"],
            )
            ledger.add(
                "atlas",
                f"{sae} activations · {name} ({device})",
                reference=f"Published infer_sae.py site_activations + encode ({device}, BF16 backbone)",
                fixture=fixture,
                tolerance=HELPER_RULE,
                measured={
                    **ref["activations"],
                    "max gap / bound": _ratio_text(rule["ratio"]),
                    "positions over bound": rule["violations"],
                    "TopK boundary swaps": rule["boundary_swaps"],
                },
                ok=rule["ok"]
                and studio["backbone_dtype"] == ref["backbone_dtype"]
                and ref["config_backbone"]["revision"] == spec.backbone_revision
                and ref["config_backbone"]["model"]
                == f"mbzuai-pai-lab/RiboLoop-FM-{spec.model}-Base",
            )
            ledger.add(
                "atlas",
                f"{sae} attention · {name} ({device})",
                reference="Hooked Q/K projections (+ split-half RoPE for Beta), scaled softmax over all tokens",
                fixture=fixture,
                tolerance=f"max abs {ATLAS_TOLERANCE:g}; call count = registry",
                measured={
                    **ref["attention"],
                    "calls": ref["attention_calls"],
                    "min row sum": ref["attention_row_sum_min"],
                },
                ok=ref["attention"]["max_abs"] <= ATLAS_TOLERANCE
                and ref["attention_calls"]
                == spec.calls
                == studio["attention_calls_observed"],
            )
            ledger.add(
                "atlas",
                f"{sae} stage RMS · {name} ({device})",
                reference="Forward hooks on the recurrent block / Prelude, Core and final norm",
                fixture=f"{fixture}, stages {stages[0]}–{stages[-1]}",
                tolerance=f"max abs {ATLAS_TOLERANCE:g}",
                measured=ref["stages"],
                ok=ref["stages"]["max_abs"] <= ATLAS_TOLERANCE,
            )
            ledger.add(
                "atlas",
                f"{sae} coordinates · {name}",
                reference="1-based nucleotide positions; 0-based call/head as requested",
                fixture=fixture,
                tolerance="exact",
                measured=f"positions 1..{len(studio['positions'])}, call {studio['attention_layer']}, head {studio['attention_head']}, attention {len(studio['attention'])}×{len(studio['attention'][0])}",
                ok=ref["positions_ok"]
                and ref["inputs_echoed"]
                and studio["attention_layer"] == call
                and studio["attention_head"] == head
                and len(studio["attention"]) == len(sequence),
            )
    # Refusals of out-of-range indices.
    spec = DICTIONARIES["RiboLoop-SAE-10M16X-Final"]
    bad: dict[str, dict[str, Any]] = {
        "feature = d_sae": {"feature": spec.features},
        "call = calls": {"attention_layer": spec.calls},
        "head = heads": {"attention_head": spec.heads},
        "stage 13": {"stages": [13]},
        "structure length": {"structure": "((..))"},
    }
    outcome = {}
    for name, change in bad.items():
        params = {
            "sae": "RiboLoop-SAE-10M16X-Final",
            "feature": 0,
            "sequence": TRNA,
            **change,
        }
        outcome[name] = expect_refusal(partial(_studio_inspect, params, "cpu"))
    ledger.add(
        "atlas",
        "index ranges refused",
        reference="Registry dimensions (10M16X: 10,240 features, 12 calls, 20 heads, stages 1–12)",
        fixture=", ".join(bad),
        tolerance="refused before inference",
        measured=f"{sum(v.startswith('refused') for v in outcome.values())}/{len(outcome)} refused",
        ok=all(v.startswith("refused") for v in outcome.values()),
    )


def area_evidence(ledger: Ledger, work: Path, device: str, saes: list[str]) -> None:
    from isd_studio.atlas import library
    from isd_studio.atlas.release import DICTIONARIES

    index = json.loads((library.root() / "index.json").read_text())
    columns = index["fit_columns"]
    binary = [c["concept_id"] for c in index["concepts"] if c.get("kind") == "binary"]
    ledger.add(
        "evidence",
        "binary concept library",
        reference="Atlas v2.1 index.json (72 binary + 11 scalar concepts)",
        fixture="index.json",
        tolerance="exact",
        measured=f"{len(library.concepts())} binary concepts in Studio, {len(binary)} in index, {len(index['concepts'])} total",
        ok=len(library.concepts()) == len(binary) == 72,
    )
    registry = {s["id"]: s["d_sae"] for s in index["saes"]}
    ledger.add(
        "evidence",
        "SAE registry dimensions",
        reference="Atlas index d_sae per SAE + published config.json",
        fixture="11 SAEs",
        tolerance="exact",
        measured=f"{sum(registry.get(k) == v.features for k, v in DICTIONARIES.items())}/11 match index; {sum(json.loads((library.weights(k) / 'config.json').read_text())['sae']['d_sae'] == v.features for k, v in DICTIONARIES.items() if library.ready(k))}/{sum(library.ready(k) for k in DICTIONARIES)} match config",
        ok=all(registry.get(k) == v.features for k, v in DICTIONARIES.items())
        and all(
            json.loads((library.weights(k) / "config.json").read_text())["sae"]["d_sae"]
            == v.features
            for k, v in DICTIONARIES.items()
            if library.ready(k)
        ),
    )
    selected_rank: dict[int, int] = {}
    for sae in saes:
        associations = library.associations(sae)
        status = library.evidence_status(sae)
        mismatches = 0
        compared = 0
        marked = 0
        for concept in binary:
            report_path = library.root() / "concepts" / sae / f"{concept}.json"
            if not report_path.is_file():
                continue
            report = json.loads(report_path.read_text())
            fit = index["fits"].get(sae, {}).get(concept)
            fitted = dict(zip(columns, fit, strict=True)) if fit else None
            chosen = [e["feature"] for e in report["features"] if e.get("rank") == 1]
            for entry in report["features"]:
                rows = [
                    r
                    for r in associations.get(entry["feature"], [])
                    if r["concept_id"] == concept
                ]
                compared += 1
                if len(rows) != 1:
                    mismatches += 1
                    continue
                row = rows[0]
                expected_examples = [
                    (e["key"], e["split"], e["argmax"] + 1, e["peak"])
                    for e in entry.get("examples", [])
                ]
                got = [
                    (e["id"], e["split"], e["position"], e["peak"])
                    for e in row["examples"]
                ]
                if (
                    row["value"] != entry["test_auprc"]
                    or row["test_auroc"] != entry.get("test_auroc")
                    or got != expected_examples
                ):
                    mismatches += 1
                if (
                    row.get("rank") == entry["rank"]
                    and row.get("selected") is (entry["rank"] == 1)
                    and row.get("candidates") == len(report["features"])
                    and [row.get("selected_feature")] == chosen
                    and row.get("train_auprc") == entry["train_auprc"]
                    and row.get("validation_auprc") == entry["validation_auprc"]
                ):
                    marked += 1
            if fitted:
                ranks = [
                    e["rank"]
                    for e in report["features"]
                    if e["feature"] == int(fitted["feature"])
                ]
                if ranks:
                    selected_rank[ranks[0]] = selected_rank.get(ranks[0], 0) + 1
                    if ranks[0] != 1:
                        mismatches += 1
                    match = next(
                        e
                        for e in report["features"]
                        if e["feature"] == int(fitted["feature"])
                    )
                    # The index rounds the report's values to four decimals.
                    if any(
                        abs(match[k] - fitted[k]) > 5.0001e-5
                        for k in (
                            "train_auprc",
                            "validation_auprc",
                            "test_auprc",
                            "test_auroc",
                        )
                    ):
                        mismatches += 1
                else:
                    mismatches += 1
        ledger.add(
            "evidence",
            f"{sae} concept evidence",
            reference="Published per-concept reports and index fits (Atlas v2.1)",
            fixture=f"{status['evidence_reports']}/{status['evidence_expected']} reports, {compared} feature fits",
            tolerance="report values exact; example position = argmax + 1; index fit = report rank 1 within 4-decimal rounding",
            measured=f"{mismatches} mismatches",
            ok=mismatches == 0 and bool(status["evidence_complete"]),
        )
        # Each feature's rows list selected fits first, then candidates by rank.
        unordered = 0
        for rows in associations.values():
            ranks = [r["rank"] for r in rows if isinstance(r.get("rank"), int)]
            unordered += len(ranks) != len(rows) or ranks != sorted(ranks)
        ledger.add(
            "evidence",
            f"{sae} selected fit marked",
            reference="Index protocol: one aligned feature per concept (best of top 20 by validation AUPRC)",
            fixture=f"{compared} candidate fits shown as evidence",
            tolerance="each row carries the report's rank, selected = rank 1, candidate count, selected feature, training and validation AUPRC; rows in rank order",
            measured=f"{marked}/{compared} rows marked; {unordered} features with rows out of rank order or without a rank",
            ok=marked == compared and unordered == 0,
        )
    ledger.data["index_fit_rank_in_reports"] = selected_rank


def published_items(saes: list[str], per_concept: int = 2) -> list[dict[str, Any]]:
    """Published report examples whose full sequence is recovered from the concept dataset."""
    from isd_studio.atlas import library

    pyarrow = __import__("pyarrow.parquet", fromlist=["read_table"])
    fixtures = library.root().parent / "validation-fixtures"
    sequences: dict[str, list[dict[str, Any]]] = {}
    for concept in EXAMPLE_CONCEPTS:
        rows: list[dict[str, Any]] = []
        for split in ("test", "validation", "train"):
            rel = (
                f"{CONCEPTS_DATASET}@{CONCEPTS_REVISION}@data/{concept}/{split}.parquet"
            )
            rows += pyarrow.read_table(str(fetch_fixture(rel, fixtures))).to_pylist()
        sequences[concept] = rows
    items = []
    for sae in saes:
        for concept in EXAMPLE_CONCEPTS:
            report = json.loads(
                (library.root() / "concepts" / sae / f"{concept}.json").read_text()
            )
            entry = report["features"][0]
            used = 0
            for example in entry["examples"]:
                hits = [
                    r
                    for r in sequences[concept]
                    if example["snip"] in r["sequence"]
                    and len(r["sequence"]) == example["length"]
                    and r["sequence"].find(example["snip"]) == example["s0"]
                    and r["split"] == example["split"]
                ]
                if len(hits) != 1 or len(hits[0]["sequence"]) > 1022:
                    continue
                items.append(
                    {
                        "sae": sae,
                        "concept": concept,
                        "feature": entry["feature"],
                        "key": example["key"],
                        "sequence": hits[0]["sequence"],
                        "peak": example["peak"],
                        "argmax": example["argmax"],
                        "sae_dir": str(library.weights(sae)),
                        "backbone": str(library.checkpoint(sae)),
                    }
                )
                used += 1
                if used == per_concept:
                    break
    return items


def area_published_examples(
    ledger: Ledger, work: Path, device: str, saes: list[str]
) -> None:
    """Recompute published example peaks and positions through Studio and the released helper.

    The first example of each SAE also checks that the helper rule rejects three wrong
    answers: another feature's track, a track moved by one position, and the helper with
    the backbone at FP32 instead of the released BF16.
    """
    items = published_items(saes)
    seen: set[str] = set()
    for item in items:
        item["controls"] = item["sae"] not in seen
        seen.add(item["sae"])
    ref = reference({"op": "published_examples", "items": items, "device": device})
    upstream = {
        f"{item['sae']}/{row['key']}": row
        for item, row in zip(items, ref["rows"], strict=True)
    }
    for item in items:
        try:
            studio = _studio_inspect(
                {
                    "sae": item["sae"],
                    "feature": item["feature"],
                    "sequence": item["sequence"],
                },
                device,
            )
        except Exception as error:  # noqa: BLE001 - recorded as a failed check
            ledger.error("evidence", f"{item['sae']} {item['key']}", error)
            continue
        track = studio["activations"]
        peak = max(track)
        position = track.index(peak) + 1
        up = upstream[f"{item['sae']}/{item['key']}"]
        rule = helper_agreement(track, up["track"], up["bound"], up["flip"])
        shown = [
            e
            for r in studio["evidence"]
            if r["concept_id"] == item["concept"]
            for e in r["examples"]
            if e["id"] == item["key"]
        ]
        relative = abs(peak - item["peak"]) / abs(item["peak"])
        wiring = (
            rule["ok"]
            and bool(shown)
            and shown[0]["position"] == item["argmax"] + 1
            and shown[0]["peak"] == item["peak"]
        )
        published = (
            relative <= PUBLISHED_PEAK_TOLERANCE and position == item["argmax"] + 1
        )
        at_peak = up["track"].index(max(up["track"]))
        measured = (
            f"Studio peak {peak:.4f} at {position} (published {item['peak']} at {item['argmax'] + 1}, "
            f"rel. diff {relative:.2%}); released helper on {device}: max abs diff "
            f"{rule['max_abs'] if rule['max_abs'] is None else format(rule['max_abs'], '.2g')}, "
            f"largest gap {_ratio_text(rule['ratio'])} of its FP32 bound "
            f"(bound at the peak {up['bound'][at_peak]:.2g}), {rule['violations']} positions over, "
            f"{rule['boundary_swaps']} TopK boundary swaps; "
            f"evidence shows position {shown[0]['position'] if shown else 'none'}"
        )
        if device == "cpu":
            ledger.add(
                "evidence",
                f"{item['sae']} published example {item['key']} ({device})",
                reference=f"Atlas v2.1 report: feature {item['feature']} peak {item['peak']} at 0-based {item['argmax']}; released helper on the same device",
                fixture=f"{item['concept']} {len(item['sequence'])}-nt sequence from {CONCEPTS_DATASET}@{CONCEPTS_REVISION[:8]}",
                tolerance=f"peak within {PUBLISHED_PEAK_TOLERANCE:.0%} relative; position exact (1-based = argmax + 1); helper {HELPER_RULE}",
                measured=measured,
                ok=wiring and published,
            )
        else:
            ledger.add(
                "evidence",
                f"{item['sae']} published example {item['key']} ({device})",
                reference=f"Released helper on {device}; Atlas v2.1 report peak {item['peak']} at 0-based {item['argmax']}",
                fixture=f"{item['concept']} {len(item['sequence'])}-nt sequence",
                tolerance=f"helper {HELPER_RULE}, and evidence position exact; published peak within {PUBLISHED_PEAK_TOLERANCE:.0%} (BF16 device effect: D1)",
                measured=measured,
                ok=wiring and published,
                known="D1" if wiring and not published else None,
            )
        if "controls" in up:
            controls = up["controls"]
            wrong = {
                f"feature {controls['other_feature']} (most active other feature at the peak)": controls[
                    "other_feature_track"
                ],
                "Studio's track moved by one position": track[1:] + [0.0],
                "helper with the backbone at FP32": controls["fp32_backbone_track"],
            }
            results = {
                name: helper_agreement(values, up["track"], up["bound"], up["flip"])
                for name, values in wrong.items()
            }
            ledger.add(
                "evidence",
                f"{item['sae']} helper rule rejects wrong answers ({device})",
                reference=f"Released helper on {device}, BF16 backbone, with its FP32 rounding bound",
                fixture=f"{item['key']} ({len(item['sequence'])} nt), feature {item['feature']}",
                tolerance="each wrong answer fails the helper rule (D11)",
                measured="; ".join(
                    f"{name}: {r['violations']} positions over bound, largest gap {_ratio_text(r['ratio'])} of its bound"
                    for name, r in results.items()
                ),
                ok=not any(r["ok"] for r in results.values()),
            )


@contextmanager
def runtime(data: Path) -> Iterator[str]:
    env = {
        **os.environ,
        "ISD_STUDIO_DATA_DIR": str(data),
        "ISD_STUDIO_PORT": "0",
        "ISD_STUDIO_CREDENTIAL_STORE": "none",  # a check stores nothing
    }
    with subprocess.Popen(
        [sys.executable, "-m", "isd_studio.runtime"],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as process:
        assert process.stdout is not None and process.stdin is not None
        try:
            # As the desktop shell does: a per-launch secret on the service's stdin.
            process.stdin.write(secrets.token_hex(32) + "\n")
            process.stdin.flush()
            port = int(process.stdout.readline())
            yield f"http://127.0.0.1:{port}"
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()


@functools.cache
def documented_authorization(url: str) -> str:
    """The Authorization header, obtained as the user guide does for curl."""
    from typer.testing import CliRunner

    from isd_studio.cli.app import app

    printed = CliRunner().invoke(app, ["--url", url, "auth-header"])
    name, _, value = printed.stdout.strip().partition(": ")
    if printed.exit_code != 0 or name != "Authorization":
        raise RuntimeError(f"`isd-studio auth-header` exited {printed.exit_code}")
    return value


def raw_http(url: str, method: str, path: str, body: object = None) -> Any:
    """The HTTP routes without a client library: the one place that builds requests by hand."""
    conn = http.client.HTTPConnection(
        "127.0.0.1", int(url.rsplit(":", 1)[1]), timeout=600
    )
    try:
        data = None if body is None else json.dumps(body)
        headers = {"Authorization": documented_authorization(url)}
        if body is not None:
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=data, headers=headers)
        response = conn.getresponse()
        raw = response.read()
        if not 200 <= response.status < 300:
            raise RuntimeError(f"HTTP {response.status}: {raw[:300]!r}")
        return json.loads(raw)
    finally:
        conn.close()


def raw_http_submit(
    url: str, operation: str, params: dict[str, Any], project: int, device: str
) -> int:
    """Submit through POST /jobs with the documented Authorization header."""
    body = {
        "operation": operation,
        "parameters": params,
        "project_id": project,
        "device": device,
    }
    return int(raw_http(url, "POST", "/jobs", body)["id"])


def _csv(rows: list[dict[str, str]], columns: list[str]) -> str:
    return (
        "\n".join([",".join(columns)] + [",".join(r[c] for c in columns) for r in rows])
        + "\n"
    )


def area_probes(ledger: Ledger, work: Path, device: str) -> None:
    from isd_studio.client import StudioClient

    sklearn_metrics = __import__("sklearn.metrics", fromlist=["accuracy_score"])
    stats = __import__("scipy.stats", fromlist=["spearmanr"])
    data = Path(os.environ["ISD_STUDIO_DATA_DIR"])
    family = family_dataset()
    with runtime(data) as url:
        sdk = StudioClient(url, timeout=600)
        project = sdk.create_project("Validation probes")["id"]
        datasets = {}
        for name, target in (("family-class", "label"), ("family-gc", "gc")):
            file = work / f"{name}.csv"
            file.write_text(
                _csv(
                    [{**r, "target": r[target]} for r in family],
                    ["id", "sequence", "target", "group", "split"],
                )
            )
            datasets[name] = sdk.import_dataset(
                project,
                file,
                target_column="target",
                group_column="group",
                split_column="split",
            )["id"]
        for strategy in ("random", "group", "similarity", "predefined"):
            # The SDK has no split-preview method yet; use its transport, not raw HTTP.
            split = sdk._object(
                "POST",
                "/bench/splits",
                {
                    "project_id": project,
                    "dataset_id": datasets["family-class"],
                    "strategy": strategy,
                    "seed": 42,
                },
            )
            counts = leakage(family, split["assignments"])
            again = sdk._object(
                "POST",
                "/bench/splits",
                {
                    "project_id": project,
                    "dataset_id": datasets["family-class"],
                    "strategy": strategy,
                    "seed": 42,
                },
            )
            honoured = strategy != "predefined" or all(
                split["assignments"][r["id"]] == r["split"] for r in family
            )
            clean = {
                "random": True,
                "group": counts["cross_partition_group_pairs"] == 0,
                "similarity": counts["cross_partition_similar_pairs"] == 0
                and counts["cross_partition_group_pairs"] == 0,
                "predefined": counts["cross_partition_group_pairs"] == 0,
            }[strategy]
            ledger.add(
                "probes",
                f"{strategy} split leakage",
                reference="Brute force across partitions: shared family, and aligned identity ≥ 0.8 by a second implementation of Studio's definition (plain dynamic programming)",
                fixture="60 synthetic RNAs, 12 families × 5 (5% substitutions)",
                tolerance={
                    "random": "reproducible with the seed (leakage expected)",
                    "group": "0 cross-partition family pairs",
                    "similarity": "0 cross-partition pairs at aligned identity ≥ 0.8; 0 family pairs separated",
                    "predefined": "assignments as imported",
                }[strategy],
                measured={
                    **counts,
                    "counts": "/".join(
                        str(split["counts"][k]) for k in ("train", "validation", "test")
                    ),
                },
                ok=clean and split == again and honoured,
                note={
                    "random": "Random splits leak family members; shown for contrast.",
                    "similarity": "Rule: aligned identity over the shorter sequence (D3 fix); 5%-substitution family members are linked.",
                }.get(strategy, ""),
            )
        jobs = {}
        for name, task, strategy, arch in (
            ("class-group-linear", "classification", "group", "linear"),
            ("class-group-mlp", "classification", "group", "mlp"),
            ("gc-similarity-linear", "regression", "similarity", "linear"),
            ("gc-similarity-mlp", "regression", "similarity", "mlp"),
        ):
            params = {
                "dataset_id": datasets[
                    "family-class" if task == "classification" else "family-gc"
                ],
                "model": "10M-Alpha",
                "task": task,
                "architecture": arch,
                "split": {"strategy": strategy, "seed": 42},
                "epochs": 40,
                "learning_rate": 0.01,
                "hidden_size": 16,
                "name": name,
            }
            job = sdk.train(params, project_id=project, device=device)["id"]
            row = sdk.wait(job, timeout=1800)
            if row["status"] != "succeeded":
                ledger.add(
                    "probes",
                    f"{name} training",
                    reference="-",
                    fixture="-",
                    tolerance="-",
                    measured=f"{row['status']}: {row.get('error')}",
                    ok=False,
                )
                continue
            result = row["result"]
            jobs[name] = (job, result)
            truth = [p["target"] for p in result["predictions"]]
            predicted = [p["prediction"] for p in result["predictions"]]
            if task == "classification":
                labels = sorted(set(truth) | set(predicted))
                expected = {
                    "accuracy": sklearn_metrics.accuracy_score(truth, predicted),
                    "macro_f1": sklearn_metrics.f1_score(
                        truth,
                        predicted,
                        labels=labels,
                        average="macro",
                        zero_division=0,
                    ),
                }
            else:
                expected = {
                    "mae": sklearn_metrics.mean_absolute_error(truth, predicted),
                    "rmse": math.sqrt(
                        sklearn_metrics.mean_squared_error(truth, predicted)
                    ),
                    "r2": sklearn_metrics.r2_score(truth, predicted),
                    "spearman": float(stats.spearmanr(truth, predicted).statistic),
                }
            delta = max(abs(result["metrics"][k] - v) for k, v in expected.items())
            if task == "regression":
                # Calibration slope: least-squares slope of the targets on the predictions.
                slope = float(stats.linregress(predicted, truth).slope)
                delta = max(delta, abs(result["calibration_slope"] - slope))
                expected["calibration_slope"] = slope
            elif result["calibration_slope"] is not None:
                delta = math.inf
            test_ids = {
                i for i, p in result["split"]["assignments"].items() if p == "test"
            }
            ledger.add(
                "probes",
                f"{name} held-out metrics",
                reference="scikit-learn accuracy/macro-F1, MAE/RMSE/R²; SciPy Spearman and calibration slope (linregress of targets on predictions)",
                fixture=f"{len(truth)} test records; {strategy} split, 10M-Alpha K=12",
                tolerance="max abs 1e-12",
                measured=f"max abs {delta:.3g}; {', '.join(f'{k} {v:.4g}' for k, v in result['metrics'].items() if v is not None)}"
                + (
                    f", calibration slope {result['calibration_slope']:.4g}"
                    if task == "regression"
                    else ""
                ),
                ok=delta <= 1e-12
                and {p["id"] for p in result["predictions"]} == test_ids,
            )
            baseline = result["baseline"]
            constant = [baseline["value"]] * len(truth)
            if task == "classification":
                train_labels = [
                    r["label"]
                    for r in family
                    if result["split"]["assignments"][r["id"]] == "train"
                ]
                expected_value: Any = max(
                    sorted(set(train_labels)), key=train_labels.count
                )
            else:
                train_values = [
                    float(r["gc"])
                    for r in family
                    if result["split"]["assignments"][r["id"]] == "train"
                ]
                expected_value = sum(train_values) / len(train_values)
            ledger.add(
                "probes",
                f"{name} baseline",
                reference="Training majority label / training mean recomputed from the CSV",
                fixture=f"{len(truth)} test records",
                tolerance="label exact; mean 1e-6",
                measured=f"{baseline['predictor']} {baseline['value']}",
                ok=(
                    baseline["value"] == expected_value
                    if task == "classification"
                    else abs(baseline["value"] - expected_value) < 1e-6
                )
                and (
                    task != "regression"
                    or abs(
                        baseline["metrics"]["rmse"]
                        - math.sqrt(sklearn_metrics.mean_squared_error(truth, constant))
                    )
                    < 1e-12
                ),
            )
            applied = sdk.apply_probe(
                project,
                result["artifact_id"],
                [
                    {"id": r["id"], "sequence": r["sequence"]}
                    for r in family
                    if r["id"] in test_ids
                ],
                device=device,
            )["id"]
            row = sdk.wait(applied, timeout=1800)
            reapplied = (
                {p["id"]: p["prediction"] for p in row["result"]["predictions"]}
                if row["status"] == "succeeded"
                else {}
            )
            stored = {p["id"]: p["prediction"] for p in result["predictions"]}
            if task == "classification":
                gap: float = float(
                    sum(reapplied.get(k) != v for k, v in stored.items())
                )
            else:
                gap = (
                    max(abs(reapplied[k] - v) for k, v in stored.items())
                    if reapplied
                    else math.inf
                )
            ledger.add(
                "probes",
                f"{name} reload reproduces predictions",
                reference="Stored held-out predictions of the training job",
                fixture="models.apply_probe on the saved head, same test sequences",
                tolerance="labels exact; regression max abs 1e-5",
                measured=f"{'label differences' if task == 'classification' else 'max abs'} {gap:.3g}",
                ok=gap == 0 if task == "classification" else gap <= 1e-5,
            )
        gc_file = work / "gc-panel.csv"
        gc_file.write_text(
            "id,sequence,target,split\n"
            + "".join(f"{i},{q},{t},{sp}\n" for i, q, t, sp in gc_dataset())
        )
        gc_set = sdk.import_dataset(
            project, gc_file, target_column="target", split_column="split"
        )["id"]
        targets = {i: float(t) for i, _q, t, _s in gc_dataset()}
        violations: list[str] = []
        examined = 0
        # Warnings of every training job against an independent baseline comparison.
        flags: list[str] = []
        for name, (_job, result) in jobs.items():
            truth = [p["target"] for p in result["predictions"]]
            predicted = [p["prediction"] for p in result["predictions"]]
            constant = [result["baseline"]["value"]] * len(truth)
            if result["task"] == "classification":
                worse = sklearn_metrics.accuracy_score(
                    truth, predicted
                ) < sklearn_metrics.accuracy_score(truth, constant)
            else:
                worse = sklearn_metrics.mean_squared_error(
                    truth, predicted
                ) > sklearn_metrics.mean_squared_error(truth, constant) * (1 + 1e-9)
            said = [
                w for w in result.get("warnings", ["missing"]) if " test record" in w
            ]
            if not isinstance(result.get("warnings"), list) or bool(said) != worse:
                flags.append(
                    f"{name}: test worse than baseline {worse}, warnings {result.get('warnings')}"
                )
        for strategy, seed in [("predefined", 42)] + [
            ("random", s) for s in range(1, 6)
        ]:
            job = sdk.train(
                {
                    "dataset_id": gc_set,
                    "task": "regression",
                    "architecture": "linear",
                    "split": {
                        "strategy": strategy,
                        "seed": seed,
                        "train_fraction": 2 / 3,
                        "validation_fraction": 1 / 6,
                    },
                    "epochs": 50,
                    "learning_rate": 0.01,
                },
                project_id=project,
                device=device,
            )["id"]
            row = sdk.wait(job, timeout=1800)
            if row["status"] != "succeeded":
                ledger.add(
                    "probes",
                    f"GC panel regression, {strategy} split seed {seed}",
                    reference="-",
                    fixture="-",
                    tolerance="-",
                    measured=str(row.get("error")),
                    ok=False,
                )
                continue
            fitted = row["result"]
            rmse, base = (
                fitted["metrics"]["rmse"],
                fitted["baseline"]["metrics"]["rmse"],
            )
            # Validation loss of the training-mean baseline, in the probe's standardised units.
            assignments = fitted["split"]["assignments"]
            train = [targets[i] for i, p in assignments.items() if p == "train"]
            val = [targets[i] for i, p in assignments.items() if p == "validation"]
            mean, scale = statistics.fmean(train), statistics.pstdev(train) or 1.0
            baseline_val = statistics.fmean(((t - mean) / scale) ** 2 for t in val)
            losses = [h["validation_loss"] for h in fitted["history"]]
            chosen = losses[fitted["best_epoch"] - 1]
            examined += 1
            if chosen > baseline_val + 1e-6 and min(losses) < baseline_val - 1e-6:
                violations.append(
                    f"seed {seed}: epoch {fitted['best_epoch']} kept with validation MSE {chosen:.3g} > baseline {baseline_val:.3g} (best epoch {losses.index(min(losses)) + 1}: {min(losses):.3g})"
                )
            # The validation warning must appear exactly when the kept epoch's validation
            # MSE (job history) exceeds the training-mean baseline's (recomputed here).
            said = [w for w in fitted.get("warnings", []) if "validation record" in w]
            if bool(said) != (chosen > baseline_val * (1 + 1e-6)) or (
                bool(said) and abs(chosen - baseline_val) < 1e-6 * baseline_val
            ):
                flags.append(
                    f"GC {strategy} seed {seed}: validation MSE {chosen:.3g} vs baseline {baseline_val:.3g}, warnings {fitted.get('warnings')}"
                )
            worse_test = rmse > base * (1 + 1e-9)
            if bool([w for w in fitted.get("warnings", []) if " test record" in w]) != (
                worse_test
            ):
                flags.append(
                    f"GC {strategy} seed {seed}: test RMSE {rmse:.3g} vs baseline {base:.3g}, warnings {fitted.get('warnings')}"
                )
            text = (
                f"selected epoch {fitted['best_epoch']} by {fitted['selection_metric']}; "
                f"validation MSE {chosen:.3g} vs baseline {baseline_val:.3g}; "
                f"test RMSE {rmse:.3f} vs baseline {base:.3f}; Spearman {fitted['metrics']['spearman']:.2f}; "
                f"calibration slope {fitted['calibration_slope']:.2f}; warnings {len(fitted['warnings'])}"
            )
            if strategy == "predefined":
                stored = json.loads(
                    (
                        Path(__file__).parents[1] / "examples/train/expected.json"
                    ).read_text(encoding="utf-8")
                )["result"]
                ledger.add(
                    "probes",
                    "GC panel regression, predefined split (Train example)",
                    reference=f"examples/train/expected.json: epoch {stored['best_epoch']}, test RMSE {stored['metrics']['rmse']:.4f}",
                    fixture="60 synthetic RNAs (fingerprint sha256:0860b7c0…), linear probe, 50 epochs",
                    tolerance="epoch exact; RMSE within 1e-3",
                    measured=text,
                    ok=fitted["best_epoch"] == stored["best_epoch"]
                    and abs(rmse - stored["metrics"]["rmse"]) < 1e-3,
                )
            else:
                ledger.add(
                    "probes",
                    f"GC panel regression, random split seed {seed}",
                    reference="Training-mean baseline on the same records",
                    fixture="Train example panel, 40/10/10, linear probe, 50 epochs",
                    tolerance="characterisation",
                    measured=text,
                    ok=None,
                )
        ledger.add(
            "probes",
            "regression epoch selection never keeps a head worse than the training mean on validation",
            reference="Validation MSE of every epoch (job history) against the training-mean baseline's validation MSE",
            fixture=f"Train example panel: predefined split and random seeds 1-5 ({examined} jobs)",
            tolerance="when some epoch beats the baseline on validation, the selected epoch does too (resolved D6)",
            measured="; ".join(violations) or "no violation",
            ok=not violations and examined == 6,
        )
        ledger.add(
            "probes",
            "baseline warnings agree with the held-out and validation metrics",
            reference="Test metrics of the head and the constant baseline (scikit-learn); validation MSE from the job history against the recomputed training-mean baseline",
            fixture=f"{len(jobs)} family probes and {examined} GC panel probes",
            tolerance="`warnings` is a list; a test (validation) warning exactly when the head is worse than its baseline there",
            measured="; ".join(flags) or "all consistent",
            ok=not flags and examined == 6 and len(jobs) == 4,
        )
        if "gc-similarity-linear" in jobs and "gc-similarity-mlp" in jobs:
            area_compare(
                ledger,
                work,
                sdk,
                project,
                [jobs["gc-similarity-linear"][0], jobs["gc-similarity-mlp"][0]],
                [jobs["gc-similarity-linear"][1], jobs["gc-similarity-mlp"][1]],
                {r["id"]: r["gc"] for r in family},
            )
        if "class-group-linear" in jobs and "class-group-mlp" in jobs:
            heads = [jobs["class-group-linear"], jobs["class-group-mlp"]]
            labels_by_id = {r["id"]: r["label"] for r in family}
            area_compare(
                ledger,
                work,
                sdk,
                project,
                [h[0] for h in heads],
                [h[1] for h in heads],
                labels_by_id,
            )
            area_compare(
                ledger,
                work,
                sdk,
                project,
                [h[0] for h in heads],
                [h[1] for h in heads],
                labels_by_id,
                unit="record",
            )


COMPARISON_SIMULATION = (
    Path(__file__).parents[1]
    / "docs/development/validation/results/comparison_methods.json"
)


def reference_comparison(
    task: str,
    truth: list[Any],
    predictions: list[list[Any]],
    labels: list[str],
    status: dict[str, str],
) -> list[dict[str, Any]]:
    """What bench.compare reports, recomputed with NumPy and SciPy from the definitions in
    bench-probes.md: estimates, the intervals that are reported, and exact sign-flip p-values
    (brute-force enumeration, or SciPy's binomial test for McNemar's case)."""
    import itertools

    np = __import__("numpy")
    stats = __import__("scipy.stats", fromlist=["norm"])

    names = sorted(set(labels), key=labels.index)
    g = len(names)
    unit = np.array([names.index(x) for x in labels])
    m = np.bincount(unit, minlength=g).astype(float)
    n = float(m.sum())
    z = stats.norm.ppf(0.975)
    simulation = json.loads(COMPARISON_SIMULATION.read_text(encoding="utf-8"))
    effective = n * n / float((m * m).sum())
    df = (
        max(1.0, effective - 1)
        if simulation["degrees_of_freedom"] == "effective"
        else g - 1
    )
    t = stats.t.ppf(0.975, df) if g > 1 else math.nan
    values = [
        np.array(
            [
                float(y == p)
                if task == "classification"
                else (float(y) - float(p)) ** 2
                for y, p in zip(truth, row, strict=True)
            ]
        )
        for row in predictions
    ]
    sums = [np.bincount(unit, weights=v, minlength=g) for v in values]

    def cp(x: float, trials: float) -> list[float]:
        low = 0.0 if x <= 0 else float(stats.beta.ppf(0.025, x, trials - x + 1))
        high = 1.0 if x >= trials else float(stats.beta.ppf(0.975, x + 1, trials - x))
        return [low, high]

    def newcombe(e: float, f: float, gg: float, h: float) -> list[float]:
        total = e + f + gg + h

        def wilson(x: float) -> tuple[float, float, float]:
            p = x / total
            centre = (p + z * z / (2 * total)) / (1 + z * z / total)
            half = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total))
            return (
                p,
                centre - half / (1 + z * z / total),
                centre + half / (1 + z * z / total),
            )

        p1, l1, u1 = wilson(e + f)
        p2, l2, u2 = wilson(e + gg)
        product = (e + f) * (gg + h) * (e + gg) * (f + h)
        b = e * h - f * gg
        phi = (
            0.0
            if product == 0
            else (b - total / 2) / math.sqrt(product)
            if b > total / 2
            else b / math.sqrt(product)
            if b < 0
            else 0.0
        )
        d = math.sqrt(
            max(0.0, (p1 - l1) ** 2 - 2 * phi * (p1 - l1) * (u2 - p2) + (u2 - p2) ** 2)
        )
        ep = math.sqrt(
            max(0.0, (u1 - p1) ** 2 - 2 * phi * (u1 - p1) * (p2 - l2) + (p2 - l2) ** 2)
        )
        return [p1 - p2 - d, p1 - p2 + ep]

    out = []
    single = g == len(labels)
    kind = "records" if single else "groups"
    check = simulation["tail_check"]
    edges = [
        int(e) for e in check["thresholds"]["estimate"][kind] if int(e) <= effective
    ]

    def dominated(quantity: str, contributions: Any) -> bool:
        # The data check, when the committed simulation says it withholds intervals.
        if task != "regression" or not check["withholds"] or not edges:
            return False
        threshold = check["thresholds"][quantity][kind][str(max(edges))]
        share = float(np.abs(contributions).max() / np.abs(contributions).sum())
        return bool(share > threshold)

    for j, v in enumerate(values):
        mean = float(v.mean())
        row: dict[str, Any] = {
            "estimate": mean if task == "classification" else math.sqrt(mean),
            "interval": None,
            "difference_interval": None,
            "p_value": None,
        }
        if status["estimate"] != "withheld" and not dominated("estimate", sums[j]):
            if task == "classification":
                # Groups: the records as Kish's effective number of Bernoulli trials.
                trials = n if single else effective
                row["interval"] = cp(mean * trials, trials)
            else:
                leave = (sums[j].sum() - sums[j]) / (n - m)
                if sums[j].sum() > 0 and leave.min() > 0:
                    logs = np.log(leave)
                    se = math.sqrt(
                        (g - 1) / g * float(((logs - logs.mean()) ** 2).sum())
                    )
                    centre = math.log(mean)
                    row["interval"] = [
                        math.exp((centre - t * se) / 2),
                        math.exp((centre + t * se) / 2),
                    ]
        if j:
            ref = values[0]
            if status["difference"] != "withheld" and not dominated(
                "difference", sums[j] - sums[0]
            ):
                if task == "classification":
                    cells = [
                        float(np.sum((v == 1) & (ref == 1))),
                        float(np.sum((v == 1) & (ref == 0))),
                        float(np.sum((v == 0) & (ref == 1))),
                        float(np.sum((v == 0) & (ref == 0))),
                    ]
                    if not single:
                        cells = [c * effective / n for c in cells]
                    row["difference_interval"] = newcombe(*cells)
                else:
                    total_a, total_b = sums[0].sum(), sums[j].sum()
                    theta = math.sqrt(total_b / n) - math.sqrt(total_a / n)
                    leave = np.sqrt(
                        np.maximum(0, (total_b - sums[j]) / (n - m))
                    ) - np.sqrt(np.maximum(0, (total_a - sums[0]) / (n - m)))
                    se = math.sqrt(
                        (g - 1) / g * float(((leave - leave.mean()) ** 2).sum())
                    )
                    row["difference_interval"] = [theta - t * se, theta + t * se]
            diffs = sums[j] - sums[0]
            nonzero = diffs[diffs != 0]
            if nonzero.size == 0:
                row["p_value"] = 1.0
            elif nonzero.size <= 20:
                signs = np.array(list(itertools.product((1, -1), repeat=nonzero.size)))
                observed = abs(nonzero.sum()) - 1e-9 * np.abs(nonzero).sum()
                row["p_value"] = float(np.mean(np.abs(signs @ nonzero) >= observed))
            elif task == "classification" and single:
                f = int((nonzero > 0).sum())
                row["p_value"] = float(stats.binomtest(f, nonzero.size, 0.5).pvalue)
        out.append(row)
    return out


def comparison_policy(
    task: str, quantity: str, kind: str, effective_units: float, largest_share: float
) -> tuple[str, float | None]:
    """The status and level the committed simulation allows for units of this shape.

    Written from the rule in bench-probes.md, independently of isd_studio.comparison_stats:
    no interval when one unit holds more than half of the records or there are fewer
    effective units than simulated; otherwise the lowest coverage over every condition with
    at least the applicable number of effective units must reach 0.925 beyond Monte Carlo
    error (lower 95% bound) for the label, and 0.90 beyond it to be reported as approximate.
    """
    results = json.loads(COMPARISON_SIMULATION.read_text(encoding="utf-8"))
    table = {int(k): v for k, v in results["coverage"][task][quantity][kind].items()}
    sizes = [s for s in sorted(table) if s <= effective_units]
    if largest_share > results["dominant_share"] or not sizes:
        return "withheld", None
    low = table[sizes[-1]][0]
    error = 1.959963984540054 * math.sqrt(low * (1 - low) / results["sets"])
    if low - error >= results["label_coverage"]:
        return "labelled", 0.95
    return (
        "approximate" if low - error >= results["approximate_coverage"] else "withheld"
    ), None


def area_compare(
    ledger: Ledger,
    work: Path,
    sdk: Any,
    project: int,
    job_ids: list[int],
    results: list[dict[str, Any]],
    targets: dict[str, Any],
    unit: str | None = None,
) -> None:
    """Paired report: recompute pairing, units and statistics from the exported files."""
    request: dict[str, Any] = {"job_ids": job_ids, "name": "validation", "seed": 42}
    if unit is not None:
        request["unit"] = unit
    job = sdk.submit("bench.compare", request, project_id=project, device="cpu")["id"]
    row = sdk.wait(job, timeout=600)
    label = unit or "split"
    if row["status"] != "succeeded":
        ledger.add(
            "probes",
            f"comparison ({label} unit)",
            reference="-",
            fixture="-",
            tolerance="-",
            measured=f"{row['status']}: {row.get('error')}",
            ok=False,
        )
        return
    summary = row["result"]
    folder = work / f"compare-{job}"
    folder.mkdir(exist_ok=True)
    for key, artifact in summary["artifact_ids"].items():
        sdk.download_report(project, artifact, folder / key)
    metrics_json = json.loads((folder / "metrics").read_text())
    report = (folder / "report").read_text(encoding="utf-8")
    figure = (folder / "figure").read_text(encoding="utf-8")
    lines = (folder / "predictions").read_text().splitlines()
    header, body = lines[0].split(","), [line.split(",") for line in lines[1:]]
    task = summary["task"]
    ids = [b[0] for b in body]
    expected_preds = [
        {p["id"]: p["prediction"] for p in r["predictions"]} for r in results
    ]
    csv_ok = (
        header[:3] == ["id", "target", "unit"]
        and all(
            (b[3 + j] == str(expected_preds[j][b[0]]))
            for b in body
            for j in range(len(results))
        )
        and all(
            (b[1] == targets[b[0]])
            if task == "classification"
            else math.isclose(float(b[1]), float(targets[b[0]]), abs_tol=1e-12)
            for b in body
        )
        and {b[0] for b in body}
        == {i for i, p in results[0]["split"]["assignments"].items() if p == "test"}
    )
    u = metrics_json["uncertainty"]
    # The unit the split kept together, from the training jobs' own results.
    split_units = results[0]["split"].get("units", {}).get("record_unit")
    if unit is None and split_units:
        want = [str(split_units[i]) for i in ids]
        want_kind, want_source = "group", "split"
    else:
        want, want_kind, want_source = ids, "record", "requested" if unit else "split"
    labels = [b[2] for b in body]
    unit_ok = (
        labels == want
        and (u["unit"], u["unit_source"]) == (want_kind, want_source)
        and u["units"] == len(set(want))
    )
    truth: list[Any] = [b[1] if task == "classification" else float(b[1]) for b in body]
    status = {q: u[q]["status"] for q in ("estimate", "difference")}
    recomputed = reference_comparison(
        task,
        truth,
        [[preds[i] for i in ids] for preds in expected_preds],
        labels,
        status,
    )
    worst = 0.0
    checked = 0
    for c, ref in zip(metrics_json["candidates"], recomputed, strict=True):
        primary = c["primary"]
        for key in ("estimate", "p_value"):
            if ref[key] is not None:
                worst = max(worst, abs(primary[key] - ref[key]))
                checked += 1
        for key in ("interval", "difference_interval"):
            if (ref[key] is None) != (primary[key] is None):
                worst = math.inf
            elif ref[key] is not None:
                worst = max(
                    worst,
                    *(abs(a - b) for a, b in zip(ref[key], primary[key], strict=True)),
                )
                checked += 2
    ledger.add(
        "probes",
        f"paired comparison report ({task}, {label} unit)",
        reference="Independent pairing from the exported CSV and the training jobs' split units; estimates, reported intervals and exact sign-flip p-values recomputed with NumPy/SciPy from bench-probes.md",
        fixture=f"jobs {job_ids}, {len(ids)} held-out records, {u['units']} {u['unit']} units",
        tolerance="CSV predictions exact; units equal the split's; values 1e-9",
        measured=f"CSV {'matches' if csv_ok else 'DIFFERS'}; units {'match' if unit_ok else 'DIFFER'} ({u['unit']}, {u['unit_source']}, {u['units']}); {checked} values, max difference {worst:.3g}",
        ok=csv_ok and unit_ok and worst <= 1e-9,
    )
    if unit is not None:
        warned = any(
            "analysed as independent units, as requested" in w
            for w in summary["warnings"]
        )
        ledger.add(
            "probes",
            f"record unit requested on a {results[0]['split']['strategy']} split",
            reference="The request is honoured and warns (bench-probes.md, Compare completed heads)",
            fixture=f"jobs {job_ids}, {u['units']} record units",
            tolerance="record units; a warning in the result, metrics.json and report.md",
            measured=f"unit {u['unit']} ({u['unit_source']}); warning {'present' if warned else 'MISSING'}",
            ok=u["unit"] == "record"
            and warned
            and all(w in report for w in summary["warnings"]),
        )
        return
    claims = []
    for quantity in ("estimate", "difference"):
        kind = "records" if u["units"] == u["records"] else "groups"
        want_status, want_level = comparison_policy(
            task, quantity, kind, u["effective_units"], u["largest_share"]
        )
        claims.append(
            u[quantity]["status"] == want_status and u[quantity]["level"] == want_level
        )
    labelled = any(u[q]["status"] == "labelled" for q in ("estimate", "difference"))
    consistent = (
        summary["warnings"] == metrics_json["warnings"]
        and all(w in report for w in summary["warnings"])
        and ("95%" in report) == labelled
        and ("95%" in figure) == labelled
    )
    ledger.add(
        "probes",
        f"report uncertainty with {u['units']} units ({task})",
        reference="Committed simulation (analysis/comparison_methods.py): a 95% label only where simulated coverage is at least 0.925 at this many units",
        fixture=f"{u['units']} {u['unit']} units; metrics.json uncertainty block, report.md, figure.svg, job result",
        tolerance="status and level as the simulation allows; the same warnings everywhere; '95%' only when labelled",
        measured=f"estimate {u['estimate']['status']}, difference {u['difference']['status']}; {len(summary['warnings'])} warnings, identical: {consistent}",
        ok=all(claims) and consistent,
    )


def area_interfaces(ledger: Ledger, work: Path, device: str) -> None:
    from typer.testing import CliRunner

    from isd_studio.cli.app import app
    from isd_studio.client import StudioClient

    data = Path(os.environ["ISD_STUDIO_DATA_DIR"])
    family = family_dataset()
    cli = CliRunner()
    volatile = {
        "artifact_id",
        "artifact_path",
        "experiment_id",
        "artifact_ids",
        "paths",
        "date",
    }

    def stable(value: Any) -> Any:
        if isinstance(value, dict):
            return {k: stable(v) for k, v in value.items() if k not in volatile}
        if isinstance(value, list):
            return [stable(v) for v in value]
        return value

    with runtime(data) as url:
        sdk = StudioClient(url, timeout=600)
        project = sdk.create_project("Validation interfaces")["id"]
        file = work / "interfaces.csv"
        file.write_text(
            _csv(
                [{**r, "target": r["label"]} for r in family],
                ["id", "sequence", "target", "group", "split"],
            )
        )
        dataset = sdk.import_dataset(
            project,
            file,
            target_column="target",
            group_column="group",
            split_column="split",
        )["id"]
        requests: dict[str, tuple[str, dict[str, Any]]] = {
            "predict": (
                "models.predict",
                {
                    "model": "10M-Alpha",
                    "workflow": "secondary_structure",
                    "records": [
                        {"id": "trna", "sequence": TRNA},
                        {"id": "r64", "sequence": R64},
                    ],
                },
            ),
            "embed": (
                "models.embed",
                {
                    "model": "33M-Beta",
                    "records": [{"id": "trna", "sequence": TRNA}],
                    "level": "both",
                },
            ),
            "interpret": (
                "atlas.inspect",
                {
                    "sae": "RiboLoop-SAE-10M16X-Final",
                    "feature": 6608,
                    "sequence": TRNA,
                    "stages": [1, 6, 12],
                    "attention_layer": 3,
                    "attention_head": 5,
                },
            ),
            "train": (
                "models.train_probe",
                {
                    "dataset_id": dataset,
                    "task": "classification",
                    "architecture": "linear",
                    "split": {"strategy": "predefined", "seed": 42},
                    "epochs": 10,
                },
            ),
        }
        reference_rows: dict[str, tuple[Any, Path]] = {}
        for name, (operation, params) in requests.items():
            path = work / f"iface-{name}.json"
            path.write_text(json.dumps(params))
            via_sdk = sdk.submit(operation, params, project_id=project, device=device)[
                "id"
            ]
            command = ["--url", url, "submit", operation, str(path)]
            command += ["--project", str(project), "--device", device]
            invoked = cli.invoke(app, command)
            via_cli = (
                json.loads(invoked.stdout)["id"] if invoked.exit_code == 0 else None
            )
            via_http = raw_http_submit(url, operation, params, project, device)
            jobs = [j for j in (via_sdk, via_cli, via_http) if j is not None]
            rows = [sdk.wait(j, timeout=1800) for j in jobs]
            if via_cli is None or any(r["status"] != "succeeded" for r in rows):
                ledger.add(
                    "interfaces",
                    name,
                    reference="-",
                    fixture="-",
                    tolerance="-",
                    measured=f"{[r['status'] for r in rows]} {[r.get('error') for r in rows]} cli {invoked.exit_code}",
                    ok=False,
                )
                continue
            sdk_result = sdk.result(via_sdk)
            shown = cli.invoke(app, ["--url", url, "result", str(via_cli)])
            cli_result = json.loads(shown.stdout)
            exported = sdk.export(via_sdk, work / f"iface-{name}-sdk.json")
            cli_out = work / f"iface-{name}-cli.json"
            cli.invoke(
                app, ["--url", url, "result", str(via_cli), "--output", str(cli_out)]
            )
            same = stable(sdk_result) == stable(cli_result)
            bitwise = sdk_result == cli_result
            same_bytes = exported.read_bytes() == cli_out.read_bytes()
            same_export = stable(json.loads(exported.read_text())) == stable(
                json.loads(cli_out.read_text())
            )
            ledger.add(
                "interfaces",
                f"{operation} SDK = CLI ({device})",
                reference="The same request submitted, read and exported through the Python SDK and the CLI",
                fixture=json.dumps(params)[:80] + "…",
                tolerance="identical results and export bytes; for training, identical apart from each job's own artifact ID and path",
                measured=f"results {'identical' if bitwise else ('identical apart from artifact IDs' if same else 'DIFFERENT')}; export {'byte-identical' if same_bytes else ('identical apart from artifact IDs' if same_export else 'DIFFERENT')}",
                ok=same and same_export and (same_bytes or name == "train"),
            )
            http_result = raw_http(url, "GET", f"/jobs/{via_http}")["result"]
            ledger.add(
                "interfaces",
                f"{operation} HTTP routes = SDK ({device})",
                reference="POST /jobs and GET /jobs/{id} without a client library, with the Authorization header from `isd-studio auth-header`",
                fixture="same request",
                tolerance="identical results apart from artifact IDs",
                measured="identical"
                if stable(http_result) == stable(sdk_result)
                else "DIFFERENT",
                ok=stable(http_result) == stable(sdk_result),
            )
            ledger.data.setdefault("interface_results", {})[name] = bitwise
            reference_rows[name] = (sdk_result, exported)
        # MCP tools (PR #46) for the three operations they expose.
        try:
            __import__("mcp")
            __import__("isd_studio.mcp")
        except ImportError:
            ledger.add(
                "interfaces",
                "MCP tools",
                reference="isd_studio.mcp with the mcp extra",
                fixture="-",
                tolerance="-",
                measured="",
                ok=False,
                not_run="the MCP server or the MCP SDK is not installed (install the mcp extra)",
            )
            return
        exports = work / "mcp-exports"
        exports.mkdir(exist_ok=True)
        try:
            via_mcp = asyncio.run(
                mcp_session(
                    url,
                    project,
                    exports,
                    {k: requests[k] for k in ("predict", "interpret", "train")},
                    device,
                )
            )
        except Exception as error:  # noqa: BLE001 - recorded as a failed check
            ledger.error("interfaces", "MCP tools", error)
            return
        for name, (result, filename) in via_mcp.items():
            expected, exported = reference_rows[name]
            same = stable(result) == stable(expected)
            identical = (exports / filename).read_bytes() == exported.read_bytes()
            ledger.add(
                "interfaces",
                f"{requests[name][0]} MCP = SDK ({device})",
                reference="SDK result and SDK export of the same request in the same project",
                fixture="MCP stdio server (official SDK client), grants predict, interpret, train, export",
                tolerance="identical results except job-specific artifact IDs/paths; identical export bytes"
                if name == "train"
                else "identical results and export bytes",
                measured=f"results {'identical' if same else 'DIFFERENT'}; export bytes {'identical' if identical else 'DIFFERENT'}",
                ok=same and (identical or name == "train"),
                note="Train exports differ only by artifact IDs/paths."
                if name == "train" and not identical
                else "",
            )


async def mcp_session(
    url: str,
    project: int,
    exports: Path,
    requests: dict[str, tuple[str, dict[str, Any]]],
    device: str,
) -> dict[str, tuple[Any, str]]:
    """Submit each request through the MCP tools, poll, read and export the result."""
    from mcp import Client, StdioServerParameters

    args = ["-m", "isd_studio.mcp", "--url", url, "--workspace", str(exports)]
    args += ["--project-id", str(project)]
    for grant in ("predict", "interpret", "train", "export"):
        args += ["--allow", grant]
    out: dict[str, tuple[Any, str]] = {}
    # MCP hosts pass a reduced environment: name the data folder whose service
    # record the server reads, as a host configuration would.
    env = {"ISD_STUDIO_DATA_DIR": os.environ["ISD_STUDIO_DATA_DIR"]}
    async with Client(
        StdioServerParameters(command=sys.executable, args=args, env=env)
    ) as agent:
        for name, (_operation, params) in requests.items():
            launch = await agent.call_tool(
                name, {"parameters": params, "device": device}
            )
            if launch.is_error:
                raise RuntimeError(str(launch.content))
            job = launch.structured_content["id"]
            while True:
                state = (
                    await agent.call_tool("job_status", {"job_id": job})
                ).structured_content
                if state["status"] in {"succeeded", "failed", "cancelled"}:
                    break
                await asyncio.sleep(0.5)
            if state["status"] != "succeeded":
                raise RuntimeError(
                    f"MCP {name}: {state['status']} {state.get('error')}"
                )
            result = (
                await agent.call_tool("job_result", {"job_id": job})
            ).structured_content["result"]
            filename = f"mcp-{name}-{job}.json"
            saved = await agent.call_tool(
                "export_result", {"job_id": job, "filename": filename}
            )
            if saved.is_error:
                raise RuntimeError(str(saved.content))
            out[name] = (result, filename)
    return out


def area_determinism(ledger: Ledger, work: Path, devices: list[str]) -> None:
    from isd_studio.providers import models as studio_models
    from isd_studio.providers import predictions

    records = [{"id": "trna", "sequence": TRNA}, {"id": "r256", "sequence": R256}]
    outputs: dict[str, Any] = {}
    for device in devices:
        for run in (1, 2):
            outputs[f"predict-{device}-{run}"] = predictions.predict_batch(
                "molecular_interface",
                "10M-Alpha",
                [dict(r) for r in records],
                device=device,
            )
            outputs[f"embed-{device}-{run}"] = studio_models.embed_batch(
                "33M-Beta", [dict(r) for r in records], device=device, level="sequence"
            )
            outputs[f"atlas-{device}-{run}"] = _studio_inspect(
                {"sae": "RiboLoop-SAE-10M16X-Final", "feature": 6608, "sequence": TRNA},
                device,
            )
        for kind in ("predict", "embed", "atlas"):
            a, b = outputs[f"{kind}-{device}-1"], outputs[f"{kind}-{device}-2"]
            ledger.add(
                "determinism",
                f"{kind} repeat on {device}",
                reference="Same inputs, device and dtype, fresh worker process",
                fixture="tRNA-Phe and a 256-nt RNA"
                if kind != "atlas"
                else "tRNA-Phe, 10M16X feature 6608",
                tolerance="bitwise identical JSON",
                measured="identical" if a == b else "DIFFERENT",
                ok=a == b,
            )
    # Probe fitting: the same vectors, partitions and seed, fitted twice per device.
    from isd_studio.providers import riboloop

    panel = gc_dataset()
    vectors = [
        r["sequence_embedding"]
        for r in studio_models.embed_batch(
            "10M-Alpha",
            [{"id": i, "sequence": q} for i, q, _t, _s in panel],
            level="sequence",
        )["records"]
    ]
    worker = Path(__file__).parents[1] / "src" / "isd_studio" / "probe_worker.py"
    fits: dict[str, Any] = {}
    for device in devices:
        for run in (1, 2):
            payload = {
                "vectors": vectors,
                "ids": [row[0] for row in panel],
                "targets": [row[2] for row in panel],
                "partitions": [row[3] for row in panel],
                "seed": 42,
                "device": device,
                "task": "regression",
                "architecture": "mlp",
                "epochs": 50,
                "learning_rate": 0.01,
                "hidden_size": 32,
            }
            completed = subprocess.run(
                [
                    str(riboloop.python_path(riboloop.data_root())),
                    "-I",
                    str(worker),
                    "train",
                ],
                input=json.dumps(payload),
                capture_output=True,
                text=True,
                check=True,
            )
            fits[f"{device}-{run}"] = json.loads(completed.stdout)
        a, b = fits[f"{device}-1"], fits[f"{device}-2"]
        ledger.add(
            "determinism",
            f"probe training repeat on {device}",
            reference="Same vectors, partitions, seed 42 and device; Studio's probe worker",
            fixture="Train example panel, 10M-Alpha K=12, MLP, 50 epochs",
            tolerance="bitwise identical head and predictions",
            measured="identical"
            if a == b
            else f"DIFFERENT (selected epochs {a['best_epoch']} vs {b['best_epoch']})",
            ok=a == b,
        )
    accelerator = next((d for d in devices if d != "cpu"), None)
    if "cpu" not in devices or accelerator is None:
        ledger.add(
            "determinism",
            "CPU vs accelerator",
            reference="Same inputs on CPU and an accelerator",
            fixture="-",
            tolerance="-",
            measured="",
            ok=False,
            not_run="needs --devices cpu plus an accelerator (mps or cuda)",
        )
        return
    a, b = fits["cpu-1"], fits[f"{accelerator}-1"]
    gap = max(
        abs(x["prediction"] - y["prediction"])
        for x, y in zip(a["predictions"], b["predictions"], strict=True)
    )
    ledger.add(
        "determinism",
        f"probe training CPU vs {accelerator}",
        reference="Same fit on CPU and the accelerator",
        fixture="Train example panel, MLP",
        tolerance="characterisation",
        measured=f"selected epoch {a['best_epoch']} vs {b['best_epoch']}; max abs prediction difference {gap:.3g}",
        ok=None,
        note="Optimisation on different kernels diverges slowly; the selected epoch can differ.",
    )

    def flat(value: Any) -> list[float]:
        if isinstance(value, float):
            return [value]
        if isinstance(value, dict):
            return [
                x
                for k, v in sorted(value.items())
                if k not in ("device",)
                for x in flat(v)
            ]
        if isinstance(value, list):
            return [x for v in value for x in flat(v)]
        return []

    tolerances = {"predict": PREDICTION_TOLERANCE, "embed": FLOAT32_TOLERANCE}
    for kind in ("predict", "embed", "atlas"):
        a_values = flat(outputs[f"{kind}-cpu-1"])
        b_values = flat(outputs[f"{kind}-{accelerator}-1"])
        gap = max(abs(x - y) for x, y in zip(a_values, b_values, strict=True))
        ledger.add(
            "determinism",
            f"{kind} CPU vs {accelerator}",
            reference="Same inputs on CPU and the accelerator",
            fixture="as above",
            tolerance=f"max abs {tolerances[kind]:g} (FP32)"
            if kind in tolerances
            else "characterisation (BF16; see lead 1)",
            measured=f"max abs {gap:.3g}",
            ok=gap <= tolerances[kind] if kind in tolerances else None,
            note="FP32 kernels legitimately differ in the last bits between devices; BF16 Atlas differences are a precision effect (D1).",
        )


PRECISION_SAES = [
    "RiboLoop-SAE-10M16X-Final",
    "RiboLoop-SAE-100M16X-Final",
    "RiboLoop-SAE-33M16X-T5",
    "RiboLoop-SAE-33M16X-Coda",
    "RiboLoop-SAE-160M16X-T3",
    "RiboLoop-SAE-160M16X-Coda",
]


def area_precision(ledger: Ledger, work: Path, accelerator: str) -> None:
    """Lead 1: Atlas on CPU and an accelerator, at the released BF16 and at FP32."""
    from isd_studio.atlas import library

    pyarrow = __import__("pyarrow.parquet", fromlist=["read_table"])
    fixtures = library.root().parent / "validation-fixtures"
    examples: list[tuple[str, str]] = [
        ("yeast tRNA-Phe", TRNA),
        ("random 256 nt", R256),
    ]
    for concept in EXAMPLE_CONCEPTS:
        rel = f"{CONCEPTS_DATASET}@{CONCEPTS_REVISION}@data/{concept}/test.parquet"
        rows = pyarrow.read_table(str(fetch_fixture(rel, fixtures))).to_pylist()
        examples.append(
            (f"{concept} test[0] ({len(rows[0]['sequence'])} nt)", rows[0]["sequence"])
        )
    configs = [
        ["cpu", "bfloat16"],
        [accelerator, "bfloat16"],
        ["cpu", "float32"],
        [accelerator, "float32"],
    ]
    pairs = [
        [[accelerator, "bfloat16"], ["cpu", "bfloat16"]],
        [[accelerator, "float32"], ["cpu", "float32"]],
        [["cpu", "bfloat16"], ["cpu", "float32"]],
    ]
    summary: dict[str, Any] = {}
    for sae in PRECISION_SAES:
        if not library.ready(sae):
            continue
        thresholds: dict[str, float] = {}
        for report in sorted((library.root() / "concepts" / sae).glob("*.json")):
            entry = json.loads(report.read_text())["features"][0]
            if entry.get("pred", {}).get("threshold") is not None:
                thresholds[str(entry["feature"])] = float(entry["pred"]["threshold"])
        features = sorted({int(k) for k in thresholds})
        totals: dict[str, dict[str, float]] = {}
        for name, sequence in examples:
            try:
                out = reference(
                    {
                        "op": "atlas_precision",
                        "sae_dir": str(library.weights(sae)),
                        "backbone": str(library.checkpoint(sae)),
                        "sequence": sequence,
                        "features": features,
                        "report_features": 0,
                        "thresholds": thresholds,
                        "calls": [0],
                        "head": 0,
                        "stages": [],
                        "configs": configs,
                        "pairs": pairs,
                    }
                )
            except Exception as error:  # noqa: BLE001 - recorded as a failed check
                ledger.error("lead 1", f"{sae} {name}", error)
                continue
            summary.setdefault(sae, {})[name] = out
            for label, c in out["comparisons"].items():
                t = totals.setdefault(
                    label,
                    {
                        "flips": 0,
                        "calls": 0,
                        "positions": 0,
                        "rel_l2": 0.0,
                        "jaccard_min": 1.0,
                        "jaccard_mean": 0.0,
                        "n": 0,
                        "attention": 0.0,
                    },
                )
                t["flips"] += c["threshold_flips"]
                t["calls"] += c["threshold_calls"]
                t["positions"] += c["threshold_positions"]
                t["rel_l2"] = max(t["rel_l2"], c["site_hidden_rel_l2"])
                t["jaccard_min"] = min(t["jaccard_min"], c["topk_jaccard_min"])
                t["jaccard_mean"] += c["topk_jaccard_mean"]
                t["attention"] = max(t["attention"], c["attention"]["0"]["max_abs"])
                t["n"] += 1
        for label, t in totals.items():
            fp32 = "float32 vs" in label and accelerator in label
            ledger.add(
                "lead 1",
                f"{sae}: {label}",
                reference="Same released SAE and backbone, published helper; thresholds from the concept reports",
                fixture=f"{t['n']} inputs ({', '.join(n for n, _ in examples)}); {len(features)} rank-1 concept features",
                tolerance="FP32 accelerator vs CPU: no threshold flips"
                if fp32
                else "characterisation",
                measured=f"SAE-site hidden rel. L2 ≤ {t['rel_l2']:.2g}; TopK overlap mean {t['jaccard_mean'] / max(1, t['n']):.3f} (min {t['jaccard_min']:.3f}); published-threshold calls flipped {int(t['flips'])}/{int(t['calls'])} ({t['flips'] / max(1, t['calls']):.2%}); attention max abs {t['attention']:.2g}",
                ok=(t["flips"] == 0) if fp32 else None,
            )
    peaks: dict[str, list[float]] = {
        "cpu/bfloat16": [],
        f"{accelerator}/bfloat16": [],
        "cpu/float32": [],
        f"{accelerator}/float32": [],
    }
    positions: dict[str, int] = dict.fromkeys(peaks, 0)
    items = published_items([s for s in PRECISION_SAES if library.ready(s)])
    for item in items:
        out = reference(
            {
                "op": "atlas_precision",
                "sae_dir": item["sae_dir"],
                "backbone": item["backbone"],
                "sequence": item["sequence"],
                "features": [item["feature"]],
                "calls": [0],
                "head": 0,
                "stages": [],
                "configs": configs,
                "pairs": pairs,
            }
        )
        rows = [
            c["features"][str(item["feature"])] for c in out["comparisons"].values()
        ]
        observed = {
            f"{accelerator}/bfloat16": (rows[0]["peak"][0], rows[0]["argmax"][0]),
            "cpu/bfloat16": (rows[0]["peak"][1], rows[0]["argmax"][1]),
            f"{accelerator}/float32": (rows[1]["peak"][0], rows[1]["argmax"][0]),
            "cpu/float32": (rows[1]["peak"][1], rows[1]["argmax"][1]),
        }
        for config, (peak, argmax) in observed.items():
            peaks[config].append(
                abs(peak - item["peak"]) / max(abs(item["peak"]), 1e-9)
            )
            positions[config] += argmax == item["argmax"] + 1
    for config, errors in peaks.items():
        if not errors:
            continue
        errors.sort()
        ledger.add(
            "lead 1",
            f"published example peaks at {config}",
            reference="Atlas v2.1 report peak and 0-based argmax",
            fixture=f"{len(errors)} published examples, {len({i['sae'] for i in items})} SAEs",
            tolerance="characterisation",
            measured=f"median rel. error {errors[len(errors) // 2]:.2%}, max {errors[-1]:.2%}; argmax + 1 matches {positions[config]}/{len(errors)}",
            ok=None,
        )
    ledger.data["precision"] = summary


AREAS = [
    "models",
    "embeddings",
    "predictions",
    "atlas",
    "evidence",
    "probes",
    "interfaces",
    "determinism",
    "precision",
]


def environment() -> dict[str, Any]:
    import platform

    from isd_studio.providers import riboloop

    versions = subprocess.run(
        [
            str(provider_python()),
            "-I",
            "-c",
            "import torch, transformers, platform; print(torch.__version__, transformers.__version__, platform.python_version(), torch.backends.mps.is_available(), torch.cuda.is_available())",
        ],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.split()
    chip = (
        subprocess.run(
            ["sysctl", "-n", "machdep.cpu.brand_string"],
            capture_output=True,
            text=True,
            check=False,
        ).stdout.strip()
        if sys.platform == "darwin"
        else platform.processor()
    )
    return {
        "date": time.strftime("%Y-%m-%d"),
        "hardware": f"{chip}, {os.cpu_count()} cores, "
        + (
            f"macOS {platform.mac_ver()[0]}"
            if sys.platform == "darwin"
            else f"{platform.system()} {platform.release()}"
        ),
        "studio": subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            capture_output=True,
            text=True,
            check=False,
            cwd=Path(__file__).parent,
        ).stdout.strip(),
        "studio python": platform.python_version(),
        "provider": f"RiboLoop {riboloop.RUNTIME_REVISION[:8]}, torch {versions[0] if versions else '?'}, transformers {versions[1] if len(versions) > 1 else '?'}, Python {versions[2] if len(versions) > 2 else '?'}",
        "accelerators": f"MPS {versions[3] if len(versions) > 3 else '?'}, CUDA {versions[4] if len(versions) > 4 else '?'}",
        "load average at start": " ".join(f"{x:.1f}" for x in os.getloadavg()),
    }


# Head cards in the pinned catalog that declare BF16 input states (160M-Beta: ncRNA, bpRNA, PUM2).
BF16_HEADS = {"160M-Beta": 3}
# Studio's default backbone precision (D8, maintainer's decision of 2026-12-09, confirmed by
# the checkpoints' author): the card's precision on accelerators; on CPU, FP32 unless the
# request asks for the card's.
CARD_PRECISION_ON_CPU = False


def default_precision(card: str | None, device: str) -> str:
    follow = device != "cpu" or CARD_PRECISION_ON_CPU
    return (card or "float32") if follow else "float32"


LONG_ATLAS_CASES = ("RiboLoop-SAE-10M16X-Final", "RiboLoop-SAE-33M16X-T5")
LEDGER_AREA = {"precision": "lead 1"}


def expected_rows(
    area: str, models: list[str], saes: list[str], devices: list[str]
) -> int:
    """Rows each area must write for the pinned resources, so a silent early return fails."""
    accelerator = any(d != "cpu" for d in devices) and "cpu" in devices
    n = len(devices)
    alpha = sum(m.endswith("Alpha") for m in models)
    beta = len(models) - alpha
    if area == "models":
        return 4 * len(models) + 2 * alpha + beta + 5 + 4
    if area == "embeddings":
        return n * (9 * alpha + 3 * beta)
    if area == "predictions":
        bf16 = sum(BF16_HEADS.get(m, 0) for m in models)
        per_device = 17 * len(models) + 2 * bf16
        # Plus, on CPU, one row per BF16 head for a requested bfloat16.
        return n * per_device + ("160M-Beta" in models) + bf16 * ("cpu" in devices)
    if area == "atlas":
        cases = sum(3 if sae in LONG_ATLAS_CASES else 2 for sae in saes)
        return n * (4 * cases + 1)
    if area == "evidence":
        # Per device and SAE: four published examples and one helper-rule control.
        return 2 + 2 * len(saes) + n * 5 * len(saes)
    if area == "probes":
        return 4 + 12 + 6 + 2 + 6
    if area == "interfaces":
        try:
            __import__("mcp")
            __import__("isd_studio.mcp")
        except ImportError:
            return 4 * 2 + 1
        return 4 * 2 + 3
    if area == "determinism":
        return 4 * n + (4 if accelerator else 1)
    if area == "precision":
        return 3 * len(PRECISION_SAES) + 4 if accelerator else 1
    raise ValueError(area)


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--areas", nargs="+", choices=AREAS, default=AREAS)
    parser.add_argument("--models", nargs="+", choices=MODELS, default=MODELS)
    parser.add_argument(
        "--devices",
        nargs="+",
        default=["cpu"],
        help="cpu, and mps or cuda where present",
    )
    parser.add_argument("--saes", nargs="+", help="default: all 11 released SAEs")
    parser.add_argument(
        "--allow-not-run",
        nargs="+",
        default=[],
        metavar="CHECK",
        help="exact check names that may report 'not run' without failing the gate",
    )
    args = parser.parse_args()
    if "ISD_STUDIO_DATA_DIR" not in os.environ:
        parser.error("Set ISD_STUDIO_DATA_DIR to the validation data directory")
    from isd_studio.atlas.release import DICTIONARIES

    saes = args.saes or list(DICTIONARIES)
    args.output.mkdir(parents=True, exist_ok=True)
    ledger = Ledger()
    env = environment()
    started = time.perf_counter()
    with tempfile.TemporaryDirectory() as scratch:
        work = Path(scratch)
        for area in args.areas:
            for device in (
                args.devices
                if area in ("embeddings", "predictions", "atlas")
                else args.devices[:1]
            ):
                try:
                    if area == "models":
                        area_models(ledger, work, args.models)
                    elif area == "embeddings":
                        area_embeddings(ledger, work, args.models, device)
                    elif area == "predictions":
                        area_predictions(ledger, work, args.models, device)
                        if device == args.devices[0] and "160M-Beta" in args.models:
                            area_published_ncrna(ledger, work, device)
                    elif area == "atlas":
                        area_atlas(ledger, work, device, saes)
                    elif area == "evidence":
                        area_evidence(ledger, work, device, saes)
                        for d in args.devices:
                            area_published_examples(ledger, work, d, saes)
                    elif area == "probes":
                        area_probes(ledger, work, device)
                    elif area == "interfaces":
                        area_interfaces(ledger, work, device)
                    elif area == "determinism":
                        area_determinism(ledger, work, args.devices)
                    elif area == "precision":
                        accelerators = [d for d in args.devices if d != "cpu"]
                        if accelerators and "cpu" in args.devices:
                            area_precision(ledger, work, accelerators[0])
                        else:
                            ledger.add(
                                "lead 1",
                                "CPU vs accelerator precision",
                                reference="Released SAEs on CPU and an accelerator at BF16 and FP32",
                                fixture="-",
                                tolerance="-",
                                measured="",
                                ok=False,
                                not_run="needs --devices cpu plus an accelerator (mps or cuda)",
                            )
                except Exception as error:  # noqa: BLE001 - record and continue with the next area
                    ledger.error(area, f"area aborted ({device})", error)
    for area in args.areas:
        name = LEDGER_AREA.get(area, area)
        found = sum(r.area == name for r in ledger.rows)
        wanted = expected_rows(area, args.models, saes, args.devices)
        ledger.add(
            name,
            "row manifest",
            reference="Rows this area writes for the pinned resources and the chosen models, SAEs and devices",
            fixture=f"{len(args.models)} models, {len(saes)} SAEs, devices {' '.join(args.devices)}",
            tolerance="exact count",
            measured=f"expected {wanted} rows, found {found}",
            ok=found == wanted,
        )
    env["duration"] = f"{(time.perf_counter() - started) / 60:.1f} min"
    env["load average at end"] = " ".join(f"{x:.1f}" for x in os.getloadavg())
    (args.output / "results.json").write_text(
        json.dumps(
            {
                "environment": env,
                "rows": [asdict(r) for r in ledger.rows],
                "data": ledger.data,
            },
            indent=2,
            allow_nan=False,
        )
        + "\n",
        encoding="utf-8",
    )
    (args.output / "results.md").write_text(render(ledger, env), encoding="utf-8")
    failed = [
        r
        for r in ledger.rows
        if r.status == "fail" or r.status.startswith("unexpected")
    ]
    not_run = [
        r
        for r in ledger.rows
        if r.status == "not run" and r.check not in args.allow_not_run
    ]
    counts = status_counts(ledger.rows)
    print(
        f"{len(ledger.rows)} checks: "
        + ", ".join(f"{k} {v}" for k, v in counts.items())
        + f". {len(failed)} failed, {len(not_run)} not run and not allowed. Results: {args.output / 'results.md'}"
    )
    for r in not_run:
        print(f"not run: {r.area} · {r.check} ({r.measured})")
    sys.exit(1 if failed or not_run else 0)


if __name__ == "__main__":
    main()
