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
- At a stop, the streams end first. Jobs are cancelled and waited for during two seconds, then every project is closed, which leaves one store file in each. A job that has not ended by then is recorded as interrupted, and the log names its number. A project whose folder does not answer is not closed, and the log names its folder.

The service's record in `run/` has no storage generation, so a service of version 1.0, or another preview, on the same data folder refuses the copying of a project. The record has `run`, a random value of this run, by which its own migration passes over its own record and no other.

## The routes of 2.0

While it runs, a preview also serves a project's routes of 2.0 (ADR 0003 and [ADR 0006](../adr/0006-credentials-permissions-and-session-tokens.md)), under `/workspace/projects/{project}`, where `{project}` is the number or the UUID:

- **Reads:** `state`, `resolve`, `resource`, `resources`, `changes` and its stream `events`. A read copies nothing, so a project of version 1.0 has none of these until a route of version 1.0 or a command has used it.
- **Commands:** `commands`, with the operations that set the view, with labels, and with `jobs.submit` and `jobs.cancel` (see [jobs](jobs.md)), and the person's `decision` on a command that waits. A command waits only where somebody can answer: from an external session, and from anybody to a service without the desktop's window, what would be asked is refused with 403. One whose permission cannot be checked just now gets 503 and is to be sent again.
- **Session tokens:** an external session, made with the permission routes, has its token file in the data folder's `run/sessions/` while this service holds its project; the file says closed after a stop. A token opens the routes above of its own project, and `GET /session`.

When a session ends, Follow of it goes off and what it asked can no longer be approved: at once where the end came through this service, within two seconds otherwise (its limits of time, or another service on the same data folder).

## A project folder that stops answering

A folder on a drive that has stopped answering (a network share, a drive that was pulled) holds up its own project. Other projects are read and written as before, sessions are ended and changed, and a stop closes them.

A request of the project gets 503 with `Retry-After`, "The folder of this project does not answer", once a call in that folder has taken 15 seconds. Before that it is told that the project is busy: at once where four calls in the folder have taken 2 seconds, and where one has, at most four more wait for it. The same words are said of a healthy project where one operation takes that long, such as the import of a very large file. Nothing is closed or released for a folder that does not answer: the service goes on when it answers again.

Nor is a folder taken for a copy while the listed one does not answer, which may be the same folder under a path that has gone stale (a share that came back under another name). Opening it gets the same 503 until the listed folder answers, or the project is taken off the list.

**A write that is still going after 8 seconds**, when a stop ends the process:

- Its caller gets no answer and cannot tell what came of it. The write is there whole or not at all.
- The project is not closed. Its next owner recovers it, from the log (`-wal`) on a local disk or the rollback journal on a network one; until an owner has, a reader of a network project is told that it was interrupted.
- A command that makes a revision is kept with its result in the project, in the same transaction: sending the same ID again gives the stored result, or applies it once. A write of version 1.0's routes has no ID, so look before you repeat it. A command that sets the view is in memory only.
- A job whose result was in that write reads as interrupted at the next start.
- A call that the system cannot interrupt (a hard NFS mount) can keep the process alive past its end. It then still holds that project's lock, and a new service only reads that project.

A drive that hangs has not been tried: the tests make the calls into a folder wait.

## Known limits

- **Jobs have one worker for every project.** A job that is stuck in a folder that does not answer stops every project's jobs, and cancel cannot reach it.
- Each request that is already inside a folder when it stops answering keeps one of the service's 40 threads until the folder answers. About eight such folders can take them all.
- Studio's data folder is taken to answer: the list of projects, the settings, the tokens and the jobs are there. So is the projects folder by the first use of a project of version 1.0, which copies into it.
- A file that is read or written outside a project's database (a dataset's, an artifact's) is refused once the folder is known not to answer; one that is under way keeps its thread.
- There are no agent routes: no session runs inside Studio, and only external sessions have tokens. The desktop's window does not use the routes of 2.0 yet.
- A request that has to copy a project of version 1.0 waits for the copy, which for a large one can outlast a client's 30 seconds.
- A service that does not own a project refuses a write to it, and a job for it.
- A job's probes, reports and outputs stay in the data folder.
- There is no choice of folder, no way to open a folder or to take a project off the list, and no way to point Studio at a project that was moved, though its 404 asks for it.
- What a copied project has to tell (a folder left beside it, a missing file) is in the log and on no route.
- The Predict page keeps a chosen saved head when the project changes, which now can name another project's artifact.
