# Previewing the workspace service

For development. It is off unless asked for, and it is not the switch of 2.0 ([#173](https://github.com/mbzuai-pai/ISD-Studio/issues/173)): the released application never turns it on. Use data made for the purpose.

## Turn it on

Three variables, and two folders of their own:

```bash
mkdir -p /tmp/isd-preview/data /tmp/isd-preview/projects
```

```bash
ISD_STUDIO_WORKSPACE_PREVIEW=1 ISD_STUDIO_DATA_DIR=/tmp/isd-preview/data ISD_STUDIO_PROJECTS_DIR=/tmp/isd-preview/projects uv run isd-studio serve
```

A client finds the service's secret through the data folder, so it needs the same `ISD_STUDIO_DATA_DIR`. A new data folder has no RiboLoop set up in it.

The service does not start, and says why, where one of the two folders is not named, or where either is one of the account's own (the default data folder or `ISD Studio Projects` in the home folder), lies in one or holds one. That is asked of what a path leads to, so a link or another letter case changes nothing. The folders that the data folder's list of projects names are asked the same. Nothing is written before the two folders have passed.

`GET /health` answers `"preview": "workspace"`.

## What it does

Version 1.0's routes, and with them the SDK, the CLI, the MCP server and the jobs, read and write project folders (see [the project store](project-store.md)):

- A project made through them is a folder in the projects folder. A project of version 1.0 in the data folder is copied into one at its first use. Version 1.0's datasets, records, experiments and artifacts stay in `workspace.sqlite3` as they were; the list of projects is kept in the same file, and a new project's number is taken there.
- Each write is a revision of its project, by whoever the request's secret names (`person` for the desktop's, `local` for the service secret), or by `studio` for what a job writes.
- Numbers are each project's own: the first dataset of a new project is 1. [The recorded answers](../../tests/fixtures/v1/answers-preview.json) list every value that differs from version 1.0's on the reference examples.
- The routes can answer 409 where a folder refuses what version 1.0's database could not (another service owns the project, its folder is gone or cannot be written, a service of version 1.0 runs), and 503 with `Retry-After` where another process is still copying the project after a minute.
- At a stop, jobs are cancelled and waited for during two seconds, then every project is closed, which leaves one store file in each. A job that has not ended by then is recorded as interrupted, and the log names its number.

The service's record in `run/` has no storage generation, so a service of version 1.0, or another preview, on the same data folder refuses the copying of a project. The record has `run`, a random value of this run, by which its own migration passes over its own record and no other.

## Known limits

- **A projects folder on a drive that stops answering stops every project.** The projects of a service are behind one lock, which is held while a folder is looked at. Listing still answers; reading and writing any project waits.
- The project routes of 2.0 (changes, state, events, commands, permissions) are not mounted yet, so no window can follow a preview.
- A request that has to copy a project of version 1.0 waits for the copy, which for a large one can outlast a client's 30 seconds.
- A service that does not own a project refuses a write to it. A job that such a service takes runs and then fails to record its result.
- A job's probes, reports and outputs stay in the data folder.
- There is no choice of folder, no way to open a folder or to take a project off the list, and no way to point Studio at a project that was moved, though its 404 asks for it.
- What a copied project has to tell (a folder left beside it, a missing file) is in the log and on no route.
- The Predict page keeps a chosen saved head when the project changes, which now can name another project's artifact.
