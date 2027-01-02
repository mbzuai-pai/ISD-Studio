# ADR 0003: Shared workspace protocol

- **Status:** Accepted; partly superseded by 0006 (2026-12-25), 0008 (2026-12-26), 0010 (2026-12-26), 0012 (2026-12-27), 0023 (2027-01-01) and 0024 (2027-01-02)
- **Date:** 2026-12-11
- **Issue:** C01 (M0)
- **Related:** [ADR 0002](0002-agent-adapter-interface.md) (agent sessions, events, approvals); [v2.0 plan](../development/v2.0-plan.md), sections 7.2 to 7.4, 8, 10 and 11; [workspace protocol details](../design/workspace-protocol-details.md) (v1.0 today, reference spelling, mention forms, structures, the run record, migration steps, error codes, v1 routes as commands, viewers, MCP tools, the constraints this decision places on later issues, and what C02 builds first; the rules and tables there are part of this decision)

## Context

In v2.0 a person and agent sessions work in the same project. Both must see the same resources, call them by the same names and change them through validated operations (plan, 7.4). Agents also use their own tools on files, which Studio does not mediate (plan, 2 and 6). This document defines resource references and workspace operations; ADR 0002 treats both as opaque.

What v1.0 does that shapes this decision is in the details ("What v1.0 does today"). In short: projects are rows without folders, artifacts are unhashed absolute paths, job results live only in a queue that several services share, every client addresses resources by integer, nothing announces changes, the service secret identifies no one and an agent can read it, and the frontend's types have drifted.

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
| region | `<start>-<end>`, 1-based, inclusive, on a record's stored sequence or a secondary structure's | the dataset's, file's or artifact's | `…/dataset/7/record/RNA-001/region/35-52` |
| pair | `<i>-<j>`, the two 1-based positions of a base pair, i < j, where a region may be used | as for region | `…/dataset/7/record/RNA-001/pair/12-45` |
| residue | `<chain>:<from>-<to>`, author chain ID and residue numbers, inclusive, in a structure file or artifact | the file's or artifact's | `…/artifact/40/residue/A:12-30` |
| file | path relative to the project folder, as one segment (`/` written `%2F`) | `sha256:` of the bytes | `…/file/analysis%2Fumap.py?v=sha256:9c0d…` |
| row, point | a 1-based data row of a table file; a plotted point, by its row in the plot's data | the file's or artifact's | `…/file/scores.csv/row/17` |
| artifact | integer | content: `sha256:` of its file; metadata: `r<N>.<lineage>` | `…/artifact/31?v=sha256:9c0d…` |
| experiment | integer | `r<N>.<lineage>` | `…/experiment/4?v=r40.k7m2q9xd` |
| job | integer queue ID in this data directory | none | `…/job/12` |
| run | ULID | none; immutable | `…/run/01JF3…` |
| selection | ULID, or `current` | none; a frozen selection does not change | `…/selection/01JF4…` |
| mark | ULID: a selection by an actor other than the person (section 5) | none; a mark does not change | `…/mark/01JF7…` |
| model | v1 model ID | Hugging Face revision | `isd:model/160M-Beta?v=<commit>` |
| sae, feature | SAE name, feature index | dictionary revision | `isd:sae/RiboLoop-SAE-10M16X-Final/feature/296?v=<revision>` |

`cell` (attention maps) is reserved for C05. Structures use `region`, `pair` and `residue` (section 6).

- **Identity.** A URI, so that a reference can be pasted, logged and used as a Markdown link; the URI is the identity. On the wire a reference is `{"uri": "…", "label": "RNA-001:35-52"}`, the label being display text. The details fix one canonical spelling and the validity rules (regions within the sequence, file paths inside the folder after symlinks). Python and TypeScript each have one parser, tested against shared vectors in `tests/fixtures/workspace-protocol/`; neither removes dot segments, so neither uses the WHATWG `URL` parser.
- **Regions** are 1-based and inclusive because people type them (`35-52` is 18 nucleotides); code converts them to 0-based, half-open ranges.
- **Versions.** `r<N>` is a revision of the project's log and `<lineage>`, 8 lowercase base32 characters, names that log. A new lineage starts whenever Studio finds that the folder was copied or `.isd/` restored (section 2), so a revision never names two states. `sha256:` pins content. An artifact has a content version and a metadata version, and the prefix says which a pin names. `absent` pins a path that must not exist yet.
- **Pinning.** Without `v` a reference means the latest version. Studio pins whatever it stores (sent messages, revisions, run records), and read operations return pinned references.
- **Reference states.** A reference resolves to exactly one of five states, and the interface uses the same words. `current`: unpinned, or pinned at the latest version, and that version is readable. `stale`: pinned at an older version whose bytes are kept (section 6), even if the latest is absent. `gone`: pinned at an older version whose bytes are not kept, while a readable newer version exists. `missing`: nothing can be shown, because the latest version is absent or unreadable and the reference is unpinned, pinned at it, or pinned at an older version whose bytes are not kept. `unresolved`: nothing in this project matches, including a record, region, pair, residue or row that does not exist in the version the reference names. `invalid` applies only to spelling and to checks made when a reference is created. The error `not_found` reports an `unresolved` reference, and the error `stale` reports a command target whose pinned version differs from the one computed at apply time (section 3).
- **Names.** URIs use v1 model IDs; the plan's names, such as `RiboLoop-Beta-160M`, are aliases for mentions. A figure is a labelled artifact. `job/<N>` names an entry in this installation's queue and resolves only when that job's `project_id` is this project's integer here, and otherwise through the job's run. A run is the provenance record of a computation, kept in the folder (section 6); every job in a project has one. (`docs/development/jobs.md` calls a job's record a run; that page is updated when job results move into runs.)

**@ mentions.** The composer resolves a mention while the person types (`workspace.resolve`) and lists the matches. A pick makes the chip, and text that is not picked stays text, so an e-mail address is never a reference. The pinned reference is sent with the message. Kind-and-ID forms such as `@Experiment-004` match first and are reserved, so no label can take them. Every match of an ambiguous mention is returned and the person picks; Studio never picks silently. Agents cite references as Markdown links, `[RNA-001:35-52](isd://…)`, which the panel renders as chips that open and highlight the resource. The details list the forms in order.

### 2. Project folder and identity

A v2.0 project is a folder. Only the owning service writes `.isd/`; the person and agents own the rest.

```text
<project folder>/
├── .isd/                 Studio metadata: agents may read it, never write it
│   ├── .gitignore        "*", so git in the folder never commits, replaces or cleans it
│   ├── project.json      uuid, name, format version, installation, legacy_id, copied_from
│   ├── lock              held by the owning service with an OS advisory lock
│   ├── studio.sqlite3    WAL mode, or a rollback journal on network file systems that Studio
│   │                     recognises: datasets and records, experiments, artifacts, labels,
│   │                     selections, marks, workspace state, revision log and lineage, command
│   │                     results, the agent session index (agent_sessions)
│   ├── runs/<run id>/    run.json, result.json, logs; events.jsonl for an agent session
│   └── snapshots/        content-addressed copies of registered files, job outputs, imports
├── data/                 imported files, copied unchanged once the parse succeeds
├── results/              outputs of Studio jobs
└── …                     whatever the person or an agent creates
```

Dataset records stay a snapshot in `studio.sqlite3`, as in v1, and the snapshot is authoritative; the copy in `data/` is there for native tools. The data directory keeps what all projects share: models, Atlas, the job queue `jobs.sqlite3` (now a queue only; results go to runs), service records, an installation ID, and `workspace.sqlite3` as the project registry.

**IDs.** v1's `projects` table keeps issuing the integer project IDs that v1 clients use, with a high-water mark so that an integer is never reused: the table has no `AUTOINCREMENT`, and a reused integer would inherit old jobs. A new registry table maps each integer to a UUID, a folder, a lineage and the last revision seen. Within a project, dataset, experiment and artifact IDs are unique and never reused, and migrated v1 IDs are kept. Every v1 consumer of those IDs is project-scoped, so uniqueness per project is enough.

**Ownership.** One service owns a project at a time by holding an OS advisory lock on `.isd/lock`, which the system releases when the process dies. SQLite's exclusive locking mode is not used, because it would stop others from reading. The lock file records the owner's port and process. Other services may read the project. A v1 write that reaches another service is forwarded to the owner only when it reached that service as `local`; a write with a session token is never forwarded and gets 409 `not_owner`. Forwarding uses the owner's service record in the shared data directory, so v1 setups such as `isd-studio serve` beside the desktop keep working; the owner records the write as `local`. Other writes, and v1 writes when the owner cannot be reached, get 409 `not_owner` naming the owner. `jobs.submit` is a write, so a project's jobs run in its owner and reach its revision stream. If the database is replaced behind the owner (a changed file identity, or a `PRAGMA data_version` change it did not make), the owner stops writing and reports the project read-only.

**Protection of `.isd/`.** `.isd/.gitignore` and the watcher's exclusion keep git and Studio's own tools away; replacement detection stops writes, and C07 recovers from a copy kept outside `.isd/`. ADR 0002 keeps a hash of each event log in the data directory, so a rewritten log is detected. ADR 0002, section 7, records which runtimes and presets keep agents out of `.isd/` (A02 for Codex; for Claude Code, provisional until A03's signed-in half); nothing keeps out a runtime's MCP tools or hooks, so until F03 protects it for a runtime and platform, an agent can write `.isd/`.

**Cloud-synced and network folders.** When a project is created in, or opened from, a folder that Studio recognises as cloud-synced, Studio says once per project what can go wrong (the sync client can copy `studio.sqlite3` while it is being written, and leave conflicted copies) and offers another folder: for a new project or a migration, the offer chooses where it is created; for an existing folder, Studio says how to move it and moves nothing. The person may continue. Where there is no one to tell, as for a headless service or a migration the SDK started, the warning is a line in the service log and a flag on the project. Studio warns the same way about network file systems it recognises, and on those Studio uses a rollback journal instead of WAL, and the warning says to open the project on one computer at a time. Studio never refuses such a folder: v1.0 projects migrated into one must keep opening, detection can only be best effort, and refusing would lock people out of their own data. C02 implements the detection and the wording, and chooses the SQLite settings that reduce the risk. When the owner closes a project that uses WAL, it checkpoints the WAL with truncation before it releases the lock, so that a closed project's state is `studio.sqlite3` alone.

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
| `workspace.open`, `.close`, `.focus`, `.select`, `.dismiss`, `.follow`, `.freeze` | workspace state; bounded for actors other than the person, and `follow`, `dismiss` and `freeze` are the person's only (section 5) | view |
| `workspace.highlight` | nothing; sends a signal | view |
| `workspace.label` | a resource's label | write; consequential when it changes a label the person set |
| `artifacts.register` | new artifact for an existing file | write |
| `artifacts.create` | new file (target pinned `absent`) and artifact | write |
| `artifacts.update` | file content or artifact metadata | write; consequential when it overwrites another actor's version |
| `artifacts.restore` | an earlier kept version of the same artifact or registered file, as a new version; also brings back a deleted file or an archived artifact (section 6) | write; consequential when it overwrites another actor's version |
| `artifacts.remove` | artifact archived; the file is deleted only if asked | consequential |
| `artifacts.export` | a copy outside the project folder | consequential |
| `artifacts.record_evidence` | notes on an agent session's run (section 6) | write |
| `datasets.import` | dataset, snapshot, copy in `data/` and in the snapshot store | write; consequential when the source is outside the folder |
| `experiments.create` | experiment linking a dataset and artifacts | write |
| `jobs.submit` | job and run; v1 submission checks (`job_inputs.py`) still apply; file inputs pinned | consequential, by operation |
| `jobs.cancel` | job status | write |
| `projects.create`, `.open`, `.locate`, `.rename`, `.forget` | registry, `project.json` | write |

**Stale check.** A write or consequential command lists in `targets` every resource it changes or depends on, pinned: content by `sha256:`, state by `r<N>.<lineage>`, a new path by `absent`. At apply time the service computes each target's version itself (it hashes a file then, rather than trusting the watcher) and rejects the command as `stale` if any differs. An unpinned target is `invalid`, except on a v1 route, which carries no pins: there the service pins each target at the version current when the request arrives, so the last writer wins as in v1, and records that the service made the pins. `base_rev` is advisory and only chooses which revisions a stale error lists. Read operations return pinned references, and the MCP server passes an agent's pins through unchanged and never fills them in, so an agent cannot overwrite a version newer than the one it pinned. A person relabelling a figure while an agent registers a table is no conflict; an agent writing artifact 31 after the person changed it, from a pin it read earlier, is.

**Applying.** A command is prepared outside the project's serialized section (parsing, copying to a temporary file, hashing), then applied in one short transaction that appends one revision. Files are renamed into place after the commit and reconciled when the project opens. View operations change `state_rev`, not the revision, and neither they nor `jobs.cancel` wait behind writes.

**Retries.** The service keeps every command's result. A known ID returns the stored result with `"replayed": true` and changes nothing, so a retry resends the identical body. The same ID with a different body is `invalid`; a command with refreshed pins is a new command with a new ID. A pending command returns its pending status until it is decided or expires. Error codes and HTTP statuses are in the details.

**Actors.** The service derives the actor from the credential, never from the command:

| Credential | Held by | Actor |
|---|---|---|
| **Desktop secret**: new, per launch, created by the shell and sent on stdin after the service secret; never written to a file, an argument or the environment | the shell | `person` |
| **Service secret**: v1's per-launch secret, written to the service record | the CLI, the SDK, raw REST, an MCP server without a session token, and anything that can read the data directory | `local` |
| **Session token** (below) | one agent session's MCP server | `agent`, with its session ID (an ADR 0002 session or an external session) |
| none: the service's own work (finished jobs, the watcher, migration) | | `studio` |

`isd-studio serve` has no shell, so every caller of a headless service is `local`. By default, policy allows `local` what v1 allowed, without asking, for v1 compatibility; the history still says `local`, and F02 can change the default. Whatever the policy says about `local`, approval decisions, grant changes, `workspace.follow`, `workspace.dismiss` and `workspace.freeze` are accepted only with the desktop secret, never from `local` or `agent`. Where a command cannot wait for the person (a v1 route, an external session, a headless service, which has no person), `ask` resolves at once to deny (403 `denied`) and never leaves a command pending.

**Session tokens.** The service mints a token when the bridge, which runs in the service (ADR 0002), starts or resumes an agent session. A token is bound to one session ID and one project, stands for that session's current grants (the service checks them on every call), expires unless the bridge renews it, and is revoked when the session ends. The token is written to an owner-only file under the data directory's `run/sessions/`. Only that file's path reaches Studio's MCP server, as `ISD_STUDIO_SESSION_TOKEN_FILE` in the `env` of Studio's own server entry; ADR 0002, sections 3 and 6, say how for each runtime, and record what A02 and A03 showed. The token never goes into the runtime's own environment, its arguments, a configuration passed as an argument or the project folder, nor into the server's own output. This keeps it from other MCP servers and from the commands the agent runs, against accidental exposure only: real secrecy from an agent that runs commands as the same user is F03's read isolation, as for the service secret. A token file's presence selects v2 mode: the server sends the token as its bearer credential, never reads the service record, and checks that `--project-id` and `--agent-session` match the token; neither argument carries a credential. Without one the server behaves exactly as in v1.0.

**External sessions.** For an MCP host outside Studio (plan 10, and plan 16's Baseline B), the person creates an external session in the desktop. It is an `agent` session with grants and a token file, whose path the person puts in the host's configuration; `ask` resolves to deny for it.

**v1 routes.** Every v1 write route becomes a command: it makes a revision (and a run, for a job), appears on the stream and passes `authorize`, with pins made by the service. Under the default policy for `local` it is allowed, so v1 response shapes hold. The details map each route to its operation.

**Files changed outside commands.** The file watcher (C06) records them as `files.changed` revisions; a change whose hash a command already recorded is not recorded again. The revision's actor is `studio`, which recorded it. When ADR 0002 reports a file change by an agent session at the same time, the revision also names that session as `observed_actor`, which the interface may show as "probably the agent", never as certain. Policy treats a version recorded by the watcher as made by `unknown`.

### 4. Change stream

| Channel | Contents | A late subscriber gets |
|---|---|---|
| Revisions | One event per revision: `rev`, lineage, time, actor, command ID, operation, changed references (pinned, capped, with a count beyond the cap). Never file contents. | Every revision after the one it names. |
| State | The workspace state of section 5, filtered by the subscriber's grants, with its counter `state_rev` and the `rev` it is consistent with. | The current state only. |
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
            "opened_by": {"kind": "agent", "session": "…"}, "visited": false}],  // opened in the background
  "follow_agent": null,                                       // the person's switch: null or one session ID
  "follow_paused": false,                                     // set by the desktop while keyboard focus is in the canvas
  "selection": {                                              // the person's; the only current selection
    "id": "current",
    "source": {"uri": "isd://6f1e…/artifact/33?v=sha256:…"},    // the view it was made in
    "items": [{"uri": "…/dataset/7/record/RNA-001/region/35-52"}], // records, regions, pairs, residues, features, rows, points
    "shape": null,           // {"type": "range" | "rect" | "lasso", "axes": […], "coords": […]} in data
                             // coordinates (for an image, its pixels), when the view cannot list items
    "summary": "18 nt of RNA-001 (35–52)"
  },
  "marks": [{"id": "01JF7…", "source": {"uri": "…/artifact/33"}, "items": […],
             "summary": "3 outliers", "actor": {"kind": "agent", "session": "…"}}]
}
```

A selection is state, not a revision: the interface sets it when a gesture ends, not while dragging. One selection, or one mark, may hold several items of one record and the structures linked to it (regions, pairs, residues), such as both strands of a stem, a base pair's partner or the residues around a pocket. It is cited as one reference, `selection/<ULID>` once frozen or `mark/<ULID>`, and `region` itself stays a single range.

**Only the person moves the person's view.** `selection`, `focus` and the visible tab change only by commands from `person`. The same operations from any other actor are bounded, and the result tells the caller which effect it had:

- `workspace.select` records a **mark** on the source resource: state of its own kind, `mark/<ULID>`, listed with the resource by `workspace.get` and in `marks`. Each session, and `local`, has at most one mark per resource; a new one replaces it. Replaced and dismissed marks still resolve.
- `workspace.open` opens a tab in the background, recorded with `opened_by` and, once it has been in front of its group, `visited`, up to a cap of unvisited tabs per session (open question 2). `workspace.close` closes only tabs that the same caller opened and the person has not visited.
- `workspace.focus` is a request. The service applies it only when `follow_agent` names that session and `follow_paused` is false; the desktop sets `follow_paused`, with `workspace.follow`, while keyboard focus is in the canvas. Otherwise it is a signal, which the interface may show as a suggestion.
- `workspace.highlight`, from any actor, and a new mark never switch or scroll the visible tab; the interface badges the resource instead.

`workspace.follow` ("Follow the agent", naming one session or none), `workspace.dismiss` (hide a mark, or show a dismissed one again) and `workspace.freeze` (keep the current selection as `selection/<ULID>`) are the person's only (section 3).

**The `workspace.view` grant** covers the person's focus, the person's tabs (those the person opened, and those another actor opened that have since been visited) and the current selection on every path to a session: the tools, `selection/current`, the stream's state channel and `state_after`. Sessions inside Studio have it by default, and the person withdraws it with a session-level switch. It is kept with the session in `agent_sessions` and checked on every call, and a withdrawal takes effect at once on streams already open, which get a new `state` event without those fields. Whatever its grants, a session sees in `open` the tabs it opened itself, and never a tab that another actor opened and the person has not visited. A selection or reference attached to a sent message stays readable by the session it was sent to. A frozen selection that is neither labelled nor attached to a sent message resolves only for the person; once sent, it resolves for the session it was sent to. A message that Studio holds until the running turn ends is sent when the bridge passes it to the runtime, not when the person presses Send; a held message that is withdrawn was never sent. `workspace.list` lists frozen selections only on the same terms.

**Context with each message.** The composer's context tray shows what will be sent, one chip per attachment, and sends exactly what it shows:

- **Workspace view: open tabs, focus.** A `WorkspaceView`: the pinned project revision, `state_rev`, `focus`, and `open` from `WorkspaceState` limited to the person's tabs, pinned when the message is sent or held.
- **Selection.** The person's selection, frozen as `selection/<ULID>` when the person starts a draft or pins the chip, and otherwise when the person presses Send. Nothing already in a draft changes when the person selects something else; the interface offers the new selection instead.
- **Mentions.** Each resolved mention.

While the session holds `workspace.view`, the view chip is attached to every message and cannot be removed from one, because the agent's tools can read the view anyway; the person withdraws the grant instead. The selection chip is then attached by default, and the person may remove it from a message. A selection attaches itself to one message only: what is still selected after the person presses Send is offered, not attached again. Without the grant neither is attached, but the person may add either to one message.

In ADR 0002, `UserTurn.attachments` is a tagged union: a pinned reference, with a UTF-8 byte span when it comes from a mention, or the workspace view, at most one per message. A frozen selection is a reference. The bridge core renders attachments once, the same way for both runtimes. It inlines small values, such as a region's sequence or a few records, only as the project's data-transfer policy (F05) allows, and the chip shows them; the rest goes by reference.

**Tools.** `workspace_state`, `workspace_get` and `workspace_changes` give an agent the current context during a turn, for example after the person changes the selection. Removing the selection chip from one message does not withdraw the grant: the agent can still call these tools during that turn, and each call shows in the transcript.

### 6. Artifacts and provenance

**Discovery and registration** are both kept, with different meanings. The watcher shows every file in the folder in the Asset Explorer, with the viewer its type selects (details). Registration (`artifacts.register`, `artifacts.create`) adds what the file cannot say: label, viewer override, description, the run and selection it came from, and whether to open it now. Studio jobs register their outputs; agents register what they want the person to see. So nothing an agent writes is invisible, and only registered files enter the history.

No viewer fetches remote content or runs a file's scripts in Studio's page: `.html` and other custom views run in a sandboxed frame on a separate origin without Tauri IPC, and numerical and tabular files are read in a subprocess with limits and never unpickled. The details give each viewer's rule.

**Snapshot store.** When a file is registered or an artifact updated, when the watcher records a new version of a registered file, when a Studio job writes an output, and when a dataset is imported (its original file), the bytes are copied to `.isd/snapshots/` by hash, up to a size cap. Unregistered files are not kept. A pinned artifact therefore stays openable after an agent regenerates its file, and resolution can tell `stale` from `gone`. C07 builds project snapshots on this store.

**Going back.** No command undoes a revision; content comes back only through `artifacts.restore`, which C07's restores reuse. It writes an earlier version of the same artifact or registered file back as a new version, which also brings back a deleted file or an archived artifact. Its source must come from that target's own history, never from other bytes in the store. It is a normal command: the target is pinned at its current version (`absent` for a deleted file), the usual stale check applies, it makes a revision and passes `authorize`. It is possible only while the store keeps the earlier bytes, which it does only for registered files, job outputs and imports; otherwise it fails as `gone`, and the interface does not offer it. Nothing reverses commands an agent ran, jobs, or network calls.

**Structures.** Studio shows 2D and 3D structures; the details give the rules.

- A 3D structure file or artifact is addressed by `residue`, `…/residue/<chain>:<from>-<to>`, as a record is by `region`.
- A structure can be registered as *of* a record, with a position map from chain and residue number to record position. One selection then resolves in the sequence tracks, the 2D drawing and the 3D model, and `workspace.resolve` translates between `region` and `residue`; a position without a counterpart is reported, never guessed.
- A secondary structure is content in its own right, of a record or as an artifact: a dot-bracket string, a CT or BPSEQ file, or a dataset column. It is selected by `region`, and a base pair by `pair`, its two positions.
- A figure exported from a viewer keeps the view state (representation, colour-by, camera) with the artifact, as provenance.

**Runs.** Every computation in a project has a run, `.isd/runs/<run id>/`. Its `run.json` (shown in the details) records the kind (`job` or `session`), whether it is replayable, the actor, pinned inputs, models and code, the configuration, outputs, and where its result, logs and event log are.

A project job's result lives with its run, so copying the folder keeps it, and `bench.compare` reads training results from runs instead of the queue. The run turns what v1 job records already keep (parameters, model and runtime revisions, seed, dataset fingerprint, absolute paths) into references, and adds logs: jobs write their worker output to the run. `jobs.submit` pins file inputs, and `models.apply_probe` refuses as `stale` a probe file whose hash differs from its registered version, where v1 loads whatever the file holds.

**Agent sessions.** Every agent session is a run of kind `session`, with `"replayable": false`. ADR 0002's event log for the session is that run's `events.jsonl`, and ADR 0002's session index is the table `agent_sessions` in `studio.sqlite3`. Studio fills the record from what it observes (commands, exit codes and file changes from ADR 0002 events, Studio tools called, jobs submitted, references read, artifacts registered), and the agent adds its own notes (claims, methods, caveats) with `artifacts.record_evidence`. The record claims nothing beyond what was observed, and the interface calls it recorded evidence, not a pipeline. A script the agent wrote becomes reproducible when it runs as a job (D02), which gives it its own replayable run.

### 7. One schema, three consumers

The protocol's Pydantic models are the import package `isd_workspace_protocol`, in `src/` beside `isd_studio`, and ship in the same `isd-studio` wheel. This departs from the plan's sketch of a separate package under `packages/` (section 12), so that there is one wheel, one version and one release; a second distribution would have to be published and versioned with every release and installed into the sidecar on its own. The agent bridge follows the same rule: `isd_agent_bridge` is an import package in `src/` in the same wheel (ADR 0002, section 1). `[tool.uv.build-backend] module-name` lists `isd_studio` and `isd_workspace_protocol`, and `isd_agent_bridge` once A04 adds it; a build check confirms that the wheel holds each. The protocol package imports nothing from `isd_studio` or `isd_agent_bridge`, and a test checks that. The service, the agent bridge and the MCP server import it. Importing `isd_studio.client` or `isd_studio.cli` does not, so pydantic stays out of the base install, in the `runtime` and `mcp` extras; `isd-studio serve`, which needs the `runtime` extra, does import it.

It also holds v1's resource shapes (Project, Dataset, Record, Experiment, Artifact, Job) as response models, typed as the database has them: `Experiment.dataset_id` required, `Record.target` text or null. Generation runs one way: a build step exports the JSON Schema to `src/isd_workspace_protocol/schema/` and generates TypeScript types from it into `apps/desktop/src/workspace-protocol/`. Both outputs are committed, and CI regenerates them and fails on any difference. The MCP tools, the frontend and its browser fixture use the same types.

The service's implementation is the package `src/isd_studio/workspace/`. v1's `workspace.py` moves into it and is re-exported, so `from isd_studio import workspace` keeps working; a package and a module of the same name cannot sit side by side.

Python is the source because the service validates every command, two of the three consumers are Python, and v1 request models are already Pydantic; the committed JSON Schema stays language-neutral for other clients. Every envelope carries `"protocol": 1`, and changes within a major version are additive.

### 8. Permission hook points

Before a write or consequential command is applied, the service calls one hook:

```text
authorize(command, actor, targets) -> allow | allow(limits) | deny(reason) | ask(request)
```

`allow(limits)` carries F04's budgets (time, device, record count). `targets` lists each resource the command touches, with its current version and the actor of that version; only actors that commands recorded count, and a version the watcher recorded is `unknown`. On `ask` the result is `pending_approval` with an approval ID, except where the command cannot wait for the person (section 3). The request reaches the person as an ADR 0002 approval request when the actor is an agent, and otherwise as a desktop dialog. Only the person decides it (section 3). Once it is decided, the service checks the pins again, applies or rejects, and publishes the outcome on the change stream. An agent's tool call waits up to a time limit, then returns the pending status, which the agent follows with `workspace_command`.

A pending command never times out while its session lives. It becomes void, `rejected` with code `expired`, when the person stops the turn that asked, when its session ends, or when the service restarts. A turn that ends normally leaves it pending. The code is the protocol's; what the interface calls a voided request is the [workspace interaction](../design/workspace-interaction.md) document's.

Studio's own MCP tools are allowed at the runtime level, so `authorize` alone decides and nothing is asked twice; ADR 0002, section 6, says how for each runtime, and records what A02 and A03 showed. The v1 MCP grants are the first input to the policy. A server without a token keeps v1 behaviour exactly; for an agent session inside Studio, a granted operation is pre-approved and an ungranted one asks. The policy itself is F02 and F04.

Until F03 enforces read isolation for a runtime and platform, approvals are advisory against an agent that runs commands. Such an agent can read the service secret and act as `local`, or read another session's token. The history then records `local` or that session, never the person.

### 9. MCP tools

Operations keep their dotted names. MCP tool names use `_` instead, as v1's tools already do (`job_status`, `export_result`): one spelling, which both runtimes list (A02; A03, signed out). The details list the tools, including `datasets_import` and `experiments_create`, without which an agent could not turn its own CSV into a dataset and train a probe on it (plan 17, Demo 3). C03 adds `models_*`, `atlas_*`, `bench_*` and `train_*` tools that submit through `jobs.submit`. The v1 tools stay available, with v1 behaviour, when the server has no session token; they are deprecated in v2.0 and removed no earlier than v3.0.

## Consequences

- Agents get a working directory, and copying a project folder copies its files, state and results; the copy becomes a new project.
- Every v1 integer ID and route keeps working, and references reuse the IDs, so IDs in v1 job results still resolve. A non-owning service, such as `isd-studio serve` beside the desktop on one project, forwards that project's v1 writes to the owner; only when the owner cannot be reached does it answer 409 where v1 would have accepted the write.
- Studio state changes through one command path and one revision log, which C04 to C08 build on. Native tools change files too; the watcher records those changes but attributes them only loosely.
- The service keeps state per open project: a lock, a command queue, stream subscribers and tokens.
- v1.0 can still open its data directory but does not see v2.0 changes. Running both on one data directory at once is unsupported.
- SQLite in a project folder is at risk in cloud-synced or network folders, which v1's documentation already advises against for the data directory. Studio warns about the cloud-synced and network folders it recognises, uses a rollback journal instead of WAL on the network ones, and refuses none (section 2).

## Alternatives

| Alternative | Why not |
|---|---|
| Plain files in `.isd/`: a JSONL log as the source of truth, with a rebuildable index in the data directory | Easier to read, diff and sync, but needs replay and rebuilds. Worth revisiting if the warning about synced folders is not enough. |
| One optimistic lock per project, or a project-wide `base_rev` as the stale check | The first fails an agent's commands whenever the person changes anything. With the second, an agent sends the latest revision it has seen, not the one at which it read the resource, so the person's changes are overwritten. |
| CRDTs (Yjs, Automerge) | v2.0 has no concurrent text editing; artifacts change as whole files. |
| Git as the revision log | People and agents use git in the folder for their own work; Studio should not own their repository. |
| WebSockets for the stream | v1 turns them off and refuses them at the secret check; SSE needs neither change. |

## Open questions

1. Coordinates still unknown: a `cell` of an attention map (C05), a plotted point in a plot whose data has no rows (B09), and a model other than the first in a multi-model structure file, or an entry other than the first in a file with several entries (B09).
2. Values: the snapshot size cap (C04), the token lifetime (F02), the cap on references per revision event (C02), the cap on a session's unvisited background tabs (C05; eight for now, as in [workspace interaction](../design/workspace-interaction.md), section 5), the size cap on `view_state` (D04), and how long an agent's tool call waits for an approval before it returns the pending status (F04). ADR 0002, section 6, keeps both runtimes' MCP time limits above that wait, and records what A02 and A03 showed.
3. May each run of a position map name its own record, so that one structure links a complex of different RNAs, or of an RNA and a protein (C05)?

None of them blocks C02: the values can start as provisional settings, and the answers to 1 and 3 only add to the protocol. Each answer is recorded in an ADR of the issue that settles it, which adds to this one.
