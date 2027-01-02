# Contributing to ISD Studio

Choose an [open issue](https://github.com/mbzuai-pai/ISD-Studio/issues) and check which [milestone](https://github.com/mbzuai-pai/ISD-Studio/milestones) it belongs to. Open a branch from `main` and reference the issue in your pull request. Coding agents also follow [AGENTS.md](AGENTS.md).

## Python package

From the repository root, install [uv](https://docs.astral.sh/uv/getting-started/installation/) and run the commands below. CI uses uv 0.11.2 and tests Python 3.11 and 3.14.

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

When you run the service by hand, set `ISD_STUDIO_CREDENTIAL_STORE=none`, so that it stores nothing in your system's keychain. Tests set it for themselves.

For scientific operations, see the [provider contract and examples](docs/development/providers.md).

The build creates a source archive and a wheel in `dist/`, and the last command checks that the wheel holds every import package `pyproject.toml` lists. When changing dependencies, run `uv lock` and commit the updated lockfile.

When you change a model in `src/isd_workspace_protocol/`, run `uv run --no-sync python packaging/generate_workspace_protocol.py` without `--check` and commit the JSON Schema and the TypeScript types it writes; CI fails when they are out of date. [Workspace protocol package](docs/development/workspace-protocol.md) explains the layout and the rules for the two reference parsers.

## Desktop frontend

Use Node.js 24 and npm. From the repository root, run the following commands.

```sh
cd apps/desktop
npm ci
npm run check
npx --no-install playwright install chromium
npm test
```

`npm run check` checks formatting and lint rules. `npm test` type-checks the frontend, builds it and runs the Chromium tests. They open the production bundle, a second bundle with the development-only pages, which Playwright makes itself as each run begins (`npm run build:pages`, in `dist-pages/`), and, where a test loads or changes a single module, the development server. `npx playwright test tests/<name>.spec.ts` runs one spec. Every run serves `dist`, whichever the spec, so run `npm run build` once in a new checkout (without it the run waits a minute and says only that a web server timed out), and again after a change if the spec opens the production bundle. In a bundle React says nothing of what is wrong with a component, and a module is no file of its own: a test that listens to the console for React, imports `/src/…` in the page or replaces a module uses the development server (`MODULES` in `tests/components-page.ts`), and replaces a module with `routeModule` of `tests/shell-page.ts` before `openShell`. What a development page fetches from the project lies in `tests/fixtures`, and a new development page, or a state that draws other parts, goes into `tests/development-pages.spec.ts`. The tests use ports 4173, 5175 and 5176 and stop if one is taken, so only one checkout can run them at a time. On a fresh Linux machine, use `playwright install --with-deps chromium` through npx to install the browser's system dependencies. Use `npm run dev` for local development.

To work on the interface in a browser, run `npm run dev` and open `http://localhost:5173/?fixture`. A fixture runtime (`src/fixture/runtime.ts`, the same one the Playwright specs use) stands in for the desktop app with a demo workspace; `?fixture=empty` starts with no project, `?fixture=reset` discards your changes to the demo, `?kit` shows the component kit described in `src/components/README.md`, and `?tokens` shows the design tokens in both themes (`src/design-system/README.md`). The fixture and these pages are development-only and are not in the production bundle.

`npm run shots` walks every page and state of that preview at 1440×900 and 1100×800 and writes PNG captures to `apps/desktop/shots/` (git-ignored). Attach before and after captures to pull requests that change the interface.

The user guide's desktop pages (`docs/user/desktop/`) show screenshots of the same preview. `npx playwright test --config scripts/docs/playwright.config.ts`, run in `apps/desktop`, regenerates all of them in `docs/user/desktop/img/` and fails if a page no longer reaches a state they show. Run it when an interface change alters a page the guide shows, and before a release, then commit the images and check that the guide's text still names the controls as the app does.

## Review and delivery

Every PR to `main` and every push to `main` runs the Python, desktop and distribution checks. Download the built frontend, wheel and source distribution from a successful Actions run.

Include test results in the PR. Changes to scientific behavior also need reference inputs, model settings, expected results and an appropriate comparison. Merge after the checks pass and a maintainer reviews the change. Where the maintainer has delegated a release's work to a lead, the review may instead come from a reviewer who did not write the change, as [AGENTS.md](AGENTS.md) describes. `main` is protected: changes arrive through pull requests, the Python, desktop frontend and distribution checks must pass, and force pushes are blocked. Desktop packaging runs only when application, runtime or packaging files change, so the branch rule does not require it; confirm that it passes before merging such a change. The [release checklist](https://github.com/mbzuai-pai/ISD-Studio/issues/27) tracks the remaining release requirements.
