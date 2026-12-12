# ADR 0005: Finding, recording and ending the process groups of a Codex app-server

- **Status:** Proposed
- **Date:** 2026-12-11
- **Issue:** #100 (A04)
- **Supersedes:** one sentence of [ADR 0002](0002-agent-adapter-interface.md), section 3: "A command's group comes from the `processId` on its `item/started` when that has one; otherwise from a scan of the app-server's descendants after an `accept`, repeated until the command is found." The rest of section 3 stands.
- **Related:** [ADR 0002](0002-agent-adapter-interface.md), section 3 (process lifetime and stopping a Codex turn).
- **Evidence:** [what A04 measured on Codex 0.160.1](../development/agent-runtimes.md#what-a04-measured-on-codex-01601), which gives the method and what it does not cover; and a run of the adapter against Codex 0.160.1 on macOS on 2026-12-12 by a reader who had not written it, which found what points 3 and 6 now say.

## Context

A command that Codex starts runs in a process group and session of its own, so neither signalling the app-server's group nor `turn/interrupt` reaches it, and one that outlives a killed app-server is found only if its group was recorded. ADR 0002 takes the group from the `processId` of the command's `item/started` when there is one. It also lists as unproven whether that `processId` is the command's process or its group leader.

A04 measured it on `codex app-server` 0.160.1 on macOS. In two runs, the `processId` of a running `commandExecution` item was a string that was not the ID of any process: while the command ran, no such process was alive and none was among the app-server's descendants. It is Codex's own handle. A signal sent to it as a group ID would reach an unrelated group if that number happened to be one. No other build, Linux or Windows was run, and an approved command was not run separately from one that needed no approval.

The first version of this ADR tied a group's record to its command's item and ended the scan when the item completed. The run of the adapter against Codex 0.160.1 showed three behaviours that make that wrong:

- **A command outlives its turn.** A command that yields (`exec_command` returns while the program runs on) goes on after its turn has ended; its `item/completed` comes only when the program exits, possibly turns later.
- **`turn/interrupt` leaves the command.** The turn ends 11 to 30 ms after the request, with the command still running and no `item/completed` for it.
- **Two commands can run at once**, and their `processId`s are not in the order of their items.

It also showed that stdio MCP servers run as process groups of their own below the app-server, which a scan cannot tell from a command's group by what it sees.

## Decision

1. **No process record from `processId`.** The adapter never reads a `commandExecution` item's `processId` as a process ID or a group ID. It passes it to no signal, no probe and no record. The events `command.started` and `command.ended` carry it only as `codex_process_id`, named so that no reader takes it for a process ID.
2. **Every group below the app-server is recorded, and each is a command or a helper.** The groups found are the process groups, other than the app-server's own, 0, 1 and the service's own, that hold a process below the app-server. A group first seen while a command item is running (started, not completed, no approval pending for it, and not refused by the bridge) is recorded as a **command**; one first seen while none is running is recorded as a **helper** (an MCP server that Codex started, say). The record has a field `kind` with the default `command`, so a record written before the field reads as a command. Both kinds are ended by the same rules below; notices and reports name them apart, so that a helper left running is not called a command left running. The rule is a guess from timing, corrected once: on 0.160.1 a command's group is there about 85 ms before Codex reports the command's `item/started` (0.092 s and 0.177 s from the start of the turn in one run), and the scan looks every 50 ms, so the group is usually seen first and recorded as a helper. A group recorded as a helper up to 1 s before a command's item starts, or before an approval for it is allowed, is therefore recorded again as that command's. The cost of the correction is that a helper that starts within that second before a command is taken for the command's group, and one that starts while a command runs is recorded as a command. Neither is left unrecorded; only its name can be wrong.
3. **One scan for each app-server process, not one for each item.** It looks at the process table every 0.05 s for 3 s after the process starts, after a command's item starts, and after an approval for a command is answered with an allow; every 0.5 s while a command item is running; every 2 s while no command item is running but a recorded group is alive; and not at all while neither holds, until one does. It ends when the app-server ends or the session closes. It does not end when a turn ends or an item completes, because a command can outlive both. A look that fails or is slow (`ps` on macOS can take up to 10 s) is one look lost, not the end of the scan. A command item that is still open when its turn ends stays open: its `item/completed`, when it comes, is filed under the turn it began in.
4. **A group is recorded when the write succeeded, once while it lives.** The adapter marks a group as recorded only after the process layer has written it; a write that failed is tried again at the next look. A group number is not recorded again while its record stands. A record is dropped when nobody of the group is alive, or when the number now belongs to another process (the leader's start token no longer matches), and a later group with the same number is then recorded as a new group.
5. **One write at a time.** `ProcessRegistry` takes a lock around every read-change-write of a session's record. The scan writes from a thread (on macOS the leader's start token is read with `ps`), and a stop, an end and a close write from the event loop; before the lock, two groups recorded at once could leave one out.
6. **A group found stays recorded until no member is alive, or until the runtime's end decides.** It is not dropped at the end of its item, nor of its turn. The one exception is the window below. What follows from it:
    - A stop that finds a command of the turn running (item started, not completed, no approval pending) closes the app-server as ADR 0002 says: it closes the input, signals the app-server's group, and after the grace period sends `SIGKILL` and ends the recorded groups that pass the process layer's checks. A command of an earlier turn, which `turn/interrupt` would leave, does not make the stop close the app-server; it stays recorded.
    - **A planned stop ends the command if the app-server exits within the grace period and ends its children as it exits** (as measured on 0.160.1). If the app-server exits and leaves a group alive, the group is reported as left, and the adapter says so in a notice (`commands-left`, with the groups apart as `commands` and `helpers`); the record stays, and a close of the session ends it. If the app-server does not exit within the grace period, `SIGKILL` and the recorded groups' ending follow.
    - A close of the session ends every recorded group that is still alive and passes the checks, after the app-server has exited, and says in a notice which it could not end.
    - An end of the app-server that nobody asked for leaves the recorded groups alone and names the ones still alive in a notice.
    - When the adapter cannot vouch that a command ended (a group whose leader cannot be read, a group that failed a check), it says so in the notice. It does not report it ended.

## Consequences

- **The cost of the scan.** It reads the process table in a thread: from `/proc` on Linux, with `ps` elsewhere. That is 20 reads a second for the first 3 s after a trigger, 2 a second while a command runs, and one every 2 s while only recorded groups live, for each app-server. Nothing in Studio calls the adapter yet, so the cost has not been measured in a product.
- **The window.** A command runs unrecorded from its start until the first scan that sees its group. In that window a planned stop ends the command with the app-server, as measured; a `SIGKILL` of the app-server alone, or the app-server's own `SIGKILL` fallback after the grace period, leaves it running and not found. That is the gap ADR 0002 already names ("until its group is recorded"). The window is longer for a command approved more than 3 s after its item started, because the approval's answer starts a fast look only when it is an allow. The time from a command's start to its record was not measured on any system.
- **A later build.** A Codex build may make `processId` usable. A change that reads it, or that takes a command's group from anywhere else, needs a new measurement and a new ADR; it is not a quiet change of the adapter.
- **A helper is ended with the session.** An MCP server's group, found while no command ran, is ended by a close like a command's, though Codex started it, not a command. It is the app-server's child; ending the app-server's whole tree is what a close of a session is.
- On Windows there are no groups: the scan returns nothing and the job object of each runtime holds what it started ([agent-runtimes](../development/agent-runtimes.md#what-the-process-layer-chose-a04)). An end of the app-server that nobody asked for closes the job there, which ends what it started; the adapter does it (a stop of a process that has exited only closes the job), and a unit test with a stand-in for the job checks that it is asked. It has not run on Windows.

## Alternatives

- **Trust `processId` when it looks like a live descendant.** On 0.160.1 the field named no process, so a value that matches a live process is a coincidence of numbers, and a signal sent to it would end something that is not the command. Whether it matches can only be known by the scan, which finds the group without it.
- **Use it as a hint that the scan confirms.** The scan runs anyway; the hint adds a path that no build was shown to need.
- **End a command's record at its `item/completed`** (this ADR's first version). On 0.160.1 a command outlives its turn, so the record of a command that is still running would be gone.
- **One scan for each command.** Two commands at once would be looked for twice, and each scan would take the other's group for its own.

## Open questions

- Linux and Windows: none of this has run there. This ADR becomes Accepted in a later pull request, after the adapter has run on both.
- Other Codex builds: the adapter accepts `>=0.160.1,<0.161.0`. 0.177.0, the newest, was not run.
- How long a command runs before its group is recorded, on each system.
- Whether the helper rule names MCP servers right when a server is started lazily at its first tool call, in the middle of a command.
