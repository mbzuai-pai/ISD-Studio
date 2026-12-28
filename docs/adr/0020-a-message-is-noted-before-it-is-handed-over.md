# ADR 0020: A message is noted before it is handed to the runtime

- **Status:** Accepted
- **Date:** 2026-12-28
- **Issue:** #100
- **Supersedes:** five texts of three accepted records. Everything not quoted stands.
  - [ADR 0002](0002-agent-adapter-interface.md), section 2, these two lines of `EventKind`, between which points 1 and 2 add two kinds:
    ```text
        "input.sent",
        "message.delta",
    ```
  - [ADR 0017](0017-answers-and-approvals-for-a-session.md), Decision, these two lines of `EventKind` as its block writes it, between which points 1 and 2 add the same two kinds:
    ```text
        "input.sent",
        "message.delta",
    ```
  - [ADR 0018](0018-a-message-id-is-taken-once.md), Decision, point 3: "**Limit:** nothing is written to the disk before a message that is sent straight away is handed over, and its `input.sent` is not waited for. A service that stops in between leaves no trace of it, and the same request repeated after the restart sends it again." Points 1 to 4 below replace it.
  - [ADR 0018](0018-a-message-id-is-taken-once.md), Consequences: "A client may repeat a request without sending twice, but for the limit of point 3. A message that it builds anew needs a new ID." Its second sentence still holds; "Consequences" below says the first anew.
  - [ADR 0018](0018-a-message-id-is-taken-once.md), Alternatives: "**Write to the disk before every hand-over.** It closes the limit of point 3, and every message waits for the disk." It is what is decided here.

## Context

- A client repeats a request whose answer it did not get, under the same `message_id`, and the panel tells the person that the agent gets such a message once.
- A service that stops after it has handed a message over and before `input.sent` is on the disk leaves no trace of it. The repeat after the restart sends it again, and the agent does the work twice, which can cost money.
- ADR 0018 named that limit, so that no message waits for the disk. One small write is little beside the time that a model takes.

## Decision

1. **Noted, then handed over.** Before the bridge hands the runtime a message that is sent straight away, it emits `input.sending`: the `message_id`, its `digests`, and the words and attachments, as `input.held` has them. It hands the message over once that event is on the disk. A held message needs no such note: `input.held` and the end of the turn that it waited for are written already (ADR 0018, point 3).
2. **How a note ends.** `input.sent` where the runtime has the message; `input.withdrawn` with `may_have_arrived` where that is not known; `input.refused`, with the `message_id`, where the runtime does not have it: the adapter raised an `AdapterError` other than `DeliveryUnknownError`, or the message was given up before the hand-over, by who sent it or by the service. After `input.refused` the ID is free, also after a restart. Its caller gets the error, and a panel does nothing on the event. The event is not waited for: where the service stops before it is on the disk, or the session was opened again before the adapter answered, the note stays without an end, and the ID taken.
3. **After a stop.** A note with no end is of a message that may have arrived. When the session is next opened the core emits `input.withdrawn` with `service-restarted` and `may_have_arrived`, with the words and attachments, and with `record` as ADR 0018, point 4, has it. The same words under the same ID then fail with `DeliveryUnknownError`, and nothing is sent. The mark is set also where the hand-over had not begun.
4. **A log that cannot be written keeps no message from going.** Where the log records no more, which the person has been told, the message goes at once. Where the write takes longer than two seconds, the message goes, and the note is written when it can be. In both cases a service that stops at that moment leaves no trace, and a repeat sends the message again.

The kinds of events, written anew:

```python
EventKind = Literal[
    "session.state",
    "session.configured",
    "turn.started",
    "turn.ended",
    "input.held",
    "input.withdrawn",
    "input.sent",
    "input.sending",
    "input.refused",
    "message.delta",
    "message.completed",
    "reasoning.delta",
    "reasoning.completed",
    "plan.updated",
    "tool.started",
    "tool.updated",
    "tool.ended",
    "command.started",
    "command.output",
    "command.ended",
    "file.changed",
    "approval.requested",
    "approval.answered",
    "approval.resolved",
    "usage",
    "notice",
    "error",
    "provider",
]
```

## Consequences

- A client may repeat a request without sending twice, across a stop of the service too, but for point 4 and a log that something other than Studio changed (ADR 0018, Consequences).
- Every message that is sent straight away waits for one write to the disk: about 17 ms more for each, measured on macOS on an internal and on an external disk of a busy machine. Without the note the hand-over took under 1 ms.
- The log holds the words of such a message twice, in `input.sending` and in `input.sent`.
- A message that never left may be said to have perhaps arrived, where the service stopped between the note and the hand-over. That is all that is known of it.

## Alternatives

- **Note the ID and the hash only.** After a stop the words could then not be given back. They cost little: of a message of 100,000 characters they are about 6 ms, and of an ordinary one nothing that could be measured.
- **Keep the note in the data folder.** An agent cannot write there, and there would be no new event. It needs a store of its own and a rule for when an entry goes, and a session's IDs are read from its log already.
- **Say that the message did not arrive with `input.withdrawn`.** A panel gives back the words of that event, and whoever sent the message straight away has them still.
