"""Recompute a saved comparison report with the current Studio, without the runtime or models.

The comparison's statistics depend only on the paired held-out predictions and the heads'
splits, which a report folder keeps in ``predictions.csv`` and ``metrics.json``. This script
reads them, recomputes the uncertainty exactly as ``bench.compare`` does today, and rewrites
the four files in place (or into ``--output``). Maintainers use it to refresh the committed
sample after a change to the comparison statistics or wording:

    uv run --no-sync python examples/bench/reports/regenerate.py examples/bench/reports/yeast-gc

The heads are not rerun and the stored metrics are kept. Imported group labels are not in
the folder, so the check for held-out records that share one is skipped (``unit`` "group"
cannot be requested here either). The date and software versions are today's.
"""

import argparse
import csv
import json
import shutil
import tempfile
from pathlib import Path
from typing import Any

from isd_studio import reports
from isd_studio.jobs import JobContext


def regenerate(
    folder: Path, output: Path, unit: reports.UnitChoice = "split"
) -> dict[str, Any]:
    saved = json.loads((folder / "metrics.json").read_text(encoding="utf-8"))
    with (folder / "predictions.csv").open(newline="", encoding="utf-8") as stream:
        rows = list(csv.DictReader(stream))
    candidates = saved["candidates"]
    task = saved["task"]
    ids = [r["id"] for r in rows]

    def value(text: str) -> str | float:
        return float(text) if task == "regression" else text

    truth = [value(r["target"]) for r in rows]
    predictions = [[value(r[f"job_{c['job_id']}"]) for r in rows] for c in candidates]
    data: dict[str, Any] = {i: {"group": None} for i in ids}
    seed = saved.get("uncertainty", saved.get("bootstrap", {})).get("seed", 42)
    request = reports.CompareRequest(
        job_ids=[c["job_id"] for c in candidates],
        name=saved["name"],
        unit=unit,
        seed=seed,
    )
    analysis = reports._analysis_unit(request.analysis_unit, candidates, ids, data)
    context = JobContext("cpu", saved["project_id"], lambda *_: None)
    summary = reports._summary(
        request,
        saved["project_id"],
        candidates,
        ids,
        truth,
        predictions,
        analysis,
        context,
    )
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as scratch:
        written = reports._write(
            Path(scratch), summary, ids, truth, predictions, analysis
        )
        for path in written.values():
            shutil.copyfile(path, output / path.name)
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument(
        "--output", type=Path, help="default: rewrite the folder in place"
    )
    args = parser.parse_args()
    summary = regenerate(args.folder, args.output or args.folder)
    print(json.dumps(summary["uncertainty"], indent=2))
    for warning in summary["warnings"]:
        print("warning:", warning)


if __name__ == "__main__":
    main()
