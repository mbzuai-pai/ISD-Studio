# Project registry, folder and store

[ADR 0003](../adr/0003-workspace-protocol.md), section 2, says where a project lives and who may write it. This page says how `src/isd_studio/workspace/` does that, what the code does when a process dies at each step, and what the tests do not cover. [Workspace protocol package](workspace-protocol.md) covers the models; nothing here reads a version 1 database yet (migration is a later piece).

## Where it lives

`src/isd_studio/workspace/` is a package. Version 1's `workspace.py` is `v1.py`, and `__init__.py` re-exports what it had, so `from isd_studio import workspace` and `workspace.project(...)` work as before. Importing a new module does not replace one of those names, and a test checks that: a submodule named `project` would replace the function `workspace.project`, which is why the module that opens projects is `projects.py`. New modules are imported by name; `__init__` does not import them, so nothing that still uses version 1 imports pydantic or the protocol package.

| Module | Holds |
| --- | --- |
| `installation.py` | The installation ID, a UUID in `installation.json` in the data directory, made once and race-free. |
| `registry.py` | The project registry in `workspace.sqlite3`. |
| `projectfile.py` | `.isd/`, its `.gitignore` and `project.json`. |
| `lock.py` | The owner lock on `.isd/lock`. |
| `store.py` | The project store, `.isd/studio.sqlite3`. |
| `hazard.py` | Recognising cloud-synced and network folders, and the wording of the warning. |
| `projects.py` | `Projects`, what a service holds for one data directory: `open`, `create`, `get`, `locate`, `forget`, `rename`, and the folder identity rules. |

No module asks for the Studio data directory. Each takes it, or the project folder, as an argument. `tests/conftest.py` sets `ISD_STUDIO_DATA_DIR` to a temporary folder for every test and makes `paths.default_data_directory` raise, so a test that is given no folder fails; `tests/test_data_folder_isolation.py` checks that it does.

## The registry writes to a version 1 file

ADR 0003 puts the registry in `workspace.sqlite3`, which version 1 made. So this is the one place where version 2.0 writes to a file of version 1.0. It adds two tables, `registry_meta` (the high-water mark) and `project_registry` (integer, UUID, folder, lineage, last revision seen, state, whether the folder's risk was told), and a `projects` row for each project made in version 2.0. It never changes or deletes a row that version 1.0 wrote, except that renaming a project changes its name, and it never opens `jobs.sqlite3`. Version 1.0 ignores the new tables and lists the new projects, empty. `forget` keeps the `projects` row, because version 1's datasets refer to it and because the registry row is what tells a later migration that the project was already copied; the registry row says `forgotten` and the project is hidden.

## What is on disk, and what each step leaves

A project folder is the person's folder with `.isd/` in it: `.gitignore` (`*`), `project.json`, `lock`, `studio.sqlite3`. Only the process that holds the lock writes `.isd/`.

| Step of `open` or `create` | If the process dies right after it |
| --- | --- |
| `.isd/` and its `.gitignore` | An empty `.isd/`. The next open goes on; the person's files were not touched. |
| The lock | Released by the system; the lock file stays, with text that describes nobody. |
| `project.json` | An unregistered project of this installation. The next open registers it and keeps its UUID. |
| The store | A store with no revision. The registry does not know the project yet, or knows it at revision 0. |
| The registry row | A complete project. |
| A commit, then the registry's `last_rev` | The registry is behind the store. The next open notes the store's revision and starts no lineage. The registry is never ahead of the store, so a crash cannot look like a restore. |

A copy, a restore and a move are found when a folder is opened. The writes are ordered so that a crash between two of them is repeated by the next open:

- **Copy** (the registry maps the folder's UUID to another folder that still holds that project): the store gets a new lineage, then `project.json` gets a new UUID, `copied_from` and `installation`, then the registry gets a new integer. After the first, the folder is a copy again and the step repeats; after the second, it is an unregistered project of this installation and is registered with the store's lineage. The original folder is never written. The ADR says "another existing folder"; "holds that project" is the same test made on the folder's `project.json`, so that a moved folder with a new empty folder where it was is a move. A `project.json` that cannot be read counts as holding it, because a copy is the safer mistake.
- **Restore** (the store's lineage is not the registry's, or its revision is behind the last one the registry saw): a new lineage, written to the store and then to the registry. A crash between them is found by the next open as another restore and starts one more lineage. A deleted store is found the same way.
- **Move** (the registry maps the UUID to a folder that no longer holds the project): the registry row is pointed at the new folder. A project that was forgotten comes back under its integer the same way. `locate` is the same step, asked for.
- **Another installation's folder** keeps its UUID and gets a new integer, and its `legacy_id` is ignored. A folder of this installation whose registration was lost is registered again under its `legacy_id` when that integer exists and is free.

A folder whose `project.json` says it was made by a newer format, or whose store a newer Studio made and an older one may not write, opens read-only and nothing is reconciled. A newer folder that is not registered is refused (`ProjectTooNew`), because registering it needs the lineage rules of the newer format.

## Two processes on one project

The lock is an operating-system advisory lock that the system releases when the process dies. The first process to take it owns the project; its port and process are written into the lock file for those who are refused. Any number of other processes can read the store while it is owned: it is WAL, so readers do not wait for the writer.

- A second service, or the CLI, that opens an owned project gets a read-only `Project`: `owner` is false, `owner_info` says whose it is, and nothing is written, not even the registry's flag that the person was told about the folder's risk. Two `Projects` in one process behave the same way.
- A project that is not registered in this data directory and is owned by someone else is refused with `NotOwner`: it cannot be registered without deciding whether it is a copy, which writes `project.json`, and that is the owner's to do.
- A write on a project that someone else owns is for the caller to forward or to answer with `not_owner` (ADR 0003, section 2); `rename` raises `NotOwner`. Forwarding is the service's, not this package's.
- A process that dies leaves the project to the next one that opens it. A killed owner can leave a WAL; SQLite recovers it on the next open, and the owner checkpoints with truncation when it closes, so a closed project is `studio.sqlite3` alone.
- If something else writes the file behind the owner, `check()` and the next write find it: the file at the path is not the one that was opened (device and inode), or `PRAGMA data_version` changed though the owner's own connection made no commit. The owner then writes nothing more and every write raises `StoreReadOnly` with the reason `replaced` or `modified`; it can still read. It cannot tell a person's backup restored over `studio.sqlite3` from an attack, and does not try; the next open of the project finds a restore by its lineage and revision.

## The store

The schema is a numbered list in `store.py`. `application_id` is `ISDS` and `user_version` is the schema version, so a file that is not a Studio store is refused and left as it is. The first schema has four tables:

| Table | Holds | Never |
| --- | --- | --- |
| `meta` | The lineage, when the project was made, `state_rev`, the lowest schema version that may write (`writers_from`). | |
| `revisions` | The log: time, actor, command, operation, up to 100 changed references and a count of the rest, the observed actor. | Updated or deleted. Triggers refuse both, so a raw SQL statement fails too. |
| `commands` | The result of every command by ID, with the digest of its content and the revision it made. A retry replays it. | Changed once decided. Only a command that was `pending_approval` can still be decided. |
| `state` | The workspace state, one row for each top-level key. | |

The cap of 100 references in a revision is provisional (ADR 0003, open question 2).

**An older Studio does not erase what a newer one wrote.** The rules the store follows, and tests for each:

- Every migration says the lowest schema version that may write once it is applied (`writers_from`). A Studio whose schema is lower opens the project read-only with the reason `newer` and writes nothing. A migration that only adds tables or columns with defaults leaves `writers_from` where it was, so the older Studio keeps writing, and it never drops a table or column it does not know and never lowers `user_version`.
- Rows are updated by column, never replaced.
- The workspace state is one row per key. `change_state()` writes the keys an operation sets; `edit()` changes the parsed JSON of one key in place, as plain `dict` and `list`, never through a protocol model, so a field this Studio does not know stays. A value that serialises to what is stored changes nothing and does not raise `state_rev`. The other keys are not read back and rewritten: they stay byte for byte.
- Revisions and stored results are written once and read as they are.

An older schema is upgraded only by an owner, in one transaction that a failure rolls back. A reader that finds an older schema raises `NeedsMigration`.

A store in a folder that Studio recognises as a network file system uses a rollback journal and `synchronous=FULL`, and one that was in WAL is converted when its owner opens it there. Cloud-synced folders keep WAL, because a sync client copies files and is not a file system without shared memory.

`ProjectStore.snapshot()` hands the lineage out with the state, in one read transaction: after a copy or a restore the same revision number names another state, and a client that kept only the number would go on from the wrong place.

## Folders that sync or share

`hazard.detect` names the sync client from the folder names that Dropbox, OneDrive, iCloud Drive, Google Drive, Box and pCloud use, from a `.dropbox` marker in an ancestor and from the sync roots Windows puts in the environment, and a network file system from the mount table (`mountinfo` on Linux, `mount` on macOS, a UNC path or remote drive on Windows). It is best effort, and a hazard never refuses a folder. `Projects` logs the warning and puts it in `Project.warnings` once per project, which the registry remembers; a caller with someone to tell shows it, and the project keeps `hazards` for as long as it is open.

## What the tests do not cover

- **Windows.** The lock (`msvcrt.locking` on one byte past the text) and the drive and UNC detection are written to the documentation of those calls. CI runs the Python tests on Ubuntu only, so neither has run.
- **Real sync clients and network mounts.** The detection reads fixtures: folder names, marker files and mount tables as text. No test needs one, and none opens a real one.
- **Hot copies.** A copy made while the owner has the project open takes the WAL and the store at different moments. SQLite recovers what it can; the copy is a copy, with a new lineage, and may be a few commits behind. Nothing here can make that exact.
- **A file system that does not give `flock` or `fcntl` locks** (some network mounts). The store cannot tell; the warning for network folders says to open a project on one computer at a time.
