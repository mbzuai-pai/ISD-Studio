# ADR 0024: Kept versions of registered files

- **Status:** Accepted
- **Date:** 2027-01-02
- **Issue:** C07
- **Related:** [ADR 0003](0003-workspace-protocol.md), sections 1, 2, 3 and 6; [ADR 0006](0006-credentials-permissions-and-session-tokens.md), section 5
- **Supersedes:** two texts of one accepted record. Everything not quoted stands.
  - [ADR 0003](0003-workspace-protocol.md), section 6: "When a file is registered or an artifact updated, when the watcher records a new version of a registered file, when a Studio job writes an output, and when a dataset is imported (its original file), the bytes are copied to `.isd/snapshots/` by hash, up to a size cap." The same, but that a file outside the project's folder is copied only where a job of Studio's wrote it, and that the original of an import is copied only where the import names a file inside the folder (point 2).
  - [ADR 0003](0003-workspace-protocol.md), section 3, this row of the table of operations:
    ```text
    | `datasets.import` | dataset, snapshot, copy in `data/` and in the snapshot store | write; consequential when the source is outside the folder |
    ```
    The same, but that the snapshot store gets a copy only as point 2 says.

## Context

ADR 0003 decides a store of earlier versions, by hash, and leaves its limits open. A copy has to be exact, and the copies must not fill a disk.

## Decision

1. **Limits.** A file over 256 MiB is not copied: the watcher reads none. A project keeps at most 4 GiB of copies that may be dropped (point 4); what is never dropped does not count, so it cannot push out the earlier versions of everything else. No copy is made that would leave less than 2 GiB free on the disk.
2. **What is copied** is what section 6 names, but no file outside the project's folder that a job of Studio's did not write: every agent session can read a copy in the folder, and ADR 0006 keeps such a file from them. So too for an import: the person chose columns, and the rest of such a file, patients for example, must not become readable without a word. An import's original is copied only where the import names a file inside the folder by its path. Text that is sent is not copied: the window and the SDK send a chosen file as text, and Studio cannot tell it from a pasted table. Such an original is recorded as `outside`, sent text with its hash.
3. **Exact, or not at all.** A copy is written while its bytes are hashed, then flushed, and renamed into place before a row says that it is there. A change that the watcher records does not wait for the flush: its version is `copying` until then, and where the file has changed again meanwhile a pin of it is `gone` for that while. One that Studio was closed on, or could not name, says from then on that there is no copy, and is copied again where the file still holds it. A copy is hashed again before it is first served, and one that differs is never served. A copy that cannot be made never fails its change, and the list of versions says why there is none.
4. **When the store is full,** of the file whose copies that may go take the most room together, the oldest of them is removed, and again until there is room; of two alike, the file whose copy was recorded longest ago. So a large array written again and again loses its own old versions, not those of scripts and figures. Never dropped are the newest kept version of each file, the version an artifact was registered with, and an import's original. A copy no longer on the disk counts for nothing, and its row stays. A nearly full disk drops nothing: the new version is not kept.
5. **A drop is told in the list of versions,** with no revision. The bytes are removed once the drop is committed. When a project is opened, unfinished copies go, and so do copies 7 days old that no row names, as after a crash.
6. **The history belongs to a path,** in the folder or outside it, not to an artifact. Two artifacts at one path share it, and each opens every version, also those from before it was added. A file renamed on disk leaves the artifact and the history at the old name; a command that later moves an artifact to another name, as the reconciliation of renames would, has to move the rows too. `artifacts.remove` archives an artifact and leaves rows and copies, which go as others do.
7. **Copies, not links.** Plain copies for now; a clone (APFS, Linux) may take their place. Never a hard link: writing the file would write the kept version.
8. **The copies belong to the folder** and travel with it. A version whose copy is deleted reads as not kept, and is copied again at the next opening where the file still holds it.

## Consequences

- A pin of an earlier version of a registered file opens, as `stale`, while its copy is there, also after the file is deleted. The last version of a deleted file is `missing`, as ADR 0003 says, until restored.
- The original of an import is not kept where its file lies outside the folder or its text was sent. That is every import through the window and the SDK, also of a file in the folder. Once such a file is moved, deleted or written anew, the columns that were not imported are gone for Studio.
- One kept version, such as of a log in which a key was written, cannot be taken away by itself; that is left to the next piece of #122. Until then, deleting `.isd/snapshots/` takes them all: the earlier versions are lost, and nothing of the files or the records.
- Deleting a file does not take its content out of what agents can read. The newest copy of a deleted file is never dropped, and no command removes it yet.
- Copying or syncing a project folder carries the copies. What is never dropped has no limit but the 2 GiB that stay free: the folder can grow by about twice the size of its registered files, by what was imported from its files, and by the 4 GiB. A job's outputs, which lie in Studio's data folder, are now also in the project's, where agent sessions can read them.
- What changes while Studio is closed is not recorded (ADR 0003, section 3) and so not kept. `artifacts.restore` must keep the bytes that it is about to write over.
- ADR 0003, section 2, has C07 recover a replaced or deleted `.isd/` from a copy kept outside it. This record keeps no such copy; that is left to a later record.

## Alternatives

- **A limit on the number of versions.** Small scripts and large arrays need different numbers.
- **Oldest first across the project.** One large array would push out every script's history.
- **Copying after the change is recorded.** The file can be written again before that.
- **Dropping copies when the disk fills.** That removes history for room Studio did not take.
