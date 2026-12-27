"""The comparison report's analysis unit follows the split that produced the heads."""

import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any, cast

import pytest

from isd_studio import reports, workspace
from isd_studio.bench import Strategy, split_records
from isd_studio.core.provider import JsonValue
from isd_studio.jobs import JobContext, Jobs

ROWS = [
    (f"r{i}", "ACGU"[i % 4] * (4 + i), "AB"[i % 2], f"g{i // 2}") for i in range(24)
]
# The unit a comparison should analyse for heads trained on each split.
UNIT = {"random": "record", "group": "group", "similarity": "group"}
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")


@pytest.fixture
def queue(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[Jobs, int]]:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    project = workspace.create_project("Units", actor=LOCAL)["id"]
    assert isinstance(project, int)
    text = "id,sequence,target,group\n" + "".join(
        f"{i},{s},{t},{g}\n" for i, s, t, g in ROWS
    )
    dataset = workspace.import_dataset(
        project, filename="rna.csv", text=text, actor=LOCAL
    )["id"]
    assert isinstance(dataset, int)

    def train(params: dict[str, JsonValue], ctx: JobContext) -> JsonValue:
        del ctx
        strategy = cast(Strategy, params["strategy"])
        split = split_records(
            workspace.records(project, dataset), strategy=strategy, seed=3
        )
        test = sorted(i for i, p in split["assignments"].items() if p == "test")
        target = {i: t for i, _s, t, _g in ROWS}
        flip = params.get("name") == "B"
        predictions = [
            {
                "id": i,
                "target": target[i],
                "prediction": (
                    "AB"[target[i] == "A"] if flip and n % 3 == 0 else target[i]
                ),
            }
            for n, i in enumerate(test)
        ]
        return cast(
            JsonValue,
            {
                "dataset": workspace.dataset_source(project, dataset),
                "task": "classification",
                "model": "toy",
                "model_id": "example/test",
                "model_revision": "r1",
                "runtime_revision": "v1",
                "architecture": "linear",
                "depth": 2,
                "fixed_depth": None,
                "device": "cpu",
                "artifact_id": 1,
                "best_epoch": 1,
                "selection_metric": "accuracy",
                "predictions": predictions,
                "split": split,
            },
        )

    jobs = Jobs(
        tmp_path / "jobs.sqlite3",
        {"models.train_probe": train, "bench.compare": reports.compare_job},
    )
    try:
        yield jobs, project
    finally:
        jobs.close()


def run(jobs: Jobs, project: int, op: str, **args: Any) -> dict[str, Any]:
    key = jobs.submit(op, args, "cpu", project)["id"]
    assert isinstance(key, int)
    for _ in range(300):
        job = jobs.get(key)
        if job["status"] not in {"queued", "running"}:
            return job
        time.sleep(0.02)
    raise AssertionError("Job did not finish")


@pytest.mark.parametrize("strategy", ["random", "group", "similarity"])
def test_comparison_resamples_the_unit_the_split_kept_together(
    queue: tuple[Jobs, int], strategy: str
) -> None:
    jobs, project = queue
    a = run(jobs, project, "models.train_probe", strategy=strategy, name="A")
    b = run(jobs, project, "models.train_probe", strategy=strategy, name="B")
    assert a["status"] == b["status"] == "succeeded"
    report = run(jobs, project, "bench.compare", job_ids=[a["id"], b["id"]])
    assert report["status"] == "succeeded", report["error"]
    result = report["result"]
    assert isinstance(result, dict)
    uncertainty = result["uncertainty"]
    assert uncertainty["unit"] == UNIT[strategy]
    assert uncertainty["unit_source"] == "split"
    # The number of units is what the split kept together among the held-out records.
    split = a["result"]["split"]
    held_out = [i for i, p in split["assignments"].items() if p == "test"]
    units = (
        {split["units"]["record_unit"][i] for i in held_out}
        if "units" in split
        else set(held_out)
    )
    assert uncertainty["units"] == len(units)
