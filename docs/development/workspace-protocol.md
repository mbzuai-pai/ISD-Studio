# Workspace protocol package

[ADR 0003](../adr/0003-workspace-protocol.md) defines the protocol that the service, the agent bridge, the MCP server and the desktop share, and [its details](../design/workspace-protocol-details.md) hold the tables. This page says where the protocol lives in the repository and how to change it.

## Where it lives

The import package `isd_workspace_protocol` is in `src/` beside `isd_studio` and ships in the same `isd-studio` wheel. `[tool.uv.build-backend] module-name` in `pyproject.toml` lists every import package of that wheel.

| Path | Contents |
| --- | --- |
| `src/isd_workspace_protocol/refs.py` | The grammar of resource references, the two ways to check one (created and read), the canonical spelling and `ResourceRef`, the wire form `{"uri", "label"}`. |
| `src/isd_workspace_protocol/state.py` | `Actor`, `WorkspaceState`, `WorkspaceView` and what they hold (tabs, selection, marks). |
| `src/isd_workspace_protocol/commands.py` | `Command` and its `Target`, `Result`, `CommandError` and the error codes with their HTTP statuses. |
| `src/isd_workspace_protocol/revisions.py` | `Revision`, one entry of a project's log. |
| `src/isd_workspace_protocol/reads.py` | What `workspace.resolve` and `workspace.get` answer. |
| `src/isd_workspace_protocol/structures.py` | What the read of a structure file answers, for a secondary structure and for a 3D model. |
| `src/isd_workspace_protocol/figures.py` | What the read of a figure file answers. |
| `src/isd_workspace_protocol/tables.py` | What the read of a table file answers: one page of it. |
| `src/isd_workspace_protocol/text.py` | What the read of a text file answers: some of its lines. |
| `src/isd_workspace_protocol/v1.py` | Version 1's resource shapes (`Project`, `Dataset`, `DatasetRecord`, `Experiment`, `Artifact`, `Job`), typed as the database has them. |
| `src/isd_workspace_protocol/jobs.py` | The parameters of the six scientific job operations (`models.predict`, `models.embed`, `atlas.inspect`, `models.train_probe`, `models.apply_probe`, `bench.compare`), and `JOB_PARAMETERS`, which names the model of each. The service checks a job with them. They are version 1's requests: `tests/test_v1_contract.py` holds what they accept and refuse, and the service's OpenAPI document, to what `tests/fixtures/v1/` recorded, and says how to record a change that is meant. |
| `src/isd_workspace_protocol/json_schema.py` | The list of exported models and the JSON Schema export. |
| `src/isd_workspace_protocol/schema/workspace-protocol.schema.json` | The JSON Schema, committed and shipped in the wheel for clients in other languages. Generated. |
| `apps/desktop/src/workspace-protocol/types.ts` | The TypeScript types, generated from that schema. |
| `apps/desktop/src/workspace-protocol/refs.ts` | The TypeScript reference parser. Written by hand, in step with `refs.py`. |
| `tests/fixtures/workspace-protocol/refs.json` | The test vectors both parsers pass. |
| `tests/fixtures/v1/` | What version 1 did, recorded: the OpenAPI document and the job parameters (`tests/test_v1_contract.py`), and the service's answers on the three projects of `examples/`, with stand-ins for the model (`tests/test_v1_reference_answers.py`), which version 2's MCP tools have to give too. |

The package imports nothing from `isd_studio` or `isd_agent_bridge`, and a test checks that. It needs pydantic, which is in the `runtime` and `mcp` extras and not in the base install, so `isd_studio.client` and `isd_studio.cli` never import it; a test checks that too.

## Readers accept what they do not know

Changes within protocol version 1 only add (ADR 0003, section 7), and a folder that a newer Studio wrote has to open in an older one, with what the older one does not know shown as unknown, not failing as a whole. The ADR says that `invalid` applies only to spelling and to checks made when a reference is created (section 1). The models follow from that:

- **A reference is checked in full where it is created, and for spelling only where it is read.** *Created* is `Target` in a command, `parse_ref` (`parseRef`), `format_ref`, `canonical_ref`, and every operation that makes a reference: a kind, a nesting, an ID or a version form outside protocol 1 is `invalid`. *Read* is `ResourceRef` in every other model and `read_ref` (`readRef`): the scheme, the project's UUID, `<kind>/<id>` pairs, the escapes and at most one `v`. A reader accepts a kind it does not know with any non-empty ID, any nesting under it and any version form. It keeps the text exactly as written, never rewrites it, and the parsed result says `unknown`; the service resolves such a reference as `unresolved`. A reference the reader understands is still stored in canonical spelling.
- **Reading checks what could name a place outside the project in `file` segments and for NUL only.** The file-path rules apply to every `file` segment, wherever it stands, and no ID holds a NUL character. Every other ID of a reference read as unknown is unchecked text, whatever its kind (`…/run/..%2F..%2Fx` reads as unknown with the run ID `../../x`). So whatever resolves a reference resolves only one whose `unknown` is false, and resolves any other as `unresolved` without looking at its parts.
- **The four closed sets accept any string when read:** error codes, result statuses, actor kinds and selection shapes. The schema and the TypeScript types still list the known values, so a client sees them. An unknown error code is still a rejection. An unknown result status means the command is not known to have applied, so the client reads the state again. An unknown actor kind is shown as unknown. An unknown selection shape is no shape (`WorkspaceSelection.shape` reads it as `null`, because its other fields are the newer shape's own).
- **`Command` stays strict in every part,** as the one message the service validates before it acts: its targets are `Target`s, and it refuses unknown fields, a `protocol` other than 1 and an operation that is not spelled `<area>.<name>`. Its `args` is an open dictionary, so a reference inside it is not checked by `Command`: an operation's own argument model types a reference that it stores as `Target`, not as `ResourceRef`, or the read check lets a kind that protocol 1 does not have through when the reference is created.
- **A reader never writes back what it read.** These models drop fields they do not know (`extra="ignore"`) and read an unknown selection shape as `null`. So a value read through them and written with `model_dump()` loses what a newer Studio wrote. Whatever stores protocol data changes the stored JSON in place, only the keys an operation sets. It never rewrites what does not change: a revision, a frozen selection, a mark or a stored result. For the same reason a reference read as unknown is never formatted: `format_ref` (`formatRef`) and `str()` raise with the reason `unknown`, because its parts may pass the grammar and, re-spelled, name another reference (a residue whose chain ID holds an escaped colon). A log writes the model's `uri`, not the parsed reference.

So a new error code, status, actor kind, shape, kind, nesting or version form is a change that only adds. One condition keeps it readable by an older reader: it is spelled as protocol 1 spells references. The details list what that means, in "Reference spelling and validity".

## Changing a model

The Pydantic models are the source. After you change one, regenerate the two committed outputs and commit them with the change:

```sh
uv run --no-sync python packaging/generate_workspace_protocol.py
```

CI runs the same script with `--check` and fails when either file differs from what the models generate, so the desktop's types cannot drift from the service's. The script writes the TypeScript from the committed schema with its own small generator. It stops, instead of guessing a type, at any JSON Schema keyword it does not know and at a node that puts a reference, a union or a constant beside the structure of an object or an array. Teach it the case, with a test, before you use one.

There are two such generations now. The agent bridge's types, `apps/desktop/src/agent-bridge/types.ts`, are written from `src/isd_agent_bridge/schema/bridge.schema.json` by `packaging/generate_agent_bridge_types.py`, which uses this generator. After a change to a bridge model, write its schema and then the types:

```sh
uv run --no-sync python -m isd_agent_bridge.schema_export --write
uv run --no-sync python packaging/generate_agent_bridge_types.py
```

The script has `--check` too, which a Python test runs; no step of CI names it. In the types, an event, a request and a session scope are unions by `kind`, and `ResourceRef` and `WorkspaceView` are the protocol's own. A newer service may send a kind the window does not have, so a reader asks `events.ts`, written by hand beside them, before it reads by kind. Only kinds are guarded: a `reason`, `state`, `status` or error `code` that a newer service adds is typed as impossible, so a reader of one keeps a `default`.

Changes within protocol version 1 only add: a new field is optional or has a default, and a reader ignores fields it does not know (`ProtocolModel`). A message that the service validates before it acts, such as `Command` and its `Target`, refuses unknown fields. The rule above covers values.

The generator opens a set of literal strings only where the set stands inline beside a plain string, which is what `Literal[...] | str` gives. A set reached through a `$ref` (a Python `Enum`, say) would not be opened, and `X | string` would be printed. Use `Literal` for a closed set that readers accept any string for.

## Recorded agent events

The files in `apps/desktop/tests/fixtures/agent-events/` hold what a session's event stream sends in one scenario each, so that the window's tests read the service's own output and not events made up by hand. `packaging/record_agent_events.py` writes them: it drives the bridge's core with the Codex adapter against the stand-in `codex` of the Python tests, and starts no real runtime. After a change that alters an event, write them again and commit them with the change (macOS or Linux):

```sh
uv run --no-sync python packaging/record_agent_events.py
```

`tests/test_agent_recorded_events.py`, which CI runs, records them again, fails where a file differs or where a file is there that no scenario writes, and checks each event against its kind's model. Times, IDs and folders are replaced by fixed ones and `raw` is empty. The recorder deletes no file, so remove the file of a scenario that you remove. Biome does not format these files (`apps/desktop/biome.json`).

## Changing the reference grammar

References have two parsers, `refs.py` and `refs.ts`, and one specification (ADR 0003, section 1, and the details' "Reference spelling and validity"). Neither parser uses a general URL parser, because those remove dot segments.

A change to a rule is a change to both files and to `tests/fixtures/workspace-protocol/refs.json`. The vectors give each reference two outcomes, created and read. For a valid reference they are the parts it parses to and its canonical spelling, the same when read. For an invalid one, a stable reason code for the created check, so that a parser cannot pass by failing for the wrong cause, and a `read` for the reader: the parts of the unknown reference it accepts, or the reason it still refuses it for when that is not the created one. Python reads them in `tests/test_workspace_protocol_refs.py` and TypeScript in `apps/desktop/tests/workspace-protocol.spec.ts`. Write the expected values by hand: a vector computed by one of the parsers tests nothing.

The parser decodes percent-escapes in either case and accepts escapes of unreserved characters in an ID or a model's or SAE's version (a revision, a fingerprint and `absent` are written exactly), and writes the canonical spelling back (uppercase hex, escaping exactly the characters outside RFC 3986's unreserved set). Everything else that differs from the canonical spelling is invalid: an uppercase UUID, a leading zero, a trailing slash. It does not check what needs the project: that a record or region exists, or that a file path stays inside the folder after symlinks are resolved. That last check has to run on the path as the service's operating system resolves it, not only on the parsed text: on Windows `a:b.txt` names a stream of `a`, a name loses its trailing dots and spaces, and names such as `CON` are reserved, and none of these leaves the folder by the parser's rules.

No ID holds a NUL character. A file path is written with `/` only, has no drive (`C:`) and is relative, so that it means the same on every system: on Windows a backslash or a drive names an absolute path or another folder, and a reference is read on other machines than the one that wrote it. A model's or SAE's ID in a reference is the short name that version 1 uses (`10M-Alpha`, `RiboLoop-SAE-10M16X-Final`, the keys of `MODELS` and of v1's SAE dictionaries, `DICTIONARIES`), never the field that version 1 calls `model_id`, which is the Hugging Face repository: when a reference is created it holds no `/` or `\` and is not `.` or `..`. When one is read it is any non-empty text, so whatever resolves it looks it up among the installed models or v1's SAE dictionaries and never builds a path from it. A record's ID and a chain ID are also any text, and also never become a path.

## The wheel

`uv build --no-sources` makes one wheel. `packaging/check_wheel_packages.py` reads the list in `pyproject.toml` and the wheel's file list and fails if a listed package, or a data file such as the schema, is missing, or if the wheel holds a package that is not listed. It reads file names, because `isd_workspace_protocol` cannot be imported without an extra.

```sh
uv build --no-sources
uv run --no-project python packaging/check_wheel_packages.py dist/*.whl
```
