# ADR 0008: A label set with the service secret, to an agent

- **Status:** Accepted; partly superseded by 0011 (2026-12-26)
- **Date:** 2026-12-26
- **Issue:** C02 (#117)
- **Supersedes:** two texts of two accepted records, one item each. Everything not quoted stands.
  - [ADR 0003](0003-workspace-protocol.md), section 3, a row of the operations table:
    ```text
    | `workspace.label` | a resource's label | write; consequential when it changes a label the person set |
    ```
    Below: consequential as well when an agent changes a label that `local` set.
  - [ADR 0006](0006-credentials-permissions-and-session-tokens.md), section 4, whose label counts as the person's: "A label whose setter is unknown counts as one the person set." It still does, and below so does, to an agent, a label that `local` set.

## Context

Without a desktop, as under `isd-studio serve`, the person's own calls carry the service secret and are `local`. The policy protects a version that `local` wrote from an agent, but not a label that `local` set, so no label the person sets there is protected.

## Decision

A label whose setter is unknown counts as one the person set, as before. To an `agent`, so does a label that `local` set: changing or removing it is consequential (`changes_person_label`). `local` changes a label that `local` set as before, without being asked.

## Consequences

- An agent asks before it renames or removes a label that was set with the service secret, a script's included. Where no one can answer, it is refused.
- A script changes its own labels as before, against `isd-studio serve` too.
- `docs/development/credentials-and-permissions.md`, "Who made something", says the same.

## Alternatives

- **Leaving the rule as it is.** A version that `local` wrote would stay protected while its label was not.
- **Asking `local` about its own labels too.** A script would be refused wherever no one can answer, and could not change a label it had set itself. Not asking leaves a limit: an agent that runs commands and can read the service record is then `local` and changes these labels unasked (ADR 0003, section 8). A Codex agent can, since its reads are not confined (ADR 0002, section 7 and Consequences; ADR 0006, section 7). The records leave this to F03.
