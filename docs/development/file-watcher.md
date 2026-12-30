# The file watcher

A project is an ordinary folder, and editors, scripts and sync clients change files in it without asking Studio. The watcher notices and records it in the revision log as `files.changed`, so that the log says that a file is no longer what it was (ADR 0003, section 3). A preview of the workspace service runs one for each project that it holds as owner; the released app runs none.

`workspace/scanning.py` looks at a folder and compares, `workspace/watcher.py` records what it finds, and `workspace/reader.py` and `reading.py` read the files.

## A process reads the files

**The service's process opens no file of a project to read it.** Closing any descriptor of a file drops every POSIX lock that the process holds on it, and an SQLite database can be moved or linked to any name in a folder. A child process holds none of the service's locks, so what it opens and closes drops none.

The child is `reading.py`: the standard library only, run as a file, or as `isd-runtime read-files` in the packaged app. It gets a folder, a path and a limit, and answers with a hash, or the bytes of `.gitignore`, or why not. It follows no link, and opens only a regular file with one name, no larger than the limit and on this disk (a cloud placeholder is not downloaded). It writes nothing, runs at lower priority, inherits no descriptor and none of the service's environment but the temporary folder and what starting needs, and ends when its standard input closes, so also when the service is killed.

Each project has its own, so that a drive that hangs holds up that project and no other, with no queue to manage. It starts when a file is first to be read and ends after 60 s without a request. A request has 20 s, and a second more for each 4 MB. Where no answer comes, the file is left for a later look and the project waits before the next child: 10 s, doubled each time, 600 s at most. After three requests without an answer a file is listed without a pin. A child that does not die when killed is left behind, and none other is started for that folder while it is there.

Listing folders and `lstat` stay in the service: they open no regular file.

## When it looks

It polls, comparing each file's size and modification time with those of the last look, which needs no dependency and works on cloud-synced and network folders.

- The pause between two looks is 2 s, at least 20 times what the last look took, and at most 60 s.
- A change waits while its file is being written (it differs between two looks, or was modified less than 0.5 s ago), 10 s at most. What changes together is one revision.
- A file time in whole seconds may be all the disk keeps (HFS+ one second, FAT two), and then a second write can leave size and time as they were. Such a file waits until it was modified 2.5 s ago, and one that had waited its 10 s before that is read again then. A time well ahead of the clock says nothing and holds nothing back.
- A removal waits for a second look, since a save may move the old file aside first.
- `Watcher.look()` looks at once and returns when what had changed is recorded. It waits 10 s at most for what is being written, plus the time of looking and reading. Nothing calls it yet; the end of an agent's turn can.
- The first look at an opened project is the baseline and records nothing. **The baseline is in memory**: what changes while no watcher runs is not recorded, nor is what still waits when the project is closed.

## What a revision says

The actor is `studio`, with no command ID: who made a change stays unknown. A file made or changed is `isd://<project>/file/<path>?v=sha256:…`; one removed, `?v=absent`. A rename is both: the protocol has no way to say that they are one file, nor to tell "made" from "changed".

A file that is not read is listed without a pin: one larger than 256 MB, one whose content is not on this disk, one with a second name, that cannot be opened, that is written to while it is read, or that got no answer. A revision lists 100 files and counts the others in `more`; those are not read.

A content that the log already has for a path is not recorded again: from an earlier look, from an artifact registered there, or from the command that wrote it. A file that comes to rest before a command registers it is recorded by the watcher first. **Known:** where a command names a file in another letter case or Unicode form than the disk does, the watcher does not know them for one.

## What is not looked at

- `.isd/`, `.git`, `node_modules`, `__pycache__`, `.DS_Store` and the Studio data directory.
- A folder below the top with `pyvenv.cfg` (a virtual environment) or `studio.sqlite3` (a `.isd/` moved aside, whose database changes with each revision). It stays left out while the folder is there.
- The temporary files of editors and of Studio (`scanning.TEMPORARY`).
- What the top `.gitignore` says in its common patterns: a name with `*`, `?` or `[…]`, `folder/`, a leading `/` and `!`. Patterns with a `/` inside or with `**`, escapes and other ignore files are not read, so what they name is watched.
- Links, and whatever is not a regular file or a folder. No link is followed.
- A name that no reference can hold: with a backslash, a drive letter at the top or bytes that are not UTF-8.

A `.gitignore` that is not read (over 64 KB or 1,000 rules, or one of the cases above) leaves the last rules in force. **Where none were ever read**, what it names is recorded like anything else.

## What else it takes care of

- **It does not take an unplugged disk for a deleted project.** When the folder or its `.isd/` is not there, or a disk goes away during a look, the look counts for nothing. The files of a disk mounted inside the folder, and of a folder that cannot be listed, are kept as they were.
- **It does not hold up commands.** It works on its own thread and takes the store's writer only to append the revision.

It stops once the store is closed, replaced or read-only. Closing a project stops it first, which ends its child without waiting for a read.

## Not tried

Windows (junctions, file attributes, listing and opening without `dir_fd`, where a link that takes a folder's place during a look could be followed, and a hard link to a database, which a listing there does not recognise), a run on Linux, a real cloud placeholder, a drive that truly hangs, real hardware being unplugged and a real network folder. Tests stand in for placeholders and hung drives; pulled disks were tried with disk images on macOS.
