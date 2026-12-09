# Scripts and AI agents

The Python library, the command line, the REST API and the MCP server all talk to the same local service, as will the desktop app when it arrives with version 1.0. A job submitted from one appears in all the others, with the same project, ID and stored result. This page shows how to run the [Predict](tutorials/predict.md) example from each interface, and how to give an AI agent limited access through MCP.

!!! note "Added after version 0.5"
    The Python library, command line and MCP server are on the `main` branch but not yet in a released version of Studio. Names and options can still change before version 1.0.

## Install the interfaces

From the `ISD-Studio` folder, after [installation](install.md):

```sh
uv sync --locked --extra runtime --extra cli --extra mcp
```

`cli` adds the `isd-studio` command and `mcp` the MCP server. The Python library itself needs nothing beyond Studio.

## Start the service

The examples on this page connect to a service at `http://127.0.0.1:8765`. Start it in its own terminal and leave it running:

```sh
uv run --no-sync isd-studio serve --port 8765
```

Use the same `ISD_STUDIO_DATA_DIR` as during setup, if you set one. Run one service per data folder.

The service listens only on your own computer (the loopback address 127.0.0.1) and refuses requests that a web browser marks as coming from another website. Each time it starts, it creates a secret that every request must carry. The command line, the Python library and the MCP server find it for you when you run them under your own user account, with the same `ISD_STUDIO_DATA_DIR`. Web pages and other people's accounts on the computer cannot use the service. Programs that run under your account and can read your files can, so run only programs you trust.

## Command line

In a second terminal, in the same folder, list what the service can do:

```sh
uv run --no-sync isd-studio operations
```

```text
["atlas.inspect", "bench.compare", "models.apply_probe", "models.embed", "models.predict", "models.train_probe", "runtime.check_device"]
```

Predictions take their parameters from a JSON file. Save this as `predict.json`:

```json
{
  "model": "10M-Alpha",
  "workflow": "rna_classification",
  "seed": 44,
  "depth": 12,
  "records": [
    {"id": "yeast-tRNA-Phe", "sequence": "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"}
  ]
}
```

Then create a project, submit the job, wait for it and save its result. Every command prints JSON, so the shell can capture the IDs. The first line defines a small `json_id` helper that prints the `id` field (macOS and Linux shells):

```sh
json_id() { python3 -c 'import json, sys; print(json.load(sys.stdin)["id"])'; }
PROJECT=$(uv run --no-sync isd-studio create-project "CLI example" | json_id)
JOB=$(uv run --no-sync isd-studio predict predict.json --project "$PROJECT" --device cpu | json_id)
uv run --no-sync isd-studio wait "$JOB"
uv run --no-sync isd-studio result "$JOB" --output result.json
```

`result.json` has the same layout as the Predict example's result. Prediction parameters can also name a backbone `precision`; see [Backbone precision](tutorials/predict.md#backbone-precision). `interpret` works like `predict`, with the parameters shown in `examples/interpret/input.json`.

### Train a probe

Training needs a dataset in the project first. In the same terminal, import the [Train](tutorials/train.md) example's CSV with its target and partition columns, write the training parameters with the new dataset's ID, and submit the job. `train` always needs `--project`:

```sh
DATASET=$(uv run --no-sync isd-studio import-dataset "$PROJECT" examples/train/gc-content.csv --target-column gc_fraction --split-column split | json_id)
cat > train.json <<EOF
{
  "dataset_id": $DATASET,
  "name": "GC fraction, linear probe",
  "model": "10M-Alpha",
  "depth": 12,
  "task": "regression",
  "architecture": "linear",
  "split": {"strategy": "predefined", "seed": 42},
  "epochs": 50,
  "learning_rate": 0.01
}
EOF
JOB=$(uv run --no-sync isd-studio train train.json --project "$PROJECT" --device cpu | json_id)
uv run --no-sync isd-studio wait "$JOB"
uv run --no-sync isd-studio result "$JOB" --output probe-result.json
```

These are the Train example's settings, so `probe-result.json` matches that example's `result.json`. To check, print the selected epoch and the test metrics:

```sh
python3 -c 'import json; r = json.load(open("probe-result.json")); print(r["best_epoch"], r["metrics"])'
```

```text
29 {'mae': 0.109135537991333, 'rmse': 0.14870655417078124, 'r2': 0.7715024867590126, 'spearman': 0.9515151515151515}
```

The `split` object chooses how records are partitioned: `predefined` (the imported column, as here), `random`, `group` (records with the same imported group label stay together) or `similarity` (records whose aligned sequence identity is at least `similarity_threshold`, default 0.8, stay together). The similarity split aligns every pair of sequences and refuses datasets above a work limit, about 1,400 RNAs of mixed length up to 1,022 nt; its message gives the alternatives. In a training job's `split`, `"similarity_work_limit"` raises the limit for a longer run, which you can follow and cancel like any job; the split preview always keeps the default limit. If the threshold is close to the identity that unrelated RNAs of your lengths reach by chance, the split result says so in its `warnings`. The [held-out evaluation guide](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/bench-probes.md#similarity-split) has the details.

The saved probe is an artifact of the project; `isd-studio probe PROJECT ARTIFACT` prints it, with `ARTIFACT` from the result's `artifact_id`. The [Train tutorial](tutorials/train.md#compare-two-probes) shows how to compare two probes on the same test records.

### Predict the records of a dataset

`import-dataset` stores a FASTA, CSV or TSV file in a project. `project` lists the project's datasets with their IDs and record counts, `records` prints a dataset's records, and `--dataset` makes `predict` (or `submit`) use the ID and sequence of every record as the job's `records`; the parameters file then leaves `records` out. In the same terminal as above, with the Predict example's FASTA file:

```sh
DATASET=$(uv run --no-sync isd-studio import-dataset "$PROJECT" examples/predict/input.fasta | json_id)
uv run --no-sync isd-studio project "$PROJECT"
uv run --no-sync isd-studio records "$PROJECT" "$DATASET" --limit 2
echo '{"model": "10M-Alpha", "workflow": "rna_classification", "seed": 44, "depth": 12}' > classify.json
JOB=$(uv run --no-sync isd-studio predict classify.json --project "$PROJECT" --dataset "$DATASET" --device cpu | json_id)
uv run --no-sync isd-studio wait "$JOB"
uv run --no-sync isd-studio result "$JOB" --output classes.json
```

Studio checks the records when the job is submitted: a sequence it cannot use, or one outside the workflow's length range, is refused at once with a message that names the record (see [Troubleshooting](troubleshooting.md#input-errors)).

### Other commands

`isd-studio jobs --project ID` lists a project's jobs, `isd-studio job ID` shows one, `isd-studio cancel ID` stops one, `isd-studio models` and `isd-studio atlas` show which model files are installed and the commands that set up missing ones, `isd-studio workflows --model 160M-Beta` and `isd-studio heads --model 160M-Beta` list a model's prediction workflows and released heads (also `studio.workflows()` and `studio.heads()` in Python), and `isd-studio --help` lists everything.

## Python

The `StudioClient` class wraps the same calls. This script runs the Predict example's input and prints each record's top class:

```python
from isd_studio.client import StudioClient

studio = StudioClient("http://127.0.0.1:8765")
project = studio.create_project("Agent example")["id"]
dataset = studio.import_dataset(project, "examples/predict/input.fasta")["id"]
records = [
    {"id": r["id"], "sequence": r["sequence"]} for r in studio.records(project, dataset)
]
job = studio.predict(
    {
        "model": "10M-Alpha",
        "workflow": "rna_classification",
        "seed": 44,
        "depth": 12,
        "records": records,
    },
    project_id=project,
    device="cpu",
)
print("job", job["id"], studio.wait(job["id"])["status"])
studio.export(job["id"], "classes.json")
for record in studio.result(job["id"])["records"]:
    top = record["output"]["scores"][0]
    print(record["id"], top["label"], round(top["probability"], 4))
```

Save it as `classify.py` and run `uv run --no-sync python classify.py`. `wait` raises `TimeoutError` after 10 minutes by default but leaves the job running; call it again with the same ID. `result` raises `StudioError` if the job failed or was cancelled. `studio.train(...)` and `studio.apply_probe(...)` cover the Train workflow.

## REST

Every request needs the service's secret in an `Authorization` header. `isd-studio auth-header` prints that header, and `curl -H @-` reads it from the pipe, so the secret never appears on a command line, where other accounts could see it. `--noproxy '*'` stops curl from passing the header to a proxy set in your environment, and the address `127.0.0.1`, not `localhost`, is where the service listens (`auth-header` accepts only that address). Jobs are submitted to `POST /jobs` with the operation, project, device and parameters:

```sh
uv run --no-sync isd-studio auth-header | curl -s --noproxy '*' -H @- "http://127.0.0.1:8765/operations"
uv run --no-sync isd-studio auth-header | curl -s --noproxy '*' -H @- -H 'Content-Type: application/json' -d '{"operation": "runtime.check_device", "device": "cpu", "parameters": {}}' "http://127.0.0.1:8765/jobs"
```

The response contains the job's `id`. Poll `GET /jobs/ID` until `status` is `succeeded`, `failed` or `cancelled`; a succeeded job has a `result`, a failed one an `error`. Put URLs in quotes: some shells treat `?` in an unquoted URL as a wildcard. Without the header, or with an old one, every route except `GET /health` answers `401`. The secret changes each time the service starts, and it stops working when the service stops.

Every route and schema is described in OpenAPI format at `/openapi.json`:

```sh
uv run --no-sync isd-studio auth-header | curl -s --noproxy '*' -H @- "http://127.0.0.1:8765/openapi.json" > openapi.json
```

## MCP for AI agents

The [Model Context Protocol](https://modelcontextprotocol.io/) (MCP) lets an AI agent call tools. Studio's MCP server gives an agent a fixed set of scientific tools in **one project**, with only the operations you grant. It runs as a subprocess of the agent's host program and talks to it over standard input and output.

1. Create a project for the agent, and note its `id`:

    ```sh
    uv run --no-sync isd-studio create-project "Agent experiment"
    ```

2. Create an empty folder where the agent may save results, for example `agent-exports`.

3. Add the server to your MCP host's configuration. Use absolute paths; on Windows the program is in `.venv\Scripts`.

    ```json
    {
      "mcpServers": {
        "isd-studio": {
          "command": "/absolute/path/to/ISD-Studio/.venv/bin/isd-studio-mcp",
          "args": [
            "--url", "http://127.0.0.1:8765",
            "--project-id", "1",
            "--workspace", "/absolute/path/to/agent-exports",
            "--allow", "predict",
            "--allow", "export"
          ]
        }
      }
    }
    ```

Each `--allow` grants one permission. Restart the MCP server after changing them. If you started the service with `ISD_STUDIO_DATA_DIR`, add `"env": {"ISD_STUDIO_DATA_DIR": "/absolute/path/to/data"}` to the server's entry, so that it finds the service's secret.

| Tool | Available when | What it does |
| --- | --- | --- |
| `capabilities` | always | Lists the project, the granted operations and whether export is allowed. |
| `job_status`, `job_result` | always | Read Predict, Interpret and Train jobs of this project, including earlier ones. |
| `predict`, `interpret`, `train` | `--allow predict`, `--allow interpret`, `--allow train` | Submit that job in this project. The agent then polls `job_status`. |
| `export_result` | `--allow export` | Write a job result as a new JSON file directly inside the export folder. Subfolders, `..`, absolute paths, existing files and links are refused. |

With no `--allow`, the agent can only read results in its project. Train uses datasets already imported into the project: import them yourself first.

We tested this configuration with the official MCP Python client. With `--allow predict --allow export` the server offered exactly `capabilities`, `export_result`, `job_result`, `job_status` and `predict`. A prediction of yeast tRNA-Phe returned tRNA with probability 0.9999953508377075, identical to the command line. A call to `train` failed with `Unknown tool: train`, and an export named `../outside.json` was refused.

!!! warning "What the grants do not restrict"
    The MCP server never gives the agent the service's secret, so an agent whose only tools are these, or these and web requests, cannot reach other projects. An agent that can also run commands, run code or read your files can read the secret as any program running as you can, and reach every project directly. Do not give such tools to an agent whose access to Studio must stay within these grants.

The MCP server has no tool for reading files, running commands, installing model files or calling arbitrary REST routes. Its developer guide has a complete Python example: [MCP server](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/mcp.md).
