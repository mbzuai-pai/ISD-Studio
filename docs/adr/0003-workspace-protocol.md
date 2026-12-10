# ADR 0003: Shared workspace protocol

- **Status:** Proposed
- **Date:** 2026-12-10
- **Issue:** C01 (M0)
- **Related:** [ADR 0002](0002-agent-adapter-interface.md) (agent sessions, events, approvals); [v2.0 plan](../development/v2.0-plan.md), sections 7.2 to 7.4, 8, 10 and 11

## Context

In v2.0 a person and agent sessions work in the same project. Both must see the same resources, call them by the same names and change them through validated operations (plan, 7.4). Agents also use their own tools on files, which Studio does not mediate (plan, 2 and 6). This document defines resource references and workspace operations; ADR 0002 treats both as opaque.

What v1.0 does today:

| Area | v1.0 | Consequence for v2.0 |
|---|---|---|
| Projects | A row in `workspace.sqlite3` in the Studio data directory: integer `id`, `name`. No folder, rename or delete. | An agent has no project directory. |
| Datasets | An import snapshots the records into that database. `source` is the absolute path of a path import or the file name of a text import; the desktop always sends text. No route changes or deletes a dataset. Record IDs are any non-empty string, unique within a dataset. | Datasets are immutable, so a hash pins them; `bench.dataset_fingerprint` already computes one, independent of row order. |
| Experiments, artifacts | An experiment names a dataset and lists artifacts with `name`, `kind` and an absolute `path`. Probe training and comparisons write under `artifacts/<project id>/` in the data directory (kinds `probe`, `report-*`); `POST …/experiments` registers any existing file as kind `file`. | Artifact files can be anywhere and carry no hash. |
| Jobs | A separate `jobs.sqlite3`, one worker, integer IDs for the whole data directory, nullable `project_id`. A job keeps parameters, status, progress, a message, and a result or error; a failed worker leaves the last 2,000 characters of its error output. Only the runtime that submitted a job can cancel it. | Job IDs are not project-scoped; there are no logs. |
| Identifiers | Integer keys; the Tauri `scientific_request` command passes only named actions and numeric IDs. Models have IDs (`10M-Alpha`) and Hugging Face revisions; SAEs a name, a dictionary `revision` and a `backbone_revision`; features are integers. | No reference syntax; few versions. |
| Change notification | None. The desktop polls each queued or running job every 650 ms, reloads the project when a training or comparison job succeeds, and keeps the chosen project and dataset in `localStorage`. | No revision log. |
| Transport | Loopback FastAPI with a per-launch secret on every route except `/health`. Uvicorn runs with `ws="none"`, and the secret check closes every WebSocket. The window never holds the secret; the Rust shell makes requests for it. | A change stream must be plain HTTP through the shell. |
| MCP | `isd-studio-mcp` over stdio, bound at launch to one project ID, an existing export directory and grants from `predict`, `interpret`, `train`, `export`. Tools: `capabilities`, `job_status`, `job_result`, `predict`, `interpret`, `train`, `export_result`; ungranted ones are absent. | A static allowlist; nothing can ask the person. |
| Types | The frontend's types in `science.ts` are hand-written and have drifted: `Experiment.dataset_id` is nullable there and `NOT NULL` in the database; `Row.target` allows numbers, the service returns text. | Three consumers need one schema. |

The v1 threat model ([local interfaces](../development/local-interfaces.md#service-secret-and-threat-model)) also applies: the secret keeps out programs that cannot read the person's files, not an agent that runs commands as the person. Codex and Claude Code can.

## Decision

### 1. Resources and references

A reference is a URI. With an authority, the `isd` scheme names a resource in a project; without one, a resource installed in the Studio data directory and shared by all projects.

```text
isd://<project uuid>/<kind>/<id>[/<kind>/<id>…][?v=<version>]   project resource
isd:<kind>/<id>[/<kind>/<id>][?v=<version>]                      installation resource
```

| Kind | ID | Version (`v`) | Example |
|---|---|---|---|
| project | UUID, as the authority | `r<N>`, the project revision | `isd://6f1e…/?v=r41` |
| dataset | integer, v1 ID kept | `sha256:` fingerprint of its records | `isd://6f1e…/dataset/7?v=sha256:5f1a…` |
| record | record ID, percent-encoded | the dataset's | `…/dataset/7/record/RNA-001` |
| region | `<start>-<end>`, 1-based, inclusive, on the stored sequence | the dataset's | `…/dataset/7/record/RNA-001/region/35-52` |
| file | path relative to the project folder, `/`-separated | `sha256:` of the bytes | `…/file/analysis/umap.py?v=sha256:9c0d…` |
| artifact | integer, v1 ID kept | `sha256:` of its file | `…/artifact/31?v=sha256:9c0d…` |
| experiment | integer, v1 ID kept | `r<N>` | `…/experiment/4?v=r40` |
| job | integer queue ID in this data directory | none; a finished job does not change | `…/job/12` |
| run | ULID | none; immutable | `…/run/01JF3…` |
| selection | ULID, or `current` | none; a frozen selection does not change | `…/selection/01JF4…` |
| model | v1 model ID | Hugging Face revision | `isd:model/10M-Alpha?v=<commit>` |
| sae, feature | SAE name, feature index | dictionary revision | `isd:sae/RiboLoop-SAE-10M16X-Final/feature/296?v=<revision>` |

- The URI is the identity. On the wire a reference is `{"uri": "…", "label": "RNA-001:35-52"}`, the label being display text. Python and TypeScript each have one parser, tested against shared vectors in `packages/workspace-protocol`.
- Without `v` a reference means the latest version. Whatever Studio stores (a sent message, a revision, a provenance record) it pins. A pinned reference whose version is no longer current resolves with `"stale": true` and the current version; whether the old bytes still exist is for C07 (snapshots).
- Regions are 1-based and inclusive because people type them: `35-52` is 18 nucleotides. Code converts to 0-based, half-open ranges.
- A figure is an artifact with a label, not a kind. A job is an entry in this installation's queue; a run is the portable record of a computation, kept in the project folder (section 6). Every job has a run.

**@ mentions.** A mention is text; resolving it gives a pinned reference. The composer resolves while the person types (`workspace.resolve`), shows a chip, and sends the pinned reference with the message. When a mention matches several resources the person picks; Studio never chooses silently, and `workspace.resolve` returns every candidate to an agent.

| Typed | Matches, in this order |
|---|---|
| `@Figure-2`, `@Selected-Cluster` | A label. Any resource can carry one label, unique in the project (`workspace.label`). Labelling the current selection freezes it. |
| `@Dataset-7`, `@Experiment-004`, `@Job-12`, `@Artifact-31` | A kind and integer ID. |
| `@RNA-001`, `@RNA-001:35-52` | A record ID in the project's datasets, then a region of it, checked against the sequence length. |
| `@analysis.py`, `@figures/fig2.svg` | A project-relative path, or a file name that is unique in the folder. |
| `@10M-Alpha` | An installed model ID. The plan's `@RiboLoop-Beta-160M` needs an alias: v1 calls that model `160M-Beta`. |
| `@SAE-Feature-14647` | A feature of the SAE in the focused view; otherwise the person picks the SAE. |
| `@selection` | The current selection, frozen when the message is sent. |

Agents write references in replies as Markdown links, `[RNA-001:35-52](isd://…)`. The agent panel renders them as chips that open and highlight the resource.

### 2. Project folder

A v2.0 project is a folder the person chooses. Only the service writes `.isd/`; the person and agents own the rest.

```text
<project folder>/
├── .isd/                 Studio metadata: agents may read it, never write it
│   ├── project.json      UUID, name, format version, legacy_id
│   ├── studio.sqlite3    datasets and records, experiments, artifacts, labels, selections,
│   │                     workspace state, revision log, command results
│   ├── runs/<run id>/    run.json and logs
│   └── snapshots/        reserved for C07
├── data/                 imported files, copied unchanged
├── results/              outputs of Studio jobs (probes, reports)
└── …                     whatever the person or an agent creates
```

Dataset records stay a snapshot in `studio.sqlite3`, as in v1, and the snapshot is authoritative; the copy in `data/` is there for native tools. The Studio data directory keeps what all projects share: models, Atlas, the job queue `jobs.sqlite3`, service records, and `workspace.sqlite3` as the project registry. v1's `projects` table there keeps issuing the integer IDs that v1 clients use, and a new table maps each to a UUID and a folder.

While a project is open the service holds an exclusive lock on its `.isd/`; a second service opens it read-only. Agents are kept out of `.isd/` by the filesystem policy (F03), not by the protocol.

**v1.0 projects.** On first launch v2.0 lists the v1 projects and asks once for a parent folder (default `ISD Studio Projects` in the home folder). For each project it copies, never moves:

1. The `projects` row becomes `.isd/project.json` with a new UUID and `legacy_id`. The integer ID stays valid everywhere.
2. Datasets and records go to `studio.sqlite3` with their IDs, and each dataset is written to `data/` as CSV with the v1 columns. Its fingerprint becomes its version.
3. Experiments and artifacts go to `studio.sqlite3` with their IDs. Files under `artifacts/<project id>/` in the data directory are copied to `results/`. Artifacts registered at other paths stay where they are, marked `external`, with their hash at migration.
4. Jobs stay in `jobs.sqlite3`. A run record is written for each v1 job from its parameters and result.
5. Revision 1, by Studio, records the migration.

The v1 tables are left untouched, so v1.0 can still open the data directory, without the changes made in v2.0. The v1 REST routes, SDK, CLI and `--project-id` keep working through the registry, with the same response shapes; fields may be added, none removed.

### 3. Operations

Every change to state that Studio holds is a command. The service validates it, applies it in one transaction, appends one revision and returns a result. Commands go to `POST /workspace/projects/{project}/commands`, where `{project}` is the UUID or the v1 integer; reads also have GET routes.

```jsonc
// Command
{
  "protocol": 1,
  "id": "01JF5…",            // ULID chosen by the caller: the idempotency key
  "op": "artifacts.register",
  "base_rev": 41,            // the project revision the caller last read
  "expect": {"isd://6f1e…/file/fig2.svg": "sha256:9c0d…"},   // optional preconditions
  "args": {"file": "isd://6f1e…/file/fig2.svg", "label": "Figure-2", "open": true}
}
// Result
{
  "command": "01JF5…",
  "status": "applied",       // applied | rejected | pending_approval
  "rev": 42,
  "refs": [{"uri": "isd://6f1e…/artifact/31?v=sha256:9c0d…", "label": "Figure-2"}],
  "error": null              // {"code", "message", "current"} when rejected
}
```

A command does not name its actor; the service derives it from the credential. Requests from the desktop shell, and CLI or SDK calls with the per-launch secret, are the person's: `{"kind": "person"}`. An agent session's MCP server presents a session token obtained for it by the bridge, and its commands are `{"kind": "agent", "session": "<ADR 0002 session id>"}`. Studio's own work (finished jobs, the file watcher, migration) is `{"kind": "studio"}`.

| Operation | Changes | Checked against | Class |
|---|---|---|---|
| `workspace.resolve`, `.get`, `.list`, `.state`, `.changes` | nothing | | read |
| `workspace.open`, `.close`, `.focus`, `.select` | workspace state (section 5) | | view |
| `workspace.highlight` | nothing; sends a signal | | view |
| `workspace.label` | a resource's label | target revision | write |
| `artifacts.register` | new artifact for an existing file | `expect` hash | write |
| `artifacts.create` | new file and artifact | path must be free | write |
| `artifacts.update` | file content or artifact metadata | `expect` hash, target revision | write; consequential when it overwrites another actor's version |
| `artifacts.remove` | artifact archived; the file is deleted only if asked | target revision | consequential |
| `artifacts.export` | a copy outside the project folder | | consequential |
| `artifacts.record_evidence` | notes on an agent session's run (section 6) | | write |
| `datasets.import` | dataset, snapshot, copy in `data/` | | write; consequential when the source is outside the folder |
| `experiments.create` | experiment linking a dataset and artifacts (v1 `POST …/experiments`) | inputs' revisions | write |
| `jobs.submit` | job and run | v1 submission checks (`job_inputs.py`); inputs pinned | consequential, by operation |
| `jobs.cancel` | job status | | write |
| `projects.create`, `projects.rename` | registry, `project.json` | | write |

**Concurrency.** Each project has one revision counter. Each applied command adds one revision, and each resource records the revision of its last change. A command is rejected as `stale` only when a resource it reads or changes has changed after `base_rev`, or when an `expect` hash differs. A person relabelling a figure while an agent registers a table is therefore not a conflict. The service applies one project's commands one at a time, so no update is lost. A stale result carries the current versions and the revisions since `base_rev`; the caller reads again and sends a new command with a new ID. View operations and `jobs.cancel` ignore `base_rev`.

**Files changed outside commands.** Agents edit files with their own tools and people with their editors. The file watcher (C06) records each change as a `files.changed` revision by Studio, with the new hash; a change whose hash a command already recorded is not recorded twice. When ADR 0002's event stream reports a file change by an agent session at the same time, the revision names that session as `observed_actor`. This attribution is best effort and labelled as such.

**Retries.** The service keeps every command's result. A command whose ID it knows returns the stored result with `"replayed": true` and changes nothing; the same ID with a different body is `invalid`. A pending command returns its pending status until it is decided.

| Error code | Meaning | HTTP status, as v1 uses them |
|---|---|---|
| `invalid` | bad arguments, unknown operation, reused ID | 422 |
| `not_found` | a reference does not resolve in this project | 404 |
| `stale` | a target changed after `base_rev`, or an `expect` hash differs | 409 |
| `conflict` | a path or label is taken | 409 |
| `denied` | refused by policy | 403 |
| `unavailable` | the service cannot act now (shutting down, unreadable files) | 503 |

### 4. Change stream

| Channel | Contents | A late subscriber gets |
|---|---|---|
| Revisions | One event per revision: `rev`, time, actor, command ID, operation, changed references (pinned). Never file contents. | Every revision after the one it names. |
| State | The workspace state of section 5, with its own counter `state_rev`. | The current state only. |
| Signals | Highlights, job progress. | Nothing. |

The transport is Server-Sent Events: `GET /workspace/projects/{project}/events?after=<rev>`, with the secret or a session token. Each revision event has `id: <rev>`, so `Last-Event-ID` resumes a dropped stream. On connect the service replays the revisions after `after`, sends one `state` event, then streams. The desktop shell holds the stream and forwards events to the window as Tauri events, so the window still never sees a secret. Clients without SSE, such as the Python SDK and the MCP server, long-poll `GET …/changes?after=<rev>&wait=<seconds>`. The log holds references, not data, and is kept for the life of the project. A client that asks for revisions the service no longer has gets `reset` with the current revision and reads again.

Job status changes (queued, running, finished) are revisions and progress is a signal. This replaces the desktop's polling.

### 5. Selection and context

```jsonc
// WorkspaceState: one per open project
{
  "state_rev": 17,
  "focus": {"uri": "isd://6f1e…/artifact/31"},
  "open": [{"ref": {"uri": "…/artifact/31"}, "viewer": "figure"},
           {"ref": {"uri": "…/dataset/7"}, "viewer": "table"}],
  "selection": {
    "id": "current",
    "source": {"uri": "isd://6f1e…/artifact/33?v=sha256:…"},    // the view it was made in
    "items": [{"uri": "…/dataset/7/record/RNA-001/region/35-52"}], // records, regions, features, rows, points
    "shape": null,           // {"type": "range" | "rect" | "lasso", "axes": […], "coords": […]} in data
                             // coordinates, when the view cannot list items
    "summary": "18 nt of RNA-001 (35–52)",
    "actor": {"kind": "person"}
  }
}
```

The interface sets the selection when a gesture ends, not while dragging. It reaches an agent in two ways:

- **A snapshot with each message.** The agent panel attaches the project revision, `state_rev`, focus, open resources (pinned), the selection frozen as `selection/<ULID>`, and each resolved mention. Small values, such as a region's sequence or a few dozen records, are inlined; larger ones go by reference. ADR 0002 carries the snapshot as an opaque attachment; each adapter renders it for its provider.
- **Tools.** `workspace_state`, `workspace_get` and `workspace_changes` give an agent the current context during a turn, for example after the person changes the selection.

An agent selects and highlights with `workspace.select` and `workspace.highlight`; the interface shows who did it.

### 6. Artifacts and provenance

**Discovery and registration** are both kept, with different meanings. The watcher shows every file in the folder in the Asset Explorer, with the viewer its type selects. Registration (`artifacts.register`, `artifacts.create`) adds what the file cannot say: label, viewer override, description, the run and selection it came from, and whether to open it now. Studio jobs register their outputs; agents register what they want the person to see. So nothing an agent writes is invisible, and only registered files enter the history.

| Detected by | Viewer | Rendering rule |
|---|---|---|
| `.py`, `.R`, `.js` | code editor | edits go through `artifacts.update` |
| `.csv`, `.tsv`, `.parquet` | data table | paged through the service |
| `.md` | research document | no raw HTML; `isd://` links become chips |
| `.png`, `.svg`, `.pdf` | figure viewer | SVG as an image, never inline in the page |
| `.vl.json`, `.vg.json`, `.plotly.json`, or a JSON `$schema` | interactive plot | Studio's renderer, data from the file only |
| `.fa`, `.fasta`, `.fna` | sequence viewer | |
| `.pdb`, `.cif`, `.mmcif` | structure viewer | |
| `.npy`, `.npz`, `.safetensors` | numerical inspector | header, shape, dtype and statistics only; never unpickled |
| `.html` | sandboxed custom view | iframe without same origin, Tauri IPC or network |
| `.ipynb` | notebook viewer (P1) | outputs rendered as the types above |
| anything else | file details | |

**Provenance.** Every computation has a run record, `.isd/runs/<run id>/run.json`:

```jsonc
{
  "id": "01JF6…", "kind": "job",           // job | session
  "replayable": true,                       // true only for kind job
  "actor": {"kind": "agent", "session": "…"},
  "job": 12, "operation": "models.train_probe", "status": "succeeded",
  "started": "…", "finished": "…",
  "inputs":  [{"uri": "isd://6f1e…/dataset/7?v=sha256:5f1a…"}],
  "models":  [{"uri": "isd:model/10M-Alpha?v=<commit>", "runtime_revision": "…"}],
  "config":  {"parameters": {…}, "device": "cpu", "seed": 42, "studio": "2.0.0"},
  "code":    [{"uri": "…/file/analysis/probe.py?v=sha256:…"}],
  "logs":    ["stdout.txt", "stderr.txt"],
  "outputs": [{"uri": "…/artifact/31?v=sha256:…"}]
}
```

v1 job records already keep parameters and results with model revisions, and training results add the runtime revision, seed and dataset fingerprint. The run record turns these, and v1's absolute paths, into references. Logs are new: jobs write their worker output to the run folder.

**Free-form sessions.** An agent session that changes the project gets one run of kind `session` with `"replayable": false`. Studio fills it from what it observes: commands, exit codes and file changes from ADR 0002 events, Studio tools called, jobs submitted, references read, artifacts registered. The agent adds its own notes (claims, methods, caveats) with `artifacts.record_evidence`. The record lists what was observed and claims nothing more, and the interface calls it recorded evidence, not a pipeline. A script the agent wrote becomes reproducible when it runs as a job (D02), which gives it its own replayable run.

### 7. One schema, three consumers

The source of truth is a set of Pydantic models in `src/isd_studio/workspace/`. A build step exports their JSON Schema to `packages/workspace-protocol/schema/` and generates TypeScript types from that schema into `packages/workspace-protocol/src/`. Both outputs are committed; CI regenerates them and fails on any difference. The MCP tools take the same models as arguments, so their input schemas come from the same place. Generation runs one way: Python, then JSON Schema, then TypeScript.

Python is the source because the service validates every command, two of the three consumers are Python, and v1 request models are already Pydantic. The committed JSON Schema stays language-neutral for other bridges and clients. Every envelope carries `"protocol": 1`; within a major version changes are additive.

### 8. Permission hook points

Each operation has a class (section 3). Before a write or consequential command is applied the service calls one hook:

```text
authorize(command, actor, targets) -> allow | deny(reason) | ask(request)
```

`targets` lists each resource the command touches, with its current version and that version's actor. On `ask` the result is `pending_approval` with an approval ID. The request reaches the person as an ADR 0002 approval request when the actor is an agent, or as a dialog for the person's own consequential actions. Once it is decided, the service checks `base_rev` again, applies or rejects, and publishes the outcome on the change stream. An agent's tool call waits up to a time limit, then returns the pending status, which the agent follows with `workspace_command`. The policy itself is F02 and F04.

The v1 MCP grants become the first input to that policy. Started with v1 arguments, `isd-studio-mcp` behaves exactly as in v1.0: granted tools are allowed, the rest are absent and denied, and nothing asks, because an external MCP host has no Studio approval interface. Inside Studio a granted operation is pre-approved and an ungranted one asks.

A session token is scoped to one project, one actor and that session's grants, so giving it to an agent runtime grants nothing more. The per-launch secret is different: an agent that can read the data directory can read the service record and act as the person. Operation permissions hold only while the agent's own sandbox keeps it out of the data directory's `run` folder (F03).

### 9. MCP tools

Operations keep their dotted names. MCP tool names use `_` instead, because some providers' function names, OpenAI's among them, allow only letters, digits, `_` and `-` (open question 7).

| MCP tool | Operations | v1 tool it replaces |
|---|---|---|
| `workspace_describe` | project, grants, protocol version | `capabilities` |
| `workspace_resolve`, `workspace_get`, `workspace_list` | read | |
| `workspace_state`, `workspace_changes` | read state and revisions | |
| `workspace_open`, `workspace_highlight`, `workspace_select`, `workspace_label` | view, write | |
| `workspace_command` | status of a pending command | |
| `artifacts_register`, `artifacts_create`, `artifacts_update`, `artifacts_remove` | write, consequential | |
| `artifacts_export` | consequential | `export_result` |
| `artifacts_provenance`, `artifacts_record_evidence` | read a run, add session notes | |
| `jobs_submit` | consequential | `predict`, `interpret`, `train` |
| `jobs_status`, `jobs_result`, `jobs_logs`, `jobs_list` | read | `job_status`, `job_result` |
| `jobs_cancel` | write | none; v1 MCP cannot cancel |

C03 adds `models_*`, `atlas_*`, `bench_*` and `train_*` tools that submit through `jobs.submit`. The v1 tool names stay available, with v1 behaviour, when the server is started with v1 arguments. They are deprecated in v2.0 and removed no earlier than v3.0.

## Consequences

- Agents get a working directory, and copying a project folder copies the project, apart from job queue entries.
- Every v1 integer ID stays valid and references reuse them, so IDs in v1 job results still resolve.
- Studio state changes through one command path and one revision log, which C04 to C08 build on. Native tools change files too; the watcher records those changes but attributes them only loosely.
- The service keeps state per open project: a lock, a command queue and stream subscribers.
- v1.0 can still open its data directory but does not see v2.0 changes. Running both on one data directory at once is unsupported.
- SQLite in a project folder is at risk in cloud-synced or network folders, which v1's documentation already advises against for the data directory (open question 1).

**What C02 should build first:**

1. The protocol models in `src/isd_studio/workspace/` (`ResourceRef` and its parser, `WorkspaceState`, `Command`, `Result`, `Revision`), the JSON Schema export, the TypeScript generation and the CI drift check.
2. The registry, `.isd/project.json`, the project store and the migration of v1 projects, with the v1 routes served from the new store.
3. The read operations (`resolve`, `get`, `list`, `state`), the revision log, the `changes` long-poll and the SSE endpoint. The only writes are migration and the view operations.
4. The read-only `workspace_*` MCP tools behind session tokens.

Write operations (C04), the watcher (C06) and snapshots (C07) come after.

## Alternatives

| Alternative | Why not |
|---|---|
| Keep projects in the data directory and give agents an export directory, as v1's MCP server does | Agents need a folder to work in, and the person cannot see files outside the project. |
| Plain files in `.isd/`: a JSONL log as the source of truth, with a rebuildable index in the data directory | Easier to read, diff and sync, but needs replay and rebuilds. Worth revisiting if synced folders must work. |
| One optimistic lock per project | An agent's commands would fail whenever the person changed anything. |
| CRDTs (Yjs, Automerge) | v2.0 has no concurrent text editing; artifacts change as whole files. |
| Git as the revision log | People and agents use git in the folder for their own work; Studio should not own their repository. |
| WebSockets for the stream | v1 turns them off and refuses them at the secret check; SSE needs neither change. |
| Structured references without a URI | References must be pasted, logged and used as Markdown links. |
| Schema in TypeScript (zod) or hand-written JSON Schema | The validator and two of the three consumers are Python. |
| Selections as revisions | They change at gesture speed and matter only at their latest value, or frozen into a message. |

## Open questions

1. Should Studio refuse, or only warn about, project folders in cloud-synced locations, given SQLite in `.isd/`? On macOS the Documents folder is often synced.
2. Do 1-based inclusive regions suit every viewer? Attention maps and structures need two-dimensional or residue-set selections; `shape` holds them, but each viewer's coordinates are not yet defined.
3. Should migration copy artifact files registered outside the data directory into the folder instead of linking them?
4. Who mints session tokens, the shell or the service, and how does an agent runtime's MCP configuration receive one? To settle with ADR 0002 and F02.
5. One window per project in v2.0, or several, each with its own focus and selection?
6. Should a second service open a locked project read-only, or refuse it?
7. Do Codex and Claude Code accept dots in MCP tool names? If both do, tools could use the operation names unchanged. To check in A02 and A03.
8. How long are old file contents kept, so that a pinned reference can still be opened (C07)?
9. Which model names are primary in mentions: the plan's (`RiboLoop-Beta-160M`) or v1's (`160M-Beta`)?
