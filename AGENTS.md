# Working rules for coding agents

These rules apply to every coding agent that changes this repository, whatever runtime it runs in. People follow [CONTRIBUTING.md](CONTRIBUTING.md); agents follow both. `CLAUDE.md` imports this file, so the rules live here.

ISD Studio is a local-first workspace for interpretable AI and scientific discovery: a Tauri desktop shell, a React frontend, and a Python service that also backs a CLI, a Python client and an MCP server. Version 1.0 is the scientific engine. Version 2.0 adds agent runtimes (Codex, Claude Code) and a redesigned workspace. Before you start, read the plan for the version you are working on: [v1.0](docs/development/v1.0-plan.md) or [v2.0](docs/development/v2.0-plan.md).

## Rules that are never optional

1. **Branches and pull requests only.** Branch from `main`. Never commit to `main`, push to it or force-push it. One issue per pull request, and the pull request names the issue.
2. **Review before merge.** A change merges when the checks are green and someone who did not write it has reviewed it. An agent session that had no part in the change counts as a reviewer; the session that wrote it does not. Proposals under `docs/adr/` and `docs/design/` are accepted by the maintainer, or by the lead the maintainer has put in charge of the release.
3. **Releases and settings belong to the maintainer.** Do not create or move tags, publish releases, or change repository settings, branch rules, secrets or workflow permissions unless the maintainer asks for that change.
4. **The repository is public.** Nothing in a file, commit message, pull request, issue, log or screenshot may contain a local path, user name, host name, account name, token or private research data. Use placeholders such as `/absolute/path/to/project`.
5. **Ask first** before anything that costs money, needs credentials, installs software on someone's machine or is hard to undo. Say what you need and wait for the answer.
6. **Leave credentials alone.** Never read, print, copy, store or forward a credential, including the sign-in state of Codex and Claude Code.
7. **Report what happened.** Put the commands you ran and their results in the pull request. If a check failed or was skipped, say so. Do not describe untested work as tested.

## Layout

| Path | Contents |
| --- | --- |
| `apps/desktop/` | Desktop app: React and TypeScript in `src/`, the Tauri shell in `src-tauri/`, Playwright tests in `tests/` |
| `src/isd_studio/` | Python package: the local service, providers, jobs, workspace, CLI and MCP server |
| `tests/` | Python tests; `tests/scientific/` holds reference comparisons |
| `packaging/` | Sidecar build, package checks and scientific validation scripts |
| `examples/` | Example projects and their checks |
| `docs/user/` | The published user guide, built with MkDocs in strict mode |
| `docs/development/` | Plans and developer documentation |
| `docs/adr/` | Architecture decision records |
| `docs/design/` | Design system and interaction specifications |

Version 2.0 adds `packages/agent-bridge/`, `packages/workspace-protocol/`, `skills/` and `workflows/` (plan, section 12). Create each one in the issue that first needs it.

## Checks

Run the checks for what you changed before you ask for review. CI runs the same commands.

Python, with uv 0.11.2 (CI tests Python 3.11 and 3.14):

```sh
uv sync --locked --extra runtime --python 3.11
uv run --no-sync ruff check
uv run --no-sync ruff format --check
uv run --no-sync mypy
uv run --no-sync pytest
```

Desktop frontend, with Node.js 24:

```sh
cd apps/desktop
npm ci
npm run check
npm test
```

User guide:

```sh
uv run --no-project --with-requirements docs/requirements.txt mkdocs build --strict
```

[CONTRIBUTING.md](CONTRIBUTING.md) explains the fixture preview, the component kit page, interface captures and the guide's screenshots. If a tool is missing on the machine, rule 5 applies: do not install it yourself.

## Making a change

- **Start from the issue.** Its acceptance criteria define done. If the issue is wrong or too large, say so in the issue instead of quietly doing something else.
- **Keep the change small** enough to review in one sitting. Do not mix refactoring with a change in behaviour.
- **Tests come with the change.** New behaviour has a test. A bug fix has a test that failed before the fix.
- **Scientific behaviour.** A change that can alter model outputs, metrics or evaluation needs reference inputs, model settings, expected results and a comparison with a stated tolerance. Never adjust a reference value to make a test pass.
- **Compatibility.** v1.0 projects, REST routes, the Python client, the CLI and the MCP server keep working in v2.0. Add fields; do not remove or rename them without an ADR.
- **Interface changes.** Build from the component kit ([its README](apps/desktop/src/components/README.md)) and the specifications in `docs/design/`. Attach before and after captures to the pull request.
- **Decisions.** A choice that later work depends on goes in an ADR ([how](docs/adr/README.md)). Do not rewrite an accepted decision in place; write a new ADR that supersedes it.
- **Dependencies.** When you add or change one, update the lockfile in the same pull request and check that its licence is compatible with Apache-2.0 distribution ([licensing](docs/development/licensing.md)).
- **Commit messages.** One sentence in the imperative that says what changed, with the plan ID in parentheses: `Define the workspace protocol (C01)`. A prefix such as `docs:` or `ci:` is fine where it helps. Put the reason in the body.
- **Writing.** Documentation and interface text are plain and direct: say what a thing does and what the reader should do. Use the terms in the [glossary](docs/user/glossary.md).

## Version 2.0: working with agent runtimes

- **Studio integrates agents; it does not build one.** The bridge carries messages, events and approvals. It does not plan, choose tools or rewrite what an agent says, and it does not reduce Codex and Claude Code to what they have in common.
- **Constrain execution, not reasoning.** Limits belong in permissions, sandboxing and approvals, not in prompts that tell an agent how to think.
- **The user's runtime, the user's sign-in.** Studio launches the runtime the user installed and never collects, stores or forwards subscription credentials. The ADRs record which sign-in and distribution paths are supported.
- **Tests that start a real agent turn** use the cheapest model the runtime offers and a short prompt. They run only when someone asks for them, never in CI by default. Test protocol and adapter logic against recorded events instead.
- **Generated content is untrusted.** HTML, SVG, notebooks and scripts that an agent produced or a project contains are rendered without privileged access to the desktop application.
- **The window never holds a secret.** Requests to the local service go through the shell, as in v1.0 ([local interfaces](docs/development/local-interfaces.md#service-secret-and-threat-model)).
