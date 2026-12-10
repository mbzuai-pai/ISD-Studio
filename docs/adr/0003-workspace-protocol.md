# ADR 0003: Shared workspace protocol

- **Status:** Proposed
- **Date:** 2026-12-10
- **Issue:** C01 (M0)
- **Related:** [ADR 0002](0002-agent-adapter-interface.md) (agent sessions, events, approvals); [v2.0 plan](../development/v2.0-plan.md), sections 7.2 to 7.4, 8, 10 and 11
- **Details:** [Workspace protocol details](../design/workspace-protocol-details.md): v1.0 today, reference spelling, mention forms, migration steps, error codes, v1 routes as commands, viewers, MCP tools, and what C02 builds first. The rules and tables there are part of this decision.

## Context

In v2.0 a person and agent sessions work in the same project. Both must see the same resources, call them by the same names and change them through validated operations (plan, 7.4). Agents also use their own tools on files, which Studio does not mediate (plan, 2 and 6). This document defines resource references and workspace operations; ADR 0002 treats both as opaque.

What v1.0 does that shapes this decision (the details have the full table):

- Projects are integer rows in `workspace.sqlite3` in the Studio data directory, with no folder. Datasets are immutable snapshots there, which `bench.dataset_fingerprint` already hashes; artifacts are unhashed absolute paths anywhere on disk.
- Jobs live in a separate `jobs.sqlite3` that several services can share, with integer IDs for the whole data directory and a nullable `project_id`. Their results exist only there.
- Every client addresses resources by integer, and nothing announces changes: the desktop polls running jobs every 650 ms. WebSockets are off, and the window reaches the service only through the shell.
- The per-launch secret is written to the service record whoever started the service, so it identifies no one, and an agent that runs commands as the person can read it ([threat model](../development/local-interfaces.md#service-secret-and-threat-model)). v1's MCP grants are a static allowlist.
- The frontend's types are hand-written and have drifted from the service's.

## Decision

### 1. Resources and references

A reference is a URI. With an authority, the `isd` scheme names a resource in a project; without one, a resource installed in the Studio data directory and shared by all projects.

```text
isd://<project uuid>/<kind>/<id>[/<kind>/<id>…][?v=<version>]   project resource
isd:<kind>/<id>[/<kind>/<id>][?v=<version>]                      installation resource
```

| Kind | ID | Version (`v`) | Example |
|---|---|---|---|
| project | lowercase UUID, as the authority | `r<N>.<lineage>`, a project revision | `isd://6f1e…/?v=r41.k7m2q9xd` |
| dataset | integer | `sha256:` fingerprint of its records | `isd://6f1e…/dataset/7?v=sha256:5f1a…` |
| record | record ID | the dataset's | `…/dataset/7/record/RNA-001` |
| region | `<start>-<end>`, 1-based, inclusive, on the stored sequence | the dataset's | `…/dataset/7/record/RNA-001/region/35-52` |
| file | path relative to the project folder, as one segment (`/` written `%2F`) | `sha256:` of the bytes | `…/file/analysis%2Fumap.py?v=sha256:9c0d…` |
| row, point | a 1-based data row of a table file; a mark of a plot, by its row in the plot's data | the file's or artifact's | `…/file/scores.csv/row/17` |
| artifact | integer | content: `sha256:` of its file; metadata: `r<N>.<lineage>` | `…/artifact/31?v=sha256:9c0d…` |
| experiment | integer | `r<N>.<lineage>` | `…/experiment/4?v=r40.k7m2q9xd` |
| job | integer queue ID in this data directory | none | `…/job/12` |
| run | ULID | none; immutable | `…/run/01JF3…` |
| selection | ULID, or `current` | none; a frozen selection does not change | `…/selection/01JF4…` |
| mark | ULID: a selection by an actor other than the person (section 5) | none; a mark does not change | `…/mark/01JF7…` |
| model | v1 model ID | Hugging Face revision | `isd:model/160M-Beta?v=<commit>` |
| sae, feature | SAE name, feature index | dictionary revision | `isd:sae/RiboLoop-SAE-10M16X-Final/feature/296?v=<revision>` |

`residue` (structures) and `cell` (attention maps) are reserved for B09 and C05.

- **Identity.** A URI, so that a reference can be pasted, logged and used as a Markdown link; the URI is the identity. On the wire a reference is `{"uri": "…", "label": "RNA-001:35-52"}`, the label being display text. The details fix one canonical spelling and the validity rules (regions within the sequence, file paths inside the folder after symlinks). Python and TypeScript each have one parser, tested against shared vectors in `packages/workspace-protocol`; neither removes dot segments, so neither uses the WHATWG `URL` parser.
- **Regions** are 1-based and inclusive because people type them (`35-52` is 18 nucleotides); code converts them to 0-based, half-open ranges.
- **Versions.** `r<N>` is a revision of the project's log and `<lineage>`, 8 lowercase base32 characters, names that log. A new lineage starts whenever Studio finds that the folder was copied or `.isd/` restored (section 2), so a revision never names two states. `sha256:` pins content. An artifact has a content version and a metadata version, and the prefix says which a pin names. `absent` pins a path that must not exist yet.
- **Pinning.** Without `v` a reference means the latest version. Studio pins whatever it stores (sent messages, revisions, run records), and read operations return pinned references. A pin resolves as current, `stale` (the old bytes are still in the snapshot store, section 6) or `gone`.
- **Names.** URIs use v1 model IDs; the plan's names, such as `RiboLoop-Beta-160M`, are aliases for mentions. A figure is a labelled artifact. `job/<N>` names an entry in this installation's queue and resolves only when that job's `project_id` is this project's integer here, and otherwise through the job's run. A run is the provenance record of a computation, kept in the folder (section 6); every job in a project has one. (`docs/development/jobs.md` calls a job's record a run; that page is updated when job results move into runs.)

**@ mentions.** The composer resolves a mention while the person types (`workspace.resolve`), shows a chip and sends the pinned reference with the message. Kind-and-ID forms such as `@Experiment-004` match first and are reserved, so no label can take them. Every match of an ambiguous mention is returned and the person picks; Studio never picks silently. Agents cite references as Markdown links, `[RNA-001:35-52](isd://…)`, which the panel renders as chips that open and highlight the resource. The details list the forms in order.

### 2. Project folder and identity

A v2.0 project is a folder. Only the owning service writes `.isd/`; the person and agents own the rest.

```text
<project folder>/
├── .isd/                 Studio metadata: agents may read it, never write it
│   ├── .gitignore        "*", so git in the folder never commits, replaces or cleans it
│   ├── project.json      uuid, name, format version, installation, legacy_id, copied_from
│   ├── lock              held by the owning service with an OS advisory lock
│   ├── studio.sqlite3    WAL mode: datasets and records, experiments, artifacts, labels,
│   │                     selections, marks, workspace state, revision log and lineage, command
│   │                     results, the agent session index (agent_sessions)
│   ├── runs/<run id>/    run.json, result.json, logs; events.jsonl for an agent session
│   └── snapshots/        content-addressed copies of registered files (section 6)
├── data/                 imported files, copied unchanged once the parse succeeds
├── results/              outputs of Studio jobs
└── …                     whatever the person or an agent creates
```

Dataset records stay a snapshot in `studio.sqlite3`, as in v1, and the snapshot is authoritative; the copy in `data/` is there for native tools. The data directory keeps what all projects share: models, Atlas, the job queue `jobs.sqlite3` (now a queue only; results go to runs), service records, an installation ID, and `workspace.sqlite3` as the project registry.

**IDs.** v1's `projects` table keeps issuing the integer project IDs that v1 clients use, with a high-water mark so that an integer is never reused: the table has no `AUTOINCREMENT`, and a reused integer would inherit old jobs. A new registry table maps each integer to a UUID, a folder, a lineage and the last revision seen. Within a project, dataset, experiment and artifact IDs are unique and never reused, and migrated v1 IDs are kept. Every v1 consumer of those IDs is project-scoped, so uniqueness per project is enough.

**Ownership.** One service owns a project at a time by holding an OS advisory lock on `.isd/lock`, which the system releases when the process dies. SQLite's exclusive locking mode is not used, because it would stop others from reading. Other services may read the project and refuse writes with 409 naming the owner's port and process. `jobs.submit` is a write, so a project's jobs run in its owner and reach its revision stream. If the database is replaced behind the owner (a changed file identity, or a `PRAGMA data_version` change it did not make), the owner stops writing and reports the project read-only.

**Protection of `.isd/`.** `.isd/.gitignore` and the watcher's exclusion keep git and Studio's own tools away; replacement detection, the snapshot store and C07 recover from the rest. Per ADR 0002's survey, no stable setting of either runtime keeps all of an agent's tools out of part of its working directory, so until A02, A03 and F03 show otherwise for a runtime and platform, an agent can write `.isd/`.

**Folder identity.** When a folder is opened:

- if the registry maps its UUID to another existing folder, it is a copy: it gets a new UUID, `copied_from` and a new lineage;
- if its revision is behind the last one the registry saw for its lineage, `.isd/` was restored, and a new lineage starts;
- a `legacy_id` written by another installation is ignored, and this registry issues a new integer.

`projects.open` registers an existing folder, with or without `.isd/` (plan 19, step 3). `projects.locate` re-points a moved folder, and `projects.forget` drops a registration without touching the folder.

**v1.0 projects** are migrated lazily, the first time any client uses one, into the parent folder the person chose in the desktop or else `ISD Studio Projects` in the home folder, so headless `isd-studio serve`, the SDK and the CLI need no dialog. Migration copies and never moves, is atomic per project, and refuses to start while a v1 service runs on the same data directory. IDs are kept and each v1 job of the project gets a run. Files under `artifacts/<project id>/` are copied into `results/`; artifacts registered elsewhere stay in place as `external`, with their hash (migration step 3 in the details). v1's tables other than `projects` are left as they were, so v1.0 can still open the data directory but never sees v2.0 changes.

### 3. Operations

Every change to state Studio holds is a command, sent to `POST /workspace/projects/{project}/commands`, where `{project}` is the UUID or the integer. Reads also have GET routes.

```jsonc
// Command
{
  "protocol": 1,
  "id": "01JF5…",             // ULID chosen by the caller: the idempotency key
  "op": "artifacts.register",
  "targets": [{"uri": "isd://6f1e…/file/figures%2Ffig2.svg?v=sha256:9c0d…"}],  // pinned: the stale check
  "base_rev": 41,             // advisory: the latest revision the caller saw
  "args": {"label": "Figure-2", "open": true}
}
// Result
{
  "command": "01JF5…",
  "status": "applied",        // applied | rejected | pending_approval
  "rev": 42,
  "refs": [{"uri": "isd://6f1e…/artifact/31?v=sha256:9c0d…", "label": "Figure-2"}],
  "error": null               // {"code", "message", "current"} when rejected
}
```

| Operation | Changes | Class |
|---|---|---|
| `workspace.resolve`, `.get`, `.list`, `.state`, `.changes` | nothing | read |
| `workspace.open`, `.close`, `.focus`, `.select`, `.dismiss`, `.follow` | workspace state; bounded for actors other than the person (section 5) | view |
| `workspace.highlight` | nothing; sends a signal | view |
| `workspace.label` | a resource's label | write |
| `artifacts.register` | new artifact for an existing file | write |
| `artifacts.create` | new file (target pinned `absent`) and artifact | write |
| `artifacts.update` | file content or artifact metadata | write; consequential when it overwrites another actor's version |
| `artifacts.restore` | file content back to an earlier kept version, as a new version (section 6) | write; consequential when it overwrites another actor's version |
| `artifacts.remove` | artifact archived; the file is deleted only if asked | consequential |
| `artifacts.export` | a copy outside the project folder | consequential |
| `artifacts.record_evidence` | notes on an agent session's run (section 6) | write |
| `datasets.import` | dataset, snapshot, copy in `data/` | write; consequential when the source is outside the folder |
| `experiments.create` | experiment linking a dataset and artifacts | write |
| `jobs.submit` | job and run; v1 submission checks (`job_inputs.py`) still apply; file inputs pinned | consequential, by operation |
| `jobs.cancel` | job status | write |
| `projects.create`, `.open`, `.locate`, `.rename`, `.forget` | registry, `project.json` | write |

**Stale check.** A write or consequential command lists in `targets` every resource it changes or depends on, pinned: content by `sha256:`, state by `r<N>.<lineage>`, a new path by `absent`. At apply time the service computes each target's version itself (it hashes a file then, rather than trusting the watcher) and rejects the command as `stale` if any differs. An unpinned target is `invalid`. `base_rev` is advisory and only chooses which revisions a stale error lists. Read operations return pinned references, and the MCP server passes an agent's pins through unchanged and never fills them in, so an agent cannot overwrite what it has not read. A person relabelling a figure while an agent registers a table is no conflict; an agent writing artifact 31 after the person changed it, from a pin it read earlier, is.

**Applying.** A command is prepared outside the project's serialized section (parsing, copying to a temporary file, hashing), then applied in one short transaction that appends one revision. Files are renamed into place after the commit and reconciled when the project opens. View operations change `state_rev`, not the revision, and neither they nor `jobs.cancel` wait behind writes.

**Retries.** The service keeps every command's result. A known ID returns the stored result with `"replayed": true` and changes nothing, so a retry resends the identical body. The same ID with a different body is `invalid`; a command with refreshed pins is a new command with a new ID. A pending command returns its pending status until it is decided or expires. Error codes and HTTP statuses are in the details.

**Actors.** The service derives the actor from the credential, never from the command:

| Credential | Held by | Actor |
|---|---|---|
| **Desktop secret**: new, per launch, created by the shell and sent on stdin after the service secret; never written to a file, an argument or the environment | the shell | `person` |
| **Service secret**: v1's per-launch secret, written to the service record | the CLI, the SDK, raw REST, an MCP server without a session token, and anything that can read the data directory | `local` |
| **Session token** (below) | one agent session's MCP server | `agent`, with the ADR 0002 session ID |
| none: the service's own work (finished jobs, the watcher, migration) | | `studio` |

`isd-studio serve` has no shell, so every caller of a headless service is `local`. Policy treats `local` like the person by default, for v1 compatibility; the history still says `local`, and F02 can change the default.

**Session tokens.** The service mints a token when the bridge, which runs in the service (ADR 0002), starts or resumes an agent session. A token is bound to one session ID and one project, stands for that session's current grants (the service checks them on every call), expires unless the bridge renews it, and is revoked when the session ends. It reaches Studio's MCP server in the environment variable `ISD_STUDIO_SESSION_TOKEN`, or in an owner-only file under the data directory's `run/sessions/` named by `ISD_STUDIO_SESSION_TOKEN_FILE`; never in arguments, in a configuration passed as an argument, or in the project folder. A token's presence selects v2 mode: the server sends it as its bearer credential, never reads the service record, and checks that `--project-id` and `--agent-session` match the token; neither argument carries a credential. Without a token the server behaves exactly as in v1.0. Other processes of the same user can read a session's environment or token file, so isolation between sessions rests on F03, as the service secret's does.

**External sessions.** For an MCP host outside Studio (plan 10, and plan 16's Baseline B), the person creates an external session in the desktop. It is an `agent` session with a token and grants, written to an owner-only file for the host's configuration, and `ask` resolves to `deny` for it.

**v1 routes.** Every v1 write route becomes a command: it makes a revision (and a run, for a job), appears on the stream and passes `authorize`. On a v1 route `ask` resolves to the policy's non-interactive answer, never to pending: allow for `local` by default, otherwise 403 `denied`. v1 response shapes therefore hold. The details map each route to its operation.

**Files changed outside commands.** The file watcher (C06) records them as `files.changed` revisions; a change whose hash a command already recorded is not recorded again. The revision's actor is `studio`, which recorded it. When ADR 0002 reports a file change by an agent session at the same time, the revision also names that session as `observed_actor`, which the interface may show as "probably the agent", never as certain. Policy treats a version recorded by the watcher as made by `unknown`.

### 4. Change stream

| Channel | Contents | A late subscriber gets |
|---|---|---|
| Revisions | One event per revision: `rev`, lineage, time, actor, command ID, operation, changed references (pinned, capped, with a count beyond the cap). Never file contents. | Every revision after the one it names. |
| State | The workspace state of section 5, with its counter `state_rev` and the `rev` it is consistent with. | The current state only. |
| Signals | Highlights, focus requests, job progress. | Nothing. |

The transport is Server-Sent Events, `GET /workspace/projects/{project}/events?after=<rev>`, with any of the credentials above. On connect the service replays the revisions after `after`, sends one `state` event, then streams with heartbeats; each revision event has `id: <rev>`, so `Last-Event-ID` resumes. The desktop shell holds the stream on its own HTTP client and forwards events to the window as Tauri events, so the window still never sees a credential. Clients without SSE, such as the SDK and the MCP server, long-poll `GET …/changes?after=<rev>&wait=<seconds>`, or `state_after=<state_rev>`, with `wait` under the SDK's 30-second timeout. The log is not truncated in v2.0. A client whose lineage is not the project's, or that asks for a revision the log lacks, gets `reset` and reads again.

Job status changes (queued, running, finished) are revisions, and progress is a signal. This replaces the desktop's polling.

### 5. Selection and context

v2.0 has one window per project, so one `WorkspaceState` per project:

```jsonc
{
  "state_rev": 17, "rev": 42,
  "focus": {"uri": "isd://6f1e…/artifact/31"},              // the person's
  "open": [{"ref": {"uri": "…/artifact/31"}, "viewer": "figure"},
           {"ref": {"uri": "…/dataset/7"}, "viewer": "table",
            "opened_by": {"kind": "agent", "session": "…"}}],  // opened in the background
  "follow_agent": false,                                      // the person's switch
  "selection": {                                              // the person's; the only current selection
    "id": "current",
    "source": {"uri": "isd://6f1e…/artifact/33?v=sha256:…"},    // the view it was made in
    "items": [{"uri": "…/dataset/7/record/RNA-001/region/35-52"}], // records, regions, features, rows, points
    "shape": null,           // {"type": "range" | "rect" | "lasso", "axes": […], "coords": […]} in data
                             // coordinates, when the view cannot list items
    "summary": "18 nt of RNA-001 (35–52)"
  },
  "marks": [{"id": "01JF7…", "source": {"uri": "…/artifact/33"}, "items": […],
             "summary": "3 outliers", "actor": {"kind": "agent", "session": "…"}}]
}
```

A selection is state, not a revision: the interface sets it when a gesture ends, not while dragging.

**Only the person moves the person's view.** `selection`, `focus` and the visible tab change only by commands from `person`. The same operations from any other actor are bounded, and the result tells the caller which effect it had:

- `workspace.select` records a **mark** on the source resource: state of its own kind, `mark/<ULID>`, listed with the resource by `workspace.get` and in `marks`. Each session, and `local`, has at most one mark per resource; a new one replaces it. Replaced and dismissed marks still resolve.
- `workspace.open` opens a tab in the background, recorded with `opened_by`. `workspace.close` closes only tabs that the same caller opened, never the one in focus.
- `workspace.focus` is a request. The service applies it only when the person has turned on "Follow the agent"; otherwise it is a signal, which the interface may show as a suggestion.

`workspace.follow` (the "Follow the agent" switch) and `workspace.dismiss` (hide a mark) are the person's only.

**Context with each message.** The composer's context tray shows what will be sent, one removable chip per attachment, and sends exactly what it shows:

- **Workspace view: open tabs, focus.** The project revision, `state_rev`, focus and open resources, pinned. It is attached by default and omitted when the person removes the chip from that message. It needs the session grant `workspace.view`, which sessions inside Studio have by default and which the person withdraws with a session-level switch; the grant is kept with the session in `agent_sessions` and checked on every call. Without it no workspace view is attached, and `workspace_state` omits focus and open tabs.
- **Selection.** The person's selection, frozen as `selection/<ULID>` when the message is sent.
- **Mentions.** Each resolved mention.

ADR 0002 carries each chip as one `Attachment`: a mention in its `ref`, the selection in its `selection`, and the workspace view in a new field `view` holding a `WorkspaceView` from `isd_workspace_protocol`. Each adapter renders attachments for its provider. Small values, such as a region's sequence or a few records, are inlined only as the project's data-transfer policy (F05) allows, and the chip shows them; the rest goes by reference.

**Tools.** `workspace_state`, `workspace_get` and `workspace_changes` give an agent the current context during a turn, for example after the person changes the selection. Removing a chip from one message does not withdraw a grant: the agent can still call these tools during that turn, and each call shows in the transcript.

### 6. Artifacts and provenance

**Discovery and registration** are both kept, with different meanings. The watcher shows every file in the folder in the Asset Explorer, with the viewer its type selects (details). Registration (`artifacts.register`, `artifacts.create`) adds what the file cannot say: label, viewer override, description, the run and selection it came from, and whether to open it now. Studio jobs register their outputs; agents register what they want the person to see. So nothing an agent writes is invisible, and only registered files enter the history.

No viewer fetches remote content or runs a file's scripts in Studio's page: `.html` and other custom views run in a sandboxed frame on a separate origin without Tauri IPC, and numerical and tabular files are read in a subprocess with limits and never unpickled. The details give each viewer's rule.

**Snapshot store.** When a file is registered or an artifact updated, and when a Studio job writes an output, its bytes are copied to `.isd/snapshots/` by hash, up to a size cap. Unregistered files are not kept. A pinned artifact therefore stays openable after an agent regenerates its file, and resolution can tell `stale` from `gone`. C07 builds project snapshots on this store.

**Going back.** `artifacts.restore` writes an earlier content version of an artifact or file back as a new version. It is a normal command: the target is pinned at its current version, the usual stale check applies, it makes a revision and passes `authorize`. It exists only while the snapshot store keeps the earlier bytes; otherwise it fails as `gone`, and the interface does not offer it. Nothing else goes back. No operation undoes a revision as such, and nothing reverses commands an agent ran, jobs, or network calls.

**Runs.** Every computation in a project has a run, `.isd/runs/<run id>/`:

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
  "code":    [{"uri": "…/file/analysis%2Fprobe.py?v=sha256:…"}],
  "result":  "result.json",                 // large outputs under results/
  "logs":    ["stdout.txt", "stderr.txt"],
  "events":  null,                          // "events.jsonl" for kind session
  "outputs": [{"uri": "…/artifact/31?v=sha256:…"}]
}
```

A project job's result lives with its run, so copying the folder keeps it, and `bench.compare` reads training results from runs instead of the queue. The run turns what v1 job records already keep (parameters, model and runtime revisions, seed, dataset fingerprint, absolute paths) into references, and adds logs: jobs write their worker output to the run. `jobs.submit` pins file inputs, and `models.apply_probe` refuses as `stale` a probe file whose hash differs from its registered version, where v1 loads whatever the file holds.

**Agent sessions.** An agent session that changes the project is a run of kind `session`, with `"replayable": false`. ADR 0002's event log for the session is that run's `events.jsonl`, and ADR 0002's session index is the table `agent_sessions` in `studio.sqlite3`. Studio fills the record from what it observes (commands, exit codes and file changes from ADR 0002 events, Studio tools called, jobs submitted, references read, artifacts registered), and the agent adds its own notes (claims, methods, caveats) with `artifacts.record_evidence`. The record claims nothing beyond what was observed, and the interface calls it recorded evidence, not a pipeline. A script the agent wrote becomes reproducible when it runs as a job (D02), which gives it its own replayable run.

### 7. One schema, three consumers

The protocol's Pydantic models are the Python package `isd_workspace_protocol` in the workspace member `packages/workspace-protocol/` (plan, section 12), imported by the service and the agent bridge. It also holds v1's resource shapes (Project, Dataset, Record, Experiment, Artifact, Job) as response models, typed as the database has them: `Experiment.dataset_id` required, `Record.target` text or null. Generation runs one way: a build step exports the JSON Schema to `packages/workspace-protocol/schema/` and generates TypeScript types from it into `packages/workspace-protocol/ts/`. Both outputs are committed, and CI regenerates them and fails on any difference. The MCP tools, the frontend and its browser fixture use the same types.

The service's implementation is the package `src/isd_studio/workspace/`. v1's `workspace.py` moves into it and is re-exported, so `from isd_studio import workspace` keeps working; a package and a module of the same name cannot sit side by side.

Python is the source because the service validates every command, two of the three consumers are Python, and v1 request models are already Pydantic; the committed JSON Schema stays language-neutral for other clients. Every envelope carries `"protocol": 1`, and changes within a major version are additive.

### 8. Permission hook points

Before a write or consequential command is applied, the service calls one hook:

```text
authorize(command, actor, targets) -> allow | allow(limits) | deny(reason) | ask(request)
```

`allow(limits)` carries F04's budgets (time, device, record count). `targets` lists each resource the command touches, with its current version and the actor of that version; only actors that commands recorded count, and a version the watcher recorded is `unknown`. On `ask` the result is `pending_approval` with an approval ID. The request reaches the person as an ADR 0002 approval request when the actor is an agent, or as a desktop dialog for the person's own consequential actions. Once it is decided, the service checks the pins again, applies or rejects, and publishes the outcome on the change stream. An agent's tool call waits up to a time limit, then returns the pending status, which the agent follows with `workspace_command`. A pending command expires when its session ends and does not survive a service restart; it is then `rejected` with code `expired`.

Studio's own MCP tools are allowed at the runtime level (`--allowedTools mcp__isd__*` for Claude Code, and the equivalent A02 finds for Codex), so `authorize` alone decides and nothing is asked twice. The v1 MCP grants are the first input to the policy. A server without a token keeps v1 behaviour exactly; for an agent session inside Studio, a granted operation is pre-approved and an ungranted one asks. The policy itself is F02 and F04.

Until F03 enforces read isolation for a runtime and platform, approvals are advisory against an agent that runs commands. Such an agent can read the service secret and act as `local`, or read another session's token. The history then records `local` or that session, never the person.

### 9. MCP tools

Operations keep their dotted names. MCP tool names use `_` instead, because some providers' function names, OpenAI's among them, allow only letters, digits, `_` and `-` (open question 3). The details list the tools, including `datasets_import` and `experiments_create`, without which an agent could not turn its own CSV into a dataset and train a probe on it (plan 17, Demo 3). C03 adds `models_*`, `atlas_*`, `bench_*` and `train_*` tools that submit through `jobs.submit`. The v1 tools stay available, with v1 behaviour, when the server has no session token; they are deprecated in v2.0 and removed no earlier than v3.0.

## Constraints carried into the issues

- **B01 to B09 (the interface):** The context tray shows one removable chip per attachment and nothing that is not sent; the workspace-view chip is on by default, with the session switch beside it. Agent marks are drawn apart from the person's selection and can be dismissed. Background tabs show which session opened them. "Follow the agent" is off by default, and a focus request appears only as a suggestion. A watcher revision's `observed_actor` reads "probably", never as certain. Restore is offered only where `artifacts.restore` can succeed, and nothing is presented as undoing commands, jobs or network calls.
- **C02:** Build the steps in the details. The browser fixture (`apps/desktop/src/fixture/runtime.ts`) emulates commands, the stream and Tauri events. The stream gets its own client in the shell, since the request client has a 180-second total timeout. `changes` and the SSE route are `async`. `refuse_cross_origin` is rewritten as pure ASGI middleware, like `RequireSecret`, before streams are added. The shell's action allowlist gains commands, `changes` and file bytes.
- **C03:** External sessions, and the workspace tools for hosts outside Studio.
- **C04:** Preparation outside the serialized section, and reconciliation of renamed files at open. The snapshot store's size cap.
- **C06:** Ignore `.isd/`, `.git/`, virtual environments and gitignore-style patterns. One `files.changed` revision per debounce window, with a capped list of paths. Hash lazily, comparing size and modification time first.
- **C07:** Recovery of a replaced or deleted `.isd/` from the snapshot store.
- **D04:** Inspectors memory-map `.npy`, refuse object dtypes, and cap header and decompressed sizes; the cost of shipping NumPy and pyarrow. The custom-view origin: add `frame-src` for its scheme and `img-src 'self' blob:` to the main CSP, limit IPC capabilities to the main window, and test that a view cannot reach `ipc.localhost`, the service port or the network. Markdown images and Vega or Plotly `url` data fetch nothing remote.
- **F02:** The default policy for `local`; token lifetime and renewal; external sessions.
- **F03:** Read isolation of the data directory's `run/` (service secret, tokens) and write protection of `.isd/`, per runtime and platform.
- **F04:** Budgets through `allow(limits)`.
- **F05:** Which values a message snapshot may inline, and how the panel shows them.

## Consequences

- Agents get a working directory, and copying a project folder copies its files, state and results; the copy becomes a new project.
- Every v1 integer ID and route keeps working, and references reuse the IDs, so IDs in v1 job results still resolve. A non-owning service, such as `isd-studio serve` beside the desktop on one project, now refuses that project's writes with 409, where v1 accepted them.
- Studio state changes through one command path and one revision log, which C04 to C08 build on. Native tools change files too; the watcher records those changes but attributes them only loosely.
- The service keeps state per open project: a lock, a command queue, stream subscribers and tokens.
- v1.0 can still open its data directory but does not see v2.0 changes. Running both on one data directory at once is unsupported.
- SQLite in a project folder is at risk in cloud-synced or network folders, which v1's documentation already advises against for the data directory (open question 1).

## Alternatives

| Alternative | Why not |
|---|---|
| Plain files in `.isd/`: a JSONL log as the source of truth, with a rebuildable index in the data directory | Easier to read, diff and sync, but needs replay and rebuilds. Worth revisiting if synced folders must work. |
| One optimistic lock per project, or a project-wide `base_rev` as the stale check | The first fails an agent's commands whenever the person changes anything. With the second, an agent sends the latest revision it has seen, not the one at which it read the resource, so the person's changes are overwritten. |
| CRDTs (Yjs, Automerge) | v2.0 has no concurrent text editing; artifacts change as whole files. |
| Git as the revision log | People and agents use git in the folder for their own work; Studio should not own their repository. |
| WebSockets for the stream | v1 turns them off and refuses them at the secret check; SSE needs neither change. |

## Open questions

1. Should Studio refuse, or only warn about, project folders in cloud-synced locations, given SQLite in `.isd/`? The default parent in the home folder is not synced by default; the macOS Documents folder often is.
2. What are the coordinates of `point`, `residue` and `cell` in each viewer (B09, C05)?
3. Do Codex and Claude Code accept dots in MCP tool names (A02, A03)? `_` works meanwhile.
4. How does Codex hand a session token to the MCP server without a command line: the `thread/start` configuration's `env`, or the token file (A02)?
5. Values: the snapshot size cap, the token lifetime, and the cap on references per revision event (C04, F02, C02).

Settled since the first draft: session tokens, the second service, one window per project, canonical model IDs, migration of artifacts outside the data directory (migration step 3), and the minimum retention of pinned bytes (the snapshot store).
