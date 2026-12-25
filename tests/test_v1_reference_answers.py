"""What version 1.0's routes answer on the reference examples (#118).

The three projects of ``examples/`` are run through the service with the calls their
runner makes, then the catalogues, a comparison and a few refusals are asked for.
RiboLoop is stood in for by ``examples/provider_double.py`` and probe fitting by
``v1_probe_double.py``; everything else is Studio's own. Each answer is compared with
the one recorded from ``main`` in ``fixtures/v1/answers.json``. Version 2's MCP tools
have to give the same answers.

    python tests/test_v1_reference_answers.py --write

writes the file again from the source tree it runs on. Do that only for a change to
version 1 that is meant, and read the difference.

A long list of numbers is recorded as its size, its first values and its sums, one of
them weighted by place so that a change of order shows. Numbers are compared to nine
digits, since the stand-ins' arithmetic may differ in the last bits from one system to
another. A report and a figure are compared line by line. Times, dates, temporary paths
and versions are blanked.
"""

import csv
import importlib
import json
import math
import re
import shlex
import sys
import tempfile
from pathlib import Path
from typing import Any

import pytest

from isd_studio.client import StudioClient

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = Path(__file__).parent / "fixtures" / "v1" / "answers.json"
DOUBLE = Path(__file__).with_name("v1_probe_double.py")
SAE = "RiboLoop-SAE-10M16X-Final"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="The examples' stand-in needs macOS or Linux"
)


def example_module(name: str) -> Any:
    sys.path.insert(0, str(ROOT / "examples"))
    try:
        return importlib.import_module(name)
    finally:
        sys.path.remove(str(ROOT / "examples"))


def install(data_dir: Path) -> None:
    """The examples' stand-in, run through the wrapper that also fits probes."""
    from isd_studio.providers import riboloop

    example_module("provider_double").install_double(data_dir)
    python = riboloop.python_path(riboloop.data_root())
    python.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{DOUBLE}" "$@"\n')


def flat_numbers(value: Any) -> list[float] | None:
    """The numbers of a list, or of lists of lists, that holds nothing else."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        return [value]
    if not isinstance(value, list):
        return None
    found: list[float] = []
    for item in value:
        inner = flat_numbers(item)
        if inner is None:
            return None
        found += inner
    return found


def cell(text: str) -> float | str:
    """A cell of a CSV answer: a number if it is written as a decimal one."""
    return float(text) if re.fullmatch(r"-?\d+\.\d+(e-?\d+)?", text) else text


def recordable(value: Any, places: dict[str, str]) -> Any:
    """An answer without what differs from one run or computer to the next."""
    if isinstance(value, dict):
        kept = {k: recordable(v, places) for k, v in value.items()}
        if "isd_studio" in kept and "python" in kept:  # the software a report names
            kept = dict.fromkeys(kept, "<version>")
        if isinstance(kept.get("date"), str):  # the day a comparison was made
            kept["date"] = "<date>"
        return kept
    if isinstance(value, list):
        numbers = flat_numbers(value)
        if numbers is not None and len(numbers) > 16:
            return {
                "length": len(value),
                "numbers": len(numbers),
                "sum": math.fsum(numbers),
                "squares": math.fsum(n * n for n in numbers),
                "by_place": math.fsum(i * n for i, n in enumerate(numbers, 1)),
                "first": numbers[:3],
            }
        return [recordable(item, places) for item in value]
    if isinstance(value, str):
        for place, name in places.items():
            value = value.replace(place, name)
        value = re.sub(r"\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?", "<time>", value)
        value = re.sub(r"probe-[A-Za-z0-9_]+\.json", "probe-<name>.json", value)
        return re.sub(r"comparison-[A-Za-z0-9_]{8}", "comparison-<name>", value)
    return value


class Recorder:
    """A service's client that keeps what was asked and what was answered. It stands in
    for the ``Studio`` of ``examples/run_project.py``, whose steps it drives."""

    def __init__(self, url: str, places: dict[str, str]) -> None:
        self.client = StudioClient(url, timeout=60)
        self.places = places
        self.exchanges: list[dict[str, Any]] = []

    def ask(self, method: str, path: str, body: object | None = None) -> Any:
        """Send a request, keep the exchange, and return the answer whatever its status."""
        connection, secret = self.client._proven()
        headers = {"Authorization": f"Bearer {secret}"}
        data = None
        if body is not None:
            data = json.dumps(body, allow_nan=False).encode()
            headers["Content-Type"] = "application/json"
        try:
            connection.request(method, path, body=data, headers=headers)
            response = connection.getresponse()
            status = response.status
            kind = (response.getheader("content-type") or "").split(";")[0]
            raw = response.read()
        finally:
            connection.close()
        answer: Any = (
            json.loads(raw) if kind == "application/json" else raw.decode("utf-8")
        )
        self.keep(method, path, body, status, kind, answer)
        return answer

    def keep(
        self,
        method: str,
        path: str,
        body: object | None,
        status: int,
        kind: str,
        answer: Any,
    ) -> None:
        kept = answer
        if method == "POST" and path == "/jobs" and status == 202:
            # The job may have started by now: how far it got is a matter of timing.
            moving = ("status", "progress", "message", "result", "error")
            kept = {k: "<moving>" if k in moving else v for k, v in answer.items()}
        elif kind in ("text/markdown", "image/svg+xml"):  # a report, a figure
            kept = [
                re.sub(r"\d{4}-\d\d-\d\d UTC", "<date> UTC", line)
                for line in answer.splitlines()
            ]
        elif kind == "text/csv":  # its numbers are compared as numbers
            kept = [[cell(c) for c in row] for row in csv.reader(answer.splitlines())]
        entry = {
            "request": f"{method} {path}",
            "body": recordable(body, self.places),
            "status": status,
            "type": kind,
            "answer": recordable(kept, self.places),
        }
        polled = self.exchanges and self.exchanges[-1]["request"] == entry["request"]
        if polled and re.fullmatch(r"GET /jobs/\d+", entry["request"]):
            self.exchanges[-1] = entry  # the runner polls; the last answer is the one
        else:
            self.exchanges.append(entry)

    def call(self, method: str, path: str, body: object | None = None) -> Any:
        answer = self.ask(method, path, body)
        status = self.exchanges[-1]["status"]
        assert status < 300, f"{method} {path}: HTTP {status}: {answer}"
        return answer


def studio_class(runner: Any) -> type[Recorder]:
    """``Recorder`` with the runner's own way of submitting a job and waiting for it."""
    return type(
        "Studio", (Recorder,), {"run": runner.Studio.run, "wait": runner.Studio.wait}
    )


def run_examples(data_dir: Path, work: Path) -> list[dict[str, Any]]:
    install(data_dir)
    runner = example_module("run_project")
    places = {
        str(data_dir.resolve()): "<data>",
        str(data_dir): "<data>",
        shlex.quote(sys.executable): "<python>",  # as commands in answers write it
        sys.executable: "<python>",
    }
    with runner.private_service(data_dir, work / "service.log") as service:
        studio: Any = studio_class(runner)(service.url, places)
        studio.ask("GET", "/operations")
        for name in ("predict", "interpret", "train"):
            spec = json.loads((ROOT / "examples" / name / "expected.json").read_text())
            if name == "interpret":
                spec["request"] = json.loads(
                    (ROOT / "examples/interpret" / spec["inputs"]).read_text()
                )
            out = work / name
            out.mkdir()
            made = getattr(runner, f"run_{name}")(studio, spec, out, "cpu")
        more(studio, made["project"], made["jobs"][0])
        return list(studio.exchanges)


def more(studio: Any, project: int, first_probe: int) -> None:
    """What the examples do not ask and an agent's tools will: the catalogues, an
    embedding, a comparison of two probes, and some refusals."""
    studio.call("GET", "/models")
    studio.ask("GET", "/models/heads?model=10M-Alpha&limit=3")  # no catalogue here
    studio.call("GET", "/models/workflows?model=10M-Alpha")
    studio.call("GET", "/atlas")
    studio.call("GET", f"/atlas/features?sae={SAE}&limit=3")

    record = {"id": "tRNA", "sequence": "GCGGAUUUAGCUCAGUUGGGAGAGC"}
    embed = {"model": "10M-Alpha", "records": [record], "level": "both"}
    studio.run("models.embed", embed, project, "cpu")

    spec = json.loads((ROOT / "examples/train/expected.json").read_text())
    dataset = studio.call("GET", f"/jobs/{first_probe}")["parameters"]["dataset_id"]
    second = {**spec["request"], "dataset_id": dataset, "architecture": "mlp"}
    other = studio.run("models.train_probe", second, project, "cpu")
    compared = studio.run(
        "bench.compare", {"job_ids": [first_probe, other["id"]]}, project, "cpu"
    )
    for artifact in compared["result"]["artifact_ids"].values():
        studio.call("GET", f"/bench/projects/{project}/reports/{artifact}")

    scored = {"task": "regression", "targets": [0.1, 0.5], "predictions": [0.2, 0.4]}
    studio.call("POST", "/bench/metrics", scored)
    studio.call("GET", f"/workspace/projects/{project}")
    listed = studio.call("GET", f"/jobs?project_id={project}")
    studio.exchanges[-1]["answer"] = [  # a result is answered in full by GET /jobs/{id}
        recordable(
            {k: sorted(v) if k == "result" and v else v for k, v in job.items()},
            studio.places,
        )
        for job in listed
    ]
    head = studio.call("GET", f"/jobs/{first_probe}")["result"]["artifact_id"]
    studio.call("GET", f"/bench/projects/{project}/probes/{head}")
    studio.call("POST", f"/jobs/{first_probe}/cancel")  # finished: nothing to stop

    refused = {"operation": "models.nothing", "parameters": {}, "device": "cpu"}
    studio.ask("POST", "/jobs", refused)
    unfit = {"operation": "models.predict", "parameters": {}, "device": "cpu"}
    studio.ask("POST", "/jobs", unfit)
    studio.ask("GET", "/jobs/999")
    studio.ask("GET", "/workspace/projects/999")
    studio.ask("GET", f"/bench/projects/{project}/probes/999")
    studio.ask("GET", "/atlas/features?sae=none")


def differences(before: Any, now: Any, where: str = "") -> list[str]:
    """Where two recorded answers differ, numbers being compared to nine digits."""
    numbers = (int, float)
    if isinstance(before, float) and isinstance(now, numbers):
        same = math.isclose(before, now, rel_tol=1e-9, abs_tol=1e-9)
        return [] if same else [f"{where}: {before!r} became {now!r}"]
    if type(before) is not type(now):
        return [f"{where}: {before!r} became {now!r}"]
    if isinstance(before, dict):
        if list(before) != list(now):
            return [f"{where}: keys {list(before)} became {list(now)}"]
        return [
            line
            for key in before
            for line in differences(before[key], now[key], f"{where}.{key}")
        ]
    if isinstance(before, list):
        if len(before) != len(now):
            return [f"{where}: {len(before)} items became {len(now)}"]
        return [
            line
            for i, (a, b) in enumerate(zip(before, now, strict=True))
            for line in differences(a, b, f"{where}[{i}]")
        ]
    return [] if before == now else [f"{where}: {before!r} became {now!r}"]


def test_the_reference_examples_are_answered_as_on_main(
    private_data_directory: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(private_data_directory))
    before = json.loads(FIXTURE.read_text(encoding="utf-8"))
    now = run_examples(private_data_directory, tmp_path)
    assert [e["request"] for e in now] == [e["request"] for e in before]
    found = [
        line
        for old, new in zip(before, now, strict=True)
        for line in differences(old, new, old["request"])
    ]
    assert not found, "\n".join(found[:30])


if __name__ == "__main__":
    if sys.argv[1:] != ["--write"]:
        sys.exit(__doc__)
    with tempfile.TemporaryDirectory(prefix="isd-v1-") as temporary:
        data, work = Path(temporary) / "data", Path(temporary) / "work"
        data.mkdir()
        work.mkdir()
        exchanges = run_examples(data, work)
    FIXTURE.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(exchanges, indent=1, ensure_ascii=False) + "\n"
    FIXTURE.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {len(exchanges)} exchanges")
