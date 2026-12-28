# ADR 0018: A message's ID is taken once, and what comes back says what is known of it

- **Status:** Accepted; partly superseded by 0020 (2026-12-28)
- **Date:** 2026-12-27
- **Issue:** #100
- **Supersedes:** four texts of two accepted records. Everything not quoted stands.
  - [ADR 0002](0002-agent-adapter-interface.md), section 2, this line of `UserTurn`. Point 1 below says what still holds and what is new.
    ```
        message_id: str  # set by the panel; joins input.held and input.sent
    ```
  - [ADR 0002](0002-agent-adapter-interface.md), section 9, the table's row for `input.sent`. Point 2 below restates it.
    ```
    | `input.sent` | Each message, when it reaches the runtime: its `message_id`, the `turn_id`, and how it went (`new-turn`, `steer`, `queue`). |
    ```
  - [ADR 0007](0007-event-numbers-unfinished-items-and-held-messages.md), Decision, point 4: "A session holds one message: what is sent while it is held is added to it." Point 1 below restates it.
  - [ADR 0007](0007-event-numbers-unfinished-items-and-held-messages.md), Decision, point 5: "After any other ending, when the session closes, and, after a restart of the service, when the session is next opened, a message that is still held is not sent: the core emits `input.withdrawn` with why, and with the message and its attachments, which go back to the composer as a draft." Point 4 below restates it.

## Context

- A client repeats a request whose answer it did not get, across a restart of the service too. A message that is sent twice makes the agent do its work twice.
- A send can fail with nobody knowing whether the runtime got the message: no answer in time, a process that ended in between.
- A message that was held when the service stopped is read back from the session's log, a file in the project that others can change and that Studio cannot always check ([ADR 0016](0016-a-sessions-log-and-run.md)).

## Decision

1. **A message's ID is taken once.** `message_id` is set by the panel and joins `input.held`, `input.sent` and `input.withdrawn`. It is taken while the bridge holds the message, and once the runtime has it or may have it. A session holds one message: what is sent while it is held, under an ID that is not taken, is added to it, and that ID is taken with it; the three events list the added IDs in `added`. Asked again with the same words and attachments, nothing is sent: a message that went out answers its turn, a held one stays held and is not added again, and one that may have arrived fails again as not known. Asked with other words or attachments, a taken ID is refused. An ID whose message is known not to have reached the runtime is free. To send again what may have arrived takes a new ID.

2. **The words are told apart by a hash.** `input.sent` comes for each message when it reaches the runtime, with its `message_id`, the `turn_id` and how it went (`new-turn`, `steer`, `queue`). It, `input.held` and `input.withdrawn` carry `digests`, for each ID a hash of the words and attachments as the client sent them, before anything is pinned and after what the record leaves out is left out. Two messages that differ only in a hidden value are one to this rule, and the hash tells nothing that the record does not. After a restart the IDs and their hashes are read from the session's log.

3. **`may_have_arrived`** on `input.withdrawn` says that it is not known that the runtime does not have the message. Nothing sends it again by itself.
   - With `send-failed`: the adapter's `send` raised `DeliveryUnknownError`, or something that is no `AdapterError`; or whoever sent a message straight away gave the send up. Any other `AdapterError` says that the message did not arrive. A message sent straight away whose arrival is not known leaves this event too, and its caller gets the error.
   - With `service-restarted`: the held message's turn had completed, so it may have been handed over. Before it hands the message over, the bridge waits until the turn's end is on the disk, for two seconds at most. The mark is set also where the hand-over had not begun.
   - **Limit:** nothing is written to the disk before a message that is sent straight away is handed over, and its `input.sent` is not waited for. A service that stops in between leaves no trace of it, and the same request repeated after the restart sends it again.

4. **What comes back.** After any other ending than a completed turn that the person did not stop, when the session closes, and, after a restart of the service, when the session is next opened, a message that is still held is not sent: the core emits `input.withdrawn` with why, and with the message and its attachments. They go back to the composer as a draft, except where `record` says that Studio cannot answer for the words that it read from the log:

   | `record` | When | The panel |
   | --- | --- | --- |
   | absent | The words were in memory, or the log was checked. | Puts them back as a draft. |
   | `altered` | Something other than Studio changed the log. | Shows them in the record, which says so. No "Put back". |
   | `unchecked` | There is nothing to check the log against: a copied project, a lost data folder. | Shows them in the record as not checked, with a "Put back" that the person may press. |

## Consequences

- A client may repeat a request without sending twice, but for the limit of point 3. A message that it builds anew needs a new ID.
- The `/agent/*` routes have to tell a reused ID (`MessageIdReusedError`) and an unknown arrival (`DeliveryUnknownError`) from other failures.
- The panel needs a sentence for `may_have_arrived` and one for each value of `record`.
- Every runtime's adapter raises an `AdapterError` other than `DeliveryUnknownError` only where the message did not arrive.
- The IDs are read from a file that others can change. A change can make the bridge refuse an ID, or take one a second time; where the data folder has the log's record, the session is marked altered.

## Alternatives

- **Remember the IDs in memory only.** A request is most likely repeated across a restart.
- **Answer any repeat of an ID with its first turn.** A client that reuses an ID has a fault, and the answer would hide it.
- **Compare the words in the log.** It has a held message joined, not each addition of its own, and references as they were pinned.
- **Write to the disk before every hand-over.** It closes the limit of point 3, and every message waits for the disk.
- **One flag for a changed record.** A log that could not be checked is not known to be changed, and no flag at all would say that its words are the person's.
