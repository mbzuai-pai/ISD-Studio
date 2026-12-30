# The file watcher

A project is an ordinary folder, and people and their tools change files in it without asking Studio: an editor, a script, a sync client. The watcher notices those changes and records them in the revision log as `files.changed`, so that the log says that a file is no longer what it was (ADR 0003, section 3). A preview of the workspace service runs one for each project that it holds as owner; the released app runs none.

`workspace/scanning.py` looks at a folder and compares; it reads and writes nothing of the store. `workspace/watcher.py` records what it finds.

## When it looks

It polls, comparing each file's size and modification time with those of the last look. That needs no dependency and works on cloud-synced and network folders, where the system sends no events.

- The pause between two looks is 2 s, at least 20 times what the last look took, and at most 60 s.
- A change waits while its file is still being written (it differs between two looks, or was modified less than 0.5 s ago), for 10 s at most. What changes together is one revision: nothing is recorded until all that waits has come to rest, or something has waited 10 s.
- A file time in whole seconds may be all that the disk keeps (HFS+ keeps one second, FAT two), and then a second write can leave size and time as they were. Such a file waits until it was modified 2.5 s ago, and one that had waited its 10 s before that is read again when it is that old.
- A removal waits for a second look, since a save may move the old file aside before it writes the new one. Just before the revision is written, a file that is back under its name is taken out of it.
- `Watcher.look()` looks at once and returns when what had changed is recorded. It waits 10 s at most for what is still being written; the time of the looks and of reading what is recorded comes on top, seconds for each large file. Nothing calls it yet; the end of an agent's turn can.
- The first look at an opened project is the baseline and records nothing. **The baseline is in memory**: what changes while no watcher runs, or between an open and the first look, is not recorded. **What is still waiting when the project is closed is lost** in the same way.

## What a revision says

The actor is `studio`, there is no command ID, and whoever made the change stays unknown. Each file is a reference `isd://<project>/file/<path>`, pinned at the content it has now:

| What happened | Recorded |
|---|---|
| A file was made or changed | its path, `?v=sha256:…` |
| A file was removed, and two looks in a row say so | its path, `?v=absent` |
| A file was renamed or moved | the old path `absent` and the new path with its content; nothing says they are one file |

The protocol has no way to say "made" as against "changed", nor where a renamed file came from.

A file that is not read is listed without a pin: one larger than 256 MB, one whose content is not on this disk, one with a second name on the disk, one that the service itself has open or that may be a database of Studio's (below), one that cannot be opened and one that is written to while it is read. A revision lists 100 files at most and counts the others in `more`; those are not read.

A content that the log already has for a path is not recorded again: from an earlier look, from an artifact registered there with its hash, or from the command that wrote it, as `datasets.import` lists the `data/<id>-<name>.csv` it writes. A file touched and not changed records nothing. A file that comes to rest in the folder before a command registers it is recorded by the watcher first. **Known:** where the command names a file in another letter case or Unicode form than the disk does (`results/plot.svg` for `Results/Plot.svg`), the watcher does not know them for one, and records it again under the disk's name.

## What is not looked at

- `.isd/`, `.git`, `node_modules`, `__pycache__`, `.DS_Store`, a virtual environment (a folder below the top with a `pyvenv.cfg`) and the Studio data directory.
- The temporary files of editors and of Studio: `*.tmp`, `*.part`, `*~`, Vim's swap files and the others in `scanning.TEMPORARY`.
- What the top `.gitignore` says, in its common patterns: a name with `*`, `?` or `[…]`, `folder/`, a leading `/` and `!`. Patterns with a `/` inside or with `**`, escapes, and other ignore files are not read, so what they name is watched.
- Links, and whatever is not a regular file or a folder. No link is followed.
- A file whose name no reference can hold: one with a backslash, a drive letter at the top (`c:x`) or bytes that are not UTF-8.

Changing what is left out makes and removes no file, so it records nothing.

The `.gitignore` is not read when it is larger than 64 KB or has more than 1,000 rules, when it has a second name on the disk, when its content is not on this disk, and when it is a link or cannot be opened. The rules that were last read then still hold, so that names that were left out are not written into the log. **Where none were ever read** since the project was opened, nothing that the file names is left out, and those names are recorded like any others.

A virtual environment stays left out while its folder is there, also once its `pyvenv.cfg` is gone, as in the middle of its removal. Where that file is removed and the folder kept, the folder is watched again only when the project is opened anew.

## What it takes care not to do

- **It never opens a file that the process already has open.** On macOS and Linux, closing any descriptor of an SQLite file drops every POSIX lock that the process holds on it, and a folder with a database in it can be renamed, so `.isd/` not being looked into is not enough. Before a file is opened, the watcher asks which files the process has open (`/proc/self/fd`, `/dev/fd`), which opens none of them. That covers every database, log and index that it holds, of any project and of the data directory. Two more guards stand behind it: a file with a second name on the disk is never opened, and a file that is called like a database (`*.sqlite3`, `*.db`, `-wal`, `-shm`, `-journal`) and lies beside a `studio.sqlite3` is not read, whoever made it.

  A name can be given to another file between the question and the open, so what was opened is asked about again, and a descriptor of a file that is held elsewhere is never closed. What is left is a database that is moved, opened and locked by SQLite between that second question and the close. A file that another part of the service happens to be reading is listed without a pin.
- **It follows no link**, neither to list a folder nor to read a file.
- **It does not download.** A cloud placeholder (`SF_DATALESS` on macOS, the recall and offline attributes on Windows) is noticed by its size and time and not read.
- **It does not take an unplugged disk for a deleted project.** When the folder or its `.isd/` is not there, or a disk goes away while a look is under way, the look counts for nothing. The files of a disk that was mounted inside the folder, and of a folder that cannot be listed, are kept as they were.
- **It does not hold up commands.** Looking and reading happen on the watcher's thread, and the store's writer is taken only to append the revision.

It stops by itself once the store is closed, replaced or read-only. A project that is closed stops it first and waits for the look under way, which ends at its next file or block of a file.

## Not tried

Windows (junctions, the file attributes, and listing and opening without `dir_fd`, where a link that takes a folder's place during a look could be followed), a run on Linux, a real cloud placeholder, real hardware being unplugged and a real network folder. The tests simulate placeholders and a disk that goes away; disks that are pulled were tried with disk images on macOS.
