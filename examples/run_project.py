"""Run one ISD Studio example project and compare it with its expected output.

From the repository root, after the setup in docs/user/install.md:

    uv run --no-sync python examples/run_project.py predict

The script starts a private local Studio service unless ``--url`` names one that is
already running. It creates a new project, submits the example's jobs, writes every
result to the output directory and compares the numbers with
``examples/<example>/expected.json``. Exit status: 0 when every check passes, 1 when
a check fails, 2 when the run or the comparison could not finish (for example because
the RiboLoop resources are not set up yet, or a key is missing from the reference).

``--test-double`` replaces the RiboLoop interpreter with the deterministic stand-in in
``examples/provider_double.py``. It needs no model download and is what CI runs. Only
checks that do not depend on the model's numbers apply in that mode.

Maintainers regenerate a reference with ``--update-expected`` after a real run.
"""

import argparse
import json
import math
import os
import platform
import secrets
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
EXAMPLES = ("predict", "interpret", "train")
Json = dict[str, Any]


class RunError(RuntimeError):
    """The example could not run to completion."""


def load(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def dumps(value: object, level: int = 0) -> str:
    """Indented JSON that keeps each list of plain numbers on one line."""
    pad = "  " * (level + 1)
    if isinstance(value, dict) and value:
        items = [
            f"{pad}{json.dumps(k, ensure_ascii=False)}: {dumps(v, level + 1)}"
            for k, v in value.items()
        ]
        return "{\n" + ",\n".join(items) + "\n" + "  " * level + "}"
    if isinstance(value, list) and value:
        if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in value):
            return json.dumps(value, allow_nan=False)
        items = [pad + dumps(v, level + 1) for v in value]
        return "[\n" + ",\n".join(items) + "\n" + "  " * level + "]"
    return json.dumps(value, ensure_ascii=False, allow_nan=False)


def write(path: Path, value: object) -> None:
    path.write_text(dumps(value) + "\n", encoding="utf-8")


# Local service ---------------------------------------------------------------


class Studio:
    """Loopback REST calls through the Python library's transport.

    The library connects only to 127.0.0.1, uses no proxy, follows no redirect and,
    before each request, has the program on the port prove that it is the Studio
    service whose secret it then sends."""

    def __init__(self, url: str) -> None:
        from isd_studio.client import StudioClient

        self.url = url.rstrip("/")
        try:
            self.client = StudioClient(self.url, timeout=60)
        except ValueError as exc:
            raise RunError(str(exc)) from exc

    def call(self, method: str, path: str, body: object | None = None) -> Any:
        from isd_studio.client import StudioError

        try:
            return json.loads(self.client._request(method, path, body))
        except StudioError as exc:
            raise RunError(f"{method} {path}: {exc}") from None

    def run(
        self, operation: str, parameters: Json, project: int | None, device: str
    ) -> Json:
        job: Json = self.call(
            "POST",
            "/jobs",
            {
                "operation": operation,
                "parameters": parameters,
                "project_id": project,
                "device": device,
            },
        )
        print(f"  Job {job['id']}: {operation} on {job['device']}")
        return self.wait(int(job["id"]))

    def wait(self, job_id: int, timeout: float = 3600) -> Json:
        deadline = time.monotonic() + timeout
        last = ""
        try:
            while True:
                job: Json = self.call("GET", f"/jobs/{job_id}")
                note = job.get("message") or job["status"]
                if note != last:
                    print(f"    {note}")
                    last = note
                if job["status"] == "succeeded":
                    return job
                if job["status"] in {"failed", "cancelled"}:
                    raise RunError(
                        f"job {job_id} {job['status']}: {job.get('error') or note}"
                    )
                if time.monotonic() > deadline:
                    raise RunError(f"job {job_id} is still {job['status']}.")
                time.sleep(0.5)
        except KeyboardInterrupt:
            self.call("POST", f"/jobs/{job_id}/cancel")
            raise RunError(f"cancelled job {job_id}.") from None


@contextmanager
def private_service(data_dir: Path | None, log: Path) -> Iterator[Studio]:
    """Run ``python -m isd_studio.runtime`` on a free loopback port.

    Like the desktop app, the script creates the service's secret and sends it on the
    service's standard input. The service's own messages, including tracebacks of
    failed jobs, go to ``log``.
    """
    secret = secrets.token_hex(32)
    env = {**os.environ, "ISD_STUDIO_PORT": "0"}
    if data_dir is not None:
        env["ISD_STUDIO_DATA_DIR"] = str(data_dir)
    with log.open("a", encoding="utf-8") as stderr:
        process = subprocess.Popen(
            [sys.executable, "-m", "isd_studio.runtime"],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=stderr,
            text=True,
        )
    assert process.stdin is not None and process.stdout is not None
    try:
        try:
            process.stdin.write(secret + "\n")
            process.stdin.flush()
        except OSError:
            pass  # reported below, as the service did not start
        port = process.stdout.readline().strip()
        if not port.isdigit():
            raise RunError(
                "the local Studio service did not start (details in "
                f"{log}). From the repository root, run "
                "`uv sync --locked --extra runtime` and try again."
            )
        yield Studio(f"http://127.0.0.1:{port}")
    finally:
        process.stdin.close()  # The runtime stops when its input closes.
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


@contextmanager
def service(url: str | None, test_double: bool, log: Path) -> Iterator[Studio]:
    if url:
        # A service the user started: the Python library finds its secret.
        yield Studio(url)
    elif test_double:
        from provider_double import install_double

        with tempfile.TemporaryDirectory(prefix="isd-example-") as temp:
            install_double(Path(temp))
            with private_service(Path(temp), log) as studio:
                yield studio
    else:
        with private_service(None, log) as studio:
            yield studio


def new_project(studio: Studio, title: str) -> int:
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M")
    project: Json = studio.call(
        "POST", "/workspace/projects", {"name": f"{title} ({stamp})"}
    )
    print(f"  Project {project['id']}: {project['name']}")
    return int(project["id"])


def import_file(studio: Studio, project: int, path: Path, **columns: str) -> int:
    dataset: Json = studio.call(
        "POST",
        f"/workspace/projects/{project}/datasets",
        {"filename": path.name, "text": path.read_text("utf-8"), **columns},
    )
    print(f"  Imported {dataset['record_count']} records from {path.name}")
    return int(dataset["id"])


def records(studio: Studio, project: int, dataset: int) -> list[Json]:
    route = f"/workspace/projects/{project}/datasets/{dataset}/records"
    rows: list[Json] = studio.call("GET", route + "?offset=0&limit=1000")
    return [{"id": r["id"], "sequence": r["sequence"]} for r in rows]


# Predict ---------------------------------------------------------------------


def run_predict(studio: Studio, spec: Json, out: Path, device: str) -> Json:
    project = new_project(studio, "Example: Predict ncRNA class")
    dataset = import_file(studio, project, HERE / "predict" / spec["inputs"])
    job = studio.run(
        "models.predict",
        {**spec["request"], "records": records(studio, project, dataset)},
        project,
        device,
    )
    write(out / "result.json", job["result"])
    return {"project": project, "jobs": [job["id"]]}


PREDICT_KEYS = (
    "model",
    "model_id",
    "model_revision",
    "runtime_revision",
    "workflow",
    "head",
    "head_repository",
    "head_revision",
    "seed",
    "depth",
)


def reference_predict(spec: Json, out: Path) -> Json:
    result = load(out / "result.json")
    known = {r["id"]: r for r in spec.get("records", [])}
    return {
        "provenance": {key: result[key] for key in PREDICT_KEYS},
        "records": [
            {
                "id": r["id"],
                "known_class": known.get(r["id"], {}).get("known_class"),
                "length": len(r["sequence"]),
                "scores": r["output"]["scores"],
            }
            for r in result["records"]
        ],
    }


def summary_predict(out: Path) -> None:
    result = load(out / "result.json")
    print("\n  Record    Top class (probability)        Second class (probability)")
    for r in result["records"]:
        first, second = r["output"]["scores"][:2]
        print(
            f"  {r['id']:<9} {first['label']:<17} ({first['probability']:.4f})"
            f"   {second['label']:<17} ({second['probability']:.4f})"
        )


def check_predict(spec: Json, out: Path, checks: "Checks") -> None:
    result = load(out / "result.json")
    for key, value in spec["provenance"].items():
        checks.equal(f"provenance: {key}", result.get(key), value)
    checks.device(result.get("device"), spec["reference_run"]["device"])
    got = {r["id"]: r["output"]["scores"] for r in result["records"]}
    checks.equal(
        "record IDs, in input order",
        [r["id"] for r in result["records"]],
        [r["id"] for r in spec["records"]],
    )
    tolerance = spec["tolerance"]["probability"]
    for want in spec["records"]:
        scores = {s["label"]: s["probability"] for s in got.get(want["id"], [])}
        reference = {s["label"]: s["probability"] for s in want["scores"]}
        labels = sorted(reference)
        checks.equal(f"{want['id']}: class labels", sorted(scores), labels)
        if not scores:
            continue
        checks.equal(
            f"{want['id']}: top class",
            got[want["id"]][0]["label"],
            want["scores"][0]["label"],
            model_dependent=True,
        )
        checks.close(
            f"{want['id']}: {len(labels)} probabilities",
            [scores.get(label, float("inf")) for label in labels],
            [reference[label] for label in labels],
            tolerance,
        )


# Interpret -------------------------------------------------------------------


def run_interpret(studio: Studio, spec: Json, out: Path, device: str) -> Json:
    project = new_project(studio, "Example: Interpret an SAE feature")
    params = load(HERE / "interpret" / spec["inputs"])
    job = studio.run("atlas.inspect", params, project, device)
    write(out / "result.json", job["result"])
    return {"project": project, "jobs": [job["id"]]}


INTERPRET_KEYS = (
    "method",
    "sae",
    "sae_revision",
    "feature",
    "model",
    "model_revision",
    "sequence",
    "attention_layer",
    "attention_head",
    "base_pairs",
)


def reference_interpret(spec: Json, out: Path) -> Json:
    result = load(out / "result.json")
    return {
        "provenance": {key: result[key] for key in INTERPRET_KEYS},
        "result": {
            "backbone_dtype": result["backbone_dtype"],
            "activations": result["activations"],
            "stages": result["stages"],
            "attention": result["attention"],
            "evidence_reports": result["evidence_reports"],
            "evidence": [
                {
                    key: e[key]
                    for key in ("concept_id", "concept", "value", "test_auroc")
                }
                for e in result["evidence"]
            ],
        },
    }


def known(value: object) -> object:
    """A value, or "unknown" when the evidence does not give it (missing or null)."""
    return "unknown" if value is None else value


def evidence_standing(e: Json) -> str:
    """Where a fit stands among its concept's candidates: rank 1 is the Atlas's selected fit."""
    count = f" of {e['candidates']}" if e.get("candidates") else ""
    rank = f"rank {e['rank']}{count}" if e.get("rank") is not None else None
    if e.get("selected") is True:
        return f"selected fit ({rank})" if rank else "selected fit"
    if e.get("selected") is False:
        return f"candidate, {rank or 'rank unknown'}"
    return f"{rank}, selection unknown" if rank else "rank unknown"


def summary_interpret(out: Path) -> None:
    result = load(out / "result.json")
    values = result["activations"]
    seq = result["sequence"]
    order = sorted(range(len(values)), key=lambda i: values[i], reverse=True)
    active = sum(v > 0 for v in values)
    print(
        f"\n  Feature {result['feature']} of {result['sae']} is active (> 0) at "
        f"{active} of {len(values)} nucleotides. Highest activations:"
    )
    for i in order[:5]:
        print(f"    position {i + 1:>3} ({seq[i]})  {values[i]:.4f}")
    print(
        f"  Evidence reports cached: {result['evidence_reports']} of "
        f"{result['evidence_expected']}. Linked concepts, selected fits first:"
    )
    for e in result["evidence"][:5]:
        print(
            f"    {e['concept']}: {evidence_standing(e)}; AUPRC training "
            f"{known(e.get('train_auprc'))}, validation "
            f"{known(e.get('validation_auprc'))}, test {known(e.get('value'))}"
        )


def check_interpret(spec: Json, out: Path, checks: "Checks") -> None:
    result = load(out / "result.json")
    want = spec["result"]
    for key, value in spec["provenance"].items():
        checks.equal(f"provenance: {key}", result.get(key), value)
    checks.device(result.get("device"), spec["reference_run"]["device"])
    n = len(want["activations"])
    checks.equal("one activation per nucleotide", len(result["activations"]), n)
    checks.equal("attention rows", len(result["attention"]), n)
    checks.equal(
        "stages",
        [s["stage"] for s in result["stages"]],
        [s["stage"] for s in want["stages"]],
    )
    checks.equal(
        "backbone precision",
        result.get("backbone_dtype"),
        want["backbone_dtype"],
        model_dependent=True,
    )
    tolerance = spec["tolerance"]
    checks.close(
        "feature activations",
        result["activations"],
        want["activations"],
        tolerance["activation"],
    )
    checks.close(
        "attention weights",
        [v for row in result["attention"] for v in row],
        [v for row in want["attention"] for v in row],
        tolerance["attention"],
    )
    checks.close(
        "stage readouts",
        [v for s in result["stages"] for v in s["values"]],
        [v for s in want["stages"] for v in s["values"]],
        tolerance["stage"],
    )
    checks.equal(
        "published evidence for this feature",
        sorted((e["concept_id"], e["value"]) for e in result["evidence"]),
        sorted((e["concept_id"], e["value"]) for e in want["evidence"]),
        model_dependent=True,
    )


# Train -----------------------------------------------------------------------


def run_train(studio: Studio, spec: Json, out: Path, device: str) -> Json:
    project = new_project(studio, "Example: Train a GC-content probe")
    dataset = import_file(
        studio,
        project,
        HERE / "train" / spec["inputs"],
        target_column="gc_fraction",
        split_column="split",
    )
    preview = studio.call(
        "POST",
        "/bench/splits",
        {"project_id": project, "dataset_id": dataset, **spec["request"]["split"]},
    )
    counts = preview["counts"]
    print(
        f"  Split: {counts['train']} train, {counts['validation']} validation, "
        f"{counts['test']} test records"
    )
    fitted = studio.run(
        "models.train_probe",
        {**spec["request"], "dataset_id": dataset},
        project,
        device,
    )
    result = fitted["result"]
    write(out / "result.json", result)
    artifact = result["artifact_id"]
    write(
        out / "probe.json",
        studio.call("GET", f"/bench/projects/{project}/probes/{artifact}"),
    )
    # Reuse the saved head on the held-out sequences, as a new analysis would.
    held_out = {r["id"] for r in result["predictions"]}
    again = studio.run(
        "models.apply_probe",
        {
            "artifact_id": artifact,
            "records": [
                r for r in records(studio, project, dataset) if r["id"] in held_out
            ],
        },
        project,
        device,
    )
    write(out / "reloaded.json", again["result"])
    return {"project": project, "jobs": [fitted["id"], again["id"]]}


TRAIN_KEYS = (
    "model",
    "model_id",
    "model_revision",
    "runtime_revision",
    "depth",
    "task",
    "architecture",
    "epochs",
    "learning_rate",
    "hidden_size",
    "selection_metric",
)


def reference_train(spec: Json, out: Path) -> Json:
    result = load(out / "result.json")
    return {
        "provenance": {key: result[key] for key in TRAIN_KEYS},
        "result": {
            "split_counts": result["split"]["counts"],
            "split_seed": result["split"]["seed"],
            "dataset_fingerprint": result["split"]["dataset_fingerprint"],
            "best_epoch": result["best_epoch"],
            "metrics": result["metrics"],
            "calibration_slope": result["calibration_slope"],
            "baseline": result["baseline"],
            "warnings": result["warnings"],
            "predictions": result["predictions"],
        },
    }


# Results recorded before v1.0 may name "spearman": the rule then used for regression.
SELECTION_RULES = {
    "negative_validation_mse": "lowest validation loss",
    "accuracy": "highest validation accuracy",
    "spearman": "highest validation Spearman correlation",
}


def summary_train(out: Path) -> None:
    result = load(out / "result.json")
    metrics, base = result["metrics"], result["baseline"]["metrics"]
    n = len(result["predictions"])
    rule = SELECTION_RULES.get(result["selection_metric"], result["selection_metric"])
    print(
        f"\n  Held-out test records: {n}. Selected epoch: {result['best_epoch']} ({rule})."
    )
    print("  Metric     Probe     Training-mean baseline")
    for key in ("mae", "rmse", "r2", "spearman"):
        probe = "n/a" if metrics[key] is None else f"{metrics[key]:.4f}"
        ref = "n/a" if base[key] is None else f"{base[key]:.4f}"
        print(f"  {key:<9}  {probe:<8}  {ref}")
    slope = result.get("calibration_slope")
    print(f"  Calibration slope: {'n/a' if slope is None else f'{slope:.4f}'}")
    warnings = result.get("warnings", [])
    print(f"  Warnings: {'none' if not warnings else len(warnings)}")
    for warning in warnings:
        print(f"    {warning}")


def check_train(spec: Json, out: Path, checks: "Checks") -> None:
    result = load(out / "result.json")
    reloaded = load(out / "reloaded.json")
    want = spec["result"]
    for key, value in spec["provenance"].items():
        checks.equal(f"provenance: {key}", result.get(key), value)
    checks.device(result.get("device"), spec["reference_run"]["device"])
    split = result["split"]
    checks.equal("split counts", split["counts"], want["split_counts"])
    checks.equal("split seed", split["seed"], want["split_seed"])
    checks.equal(
        "dataset fingerprint", split["dataset_fingerprint"], want["dataset_fingerprint"]
    )
    checks.equal(
        "held-out record IDs and targets",
        [(r["id"], r["target"]) for r in result["predictions"]],
        [(r["id"], r["target"]) for r in want["predictions"]],
    )
    checks.equal(
        "training-mean baseline", result["baseline"]["value"], want["baseline"]["value"]
    )
    for key, value in want["baseline"]["metrics"].items():
        checks.number(
            f"baseline {key}", result["baseline"]["metrics"][key], value, 1e-9
        )
    tolerance = spec["tolerance"]
    checks.equal(
        "selected epoch", result["best_epoch"], want["best_epoch"], model_dependent=True
    )
    checks.close(
        "held-out predictions",
        [r["prediction"] for r in result["predictions"]],
        [r["prediction"] for r in want["predictions"]],
        tolerance["prediction"],
    )
    for key, value in want["metrics"].items():
        checks.number(
            f"held-out {key}",
            result["metrics"][key],
            value,
            tolerance["metric"],
            model_dependent=True,
        )
    checks.number(
        "calibration slope",
        result["calibration_slope"],
        want["calibration_slope"],
        tolerance["metric"],
        model_dependent=True,
    )
    checks.equal(
        "baseline warnings", result["warnings"], want["warnings"], model_dependent=True
    )
    recorded = {r["id"]: r["prediction"] for r in result["predictions"]}
    checks.close(
        "saved head reproduces held-out predictions",
        [r["prediction"] for r in reloaded["predictions"]],
        [recorded[r["id"]] for r in reloaded["predictions"]],
        tolerance["reload"],
        model_dependent=False,
    )


# Comparisons -----------------------------------------------------------------


class Checks:
    """Named comparisons. Model-dependent ones are skipped for the test double."""

    def __init__(self, model_numbers: bool) -> None:
        self.model_numbers = model_numbers
        self.rows: list[Json] = []

    def add(self, name: str, ok: bool, detail: str, model_dependent: bool) -> None:
        skipped = model_dependent and not self.model_numbers
        status = "skipped" if skipped else "pass" if ok else "FAIL"
        self.rows.append({"check": name, "status": status, "detail": detail})

    def device(self, actual: object, reference: object) -> None:
        """A different device is allowed but noted: its numbers may differ."""
        if actual == reference:
            self.rows.append(
                {"check": "device", "status": "pass", "detail": "identical"}
            )
        else:
            detail = f"ran on {actual}; the reference used {reference}"
            self.rows.append({"check": "device", "status": "note", "detail": detail})

    def equal(
        self, name: str, actual: object, expected: object, model_dependent: bool = False
    ) -> None:
        same = actual == expected
        detail = "identical" if same else f"got {actual!r}, expected {expected!r}"
        self.add(name, same, detail, model_dependent)

    def number(
        self,
        name: str,
        actual: float | None,
        expected: float | None,
        tolerance: float,
        model_dependent: bool = False,
    ) -> None:
        if actual is None or expected is None:
            self.equal(name, actual, expected, model_dependent)
        else:
            self.close(name, [actual], [expected], tolerance, model_dependent)

    def close(
        self,
        name: str,
        actual: list[float],
        expected: list[float],
        tolerance: float,
        model_dependent: bool = True,
    ) -> None:
        if len(actual) != len(expected):
            detail = f"{len(actual)} values, expected {len(expected)}"
            self.add(name, False, detail, model_dependent)
            return
        # NaN compares false with everything, so check before taking the maximum.
        bad = [
            v
            for v in [*actual, *expected]
            if isinstance(v, bool)
            or not isinstance(v, int | float)
            or not math.isfinite(v)
        ]
        if bad:
            detail = f"not a finite number: {bad[0]!r}"
            self.add(name, False, detail, model_dependent)
            return
        worst = max((abs(a - b) for a, b in zip(actual, expected)), default=0.0)
        detail = f"max abs. difference {worst:.2g} (tolerance {tolerance:g})"
        self.add(name, worst <= tolerance, detail, model_dependent)

    @property
    def failed(self) -> bool:
        return any(row["status"] == "FAIL" for row in self.rows)


Runner = Callable[[Studio, Json, Path, str], Json]
EXAMPLE: dict[str, tuple[Runner, Callable[..., Json], Callable[..., None], Any]] = {
    "predict": (run_predict, reference_predict, summary_predict, check_predict),
    "interpret": (
        run_interpret,
        reference_interpret,
        summary_interpret,
        check_interpret,
    ),
    "train": (run_train, reference_train, summary_train, check_train),
}


def update_expected(example: str, spec: Json, out: Path, url: str | None) -> None:
    """Rewrite the generated part of expected.json from a completed real run."""
    run = load(out / "run.json")
    commit = subprocess.run(
        ["git", "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
        cwd=HERE,
        check=False,
    ).stdout.strip()
    with service(url, False, out / "service.log") as studio:
        torch = studio.run("runtime.check_device", {}, None, "cpu")["result"]
    spec.update(EXAMPLE[example][1](spec, out))
    spec["reference_run"] = {
        "date": run["finished"][:10],
        "studio_commit": commit or None,
        "platform": run["platform"],
        "device": run["device"],
        "torch": torch["torch"],
    }
    write(HERE / example / "expected.json", spec)
    print(f"Updated examples/{example}/expected.json")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run an ISD Studio example project and compare its output."
    )
    parser.add_argument("example", choices=EXAMPLES)
    parser.add_argument(
        "--out", type=Path, help="new results folder (default: runs/<example>-<time>)"
    )
    parser.add_argument(
        "--url", help="use a running Studio service, e.g. http://127.0.0.1:8765"
    )
    parser.add_argument("--device", default="cpu", choices=["cpu", "mps", "cuda"])
    parser.add_argument(
        "--test-double",
        action="store_true",
        help="replace RiboLoop with a deterministic stand-in (no download; for CI)",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="compare an existing --out folder again without running anything",
    )
    parser.add_argument(
        "--expected",
        type=Path,
        help="compare with this reference file instead of the example's expected.json",
    )
    parser.add_argument(
        "--update-expected",
        action="store_true",
        help="maintainers: store this real run as the new expected output",
    )
    args = parser.parse_args()
    sys.stdout.reconfigure(line_buffering=True)  # type: ignore[union-attr]
    if args.check_only and args.out is None:
        parser.error("--check-only needs --out.")
    if args.test_double and (args.url or args.update_expected):
        parser.error(
            "--test-double cannot be combined with --url or --update-expected."
        )
    if args.expected and args.update_expected:
        parser.error("--expected cannot be combined with --update-expected.")
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    out: Path = args.out or Path("runs") / f"{args.example}-{stamp}"
    reference: Path = args.expected or HERE / args.example / "expected.json"
    shown = args.expected or f"examples/{args.example}/expected.json"
    try:
        spec = load(reference)
    except (OSError, ValueError) as exc:
        print(f"Cannot read the reference {shown}: {exc}", file=sys.stderr)
        return 2
    run_example, _, summary, check = EXAMPLE[args.example]

    if not args.check_only:
        try:
            out.mkdir(parents=True, exist_ok=False)
        except FileExistsError:
            parser.error(f"{out} already exists. Choose a new --out folder.")
        print(f"Running the {args.example} example. Results folder: {out}")
        try:
            with service(args.url, args.test_double, out / "service.log") as studio:
                run = run_example(studio, spec, out, args.device)
        except (KeyError, TypeError) as exc:
            print(
                f"\nThe example did not finish: missing or invalid value {exc!r} "
                f"in {shown} or in Studio's response.",
                file=sys.stderr,
            )
            return 2
        except RunError as exc:
            print(f"\nThe example did not finish: {exc}", file=sys.stderr)
            if "unavailable offline" in str(exc) or "Atlas setup" in str(exc):
                print(
                    "The RiboLoop model files are not set up in this data folder. "
                    "Follow steps 4 and 5 of docs/user/install.md.",
                    file=sys.stderr,
                )
            return 2
        write(
            out / "run.json",
            {
                **run,
                "example": args.example,
                "device": args.device,
                "test_double": args.test_double,
                "finished": datetime.now(UTC).isoformat(timespec="seconds"),
                "platform": platform.platform(),
            },
        )
        if args.update_expected:
            update_expected(args.example, spec, out, args.url)
            return 0

    checks = Checks(model_numbers=not args.test_double)
    try:
        summary(out)
        check(spec, out, checks)
    except (OSError, KeyError, TypeError, ValueError) as exc:
        print(
            f"\nCould not compare {out} with {shown}: {exc!r}. "
            "The reference or the results folder is incomplete.",
            file=sys.stderr,
        )
        return 2
    write(out / "comparison.json", checks.rows)
    width = max(len(row["check"]) for row in checks.rows)
    print(f"\n  Comparison with {shown}")
    for row in checks.rows:
        print(f"  {row['status']:<7} {row['check']:<{width}}  {row['detail']}")
    if args.test_double:
        print("  Test double: numbers that depend on the model were not compared.")
    verdict = "DIFFERS FROM" if checks.failed else "matches"
    print(f"\nResult: the {args.example} example {verdict} the expected output.")
    return 1 if checks.failed else 0


if __name__ == "__main__":
    sys.exit(main())
