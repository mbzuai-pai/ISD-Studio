# Workspace protocol package

[ADR 0003](../adr/0003-workspace-protocol.md) defines the protocol that the service, the agent bridge, the MCP server and the desktop share, and [its details](../design/workspace-protocol-details.md) hold the tables. This page says where the protocol lives in the repository and how to change it.

## Where it lives

The import package `isd_workspace_protocol` is in `src/` beside `isd_studio` and ships in the same `isd-studio` wheel. `[tool.uv.build-backend] module-name` in `pyproject.toml` lists every import package of that wheel.

| Path | Contents |
| --- | --- |
| `src/isd_workspace_protocol/refs.py` | The grammar of resource references, the parser, the canonical spelling and `ResourceRef`, the wire form `{"uri", "label"}`. |
| `src/isd_workspace_protocol/state.py` | `Actor`, `WorkspaceState`, `WorkspaceView` and what they hold (tabs, selection, marks). |
| `src/isd_workspace_protocol/commands.py` | `Command` and its `Target`, `Result`, `CommandError` and the error codes with their HTTP statuses. |
| `src/isd_workspace_protocol/revisions.py` | `Revision`, one entry of a project's log. |
| `src/isd_workspace_protocol/v1.py` | Version 1's resource shapes (`Project`, `Dataset`, `DatasetRecord`, `Experiment`, `Artifact`, `Job`), typed as the database has them. |
| `src/isd_workspace_protocol/json_schema.py` | The list of exported models and the JSON Schema export. |
| `src/isd_workspace_protocol/schema/workspace-protocol.schema.json` | The JSON Schema, committed and shipped in the wheel for clients in other languages. Generated. |
| `apps/desktop/src/workspace-protocol/types.ts` | The TypeScript types, generated from that schema. |
| `apps/desktop/src/workspace-protocol/refs.ts` | The TypeScript reference parser. Written by hand, in step with `refs.py`. |
| `tests/fixtures/workspace-protocol/refs.json` | The test vectors both parsers pass. |

The package imports nothing from `isd_studio` or `isd_agent_bridge`, and a test checks that. It needs pydantic, which is in the `runtime` and `mcp` extras and not in the base install, so `isd_studio.client` and `isd_studio.cli` never import it; a test checks that too.

## Changing a model

The Pydantic models are the source. After you change one, regenerate the two committed outputs and commit them with the change:

```sh
uv run --no-sync python packaging/generate_workspace_protocol.py
```

CI runs the same script with `--check` and fails when either file differs from what the models generate, so the desktop's types cannot drift from the service's. The script writes the TypeScript from the committed schema with its own small generator. It stops, instead of guessing a type, at any JSON Schema keyword it does not know and at a node that puts a reference, a union or a constant beside the structure of an object or an array. Teach it the case, with a test, before you use one.

Changes within protocol version 1 only add: a new field is optional or has a default, and a reader ignores fields it does not know (`ProtocolModel`). A message that the service validates before it acts, such as `Command` and its `Target`, refuses unknown fields.

## Changing the reference grammar

References have two parsers, `refs.py` and `refs.ts`, and one specification (ADR 0003, section 1, and the details' "Reference spelling and validity"). Neither parser uses a general URL parser, because those remove dot segments.

A change to a rule is a change to both files and to `tests/fixtures/workspace-protocol/refs.json`. The vectors give, for each valid reference, the parts it parses to and its canonical spelling, and for each invalid one a stable reason code, so that a parser cannot pass by failing for the wrong cause. Python reads them in `tests/test_workspace_protocol_refs.py` and TypeScript in `apps/desktop/tests/workspace-protocol.spec.ts`. Write the expected values by hand: a vector computed by one of the parsers tests nothing.

The parser decodes percent-escapes in either case and accepts escapes of unreserved characters in an ID or a model's or SAE's version (a revision, a fingerprint and `absent` are written exactly), and writes the canonical spelling back (uppercase hex, escaping exactly the characters outside RFC 3986's unreserved set). Everything else that differs from the canonical spelling is invalid: an uppercase UUID, a leading zero, a trailing slash. It does not check what needs the project: that a record or region exists, or that a file path stays inside the folder after symlinks are resolved.

No ID holds a NUL character. A file path is written with `/` only, has no drive (`C:`) and is relative, so that it means the same on every system: on Windows a backslash or a drive names an absolute path or another folder, and a reference is read on other machines than the one that wrote it. A model's or SAE's ID is any non-empty text, because Studio's own IDs for them (`10M-Alpha`, `RiboLoop-SAE-10M16X-Final`) are names, not paths. Whatever resolves one looks it up among the installed models or the SAE catalogue and never builds a path from it.

## The wheel

`uv build --no-sources` makes one wheel. `packaging/check_wheel_packages.py` reads the list in `pyproject.toml` and the wheel's file list and fails if a listed package, or a data file such as the schema, is missing, or if the wheel holds a package that is not listed. It reads file names, because `isd_workspace_protocol` cannot be imported without an extra.

```sh
uv build --no-sources
uv run --no-project python packaging/check_wheel_packages.py dist/*.whl
```
