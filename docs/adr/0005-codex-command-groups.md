# ADR 0005: Finding the process group of a Codex command

- **Status:** Proposed
- **Date:** 2026-12-11
- **Issue:** #100 (A04)
- **Supersedes:** one sentence of [ADR 0002](0002-agent-adapter-interface.md), section 3: "A command's group comes from the `processId` on its `item/started` when that has one; otherwise from a scan of the app-server's descendants after an `accept`, repeated until the command is found." The rest of section 3 stands.
- **Related:** [ADR 0002](0002-agent-adapter-interface.md), section 3 (process lifetime and stopping a Codex turn). Evidence: [what A04 measured on Codex 0.160.1](../development/agent-runtimes.md#what-a04-measured-on-codex-01601), which gives the method and what it does not cover.

## Context

A command that Codex starts runs in a process group and session of its own, so neither signalling the app-server's group nor `turn/interrupt` reaches it, and one that outlives a killed app-server is found only if its group was recorded. ADR 0002 takes the group from the `processId` of the command's `item/started` when there is one. It also lists as unproven whether that `processId` is the command's process or its group leader.

A04 measured it on `codex app-server` 0.160.1 on macOS. In two runs, the `processId` of a running `commandExecution` item was a string that was not the ID of any process: while the command ran, no such process was alive and none was among the app-server's descendants. It is Codex's own handle. A signal sent to it as a group ID would reach an unrelated group if that number happened to be one. No other build, Linux or Windows was run, and an approved command was not run separately from one that needed no approval.

## Decision

1. The adapter never reads a `commandExecution` item's `processId` as a process ID or a group ID. It passes it to no signal, no probe and no record.
2. A command's group is found only by scanning the app-server's descendants: the process groups, other than the app-server's own, that hold a process below it.
3. The scan starts when the command's item starts. It runs until the item completes, the app-server ends or the session closes. It looks every 0.05 s for the first 3 s from the item's start and every 0.5 s after that, and it does not look while an approval for the command is pending or after the bridge refused it.
4. Each group is attributed once for each session: a group that has been attributed is never recorded again for another command, so a daemon that outlived its command is not taken for the next command's group. The app-server's own group, 0, 1 and the service's own group are never recorded.
5. A group found is recorded through the process layer (`ProcessRegistry.command_started`, which keeps the leader's start token and the time), in a thread.
6. A stop that finds a command running (its item started, not completed, and no approval pending at the stop) closes the app-server as ADR 0002 says, whether or not the command's group was found: it closes the input, signals the app-server's group, and after the grace period sends `SIGKILL` and ends the recorded groups. A command whose group was not found is ended only if the app-server ends it as it exits, and is not named in `commands_left`.

## Consequences

- **The cost of the scan.** It reads the process table in a thread: from `/proc` on Linux, with `ps` elsewhere (up to 10 s if `ps` hangs). That is 20 reads a second for the first 3 s of a command and 2 a second while it runs, for each running command. Nothing in Studio calls the adapter yet, so the cost has not been measured in a product.
- **The window.** A command runs unrecorded from its start until the first scan that sees its group. In that window a planned stop ends the command with the app-server, as measured; a `SIGKILL` of the app-server alone, or the app-server's own `SIGKILL` fallback after the grace period, leaves it running and not found. That is the gap ADR 0002 already names ("until its group is recorded"). The window is longer for a command approved more than 3 s after its item started, which is looked for every 0.5 s. The time from a command's start to its record was not measured on any system.
- **A later build.** A Codex build may make `processId` usable. A change that reads it, or that takes a command's group from anywhere else, needs a new measurement and a new ADR; it is not a quiet change of the adapter.
- On Windows there are no groups: the scan returns nothing and the job object of each runtime holds what it started ([agent-runtimes](../development/agent-runtimes.md#what-the-process-layer-chose-a04)).

## Alternatives

- **Trust `processId` when it looks like a live descendant.** On 0.160.1 the field named no process, so a value that matches a live process is a coincidence of numbers, and a signal sent to it would end something that is not the command. Whether it matches can only be known by the scan, which finds the group without it.
- **Use it as a hint that the scan confirms.** The scan runs anyway; the hint adds a path that no build was shown to need.

## Open questions

- Linux and Windows: none of this has run there. This ADR becomes Accepted in a later pull request, after the adapter has run on both.
- Other Codex builds: the adapter accepts `>=0.160.1,<0.161.0`. 0.177.0, the newest, was not run.
- How long a command runs before its group is recorded, on each system.
