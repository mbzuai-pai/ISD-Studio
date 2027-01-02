# The file watcher

A project is an ordinary folder, and editors, scripts and sync clients change files in it without asking Studio. The watcher notices and records it in the revision log as `files.changed`, so that the log says that a file is no longer what it was (ADR 0003, section 3). A preview of the workspace service runs one for each project that it holds as owner; the released app runs none.

`workspace/scanning.py` looks at a folder and compares, `workspace/watcher.py` records what it finds, and `workspace/reader.py` and `reading.py` read the files. `workspace/periods.py` says what changed over a stretch of time, such as [an agent's turn](#what-changed-during-an-agents-turn).

## A process reads the files

**The service's process opens no file of a project to read it.** Closing any descriptor of a file drops every POSIX lock that the process holds on it, and an SQLite database can be moved or linked to any name in a folder. A child process holds none of the service's locks, so what it opens and closes drops none.

The child is `reading.py`: the standard library only, run as a file, or as `isd-runtime read-files` in the packaged app. It gets a folder, a path and a limit, and answers with a hash, or the bytes of `.gitignore`, or why not. It follows no link, and opens only a regular file with one name, no larger than the limit and on this disk (a cloud placeholder is not downloaded). It writes nothing, runs at lower priority, inherits no descriptor and none of the service's environment but the temporary folder and what starting needs, and ends when its standard input closes, so also when the service is killed.

Each project has its own, so that a drive that hangs holds up that project and no other, with no queue to manage. It starts when a file is first to be read and ends after 60 s without a request.

Listing folders and `lstat` stay in the service: they open no regular file.

## A drive or a child that does not answer

A child that says nothing about a request for 20 s is taken to hang and is killed. While it reads a long file it says after each MB that it goes on, so a large file on a slow drive is not taken for that. Where no answer comes, the file is left for a later look and the project waits before the next request: 10 s, doubled each time, 600 s at most. A child that does not die when killed is left behind, and none other is started for that folder while it is there.

- A file that got no answer is asked for after those that have not. Each time it has had three requests without one, it is listed without a pin and not asked for again until it changes.
- After three requests in a row without an answer, whatever the files (no child to be had counts too), the folder is taken not to answer: **all that is due is listed at once without a pin**, until a request is answered. One file is still tried after each wait. What is saved is therefore in the log within about two minutes, also with many hung files or a child that does not die.
- When it answers again, what was listed without a pin is listed once more with one, in a later revision: what has just changed first, then the newest.
- **What stays without a pin:** more than the first 100 such files; what was listed before the project was closed (these are remembered in memory); and, while `.gitignore` itself gets no answer, everything, since it is asked for before the files.
- Until an answer about `.gitignore` has come once, what changes is not listed, since it is not known what that file names. Once the folder is taken not to answer it is listed all the same, ignored or not.

## When it looks

It polls, comparing each file's size and modification time with those of the last look, which needs no dependency and works on cloud-synced and network folders.

- The pause between two looks is 2 s, at least 20 times what the last look took without the reading of files, and as long as the reading took, so that files written all the time keep a drive busy for no more than half of the time. It is 60 s at most, so a drive that takes longer than that for one look is busy for more.
- A change waits while its file is being written (it differs between two looks, or was modified less than 0.5 s ago), 10 s at most. What changes together is one revision.
- A look reads files for 3 s, though. It finishes the one that it is at, reads the file that has waited longest if it had not come to it (so that smaller files that keep changing leave no larger one unread), and records what it has; the others follow in the next looks, so what changed together may be several revisions. Of the files that the revision will name it reads the smallest first: a note just saved does not wait behind large files. Closing the project records what had been read by then.
- A file time in whole seconds may be all the disk keeps (HFS+ one second, FAT two), and then a second write can leave size and time as they were. Such a file waits until it was modified 2.5 s ago, and one that had waited its 10 s before that is read again then. A time well ahead of the clock says nothing and holds nothing back.
- A removal waits for a second look, since a save may move the old file aside first.
- `Watcher.look()` looks at once and returns when what had changed is recorded, with whether the whole folder was listed and the paths that it could not record in that time. It waits 10 s at most for what is being written, plus the time of looking and reading. The end of an agent's turn calls it.
- The first look at an opened project is the baseline and records nothing. **The baseline is in memory**: what changes while no watcher runs is not recorded, nor is what still waits when the project is closed.

## What a revision says

The actor is `studio`, with no command ID: who made a change stays unknown. A file made or changed is `isd://<project>/file/<path>?v=sha256:…`; one removed, `?v=absent`. A rename is both: the protocol has no way to say that they are one file, nor to tell "made" from "changed".

A file that is not read is listed without a pin: one larger than 256 MB, one whose content is not on this disk, one with a second name, that cannot be opened, that is written to while it is read, or that got no answer. A revision lists 100 files and counts the others in `more`; those are not read. A file may so be listed twice, without a pin and then with one.

A listing without a pin says nothing of who made the file's content: what the log had of that stays. So a file that a command wrote while the folder did not answer is listed once more, without a pin, and keeps its maker. It also means that a file found with exactly that content afterwards, pinned too late or changed and changed back, is not listed with its pin.

A new content of a registered file is also copied to `.isd/snapshots/`, in the same read that hashes it, so that the earlier one can still be opened ([ADR 0024](../adr/0024-kept-versions-of-registered-files.md)). The copy is flushed and named after the revision is appended. Between its looks the watcher copies, for about 3 s at a time, what has a recorded version and no copy.

A content that the log already has for a path is not recorded again: from an earlier look, from an artifact registered there, or from the command that wrote it. A file that comes to rest before a command registers it is recorded by the watcher first. A registration keeps the name that the disk has, also where the request spelt it in another letter case or Unicode form. **Known:** where another command names a file otherwise than the disk does, the watcher does not know them for one.

## What changed during an agent's turn

After each turn the session's log says what changed in the folder while it ran ([ADR 0021](../adr/0021-a-turn-says-what-changed-in-the-folder.md)). The bridge's core asks `isd_studio/agent_folders.py` for that, which asks the project's watcher:

- `Watcher.begin()` when the message is handed to the runtime and `Watcher.end()` when the turn has ended. Neither looks at the folder.
- `Watcher.finish_later()`: a `look()`, and then the files of that time with the references that the log has of them. It runs on a thread that the watcher starts for it, so a folder that does not answer holds no thread that the rest of the service needs, and periods that end while a look runs share the next. It is given up after 120 s, or when the session is closed, and what was recorded by then is told as `part`.

A change is seen later than it is made, so a look's time says little. It is the turn's where the two listings that it came about between lie within the turn. Else the file's times decide, or for a removal those of the nearest folder above it that is still there:

- A time that does not lie between the two listings says nothing of when the change was, as of a file that was moved or unpacked there, so the file is listed. So it is where there is no time to ask.
- The turn's start is judged by the later of the modification time and the change time, which no program can set (on Windows it is when the file was made).
- Its end is judged by the modification time alone, which a change of permissions leaves. A file written after the end that may have been written during the turn too is not listed, and the turn is `part`.
- A time in whole seconds is given the 2.5 s that such a disk may round by, any other 0.1 s, since a system stamps files by a clock that lags a little.

Whether a file is `new` is told by the listings alone, from what the one before the first that showed a change had:

- Where that listing began after the turn did, it is what the folder had then. Listings are counted for this, since a clock may be set back.
- One that began before says `false` for a file that it had and that is still there. Of a path that came or went between it and the next, nothing is said.
- Nothing is said of a path that is, or lies in, something that a listing did not look at, from the last one before the turn on: a link, an ignored or unreadable place, a virtual environment, a disk that is away or has just come to the folder. It may have been there all along.
- Nothing is said of a path whose file a listing found gone without having shown its removal, as with one that was still being written: it was there, and may be made again.
- A file that came after the last look before the turn and went before the next one, and was made again, reads `true`: no look can know of it.
- No path is called new where one that differs only in case, or in how its letters are composed, has left the folder during the turn, since some disks take both for one file.
- Nothing is said where no listing came before the turn.

The turn is `part` where a file that was there went with no revision to say so: it had not been recorded yet, or the ignore file came to name it and it was gone at once.

The notice names 100 files at most and counts the rest. It names them by what matters most, and lists them in that order: the removed ones, then those not known to be new, then the new ones, each by path.

A file written again with the content that the log already has for it is in no revision, so in no turn's list. And these can be wrong: a removal shortly before a turn is listed where something else came or went in that folder during it, as can a file that was moved in shortly before or just after it; one removed just after the turn can be listed; on a network drive the times are the drive's clock's; a clock set back just before or during a turn can leave out what is written next; and so are files in a folder that stopped being ignored during it. A person or a background process that changes a file during a turn is in its list like the agent.

## What is not looked at

- `.isd/`, `.git`, `node_modules`, `__pycache__`, `.DS_Store` and the Studio data directory.
- A database's own files, `studio.sqlite3` with `-wal`, `-shm` and `-journal`, wherever they are: recording that a moved database changed would change it again.
- A folder below the top that is a Python virtual environment (`pyvenv.cfg` with its `bin` or `Scripts` beside it) or a `.isd/` that was moved or copied (`studio.sqlite3`, `project.json` and `lock` together). It is asked at each look, so one file of these copied into a folder leaves it watched. What is in a folder that stops being one, or what the ignore file stops naming, is taken as already there, and removing it is recorded. Not so for a file of such a folder that was never listed: its removal is recorded only where the first look had it or the log has a content of it. So removing an environment, which stops being one half way, records nothing of it. **Known:** the same holds where an environment is made an ordinary folder on purpose, its `pyvenv.cfg` taken away: removing one of its files later records nothing, unless the file was listed in between.
- The temporary files of editors and of Studio (`scanning.TEMPORARY`).
- What the top `.gitignore` says in its common patterns: a name with `*`, `?` or `[…]`, `folder/`, a leading `/` and `!`. Patterns with a `/` inside or with `**`, escapes and other ignore files are not read, so what they name is watched.
- Links, and whatever is not a regular file or a folder. No link is followed.
- A name that no reference can hold: with a backslash, a drive letter at the top or bytes that are not UTF-8.

A `.gitignore` that is not read (over 64 KB or 1,000 rules, or one of the cases above) leaves the last rules in force. **Where none were ever read**, what it names is recorded like anything else. While no answer about it has come at all, changes wait ([above](#a-drive-or-a-child-that-does-not-answer)).

The window's list of files leaves out the same, by the same code ([details](../design/workspace-protocol-details.md#files-section-6-c06)), and lists links, what is no file and names that no reference can hold.

## What else it takes care of

- **It does not take an unplugged disk for a deleted project.** When the folder or its `.isd/` is not there, or a disk goes away during a look, the look counts for nothing. The files of a disk mounted inside the folder, and of a folder that cannot be listed, are kept as they were.
- **It does not hold up commands.** It works on its own thread and takes the store's writer only to append the revision.

It stops once the store is closed, replaced or read-only. Closing a project stops it first, which ends its child without waiting for a read.

## Not tried

Windows (junctions, file attributes, listing and opening without `dir_fd`, where a link that takes a folder's place during a look could be followed, and a hard link to a database, which a listing there does not recognise), a run on Linux, a real cloud placeholder, a drive that truly hangs, real hardware being unplugged and a real network folder. Tests stand in for placeholders and hung drives; pulled disks were tried with disk images on macOS. The signed app was not tried; a one-file PyInstaller build of the service was run on macOS, and it watched a project through a reading process of its own.
