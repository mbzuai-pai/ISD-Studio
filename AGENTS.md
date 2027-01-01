# Working rules for coding agents

These rules apply to every coding agent that changes this repository, whatever runtime it runs in. People follow [CONTRIBUTING.md](CONTRIBUTING.md); agents follow both. `CLAUDE.md` imports this file, so the rules live here.

ISD Studio is a local-first workspace for interpretable AI and scientific discovery: a Tauri desktop shell, a React frontend, and a Python service that also backs a CLI, a Python client and an MCP server. Version 1.0 is the scientific engine. Version 2.0 adds agent runtimes (Codex, Claude Code) and a redesigned workspace. Before you start, read the plan for the version you are working on: [v1.0](docs/development/v1.0-plan.md) or [v2.0](docs/development/v2.0-plan.md).

## Rules that are never optional

1. **Branches and pull requests only.** Changes reach `main` only through a merged pull request: never commit to it, push to it or force-push it. One issue per pull request; the pull request names the issue and uses `Closes #N` only if it completes it.
2. **Review before merge.** A pull request merges only when every check that ran on it is green, including Desktop packaging and Service secret when their files changed, and someone who did not write it has reviewed it and every blocking finding is resolved. An agent session that had no part in the change counts as a reviewer. The session that wrote the change does not count, and neither does any subagent it started. Merging is the maintainer's: an agent merges only when the maintainer has given it that job, and if you are not sure that you have it, you do not. Proposals are accepted as [docs/adr/README.md](docs/adr/README.md#status) describes.
3. **Releases and settings belong to the maintainer.** Do not create or move tags, publish releases, change the version, or change repository settings, branch rules, secrets or workflow permissions unless the maintainer asks for that change.
4. **The repository is public.** No file, commit, pull request, issue, log, recorded fixture or screenshot may contain a local file path, the name of a local user account, computer or host, a private email address, a token, key or password, or private research data. Use placeholders such as `/absolute/path/to/project`. Commit under the public identity the repository's history uses, not a default git identity. Names that are public on purpose stay: licence and copyright notices, the contact in SECURITY.md, the organisation in links.
5. **Ask first** before anything that costs money, needs credentials, installs software or is hard to undo. Installing the locked dependencies into the project (`uv sync --locked`, `npm ci`) is fine. Anything else asks first: a tool, a Python interpreter (uv downloads one if the version is missing), Playwright's browser, PyTorch or an agent runtime. Say what you need and wait for the answer.
6. **Leave credentials alone.** Never open, print, copy, store or forward a credential, key, token or credential file, including the credential stores of Codex and Claude Code. Asking a runtime whether it is signed in, through its own command or protocol, is fine.
7. **Report what happened.** Put the commands you ran and their results in the pull request, with local paths and machine names removed (rule 4). If a check failed or was skipped, say so. Do not describe untested work as tested.
8. **Security problems stay private.** If you find a vulnerability, do not describe it in a public issue, pull request or commit message. Stop and tell the person you are working for. The maintainer handles it as [SECURITY.md](SECURITY.md) describes.

## Layout

| Path | Contents |
| --- | --- |
| `apps/desktop/` | Desktop app: React and TypeScript in `src/` (`src/workspace-protocol/` holds the workspace protocol's generated types and its reference parser), the Tauri shell in `src-tauri/`, Playwright tests in `tests/` |
| `src/isd_studio/` | Python package: the local service, providers, jobs, workspace, CLI and MCP server. `workspace/` is a package: version 1's module, and the project registry, folder, owner lock and store of [ADR 0003](docs/adr/0003-workspace-protocol.md) ([how they work](docs/development/project-store.md)) |
| `src/isd_studio/skills/` | Studio's Agent Skills for Codex and Claude Code, one folder each ([conventions](docs/agent/skills.md)), checked by `packaging/check_skills.py`. A session gets them without their `tests/` ([ADR 0022](docs/adr/0022-studios-skills-reach-a-session-from-a-folder-of-its-own.md)) |
| `src/isd_workspace_protocol/` | Python package: the workspace protocol's models, reference parser and JSON Schema ([ADR 0003](docs/adr/0003-workspace-protocol.md), [how it is built](docs/development/workspace-protocol.md)). It imports nothing from `isd_studio` and needs pydantic, which only the `runtime` and `mcp` extras bring |
| `src/isd_agent_bridge/` | Python package: the agent bridge's interface models, the object the service passes in, a fake adapter, the process layer (runtime pipes, stop and the records of what runs), the Codex adapter (`codex/`: discovery, the app-server's JSON-RPC, sessions, events) and the models' JSON Schema ([ADR 0002](docs/adr/0002-agent-adapter-interface.md)). It imports `isd_workspace_protocol` and nothing from `isd_studio`, and needs pydantic, which only the `runtime` and `mcp` extras bring |
| `tests/` | Python tests; `tests/scientific/` holds reference comparisons; `tests/fixtures/workspace-protocol/` holds the reference vectors that the Python and TypeScript parsers share |
| `packaging/` | Sidecar build, package, release and offline checks, scientific validation scripts and bundled licence texts |
| `prototypes/` | Throw-away prototypes that drive an agent runtime (`prototypes/agent/codex/` for Codex, and the next one beside it), each with a README. They are linted and tested by CI, not packaged, and `src/`, `apps/` and `packaging/` do not import them. Their findings go in `docs/agent/` and their scrubbed recordings in `tests/fixtures/agent/` |
| `examples/` | Example projects and their checks |
| `docs/user/` | The user guide, built with MkDocs (`mkdocs.yml`) in strict mode |
| `docs/development/` | Plans and developer documentation |
| `docs/adr/` | Architecture decision records |
| `.github/` | CI workflows, the pull request template and issue templates |

Version 2.0 adds further folders (plan, section 12), among them `workflows/`. Create each one in the issue that first needs it. The agent bridge and the workspace protocol are not `packages/` but import packages under `src/`, `isd_agent_bridge` and `isd_workspace_protocol`, shipped in the `isd-studio` wheel ([ADR 0002](docs/adr/0002-agent-adapter-interface.md), section 1). Studio's Agent Skills are likewise not a `skills/` folder at the top but part of the `isd_studio` package, so that a checkout, the wheel and the desktop service read them at one place ([ADR 0022](docs/adr/0022-studios-skills-reach-a-session-from-a-folder-of-its-own.md)).

## Checks

Run the checks for what you changed before you ask for review. Run each block from the repository root. The workflows in `.github/workflows/` are the reference, and they pin the versions of uv, Python and Node.js.

Python:

```sh
uv sync --locked --extra runtime --python 3.11
uv run --no-sync ruff check
uv run --no-sync ruff format --check
uv run --no-sync mypy
uv run --no-sync python packaging/generate_workspace_protocol.py --check
uv run --no-sync pytest
uv build --no-sources
uv run --no-project python packaging/check_wheel_packages.py dist/*.whl
```

Desktop frontend:

```sh
cd apps/desktop
npm ci
npm run check
npx --no-install playwright install chromium
npm test
```

User guide:

```sh
uv run --no-project --with-requirements docs/requirements.txt mkdocs build --strict
```

CI also runs these. Run them when your change touches what they cover, and if you could not, say so in the pull request:

- probe fitting and the MKL guard on CPU PyTorch (`tests/test_probe_training.py`, `tests/test_mkl_first_call.py`; both are skipped without PyTorch);
- the example projects with the test double, and a check that `examples/train/gc-content.csv` is what `examples/train/make_dataset.py` writes (`docs.yml`);
- `cargo fmt --check` on `apps/desktop/src-tauri/`, `packaging/set_version.py --check` and the installer builds (`desktop-packaging.yml`, when desktop, service or packaging files change);
- the service-secret tests on macOS and Windows (`service-secret.yml`).

[CONTRIBUTING.md](CONTRIBUTING.md) explains the fixture preview, the component kit page, interface captures and the guide's screenshots. If a tool is missing on the machine, rule 5 applies.

## Making a change

- **Start from the issue.** Its acceptance criteria define done. If the issue is wrong or too large, say so in the issue instead of quietly doing something else.
- **Keep the change small** enough to review in one sitting. Do not mix refactoring with a change in behaviour.
- **Tests come with the change.** New behaviour has a test. A bug fix has a test that failed before the fix.
- **Scientific behaviour.** A change that can alter model outputs, metrics or evaluation needs reference inputs, model settings, expected results and a comparison with a stated tolerance. Never adjust a reference value to make a test pass.
- **Compatibility.** v1.0 projects, REST routes, the Python client, the CLI and the MCP server keep working in v2.0. Add fields, routes, commands and tools; do not remove or rename any of them without an ADR.
- **Interface changes.** Build from the component kit ([its README](apps/desktop/src/components/README.md)) and, once they exist, the specifications in `docs/design/`. Attach before and after captures to the pull request.
- **Decisions.** A choice that later work depends on goes in an ADR ([how](docs/adr/README.md)). Do not rewrite an accepted decision in place; write a new ADR that supersedes it.
- **Dependencies.** When you add or change one, update the lockfile in the same pull request and check that its licence is compatible with Apache-2.0 distribution ([licensing](docs/development/licensing.md)).
- **Generated files.** Regenerate them; do not edit them by hand: `uv.lock` (`uv lock`), `apps/desktop/package-lock.json` (npm), `apps/desktop/src-tauri/Cargo.lock` (cargo), `docs/requirements.txt` (the command in its first lines), the protocol's `src/isd_workspace_protocol/schema/` and `apps/desktop/src/workspace-protocol/types.ts` (`packaging/generate_workspace_protocol.py`), the bridge's `src/isd_agent_bridge/schema/` (`python -m isd_agent_bridge.schema_export --write`), `examples/train/gc-content.csv` (`examples/train/make_dataset.py`), `examples/bench/reports/yeast-gc/` (`examples/bench/reports/regenerate.py`) and the guide's screenshots in `docs/user/desktop/img/` ([CONTRIBUTING.md](CONTRIBUTING.md)). The version changes only for a release, through `packaging/set_version.py` (rule 3).
- **Keep heavy and third-party material out.** Never commit model weights, checkpoints, SAEs, datasets other than the small example inputs, caches or build output. RiboLoop's code and weights, PyTorch and NVIDIA libraries belong to the optional provider. They never enter this repository or Studio's wheel, sidecar or installers ([licensing](docs/development/licensing.md)).
- **Branches, commits and pull request titles.** Name branches `<area>/<short-name>`, for example `docs/c01-workspace-protocol`. A commit message or pull request title is one imperative sentence that says what changed, with the plan ID in parentheses when there is one: `Define the workspace protocol (C01)`. A prefix such as `docs:` or `ci:` is fine. Pull requests are squash-merged, so the title becomes the commit on `main`. Put the reason in the body.
- **Writing.** Documentation and interface text are plain and direct: say what a thing does and what the reader should do. Use the terms in the [glossary](docs/user/glossary.md).

## Version 2.0: working with agent runtimes

- **Studio integrates agents; it does not build one.** The bridge carries messages, events and approvals. It may normalize event formats for display; it does not plan, choose tools or change what an agent says, and it does not reduce Codex and Claude Code to what they have in common.
- **Constrain execution, not reasoning.** Limits belong in permissions, sandboxing and approvals, not in prompts that tell an agent how to think.
- **One permission policy.** A permission applies the same way through REST, the Python client, the CLI, MCP and the workspace (plan, section 10). Do not add a path around it.
- **Skills and workflows are optional.** They never restrict the agent's tools or impose a fixed procedure (plan, sections 9 and 20).
- **The user's runtime, the user's sign-in.** Studio launches the Codex and Claude Code the user installed and does not bundle them. It never collects, proxies or reuses Claude subscription credentials (plan, section 5.2) and never reads the runtimes' credential stores. ADR 0001 sets which sign-in paths Studio supports and the few credentials it may keep in the OS keychain. Do not add others.
- **Tests that start a real agent turn** spend the maintainer's subscription or API credit. Run them only when the maintainer, or whoever the maintainer put in charge of the work, asks (rule 5), and never in CI. Name the cheapest model that supports what the test needs in the test itself; never rely on the runtime's default. Keep prompts short. Test protocol and adapter logic against recorded events instead. Before you commit a recording, remove paths, account names, email addresses and session tokens.
- **Generated content is untrusted.** HTML, SVG, notebooks and scripts that an agent produced or a project contains are rendered without privileged access to the desktop application.
- **The window never holds a secret.** Requests to the local service go through the shell, as in v1.0 ([local interfaces](docs/development/local-interfaces.md#service-secret-and-threat-model)).
