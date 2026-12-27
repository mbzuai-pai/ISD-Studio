# ADR 0016: What a session's log leaves out, how its run stands, and when the log is checked

- **Status:** Proposed
- **Date:** 2026-12-27
- **Issue:** #100
- **Supersedes:** two texts of one accepted record. Everything not quoted stands.
  - [ADR 0002](0002-agent-adapter-interface.md), section 11: "When a log is opened or appended to and its hash differs, the run is marked as altered and the panel says so." Point 3 below says when the hash is compared, and restates what a difference does.
  - [ADR 0002](0002-agent-adapter-interface.md), section 2, the last method of `AgentAdapter`, which stays and is followed by the method of point 1:
    ```text
    def events(self, session_id: str) -> AsyncIterator[BridgeEvent]: ...
    ```

## Context

- Section 11 has the store take account e-mails and identifiers out of what it writes. Nothing tells the store what they are: what the bridge answers leaves them out (section 4), and blanking everything shaped like an address would blank the authors in a `git log`.
- Every agent session is a run of kind `session`. None of the ways a job ends fits it: `succeeded` needs a result.
- Read to the letter, "appended to and its hash differs" hashes the whole log at every event, which grows with the session.
- A service that stops in the middle of an append leaves a log that differs from what was kept of it, and nobody else has touched it.

## Decision

1. The adapter is asked who is signed in, once at each start, resume and fork:

   ```python
   class AgentAdapter(Protocol):
       async def account_identifiers(
           self, session_id: str
       ) -> list[str]: ...  # the signed-in account's e-mail and IDs (ADR 0016)
   ```

   The values stay in the bridge's memory, for the log to leave out: not in `AuthStatus`, an event, a log line, an error or the index. Nothing is written to a session's log before the answer is there, has failed or has taken 5 s. Without one the session goes on and its log is kept, and the log says that account identifiers may stand in it. For as long as this service runs, what earlier answers of the session held is still left out, for a sign-in to another account.

2. A session's run is `running` while Studio holds the session open and `ended` once it is closed, and `running` again when it is resumed. `ended` says nothing of whether the work succeeded. A crash leaves `running`: the service that next opens the project as its owner sets `ended` on the runs of the sessions it does not hold, which it finds in the index of sessions, without reading every run's folder.

3. Before each append the file's identity, size and change time are compared with what the last write left, and the whole file is hashed when they differ. The whole file is hashed whenever it is opened and once more when its session closes, off the event loop. The hash that is kept after an append is of what was written, not of what is read back.

   Where the file is not what was kept, the run is marked as altered and the panel says so, and nothing in the file is taken out or rewritten. One case is not a change: before Studio adds bytes, the data folder keeps them, and a file that holds what was kept and then a start of those bytes (or zeros where a power cut recorded a length without them) is Studio's own; the write is finished.

## Consequences

- A change that puts identity, size and change time back is found at the close or at the next open, and not before. On macOS and Linux a program cannot set the change time without setting the system's clock. On Windows what Python gives as change time (`st_ctime`) is when the file was made, and NTFS's own change time can be set by a program (`FILE_BASIC_INFO.ChangeTime`), so there a change made to be hidden shows only then.
- A power cut that leaves the file in another shape, such as zeros before bytes that did reach the disk, reads as altered.
- The identifiers are kept in memory only, so after a restart of the service only the account signed in then is left out: what a later event quotes of an earlier one is written.
- The live stream is not changed: it shows the person their own account where the runtime quotes it. After a restart the same events are replayed from the log, with `<account>`.
- An identifier that no answer held, such as that of an account signed in to by another program while a session runs, is written.
- An adapter has one more method to write.

## Alternatives

- **Blank everything shaped like an e-mail address.** It blanks authors, addresses in data and examples.
- **Put the identifiers in `AuthStatus`.** It is answered over HTTP, where they have no use.
- **Hash the whole log at every append.** It costs more with every event of a long session, for a change that the file's times show in nearly every case.
