# Workspace protocol details

Companion to [ADR 0003](../adr/0003-workspace-protocol.md). The rules and tables here are part of that decision: changing one changes the ADR. Section numbers refer to the ADR.

## What v1.0 does today (Context)

| Area | v1.0 | Consequence for v2.0 |
|---|---|---|
| Projects | A row in `workspace.sqlite3` in the Studio data directory: integer `id`, `name`. No folder, rename or delete. | An agent has no project directory. |
| Datasets | An import snapshots the records into that database. `source` is the absolute path of a path import or the file name of a text import; the desktop and the SDK send text. No route changes or deletes a dataset. Record IDs are any non-empty string, unique within a dataset. | Datasets are immutable, so a hash pins them; `bench.dataset_fingerprint` already computes one, independent of row order. |
| Experiments, artifacts | An experiment names a dataset and lists artifacts with `name`, `kind` and an absolute `path`. Probe training and comparisons write under `artifacts/<project id>/` in the data directory (kinds `probe`, `report-*`); `POST …/experiments` registers any existing file as kind `file`. | Artifact files can be anywhere and carry no hash. |
| Jobs | A separate `jobs.sqlite3`, one worker per service, integer IDs for the whole data directory, a nullable `project_id` that only training checks against the projects. A job keeps parameters, status, progress, a message, and a result or error; a failed worker leaves the last 2,000 characters of its error output. Only the runtime that submitted a job can cancel it. Several services can share one data directory and its queue. | Job IDs are not project-scoped; results live only in the queue; there are no logs. |
| Identifiers | Integer keys; the Tauri `scientific_request` command passes only named actions and numeric IDs. Models have IDs (`10M-Alpha`) and Hugging Face revisions; SAEs a name, a dictionary `revision` and a `backbone_revision`; features are integers. | No reference syntax; few versions. |
| Change notification | None. The desktop polls each queued or running job every 650 ms, reloads the project when a training or comparison job succeeds, and keeps the chosen project and dataset in `localStorage`. | No revision log. |
| Transport | Loopback FastAPI with a per-launch secret on every route except `/health`, written to the service record `run/service-PORT.json` whoever started the service. Uvicorn runs with `ws="none"`, and the secret check closes every WebSocket. The window never holds the secret; the Rust shell makes requests for it. | A change stream must be plain HTTP through the shell. The secret does not identify the person. |
| MCP | `isd-studio-mcp` (`isd-runtime mcp` in the desktop) over stdio, bound at launch to one project ID, an existing export directory and grants from `predict`, `interpret`, `train`, `export`. Tools: `capabilities`, `job_status`, `job_result`, `predict`, `interpret`, `train`, `export_result`; ungranted ones are absent. It authenticates by reading the service record. | A static allowlist; nothing can ask the person. |
| Types | The frontend's types in `science.ts` are hand-written and have drifted: `Experiment.dataset_id` is nullable there and `NOT NULL` in the database; `Row.target` allows numbers, the service returns text. | Three consumers need one schema. |

The v1 threat model ([local interfaces](../development/local-interfaces.md#service-secret-and-threat-model)) also applies: the secret keeps out programs that cannot read the person's files, not an agent that runs commands as the person. Codex and Claude Code can.

## Reference spelling and validity (section 1)

- **Canonical spelling.** Percent-encode, with uppercase hex, exactly the characters outside RFC 3986's unreserved set, and write a segment that is `.` or `..` as `%2E` or `%2E%2E`. UUIDs are lowercase. There is no Unicode normalization, since record IDs are arbitrary strings, and file paths keep their on-disk spelling. Studio stores and compares only canonical spellings.
- **Parsing.** Parsers never remove dot segments, so neither uses the WHATWG `URL` parser, which treats `.`, `..`, `%2e` and `%2e%2e` alike. Python and TypeScript each have one parser, and every case here is a shared test vector in `packages/workspace-protocol`.
- **Regions.** 1 ≤ start ≤ end ≤ the sequence length; one nucleotide is `35-35`.
- **Files.** A file reference must name a path inside the folder after symlinks are resolved and must contain no `..` segment; otherwise it is `invalid`.

## Mention forms (section 1; B08)

Forms are tried in this order. When a mention matches several resources, every match is returned and the person picks.

| Typed | Matches |
|---|---|
| `@Dataset-7`, `@Experiment-004`, `@Job-12`, `@Artifact-31` | A kind and integer ID. A `<Kind>-<digits>` name is reserved and can never be a label. |
| `@Figure-2`, `@Selected-Cluster` | A label. Any resource can carry one label, unique in the project (`workspace.label`). Labelling the current selection freezes it. |
| `@RNA-001`, `@RNA-001:35-52` | A record ID in the project's datasets, then a region of it, checked against the sequence length. A record ID that contains `:` (`@chr1:100-200`) matches both as an ID and as a region of `chr1`, and both are returned. Record IDs with spaces can be chosen only as chips. |
| `@analysis.py`, `@figures/fig2.svg` | A project-relative path, or a file name that is unique in the folder. |
| `@160M-Beta`, `@RiboLoop-Beta-160M` | An installed model, by v1 ID or by the plan's name, which is an alias. URIs always use the v1 ID. |
| `@SAE-Feature-14647` | A feature of the SAE in the focused view; otherwise the person picks the SAE. |
| `@Dataset` | The dataset of the focused view; otherwise the person picks one. |
| `@selection` | The current selection, frozen when the message is sent. |

## Migration of v1.0 projects (section 2)

Each project is built in a temporary folder beside its target and renamed into place, and its registry row is written last, so an interrupted migration is simply redone. Migration refuses to start while a v1 service runs on the same data directory (a live service record without v2's marker), because a job that finishes there would write tables v2 no longer reads. For each project it copies, never moves:

1. The folder is named after the project, with path separators, `:`, control and Windows-invalid characters replaced, Windows reserved names avoided and ` (<id>)` added on collision. `project.json` gets a new UUID, this installation and `legacy_id`.
2. Datasets and records go to `studio.sqlite3` with their IDs, and each dataset is also written to `data/<id>-<name>.csv` with the v1 columns. Its fingerprint is its version.
3. Experiments and artifacts keep their IDs. Files under `artifacts/<project id>/` are copied to `results/`, `comparison-*` folders with their structure, since their `report.md` links `figure.svg` relatively. Artifacts registered elsewhere stay in place, marked `external`, with their hash; missing or unreadable files are marked `missing` rather than failing the migration.
4. Each v1 job of the project gets a run holding its parameters and result. Jobs with no project, or naming a project that does not exist, stay in the queue without a run.
5. Revision 1, by Studio, records the migration.

What stays behind: the data-directory copies of probes and reports remain, and v1 job results keep pointing at them. v1's other tables are not changed, so v1.0 can still open the data directory. It will list projects created in v2.0, through the shared `projects` table, without datasets; it will not see v2.0 changes; and anything it creates after migration is never imported.

## Error codes and HTTP statuses (section 3)

| Result | Meaning | HTTP status |
|---|---|---|
| `applied` | the command took effect | 200; 201 when it created a resource |
| `pending_approval` | `authorize` asked; follow it with `workspace_command` or the stream | 202 |
| `replayed` | a retry of a known command ID | the status of the original result |
| `invalid` | bad arguments, unknown operation, an unpinned target, a reused ID with a different body, a reference outside the folder | 422 |
| `not_found` | a reference does not resolve in this project | 404 |
| `stale` | a pinned target's version differs from the current one | 409 |
| `gone` | a pinned version whose bytes are no longer kept, such as the source of `artifacts.restore` | 410 |
| `conflict` | a path or label is taken | 409 |
| `not_owner` | another service owns the project; the message names its port and process | 409 |
| `denied` | refused by policy, including `ask` on a v1 route or an external session | 403 |
| `expired` | a pending command whose session ended, or that a restart voided | reported on the stream and by `workspace_command` |
| `unavailable` | the service cannot act now (shutting down, unreadable files) | 503 |

## v1 routes as commands (section 3)

Every v1 write route becomes a command with a revision, a stream event and `authorize`. Its response keeps the v1 shape, and `ask` resolves to the policy's non-interactive answer.

| v1 route | Operation | Notes |
|---|---|---|
| `POST /workspace/projects` | `projects.create` | The folder is named after the project, under the default parent. |
| `POST /workspace/projects/{id}/datasets` | `datasets.import` | A `path` outside the folder is consequential; a `filename` and `text` body is not. |
| `POST /workspace/projects/{id}/experiments` | `experiments.create`, with `artifacts.register` for each file | A file outside the folder becomes an `external` artifact. |
| `POST /jobs` with `project_id` | `jobs.submit` | Refused with 409 `not_owner` on a service that does not own the project. |
| `POST /jobs` without `project_id` | none | Queued as in v1, with no run or revision. |
| `POST /jobs/{id}/cancel` | `jobs.cancel` | |
| `POST /bench/splits`, `POST /bench/metrics`, `POST /predictions` | none | They compute and store nothing. |

## Viewers (section 6; D04)

| Detected by | Viewer | Rendering rule |
|---|---|---|
| `.py`, `.R`, `.js` | code editor | edits go through `artifacts.update` |
| `.csv`, `.tsv`, `.parquet` | data table | paged through the service; read in a subprocess with limits |
| `.md` | research document | no raw HTML and no remote images; `isd://` links become chips |
| `.png`, `.svg`, `.pdf` | figure viewer | SVG as an image, never inline in the page; PDF with scripting off |
| `.vl.json`, `.vg.json`, `.plotly.json`, or a JSON `$schema` | interactive plot | Studio's renderer, data from the file only; no `url` data |
| `.fa`, `.fasta`, `.fna` | sequence viewer | |
| `.pdb`, `.cif`, `.mmcif` | structure viewer | |
| `.npy`, `.npz`, `.safetensors` | numerical inspector | header, shape, dtype and statistics only, in a subprocess with memory and time limits; never unpickled |
| `.html` | sandboxed custom view | a frame from a separate custom-protocol origin with its own CSP (`default-src 'none'`, inline scripts only, `connect-src 'none'`), `sandbox="allow-scripts"` only, no Tauri IPC or network |
| `.ipynb` | notebook viewer (P1) | outputs rendered as the types above |
| anything else | file details | |

## MCP tools (section 9; C03)

| MCP tool | Operations | v1 tool it replaces |
|---|---|---|
| `workspace_describe` | project, grants, protocol version | `capabilities` |
| `workspace_resolve`, `workspace_get`, `workspace_list` | read | |
| `workspace_state`, `workspace_changes` | read state and revisions | |
| `workspace_open`, `workspace_close`, `workspace_focus`, `workspace_highlight`, `workspace_select`, `workspace_label` | view, bounded as in section 5; write | |
| `workspace_command` | status of a pending command | |
| `artifacts_register`, `artifacts_create`, `artifacts_update`, `artifacts_restore`, `artifacts_remove` | write, consequential | |
| `artifacts_export` | consequential | `export_result` |
| `artifacts_provenance`, `artifacts_record_evidence` | read a run, add session notes | |
| `datasets_import` | write; consequential when the source is outside the folder | |
| `experiments_create` | write | |
| `jobs_submit` | consequential | `predict`, `interpret`, `train` |
| `jobs_status`, `jobs_result`, `jobs_logs`, `jobs_list` | read | `job_status`, `job_result` |
| `jobs_cancel` | write | none; v1 MCP cannot cancel |

## What C02 should build first

1. The protocol models in `isd_workspace_protocol` (`ResourceRef` and its parser with the shared test vectors, `WorkspaceState`, `Command`, `Result`, `Revision`, and v1's resource shapes), the JSON Schema export, the TypeScript generation and the CI drift check. The browser fixture typed against the generated types.
2. The package `src/isd_studio/workspace/` with v1's module moved into it. The registry (installation ID, integer high-water mark), `.isd/project.json`, the owner lock, the project store in WAL mode with replacement detection, folder identity (copies, restores, lineage), `projects.open`, `.locate` and `.forget`. Lazy migration of v1 projects, with the v1 routes served from the new store as commands, and job results kept in runs.
3. The read operations (`resolve`, `get`, `list`, `state`), the revision log, the `changes` and `state_after` long-polls and the SSE endpoint with heartbeats, with the shell's stream relay. The only writes are migration, the view operations and the `projects.*` registrations.
4. The desktop secret and the mapping from credentials to actors; session tokens minted by the service; the read-only `workspace_*` MCP tools in v2 mode.

Write operations (C04), the watcher (C06) and snapshots (C07) come after.
