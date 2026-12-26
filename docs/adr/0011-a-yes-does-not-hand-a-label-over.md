# ADR 0011: A yes to an agent's change does not hand the label to the agent

- **Status:** Proposed
- **Date:** 2026-12-26
- **Issue:** F02 (#140)
- **Supersedes:** two texts of two accepted records, one item each. Everything not quoted stands.
  - [ADR 0006](0006-credentials-permissions-and-session-tokens.md), section 10, what the store says of a label: "**who set its current label**: `workspace.label` is consequential when it changes a label the person set, and the actor of the current version no longer says that once an agent's approved version becomes current. Where it is not recorded, it is the person (section 4);" Below: the store says whose the label counts as, which after an approved change is not who set it.
  - [ADR 0008](0008-labels-set-with-the-service-secret.md), Decision, whose label counts as the person's: "A label whose setter is unknown counts as one the person set, as before. To an `agent`, so does a label that `local` set: changing or removing it is consequential (`changes_person_label`)." Both still hold, and below an approved change ends neither.

## Context

The policy asks before an agent changes a label that the person set, and takes a label to be whose the revision that set it is. When the person says yes, that revision is the agent's, so the label is the agent's from then on: it may rename it again, remove it and put another one there, and nothing is asked. The person agreed to one change. Answering a command that waits (ADR 0003, section 3) is what makes this reachable.

## Decision

A label that was protected from an agent stays so after the agent has changed it with the person's yes: it goes on counting as whose it was, the person's or, as ADR 0008 has it, `local`'s. The next change asks again.

- It holds for a removal too. The empty place counts as the label did, so an agent asks before it puts a label there.
- It ends when someone else sets the label or takes it off.
- It is for labels alone. A version that an agent wrote with the person's yes is the agent's: its content is, and the earlier version is kept.
- A label that was not protected from the agent stays the agent's, also where the person was asked for another reason, as under the `ask` preset.

Whether it was protected is what the policy says as the change is applied, not as it was asked. The store keeps the answer, so that it holds after a restart: the record of the approved command, which the label's revision names, holds the revision whose maker the label counts as (`label_set_in`). No column is added.

## Consequences

- An agent that works on such a label asks each time, and is refused where no one can answer.
- The policy function does not change. The store says whose a label is, and gives the place of a removed one to the policy as a label's setter without a label.
- What was applied before this record is not marked and counts as before.
- It must be in before any agent reaches the command routes (#173).
- `docs/development/credentials-and-permissions.md`, "Who made something", says the same.
- Not covered: `local` that changes the person's label with the person's yes is its setter afterwards, and may change it again unasked.

## Alternatives

- **One yes hands the label over.** The person could not tell that approving one rename lets the agent rename and remove it from then on.
- **Leaving the label's revision where it was on an approved change.** No record would be needed, but the revision of a label is also that of its resource's details, which would then not move.
- **A column on `labels`.** It needs a step of the store's schema. The command's record is never deleted and the revision already names the command.
