# Local REST, Python SDK and CLI

All three entry points submit the same operations to the same FastAPI service. Jobs, project datasets and saved artifacts are kept in the Studio data directory across service restarts. Job IDs belong to that directory.

## Start or connect

From a checkout, install the application and CLI with `uv sync --locked --extra runtime --extra cli`. Use `uv run isd-studio` wherever the examples say `isd-studio`. For a supplied wheel, use `pip install 'isd-studio[cli,runtime] @ file:///absolute/path/to/package.whl'` in a Python 3.11+ environment. The Python SDK itself uses the standard library.

Start `isd-studio serve --port 8765` and use `http://127.0.0.1:8765` in another terminal. To connect to the native desktop, set `ISD_STUDIO_PORT=8765` in its launch environment and run the installed desktop executable. Start one owner per port. The desktop chooses an ephemeral port when the variable is unset. `ISD_STUDIO_DATA_DIR` selects the same persistent workspace used by the desktop; clients started with the same value find the service's secret (below). Both servers bind only to loopback, require a per-launch secret on every route except `GET /health`, and refuse requests that a browser marks as coming from another website.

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

Every request carries the service's `Authorization` header. `isd-studio auth-header` prints it for the service at `--url`; curl reads it from the pipe with `-H @-`, so the secret never appears on a command line. `--noproxy '*'` keeps curl from sending the header to a proxy named in the environment, and the URL uses `127.0.0.1`, where the service listens, because `localhost` can resolve to another address; `auth-header` refuses any other host.

```sh
URL=http://127.0.0.1:8765
for action in predict interpret train; do
  isd-studio --url "$URL" auth-header | curl --fail-with-body --noproxy '*' -H @- -H 'Content-Type: application/json' --data-binary "@$action-job.json" "$URL/jobs"
done
```

Each response contains a job ID. Replace `ID` with one of them in `GET /jobs/ID`. Its status advances from queued to running to succeeded, failed or cancelled. A successful row contains `result`; a failed row contains `error`. Cancel with `POST /jobs/ID/cancel`. The training result includes an `artifact_id`; `GET /bench/projects/PROJECT/probes/ARTIFACT` returns its portable head. `GET /openapi.json` describes every route and schema; it needs the header like every other route.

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

To check an unavailable capability, try `isd-studio submit unknown.operation predict.json --device cpu`. The server returns HTTP 422 and the CLI exits unsuccessfully. A body that does not fit a route's schema is refused with 422 too, and each entry of its `detail` has `type`, `loc` and `msg`, never the value that was sent. Parameters, record IDs, sequences and length limits are checked when a job is submitted (`src/isd_studio/job_inputs.py`), with the checks the job itself makes before it loads a model; a request that fails them is refused with HTTP 422 and no job is created. A registered operation whose optional resources are absent instead yields a failed job whose error ends with the terminal commands that set them up. The CLI, SDK, MCP and REST calls use the same rules and the same messages.

`isd-studio project PROJECT` lists a project's datasets, `isd-studio records PROJECT DATASET` prints a dataset's records, and `--dataset DATASET` on `predict` or `submit` fills the parameters' `records` with the ID and sequence of every record of that dataset (it needs `--project`).

## Service secret and threat model

Each launch of the service has its own secret: 32 bytes from the operating system's secure random source, created by the process that starts the service. The desktop app creates it and sends it to the service over the service's standard input; `isd-studio serve` creates it in its own process. Every request except `GET /health` must carry it as `Authorization: Bearer SECRET`. A request without it, with a malformed one or with a wrong one receives the same `401` answer, whatever route or resource it names, so a refused caller learns nothing about the service's state. Its one fixed sentence tells the user of an older client that this service needs a client from this version on. The check wraps the whole application: a route added later is protected without further code, and `tests/test_service_secret.py` fails if any route other than `/health` answers without the secret. Requests that a browser marks as coming from another website are still refused with `403`, with or without the secret.

**Where the secret is kept.** In the memory of the service and of the program that started it, and in one record file per running service, `run/service-PORT.json` in the Studio data folder. The record holds the port, the service's process ID and the secret. The `run` folder and the record are created so that only your user account can open them before the secret is written: modes `0700` and `0600` on macOS and Linux, and on Windows an owner and a protected access-control list that grant access to your account only. The service reads the protection back after creating each one. If the data folder belongs to another account, or its file system cannot keep `run` or the record owner-only (some network and removable file systems cannot), or an existing `run` folder on Windows carries other permissions, the service refuses to start with a message that names the data folder; it never writes the record with weaker protection. The desktop app shows that message when it cannot start its service: the service writes it, on one line, where it would write its port. What protects the secret is the `run` folder, which must belong to you and be owner-only, checked through its open handle. The data folder around it matters less, so on macOS and Linux:

- a data folder that the service creates is created owner-only, whatever the umask;
- an existing data folder that belongs to another account, or that every account can change, is refused;
- an existing data folder that a group can change, such as one created under umask `002` on Ubuntu, is used, with a warning in the service log and in `GET /status` that names the folder and the group: members of that group cannot read the secret, but they can interfere with the service's files.

The record folder and record are created, checked and replaced through an open handle on the folder, so the folder that was checked is the one written to. Before it writes its own record, a service removes records whose process has stopped and temporary files that a crash left more than a minute ago. It removes a record only while it is still the same file (on macOS and Linux, the same inode) with the same content, and, for another service's record, only while that process is still gone, checked again just before the removal. One instant remains between that last check and the removal: if a service stops at the moment another starts on the same fixed port, the stopping service can remove the new record. This fails closed: clients of the new service then find no record and send nothing, and restarting the new service writes a new one. The service writes its record after it has bound its port, so a second service that cannot bind never replaces the first one's record, and it removes the record when it stops, on Ctrl+C or SIGTERM too. A service that is killed outright, or ended by a second signal (more than 0.3 seconds after the first) or because it had not stopped 8 seconds after it was asked to, leaves the record; the next start removes it. The secret is never passed as a command-line argument or an environment variable, and it is never written to logs, jobs, results, exports or provenance. The desktop app keeps it in its native process and adds it to the requests it makes on behalf of its window; the window's code never receives it. Before it connects and before each request, the shell checks that the service it started is still running; when it is not, connecting starts a new service, which removes the old record, and requests are refused. The shell does not follow redirects, and a `401` makes it stop using that service, so a program that took the port after a crash never receives a second request. On Windows the service's listening socket is bound for exclusive use, so no other socket can share its port. A test reads the shell's source and fails if the secret is used anywhere except to create it, send it to the service and attach it to requests. The service's access log records only the client address, request line and status, and neither it nor the error log includes request headers.

**How clients find it.** The Python library (`StudioClient`), the command line and the MCP server read the record for the port in their URL, and refuse a record that is not private to your account. They read the record again for every request, ignore a record whose process has stopped (process IDs are reused, so a running process is not taken as proof), and before they send the secret they ask the program on that port to prove that it knows it, on the same connection that then carries the request: `GET /health` with a random challenge of 32 to 128 lowercase hexadecimal characters in the `X-ISD-Studio-Challenge` header is answered with `HMAC-SHA256(secret, b"isd-studio service proof v1\x00" + challenge)` in hexadecimal. The connection is never reopened between the proof and the request, and an answer longer than 4 KiB is refused. A record left behind by a service that stopped abruptly is therefore never sent to another program that has taken the port since; the client reports that the recorded service is not running. Every failure of this check refuses: an answer without a proof, a malformed or wrong proof, an error status, a redirect or a timeout. There is no fallback for services that do not answer the challenge. Clients never follow redirects. A long-lived client, such as an MCP server that outlives a service, therefore never sends a secret to a program that took the port after the service stopped, and it finds a restarted service by its new record. A client must use the same `ISD_STUDIO_DATA_DIR` as the service; when it finds no record for its port, its message names the data folder it looked in and how to point it at another, without contacting the port; MCP hosts usually start servers with a reduced environment, so name it in the host's configuration (see [MCP](mcp.md)).

**Programs that build their own requests.** `isd-studio auth-header` prints the header, after the same checks; `StudioClient(url).authorization()` returns its value. It prints only that line, to standard output. Pipe the header into the program that needs it, as with `curl -H @-` above, rather than pasting the secret on a command line, where other accounts on the computer can read it in the process list. Anyone who can read the header can use the service until it stops.

**What answers without the secret.** Only `GET /health`. It returns `{"status": "ok", "service": "isd-studio"}`, adds the proof described above when asked, and reveals nothing else: the proof is a keyed hash of the caller's own challenge and is not accepted as a credential. The process ID and Python version moved to `GET /status`, which needs the secret. The interactive `/docs` and `/redoc` pages are not served: a browser cannot attach the secret to a page it opens, and those pages load their scripts from a public CDN.

The secret protects the service from:

- other user accounts on the same computer;
- web pages and other content in a browser, which are also refused by the Origin check;
- programs that can open loopback connections but cannot read your files, such as sandboxed applications, or an AI agent whose only tools are HTTP requests or Studio's MCP tools;
- a program that takes the service's port after the service has stopped.

It does not protect against:

- programs running under your own account that can read your files or the memory of your processes, including an AI agent that can run commands, execute code or read files as you. Such a program can read the record or run `isd-studio auth-header`;
- administrators of the computer;
- a data folder that other accounts can change, or one on a shared, network or synchronised location. The service refuses folders that every account can change and warns about group-writable ones; members of such a group can interfere with the service's files but cannot read the secret. It cannot see every copy that a synchronisation or backup service makes. Keep `ISD_STUDIO_DATA_DIR`, when you set it, on a local disk in a folder that only you can modify.
- on Windows, other accounts that can change the data folder. There the `run` folder's owner and owner-only access list are checked through a handle, but the folder is then used by its path, and a data folder that other accounts can change is not detected. Such accounts could move or replace the `run` folder between the check and its use, which can disturb the service (a record not found, a start refused); they cannot read the secret, because every record file is created with, and read only after checking, an owner-only access list. The default data folder in your user profile is not writable by other accounts.

The record is useful only on the computer where the service runs, and only while that service runs: each launch has a new secret, and the record is removed when the service stops.

The service listens only on the loopback interface. The secret authenticates local callers; it does not encrypt traffic, and Studio offers no remote access.

## The API key for Claude

The person's own Anthropic API key, if they save one, is kept in the operating system's credential store and nowhere else ([ADR 0006](../adr/0006-credentials-permissions-and-session-tokens.md), sections 1 and 2). `GET /credentials` answers the store's state and, for the key, whether one is stored and since when; `PUT /credentials/anthropic-api-key` takes `{"value": "..."}` and `DELETE` removes it. No answer holds the key. A save or a removal that the store has not answered within a minute gets `409` with `"change": "pending"`: the store may still make it, so read the state again. Only the desktop window may call these routes: the SDK, the command line, the MCP server and `isd-studio serve` get `403`, and a service without a window uses `ANTHROPIC_API_KEY` from the environment it is started in. No system store is connected yet, so the state is `unavailable` and nothing can be saved.

With `ISD_STUDIO_CREDENTIAL_STORE=none` the service stores nothing; with any other value it does not start.
