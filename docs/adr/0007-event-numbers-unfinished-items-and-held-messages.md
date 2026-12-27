# ADR 0007: Event numbers, unfinished items, held messages and requests about a started command

- **Status:** Accepted; partly superseded by 0018 (2026-12-27)
- **Date:** 2026-12-25
- **Issue:** #100 (A04)
- **Supersedes:** four texts of ADR 0002 and two sentences of ADR 0005, and nothing else of them:
  - [ADR 0002](0002-agent-adapter-interface.md), section 2, this line of `BridgeEvent`. Point 1 below replaces its comment: it says what still holds and what is new.
    ```
        seq: int  # per session, gap-free on the live stream; the SSE event ID
    ```
  - [ADR 0002](0002-agent-adapter-interface.md), section 9, the table's row for a held message. Points 4 and 5 below replace it: a held message is sent only after a turn that ends as `completed` without the person having stopped it, and a person may also hold one where the runtime would take it at once.
    ```
    | `input.held` | A message sent during a turn when the runtime's `mid_turn_input` is `none`. The core holds it and sends it when the turn ends, then emits `input.sent`. Until then the person may withdraw it (`input.withdrawn`). |
    ```
  - [ADR 0002](0002-agent-adapter-interface.md), section 11, what stands for the deltas that are not stored: "Deltas go only to the live stream; the completed item holds the full content. The stored log therefore has gaps in `seq`, and the live stream does not." Points 1 to 3 below replace it: deltas are still not stored, so the stored log still has gaps in `seq`; an item that did not complete is recorded as far as it got; and what point 1 says of the live stream holds.
  - [ADR 0002](0002-agent-adapter-interface.md), section 11, "A held message that was never sent shows as not sent." Point 5 below says more, and replaces it.
  - [ADR 0005](0005-codex-command-groups.md), Decision, point 2: "A group first seen while a command item is running (started, not completed, no approval pending for it, and not refused by the bridge) is recorded as a **command**; one first seen while none is running is recorded as a **helper** (an MCP server that Codex started, say)." Point 6 below replaces it.
  - [ADR 0005](0005-codex-command-groups.md), Decision, point 6: "A stop that finds a command of the turn running (its item started, not completed, no approval request pending at the stop, and not refused by the bridge, whether or not its `processId` is known) closes the app-server as ADR 0002 says: it closes the input, signals the app-server's group, and after the grace period sends `SIGKILL` and ends the recorded groups that pass the process layer's checks." Point 6 below replaces it.
- **Related:** [ADR 0002](0002-agent-adapter-interface.md), sections 2 (`BridgeEvent`), 9 and 11; [ADR 0005](0005-codex-command-groups.md), points 2 and 6; [workspace interaction](../design/workspace-interaction.md), section 3 (a message sent during a turn).

## Context

An adapter drives one runtime process, and numbers its events from 1 each time a session starts or resumes, so it cannot keep what ADR 0002 says of `BridgeEvent.seq`: "per session, gap-free on the live stream". What a runtime streams reaches the log only in the event that completes the item. A turn that is stopped, or that fails, can leave half a message, or a command's output, that no event completes, and a window that reloads would not have it. And ADR 0002 sends a held message when the turn ends, however it ended: after a Stop, that would start work again with a message written for a turn that never finished.

ADR 0005 calls a command running only while no approval is pending for it. Codex also asks about commands that have started. What follows is from the source of 0.160.1, read and not run. A request with `networkApprovalContext` is about a host that a command tried to reach: the one that carries a command's item asks to run a blocked command again, and the prompt that the network proxy raises while a command runs carries an ID of its own (`network#…`), which is no item's. A request with an `approvalId` carries the item of a command that runs: it is about input typed into it (`write_stdin`), or about a sub-command of it (zsh fork). A02 received none of these. Studio does not set `network_proxy`, which a person's own runtime configuration may; the check of typed input (`write_stdin_approval`) is on by default, and asks about commands that run with wider permissions than their turn has.

## Decision

1. **The core numbers.** It gives every event its `seq`, its own and an adapter's, in the order in which it publishes them; an adapter's own numbers are replaced. A session has one sequence, it has no gap for as long as one service runs, and an event's number is its SSE event ID. A number is never given twice in a session, across restarts of the service too: after a restart the sequence may go on from further up, never lower, and a jump there is not a loss.

2. **An unfinished item is recorded.** When a turn ends, the core records each item of the turn that has not completed, as far as it holds it, marked `partial`: a message, a reasoning or a tool call with the event that completes it (`message.completed`, `reasoning.completed`, `tool.ended`), and a command that goes on past its turn with a `notice`, `code: "command-output"`, since it has not ended. Such a command is recorded once more in that way if its session closes before it ends. A `command.ended` that comes without the command's output, as when Studio ends the process, gets the output that the core holds. A completion that the runtime sends later replaces what the core recorded. The events that the core makes here have `raw` empty.

3. **What the core records of such an item is capped** at 262,144 characters. Beyond that it keeps the item's start and its end, and the event says how many characters were left out, and where. For a window that comes back the core holds the item's latest pieces, up to a cap of its own, and says so when earlier ones are gone. What a runtime sends whole is not cut by this.

4. **A message is held** when the runtime takes no input during a turn, and also when the person asks for it to be sent after the turn. A session holds one message: what is sent while it is held is added to it. The core emits `input.held`.

5. **A held message is sent only after a turn that ends as `completed` and that the person did not stop,** and then the core emits `input.sent`. After any other ending, when the session closes, and, after a restart of the service, when the session is next opened, a message that is still held is not sent: the core emits `input.withdrawn` with why, and with the message and its attachments, which go back to the composer as a draft. Until the message is sent the person may withdraw it, and gets it back in the same way. By then the person may have begun another message: the core gives the held one back whole and never merges it into text. How a panel shows both is the panel's.

6. **Only a request to start holds a command back.** A pending request counts against a command item only if it asks whether the command may start. One with `networkApprovalContext` does not: it is about a host that the command tried to reach, so the command has started. Nor does one with an `approvalId`: it is about input typed into a running command, or about a sub-command of it. Neither leaving such a request open nor refusing it says that the command never ran. A refusal of it refuses the host, the input or the sub-command, and is not the bridge refusing the command. The two sentences of ADR 0005 then read:
    - A group first seen while a command item is running (started, not completed, no request pending for it that asks whether it may start, and not refused by the bridge) is recorded as a **command**; one first seen while none is running is recorded as a **helper** (an MCP server that Codex started, say).
    - A stop that finds a command of the turn running (its item started, not completed, no request pending at the stop that asks whether it may start, and not refused by the bridge, whether or not its `processId` is known) closes the app-server as ADR 0002 says: it closes the input, signals the app-server's group, and after the grace period sends `SIGKILL` and ends the recorded groups that pass the process layer's checks.

## Consequences

- A panel takes a completing event marked `partial` as the end of the item, shows that the item was cut off, and takes a later completion over it.
- The core keeps in memory what has arrived of each open item. A service that crashes loses what it had not recorded: the log then has the item's start, where the item has one, and for a command that went on past its turn its output as of that turn's end.
- Numbers that are never given twice need the core to know, after a crash, how far it got, although deltas are not stored.
- A held message needs no runtime that queues: the core holds it for every runtime.
- A command that was blocked from a host and waits to be run again counts as running, so a stop closes the app-server. That is more than it needs when nothing of the command is alive, and leaves nothing behind when something is.
- A request to run a command again after a block at the file system carries nothing that tells it from a request to start, so it would not count. Under the presets of ADR 0002, Codex does not make one.
- Of the interface in ADR 0002, section 2, only the meaning of `seq` changes.

## Alternatives

- **Store the deltas.** The log would grow with every piece of every message and every line of output, to keep what one completing event holds.
- **Send a held message whatever the turn's end.** A person who pressed Stop would see work start again by itself.
- **Let each adapter number on from where the last one stopped.** The core adds events of its own, so one sequence has to be kept in the core in any case.
