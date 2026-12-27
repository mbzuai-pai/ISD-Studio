# ADR 0013: A command is told ended only where Studio found it

- **Status:** Accepted
- **Date:** 2026-12-27
- **Issue:** #100 (A04)
- **Supersedes:** three texts of one accepted record. Everything not quoted stands.
  - [ADR 0005](0005-codex-command-groups.md), Decision, point 2: "Neither is left unrecorded; only its name can be wrong." A wrong name is not only a name: below it decides what is said of the command.
  - [ADR 0005](0005-codex-command-groups.md), Decision, point 2: "Both kinds are ended by the same rules below; notices and reports name them apart, so that a helper left running is not called a command left running." Both kinds are still ended by the same rules and named apart, but a helper's group that may be a running command's is named as a command's (point 3 below).
  - [ADR 0005](0005-codex-command-groups.md), Decision, point 2, which says what a notice would call a command claimed late:
    ```text
    A command that was claimed as a helper for up to 0.45 s in 7 loaded runs of 12 is what a notice in that moment would call "a helper process of Codex".
    ```
    Point 3 below replaces it: such a notice calls it a command's.

## Context

A stop, and the close of a session, tell `command.ended` with `ended_by: "studio"` of the commands an app-server ran. They told it wherever no command's group outlived the process, and a group that no look had recorded, or had recorded as a helper's, was none. A command that still ran was then told ended: forced with a stand-in, and once seen unforced on a loaded machine. The person takes it for stopped while it goes on changing files.

## Decision

The kind of a group decides what a stop, a close and a crash say of it: which commands are told ended, whether Studio says it ended them, what holds "ended" back and what a notice calls it.

1. Studio says `command.ended` with `ended_by: "studio"` of a command only where it found a command's group below the app-server and then ended it, or saw nobody alive in it. Never because it found no record. What Codex itself reports is passed on as before.
2. Which group is whose is not known. So there must be a group of its own for each command of an app-server that runs, and for each that Codex has said ended since the look was asked that the groups come from (for the records: since the last pass that dropped those of every gone group): one recorded as a command's, found by the stop's last look that could be made (after a crash, or where the stop could make none, one on record) and first seen no more than 1 s before the command could have a process. A command that was never allowed to start needs none. With fewer groups than commands, or with a command's group alive, none of them is told ended, at the stop or at the close.
3. A group recorded as a helper's no more than 1 s before the earliest running command could have a process is recorded again, at the stop, as a command's, if the look finds it. One first seen after the turn of a running command was asked is not counted as found, but is named as a command's, and alive it holds "ended" back.
4. A stop looks before it closes the app-server's input. While a command that ran has no group, it looks again, until the stop's grace (3 s unless the caller gives one) or 2 s, whichever is longer, has passed. Looking thus holds a stop for at most that long, counted from when it begins to close the app-server (where it tried `turn/interrupt` first, after that grace), and a command that still runs goes on that much longer. At worst, with no look finding the command and an app-server that exits neither at the end of its input nor on `SIGTERM`, the turn reads Stopped about 10 s after the press: the looking, the app-server's grace, and up to 3 s for its output. The person sees "Stopping…" from the press on ([workspace interaction](../design/workspace-interaction.md)).
5. A command that is not found is not told ended. The `commands-left` notice says that it may still be running and names its item in `unconfirmed`, and the item stays open. No event or field is new.
6. A restart of the service ends both kinds alike and tells no command ended. On Windows the job object holds everything the app-server started and ends it when it is closed, so a command there counts as found.

## Consequences

- A command said to be perhaps running stays open. With its app-server gone, no completion comes from Codex, and no later look or close of Studio's can tell that it is over, since which group was its is not known. The interface (F04) has to show it as such and let the person set it aside; the Claude Code adapter (A05) says `command.ended` under the same rule.
- One command that is not found holds back every command of that app-server, the ones that were ended included.
- It can still be wrong where a command's own group was in no look and another group of the same time is recorded as a command's (of a program that another command started in a group of its own, or of what an ended command left running): that one stands for it, and the command is told ended while it runs. The first of the two was forced in review.
- A command that no look saw, reported ended just before a crash or after the stop's last look, counts with no group to show for it: the commands of that app-server are then not told ended, though they may be over.
- A helper that starts during a turn and outlives the app-server is called a command, and holds back "ended" for the commands of that turn.
- A stop that does not find a command's group takes up to its grace longer before it starts to end the process.
- Nothing of this has run on Windows, or against a real Codex.
