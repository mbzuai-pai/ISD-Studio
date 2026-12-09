"""Check that the example comparisons can fail.

CI runs this after the test-double runs, so that a comparison that always passes
cannot go unnoticed. From the repository root, after running the Train example:

    uv run --no-sync python examples/check_comparisons.py runs/train

RUN is a results folder of the Train example. The script compares a copy of it with
altered versions of examples/train/expected.json and checks the exit status of
run_project.py: 1 for a changed number or a NaN, 2 for a reference with a missing
key. It then checks directly that a NaN or an infinity anywhere in a list of numbers
fails the comparison. Exit status 0 means every case behaved as expected.
"""

import copy
import json
import math
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from run_project import Checks

HERE = Path(__file__).resolve().parent
Json = dict[str, Any]


def shift_baseline(spec: Json) -> None:
    spec["result"]["baseline"]["metrics"]["rmse"] += 0.01


def nan_baseline(spec: Json) -> None:
    spec["result"]["baseline"]["metrics"]["mae"] = math.nan


def swap_target(spec: Json) -> None:
    spec["result"]["predictions"][0]["target"] += 0.05


def drop_fingerprint(spec: Json) -> None:
    del spec["result"]["dataset_fingerprint"]


CASES: list[tuple[str, Callable[[Json], None], int]] = [
    ("a baseline metric changed by 0.01", shift_baseline, 1),
    ("a baseline metric replaced by NaN", nan_baseline, 1),
    ("a held-out target changed by 0.05", swap_target, 1),
    ("the dataset fingerprint removed", drop_fingerprint, 2),
]


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    run = Path(sys.argv[1])
    spec = json.loads((HERE / "train" / "expected.json").read_text(encoding="utf-8"))
    failures = 0
    with tempfile.TemporaryDirectory() as tmp:
        for number, (name, change, status) in enumerate(CASES, 1):
            altered = copy.deepcopy(spec)
            change(altered)
            reference = Path(tmp) / f"expected-{number}.json"
            reference.write_text(json.dumps(altered), encoding="utf-8")
            folder = Path(tmp) / f"run-{number}"
            shutil.copytree(run, folder)
            got = subprocess.run(
                [
                    sys.executable,
                    str(HERE / "run_project.py"),
                    "train",
                    "--test-double",
                    "--check-only",
                    "--out",
                    str(folder),
                    "--expected",
                    str(reference),
                ],
                capture_output=True,
                text=True,
                check=False,
            ).returncode
            ok = got == status
            failures += not ok
            print(
                f"  {'ok' if ok else 'WRONG':<6} {name}: exit {got}, expected {status}"
            )

    checks = Checks(model_numbers=True)
    lists = [
        ("NaN after a valid value", [0.5, math.nan], [0.5, 0.5], "FAIL"),
        ("infinity after a valid value", [0.5, math.inf], [0.5, 0.5], "FAIL"),
        ("NaN in the reference", [0.5, 0.5], [0.5, math.nan], "FAIL"),
        ("values within tolerance", [0.5, 0.5004], [0.5, 0.5], "pass"),
    ]
    for name, actual, expected, _ in lists:
        checks.close(name, actual, expected, 1e-3)
    for (name, *_, status), row in zip(lists, checks.rows, strict=True):
        ok = row["status"] == status
        failures += not ok
        print(
            f"  {'ok' if ok else 'WRONG':<6} {name}: {row['status']}, expected {status}"
        )

    if failures:
        print(f"{failures} case(s) did not behave as expected.")
        return 1
    print("All comparison checks behaved as expected.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
