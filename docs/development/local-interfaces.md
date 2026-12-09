# Local REST, Python SDK and CLI

All three entry points submit the same operations to the same FastAPI service. Jobs, project datasets and saved artifacts are kept in the Studio data directory across service restarts. Job IDs belong to that directory.

## Start or connect

From a checkout, install the application and CLI with `uv sync --locked --extra runtime --extra cli`. Use `uv run isd-studio` wherever the examples say `isd-studio`. For a supplied wheel, use `pip install 'isd-studio[cli,runtime] @ file:///absolute/path/to/package.whl'` in a Python 3.11+ environment. The Python SDK itself uses the standard library.

Start `isd-studio serve --port 8765` and use `http://127.0.0.1:8765` in another terminal. To connect to the native desktop, set `ISD_STUDIO_PORT=8765` in its launch environment and run the installed desktop executable. Start one owner per port. The desktop chooses an ephemeral port when the variable is unset. `ISD_STUDIO_DATA_DIR` selects the same persistent workspace used by the desktop. Both servers bind only to loopback and refuse requests that a browser marks as coming from another website. They do not authenticate local programs: any process on this computer can call them, so do not run the service on a shared multi-user machine.

Use `isd-studio operations` or `GET /operations` to list registered operations. Use `isd-studio models` and `isd-studio atlas` to check actual local resource availability and see the opt-in setup commands. Acquire the 10M Alpha checkpoint, seed-44 ncRNA head, and the 10M16X Final SAE with its pinned backbone for the examples below. [Models](model-resources.md) · [Atlas](atlas.md)

## Prepare example inputs

In an empty working directory, create a project and import a small labeled CSV. Here the labels distinguish short and long inputs solely to exercise a training call.

```sh
cat > probe.csv <<'CSV'
id,sequence,target,split
a,ACGU,short,train
b,CCGGAUUGGCAA,long,train
c,AGUC,short,validation
d,GUCAUACCUUAG,long,validation
e,GGAA,short,test
f,UGCAUUGGCACU,long,test
CSV
export PROJECT=$(isd-studio create-project "Interface example" | python -c 'import json,sys; print(json.load(sys.stdin)["id"])')
export DATASET=$(isd-studio import-dataset "$PROJECT" probe.csv --target-column target --split-column split | python -c 'import json,sys; print(json.load(sys.stdin)["id"])')
```

Generate the three request bodies. The yeast tRNA-Phe example has 76 nucleotides.

```python
import json, os
from pathlib import Path

sequence = (
    "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"
)
project = int(os.environ["PROJECT"])
inputs = {
    "predict": (
        "models.predict",
        {
            "model": "10M-Alpha",
            "workflow": "rna_classification",
            "seed": 44,
            "records": [{"id": "yeast-trna", "sequence": sequence}],
        },
    ),
    "interpret": (
        "atlas.inspect",
        {
            "sae": "RiboLoop-SAE-10M16X-Final",
            "feature": 296,
            "sequence": sequence,
            "stages": [1, 6, 12],
        },
    ),
    "train": (
        "models.train_probe",
        {
            "dataset_id": int(os.environ["DATASET"]),
            "task": "classification",
            "architecture": "linear",
            "split": {"strategy": "predefined", "seed": 42},
            "epochs": 5,
        },
    ),
}
for action, (operation, parameters) in inputs.items():
    Path(f"{action}.json").write_text(json.dumps(parameters))
    Path(f"{action}-job.json").write_text(
        json.dumps(
            {
                "operation": operation,
                "project_id": project,
                "parameters": parameters,
                "device": "cpu",
            }
        )
    )
```

## REST

```sh
URL=http://127.0.0.1:8765
for action in predict interpret train; do
  curl --fail-with-body -H 'Content-Type: application/json' --data-binary "@$action-job.json" "$URL/jobs"
done
```

Each response contains a job ID. Replace `ID` with one of them in `GET /jobs/ID`. Its status advances from queued to running to succeeded, failed or cancelled. A successful row contains `result`; a failed row contains `error`. Cancel with `POST /jobs/ID/cancel`. The training result includes an `artifact_id`; `GET /bench/projects/PROJECT/probes/ARTIFACT` returns its portable head. The running service also provides interactive REST documentation at `/docs`.

## Python

```python
import json, os
from pathlib import Path
from isd_studio.client import StudioClient

studio = StudioClient("http://127.0.0.1:8765")
project = int(os.environ["PROJECT"])
for action, submit in [
    ("predict", studio.predict),
    ("interpret", studio.interpret),
    ("train", studio.train),
]:
    params = json.loads(Path(f"{action}.json").read_text())
    job = submit(params, project_id=project, device="cpu")
    print(job["id"], studio.wait(job["id"])["status"])
    studio.export(job["id"], f"{action}-result.json")
```

`studio.result(id)` raises `StudioError` when the job has no successful result. A timeout from `wait` leaves the job running; poll it again by ID. Use `studio.records(project_id, dataset_id)` for stored sequences and `studio.apply_probe(project_id, artifact_id, records)` to reuse a saved head.

## CLI

```sh
for action in predict interpret train; do
  isd-studio --url "$URL" "$action" "$action.json" --project "$PROJECT" --device cpu
done
isd-studio jobs --project "$PROJECT"
```

For a returned ID, use `isd-studio job ID`, `isd-studio wait ID`, then `isd-studio result ID --output result.json`. `isd-studio probe PROJECT ARTIFACT` prints a saved head. `submit OPERATION parameters.json` also supports registered jobs such as embedding or applying a probe. The report workflow uses `download-report PROJECT ARTIFACT FILE` to retrieve a report artifact when the running service supports it.

To check an unavailable capability, try `isd-studio submit unknown.operation predict.json --device cpu`. The server returns HTTP 422 and the CLI exits unsuccessfully. A registered operation whose optional resources are absent instead yields a failed job with setup guidance. The CLI, SDK and REST calls use the same rules.
