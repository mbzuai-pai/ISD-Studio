# ADR 0010: Another session is not shown a command's stored result

- **Status:** Accepted; partly superseded by 0023 (2027-01-01)
- **Date:** 2026-12-26
- **Issue:** F02 (#140)
- **Supersedes:** three texts of one accepted record. Everything not quoted stands.
  - [ADR 0003](0003-workspace-protocol.md), section 3, Retries:
    ```text
    A known ID returns the stored result with `"replayed": true` and changes nothing, so a retry resends the identical body.
    ```
    Below: the same for the command's sender, the person and a caller with the service secret. To a session that did not send the command, the ID is only a used one.
  - [ADR 0003](0003-workspace-protocol.md), section 3, Retries: "A pending command returns its pending status until it is decided or expires." The same, to the same callers.
  - [The details of ADR 0003](../design/workspace-protocol-details.md), "Error codes and HTTP statuses (section 3)", two rows of the table:
    ```text
    | `replayed` | a retry of a known command ID | the status of the original result |
    | `invalid` | bad arguments, unknown operation, an unpinned target, a reused ID with a different body, a reference outside the folder | 422 |
    ```
    In their place:
    ```text
    | `replayed` | a retry of a known command ID by its sender, the person or a caller with the service secret | the status of the original result |
    | `invalid` | bad arguments, unknown operation, an unpinned target, a reused ID with a different body, a session's reuse of another sender's ID, with any body, a reference outside the folder | 422 |
    ```

## Context

The service keeps every command's result. While a command waits for the person, its record also holds what the person is asked to decide: the operation, the sentence that says what it does, the values it would replace, its arguments and who sent it. A session's token opens the read of a command by its ID (ADR 0006), and every revision, which any session of the project may read, names a command's ID. Neither sentence of Retries quoted above names a reader, so one session could read what another had asked for.

## Decision

1. For the command's sender, the person and a caller with the service secret, a known ID returns the stored result with `"replayed": true` and changes nothing, so a retry resends the identical body. A command that waits returns its pending status to these callers until it is decided or expires.
2. To a session that did not send the command it is a used ID. Sending it, with any body, is `invalid` and changes nothing. Reading it answers as reading an ID that the project does not have does, in status, body and headers.
3. A record that names no sender counts as another's.

## Consequences

- A session learns nothing by reading another sender's command ID, not even that the ID is used. Sending an ID tells it that the ID is used, which it can learn only of an ID that it already holds.
- A forked session is another session: it holds its parent's command IDs, and is answered for them as any other session is.
- This is a rule of the routes. It does not protect against an agent that runs commands as the person: it can read the project's files, where the results are kept. Keeping an agent out of them is F03's (#141).

## Alternatives

- **Reading the sentences as about the sender's own retry.** Whoever builds a client from ADR 0003 would expect the stored result for every sender, and an accepted sentence is replaced, not read narrowly.
- **A `403` for another session's command.** It would say that the command exists, also where no revision does.
