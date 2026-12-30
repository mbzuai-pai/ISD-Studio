# ADR 0021: A turn says what changed in the project folder

- **Status:** Accepted
- **Date:** 2026-12-30
- **Issue:** C06 (#121)
- **Related:** [ADR 0002](0002-agent-adapter-interface.md), section 9 (events the core adds); [ADR 0003](0003-workspace-protocol.md), section 3 (the watcher's revisions)

## Context

- The window's [turn summary](../design/workspace-interaction.md#the-turn-summary) lists what else changed in the folder while a turn ran. A command can change any file, and no runtime says which.
- The file watcher records changes in the revision log, at its own pace. The log knows nothing of turns, and does not tell "nothing changed" from "nobody looked".

## Decision

1. **One notice for each turn that ended.** The core adds a `notice` to the session's log, with the turn's `turn_id` and no `message`. Nothing waits for it: not `turn.ended`, not the next message, not the close of the session. So it can follow events of later turns. A turn without one has not been looked at, or not yet.

```json
{"code": "turn-files", "looked": "all", "more_files": 0, "other_sessions": false,
 "files": [{"path": "results/fold.csv", "ref": "isd://…/file/results%2Ffold.csv?v=sha256:…", "new": true}]}
```

2. **`looked`.** `all`: the folder was compared after the turn ended, and every difference found is told. `part`: it was looked at, and changes may be missing. A folder or file could not be listed or read, a disk was away, a file that was there went with no revision to say so (it had not been recorded yet, or the ignore file came to name it), a name is one that no reference can hold, a file was written after the turn ended and may have been written during it too, the look did not end in 120 s, the session was closed or the service stopped first, the watcher had no first look when the turn began, or the session works outside the project folder. `none`: no watcher looked, also for a turn that a stopped service left open. With `none` there are no other fields. `all` does not reach what the watcher never looks at (ignored files, links), a file that came and went between two looks, or the cases that the last consequence names.
3. **`files`.** What came to be, was written or was removed, by path from the project folder, each with the reference that the revision has (`?v=absent` for removed, no pin where the file was not read). 100 at most are named, and `more_files` counts the rest: first the removed ones, then those whose `new` is `false` or left out, then the new ones, each of these by path, which is also the order of the list. So a deletion is left unnamed only where the hundred are all deletions. A file's `new` is `true` where the folder did not have the path when the turn began and `false` where it had it, so that a result that is new is told from data that was written over; it is left out where the listings do not show which, as of what came between two listings around the beginning or lies where one did not look, and for a removed file. Not among them: what a command of Studio wrote, whose own revision says who did it, and a file written again with the content that the log already has for it, of which there is no revision.
4. **A change is tied to a turn by time alone.** A turn's time begins when its message is handed to the runtime (or when a runtime starts a turn by itself) and ends with `turn.ended`. A change is the turn's where the two looks that it came about between lie within that time. Else the file's own times decide, or for a removal those of the nearest folder above it that is still there: the turn's start by the later of the modification and change times, its end by the modification time alone. A time that does not lie between the two looks says nothing of when the change was, as of a file that was moved, unpacked or copied there, so the file is listed, and so it is where nothing tells. A file written after the end, that may have been written during the turn too, is not listed: `looked` says `part`. No look is taken when a turn begins.
5. **`other_sessions`** is true where another session's turn ran in the project meanwhile: a change can then be either's. A message that the runtime did not take is no turn; one still unanswered when the notice is made counts.

## Consequences

- The window needs no second source, and finds the notice again after a restart. A window that does not know it leaves it aside, since it has no `message`.
- A turn's list can name a file that the person or another process changed meanwhile, also during an hour that the turn waited for an answer, so the window says that the tie is by time. Times that are wrong, as on a network drive whose clock differs, can put a change into a turn or leave it out.
- A removal just before a turn is listed where something else came or went in the same folder during it.
- A file written during a turn and written again after it, before the watcher saw it, is not listed, since its times say only the later one. The turn is then `part`, as it is where the next turn writes a new file before the look.
- A file that was moved, unpacked or copied in shortly before or just after a turn, and keeps times of its own, can be listed.
- A file that came after the last look before a turn and went before the next one, and was made again, has `new` `true`, since no look can know of it.
- Three cases stay where a file is left out of a turn that says `all`: a clock that is set back just before or while a turn runs can put what is written next outside the turn; files in a folder that stopped being ignored during the turn are taken to have been there all along; and a file removed from a folder that the ignore file came to name during the turn is not told while the folder stays.

## Alternatives

- **The window reads the revision log and matches it by time.** It cannot know whether anyone looked, and the log's times are those of the recording, not of the change.
- **Look when a turn begins as well.** The message would wait for it, or the look would still run while the agent works, and then settles nothing that the files' times do not.
- **Trust the modification time alone.** An unpacked archive or a copy brings an old one.
