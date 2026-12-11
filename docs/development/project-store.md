# Project registry, folder and store

[ADR 0003](../adr/0003-workspace-protocol.md), section 2, says where a project lives and who may write it. This page says how `src/isd_studio/workspace/` does that, what the code does when a process dies at each step, and what the tests do not cover. [Workspace protocol package](workspace-protocol.md) covers the models; nothing here reads a version 1 database yet (migration is a later piece).

## Where it lives

`src/isd_studio/workspace/` is a package. Version 1's `workspace.py` is `v1.py`, and `__init__.py` re-exports what it had, so `from isd_studio import workspace` and `workspace.project(...)` work as before. Importing a new module does not replace one of those names, and a test checks that: a submodule named `project` would replace the function `workspace.project`, which is why the module that opens projects is `projects.py`. New modules are imported by name; `__init__` does not import them, so nothing that still uses version 1 imports pydantic or the protocol package.

| Module | Holds |
| --- | --- |
| `durable.py` | Making a write survive a crash: `fsync` of a file and of its folder, and on macOS the drive's own cache (`F_FULLFSYNC`). |
| `installation.py` | The installation ID, a UUID in `installation.json` in the data directory, made once and race-free. |
| `registry.py` | The project registry in `workspace.sqlite3`. |
| `projectfile.py` | `.isd/`, its `.gitignore` and `project.json`. |
| `lock.py` | The owner lock on `.isd/lock`. |
| `store.py` | The project store, `.isd/studio.sqlite3`. |
| `hazard.py` | Recognising cloud-synced and network folders, and the wording of the warning. |
| `projects.py` | `Projects`, what a service holds for one data directory: `open`, `create`, `get`, `locate`, `forget`, `rename`, and the folder identity rules. |

No module asks for the Studio data directory. Each takes it, or the project folder, as an argument. `tests/conftest.py` sets `ISD_STUDIO_DATA_DIR` to a temporary folder for every test and makes `paths.default_data_directory` raise, so a test that is given no folder fails; `tests/test_data_folder_isolation.py` checks that it does.

## The registry writes to a version 1 file

ADR 0003 puts the registry in `workspace.sqlite3`, which version 1 made. So this is the one place where version 2.0 writes to a file of version 1.0. It adds two tables, `registry_meta` (the high-water mark) and `project_registry` (integer, UUID, folder, lineage, last revision seen, state, whether the folder's risk was told), and a `projects` row for each project made in version 2.0. It never changes or deletes a row that version 1.0 wrote, and it never opens `jobs.sqlite3`. A rename is kept in the registry's own `name` column, which every read of the registry puts before version 1.0's `projects.name` (`COALESCE`); version 1.0's row keeps the name the project was made with. Version 1.0 ignores the new tables and lists the new projects, empty. `forget` keeps the `projects` row, because version 1's datasets refer to it and because the registry row is what tells a later migration that the project was already copied; the registry row says `forgotten` and the project is hidden.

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
- **A store with no `project.json`** in a folder the registry does not know, as when a copy did not bring the file along: Studio always writes `project.json` before it makes a store, so the store came from somewhere else. It gets a new lineage first and then a new `project.json`, and a crash between the two repeats the step, so a copy never keeps the original's lineage.
- **Restore** (the store's lineage is one that the registry followed before and left, or the registry's own with a revision behind the last one it saw, or the store was deleted and made again): a new lineage, written to the store and then to the registry. A crash between them leaves a lineage that no client of this installation was ever handed, so the next open follows it as it is (`followed`) and does not start another.
- **Follow** (the store's lineage is one that this registry has never heard of): another installation started it, as when two computers open a folder on a share or in a sync client in turn, or this one did and died before the registry heard. The registry's own table of lineages (`project_lineages`) remembers each one it left, so a lineage that comes back from a backup is still a restore, but the other computer's new lineage is followed once and is not taken for a restore at every switch.
- **Move** (the registry maps the UUID to a folder that no longer holds the project): the registry row is pointed at the new folder. A project that was forgotten comes back under its integer the same way. `locate` is the same step, asked for.
- **Another installation's folder** keeps its UUID and gets a new integer, and its `legacy_id` is ignored. A folder of this installation whose registration was lost is registered again under its `legacy_id` when that integer exists and is free.
- **Whichever folder is opened first keeps the identity.** Two folders that hold one project are told apart only when the second is opened, and the registry then has the project at the first. This is the ADR's copy rule, and a person will meet it:
  - A project at revision 5 is moved, and a backup of it at revision 2 is restored into another folder. If the backup is opened first it keeps the integer and the UUID (`moved`, then `restored`), and the moved folder, the latest one, is opened second and becomes a copy with a new integer. If the moved folder is opened first, the backup becomes the copy. Nothing is lost either way.
  - A folder on a drive that is not plugged in reads as gone, which is what a move looks like. A copy opened meanwhile is the move, and when the drive comes back the original is opened second and is the copy.
  - A forgotten project is no copy source: after `forget`, a copy that is opened first takes the forgotten project's integer and lineage (`moved`), and the original is then the copy. It is the same rule, and no registration protects a folder the person said to forget.
  - Opening the other folder first, or `locate`, puts the identity where the person wants it.

A folder whose `project.json` says it was made by a newer format, or whose store a newer Studio made and an older one may not write, opens read-only and nothing is reconciled, and an older Studio does not hold the lock of a store it cannot write (the reason is `newer`, `owner_info` is none), so a newer Studio on the same computer can own it. A newer folder that is not registered is refused (`ProjectTooNew`), because registering it needs the lineage rules of the newer format.

## Two processes on one project

The lock is an operating-system advisory lock that the system releases when the process dies. The first process to take it owns the project; its port and process are written into the lock file for those who are refused. Any number of other processes can read the store while it is owned: it is WAL, so readers do not wait for the writer. On a network folder it is a rollback journal, and there a reader and the writer wait for each other for up to 10 seconds, after which the one that waited fails with `StoreError` (a read) or `OperationalError` (a write).

- A second service, or the CLI, that opens an owned project gets a read-only `Project`: `owner` is false, `owner_info` says whose it is, and nothing is written, not even the registry's flag that the person was told about the folder's risk. Two `Projects` in one process behave the same way.
- A project that is not registered in this data directory and is owned by someone else is refused with `NotOwner`: it cannot be registered without deciding whether it is a copy, which writes `project.json`, and that is the owner's to do.
- A write on a project that someone else owns is for the caller to forward or to answer with `not_owner` (ADR 0003, section 2); `rename` raises `NotOwner`. Forwarding is the service's, not this package's.
- **The lock cannot be taken, and why** (`Projects` tells these apart; none of them is "someone else owns it"):
  - the file system cannot hold the lock (`LockUnavailable`: `ENOTSUP` on some network and FUSE mounts, `ENOLCK` on NFS): a project registered here opens read-only with the reason `no_lock`, no `owner_info`, and the lock's own message in `Project.warnings` at every open. Nobody can be told apart from an owner there, so another account could be writing; the warning for network folders says to open a project on one computer at a time;
  - this account may not write the folder or `.isd/` (`PermissionError`, `EROFS`, or a `.isd/` that `os.access` says is not writable even though the lock file is): a registered project opens read-only with the reason `read_only_folder` and a warning that says which folder. The store is read as it is, and `immutable` is used only when SQLite cannot make the `-shm` file and there is no `-wal` with anything in it, so such a view does not follow what another account writes while it is open, and a log that has content is an error and not a silently older state. A folder that has no `.isd/` and cannot be written cannot become a project (`ProjectError`);
  - the lock file is a link, a named pipe or a device, or is refused for another reason: `ProjectError`, which names `.isd/lock`. Nothing is opened through a link, and a pipe is never waited for.

  A project that is not registered here is refused (`ProjectError`) in the first two cases, because registering it writes `project.json`. Nothing is written in any of them. The reason `no_lock` and `read_only_folder` are Studio's own; the ADR's `not_owner` is for a project that someone else owns.
- A process that dies leaves the project to the next one that opens it. A killed owner can leave a WAL; SQLite recovers it on the next open, and until then the folder holds `-wal` and `-shm` as well as the store, and a copy or a sync made in between carries them. A killed owner on a network folder, where the store has a rollback journal, can leave a hot journal in the middle of a write, which only a connection that may write can roll back: the next owner rolls it back as it opens and logs it, and a reader meanwhile raises `StoreInterrupted` instead of `NotAStore`.
- When the owner closes, it checkpoints the WAL with truncation and leaves WAL mode, so a closed project is `studio.sqlite3` alone and a reader of it (`peek`, a second service, a sync client's index) creates no `-wal` or `-shm`. A reader that is open during the close keeps the file in WAL mode; the next owner's close tries again. The close does not wait for readers: it tries for about a second and logs a warning if the WAL stayed. What remains is a project that is not `studio.sqlite3` alone: one whose readers outlast the close, one whose owner was killed, until its next open and close, and one whose owner could not checkpoint at all.
- If something else writes the file behind the owner, `check()` and the next write find it, inside the write transaction, after SQLite's write lock is taken: the file at the path is not the one that was opened (device and inode), or its size or times changed though only the owner's commits and checkpoints write it (an overwrite in place, as `cp` or `rsync --inplace` do), or `PRAGMA data_version` changed though the owner's own connection made no commit. A tool that only changes the file's times is taken for an overwrite: the owner stops writing until the project is opened again, which is the safer mistake. The owner then writes nothing more and every write raises `StoreReadOnly` with the reason `replaced` or `modified` (or `not_owner` once its lock is released); it can still read. It cannot tell a person's backup restored over `studio.sqlite3` from an attack, and does not try; `Projects.open` and `Projects.get` close a live project whose store was replaced or overwritten and look at the folder again, so a restore made while the service runs is found by its lineage and revision at the next call, without a restart, and starts a new lineage.
- A restored file must not be completed by the owner's own WAL. When a store whose file was replaced closes, it does not checkpoint, and it moves its own `-wal` (the one it recorded by device and inode) to `studio.sqlite3-wal.replaced-<UTC time>` and removes the `-shm`: that name is not one SQLite pairs with a file, and what the owner had not yet written stays on disk for a later recovery and is not part of the project. A WAL that is not the owner's, because the person restored the log with the file, stays where it is. What is left: an owner that is killed after a restore cannot move anything, and the next open meets the backup with the old WAL beside it, which SQLite replays. Close a project before restoring a backup over it.

## The store

The schema is a numbered list in `store.py`. `application_id` is `ISDS` and `user_version` is the schema version, so a file that is not a Studio store is refused and left as it is. The first schema has four tables:

| Table | Holds | Never |
| --- | --- | --- |
| `meta` | The lineage, when the project was made, `state_rev`, the lowest schema version that may write (`writers_from`). | |
| `revisions` | The log: time, actor, command, operation, up to 100 changed references and a count of the rest, the observed actor. | Updated or deleted. Triggers refuse both, so a raw SQL statement fails too. |
| `commands` | The result of every command by ID, with the digest of its content and the revision it made. A retry replays it. | Changed once decided. Only a command that was `pending_approval` can still be decided. |

A command that waited for approval is applied in one transaction, like any other: `Transaction.save_command` finds its `pending_approval` row (same ID and digest) and updates it with the status, the revision and the result, in the same commit as the revision. A second use of an ID, with the same digest or another, raises `CommandExists` and writes nothing, so two threads that apply one command end with one revision and one error that the loser answers by reading the stored command and replaying it. `decide_command` stores only a rejection, which makes no revision; an expiry is a rejection with the code `expired` (ADR 0003, section 3).
| `state` | The workspace state, one row for each top-level key. | |

The cap of 100 references in a revision is provisional (ADR 0003, open question 2).

**An older Studio does not erase what a newer one wrote.** The rules the store follows, and tests for each:

- Every migration says the lowest schema version that may write once it is applied (`writers_from`). A Studio whose schema is lower opens the project read-only with the reason `newer` and writes nothing. A migration that only adds tables or columns with defaults leaves `writers_from` where it was, so the older Studio keeps writing, and it never drops a table or column it does not know and never lowers `user_version`. The store keeps the highest `writers_from` that any step applied gave; a later step that only adds a table does not lower it.
- Rows are updated by column, never replaced.
- The workspace state is one row per key. `change_state()` writes the keys an operation sets; `edit()` changes the parsed JSON of one key in place, as plain `dict` and `list`, never through a protocol model, so a field this Studio does not know stays. A value that serialises to what is stored changes nothing and does not raise `state_rev`. The other keys are not read back and rewritten: they stay byte for byte.
- Revisions and stored results are written once and read as they are.

An older schema is upgraded only by an owner, in one transaction that a failure rolls back. A reader that finds an older schema raises `NeedsMigration`.

A store in a folder that Studio recognises as a network file system uses a rollback journal, and one that was in WAL is converted when its owner opens it there. Cloud-synced folders keep WAL, because a sync client copies files and is not a file system without shared memory. If the file system does not give the mode asked for, the store goes on in the mode it has and logs a warning; a folder is never refused for it.

**Every commit is synced (`synchronous=FULL`), in both modes.** Under WAL, `NORMAL` can lose the last commits in a power cut, and the revision numbers of the lost commits are then issued again under the same lineage: a client that saw revision 7 would meet another revision 7 with the same name, and the registry's `last_rev` can lose its tail too, so the next open could not tell. Commits are small and happen at the pace of a person, so `FULL` costs one sync of the log for each. On macOS `fsync` does not flush the drive's own cache; the store leaves SQLite's `fullfsync` off, and `durable.py` asks for `F_FULLFSYNC` only for `project.json` and the installation file.

Values are strict JSON: `NaN` and `Infinity` are refused (`ValueError`) before anything is written. `revisions()`, `version` and `snapshot()` each read inside one read transaction, so a commit or a new lineage in between is not mixed into one answer. A block of `transaction()` or `change_state()` holds the write lock for as long as it runs, so slow work belongs outside it; `on_commit` runs after the lock is released, and two writing threads can see their callbacks out of order. SQLite opens a UNC path through the quoted form `file:////server/share/...` (an empty authority), because it refuses `file://server/share/...`.

`ProjectStore.snapshot()` hands the lineage out with the state, in one read transaction: after a copy or a restore the same revision number names another state, and a client that kept only the number would go on from the wrong place.

## Folders that sync or share

`hazard.detect` names the sync client from the folder names that Dropbox, OneDrive, iCloud Drive (also `iCloudDrive` of iCloud for Windows), Google Drive, Box (`Box Sync` and `Box-Box`; a folder that is only named `box` is not Box), pCloud and Nextcloud use, from every folder under macOS's `Library/CloudStorage/` (File Provider clients, with the provider taken from the name before the hyphen), from a `.dropbox` marker in an ancestor and from the sync roots Windows puts in the environment, and a network file system from the mount table (`mountinfo` on Linux, `mount` on macOS, a UNC path or remote drive on Windows). The mount points are compared as text and never resolved, because resolving the mount point of a server that is gone does not return. It is best effort: `Projects` catches whatever the detector raises, logs it and goes on without hazards, and a hazard never refuses a folder.

**What it does not recognise:** iCloud's Desktop and Documents sync, whose folders stay `~/Desktop` and `~/Documents`; FUSE on macOS (`macfuse`); a sync client that puts its folder somewhere it does not name; a folder that a client syncs from another name on Windows (Cloud Files attributes were not looked at). Such a folder opens without a warning and, on a network mount that is not in the table, in WAL mode. `Projects` logs the warning and puts it in `Project.warnings` once per project, which the registry remembers; a caller with someone to tell shows it, and the project keeps `hazards` for as long as it is open.

## What the tests do not cover

Nothing in this list has been run by anyone. What each run must show is written here so that it can be.

- **Windows.** The lock (`msvcrt.locking` on one byte past the text), the drive and UNC detection, the UNC form of the store's URI and the `os.replace` of files are written to the documentation of those calls. CI runs the Python tests on Ubuntu only. A Windows run must show:
  - two `OwnerLock`s in one process conflict (`LockFile` is per handle), and a second process is refused while a third reads the owner's text past the locked byte;
  - how long after `TerminateProcess` a new `acquire` succeeds (Windows releases such locks "depending on available system resources", and `acquire` retries for about 80 ms);
  - that a held region raises `PermissionError`, which the lock relies on to say "held" and not "no locks";
  - that a lock file the account cannot write is reported and does not escape `read_owner` as a surprise;
  - that `os.replace` of `project.json` over a file that another process has open fails with `WinError 5` (Python opens without `FILE_SHARE_DELETE`), and whether a short retry is needed; the same for a store file replaced under an open owner;
  - that `st_ino` and `st_dev` are stable and non-zero on NTFS and on an SMB share, which the replacement check relies on;
  - that `os.link` of the installation file works on NTFS and that its fallback works on exFAT;
  - that SQLite opens `file:////server/share/...` on a `\\localhost\C$\...` path in the Python build Studio ships;
  - that a lock on an SMB share is seen from a second machine.
- **Linux NFS and macOS network mounts.** On Linux NFS `flock` is emulated with whole-file `fcntl` locks, so a run must show that the owner's own `read_owner`, which opens and closes the lock file, does not release the owner's lock. On macOS a run must show whether `flock` works on SMB and NFS at all; where it does not, the error is `LockUnavailable`.
- **Two installations on one folder.** The rules for a lineage that this registry has never seen (`followed`), and for one it left that comes back (a restore), were tested with two `Projects` of two data directories in one process, one after the other, on a local folder. Nobody ran two computers on a share or in a sync client. Not tested: both at once, which the lock excludes only on a file system that shares it; a sync client that delivers `project.json` and the store at different moments, or makes `studio (conflicted copy).sqlite3`; clocks that disagree.
- **Folders this account cannot write.** Tested with `chmod` on a local file system, as an account that permissions apply to (the tests skip as root and on Windows): the lock file made, missing or unwritable, a store left in WAL mode without `-wal` and `-shm`, and one with a log that has content. Not run: a mount that is read-only (`EROFS`), a share that is read-only for the account, an ACL that denies on Windows, and `immutable=1` on a network file system.
- **Windows names and detection.** A run must show that a project on `\\server\share` and on a mapped drive is flagged as a network folder; that `GetDriveTypeW` answers for the anchor of a path that `resolve()` turned into `\\?\C:\...` (`DRIVE_NO_ROOT_DIR` or `DRIVE_UNKNOWN` would make every such folder look local); that the OneDrive variables of the environment match after `resolve()`; and that `folder_name` refuses `COM¹` and `CON .txt`.
- **Real sync clients and network mounts.** The detection reads fixtures: folder names, marker files and mount tables as text. No test needs one, and none opens a real one. The rollback journal and the recovery of a hot journal were run on a local folder with `SIGKILL`, not on a network file system.
- **A power cut.** Tests kill the owner with `SIGKILL`, which leaves the operating system's cache intact; a lost `fsync` was not simulated. The tests record the calls and their order (the file, then its folder; `FULL`), not what a drive does with them.
- **Hot copies.** A copy made while the owner has the project open takes the WAL and the store at different moments. SQLite recovers what it can; the copy is a copy, with a new lineage, and may be a few commits behind. Nothing here can make that exact.
- **A file system that does not give `flock` or `fcntl` locks** (some network mounts). `LockUnavailable` says so and the project opens for reading; a network mount that grants a lock which does not exclude another computer cannot be told from one that does, and the warning for network folders says to open a project on one computer at a time.
