# ADR 0011: A yes to one change does not hand the label over

- **Status:** Proposed
- **Date:** 2026-12-26
- **Issue:** F02 (#140)
- **Supersedes:** two texts of two accepted records, one item each. Everything not quoted stands.
  - [ADR 0006](0006-credentials-permissions-and-session-tokens.md), section 10, what the store says of a label: "**who set its current label**: `workspace.label` is consequential when it changes a label the person set, and the actor of the current version no longer says that once an agent's approved version becomes current. Where it is not recorded, it is the person (section 4);" Below: the store says whose the label counts as, which after an approved change is not who set it.
  - [ADR 0008](0008-labels-set-with-the-service-secret.md), Decision, whose label counts as the person's: "A label whose setter is unknown counts as one the person set, as before. To an `agent`, so does a label that `local` set: changing or removing it is consequential (`changes_person_label`). `local` changes a label that `local` set as before, without being asked." All three hold until a protected label is changed with the person's yes. Below: it then counts as whose it was and not as who set it last, so `local` is asked about one that it changed that way.

## Context

The policy asks before an agent changes a label that the person set, and takes a label to be whose the revision that set it is. When the person says yes, that revision is the sender's, so the label is the sender's from then on: an agent may rename it again, remove it and put another one there, and nothing is asked. `local` is asked about the person's label too, with the same question and, on a service that the desktop runs, the same dialog; and an agent that can read the service record is `local` (ADR 0008, Alternatives). The person agreed to one change. Answering a command that waits (ADR 0003, section 3) is what makes this reachable.

## Decision

A yes covers one change, whoever asked for it. A label that was protected from the sender of a change stays so after the change that the person approved: it goes on counting as whose it was, the person's or, as ADR 0008 has it, `local`'s. The next change asks again.

- It holds for a removal too. The empty place counts as the label did, so putting a label there asks like changing one.
- It ends with a change that needed no yes: the person's own, or `local`'s of a label that counts as `local`'s.
- Where who set a label is not recorded, it counts as the person's. To an `agent` so does one that counts as `local`'s, and `local` changes such a label without being asked.
- It is for labels alone. A version written with the person's yes is its sender's: its content is, and the earlier version stays where the snapshot store kept it (ADR 0003, section 6).
- A change of a label that was not protected from its sender makes the label the sender's, also where the person was asked for another reason, as under the `ask` preset.

Whether it was protected is what the policy says as the change is applied, not as it was asked. The store keeps the answer, so that it holds after a restart: the record of the approved command, which the label's revision names, holds the revision whose maker the label counts as (`label_set_in`). No column is added.

## Consequences

- An agent that works on such a label asks each time, and so does a script (`local`) on a label of the person's. Each is refused where no one can answer.
- The mark is on the thing, not on the name. A name that an approved rename or removal frees can be given to another thing that has no label to protect, with nothing asked for the label's sake, as any free name can.
- The policy function does not change. The store says whose a label is, and gives the place of one removed with a yes to the policy as a label's setter without a label.
- What was applied before this record is not marked and counts as before.
- It must be in before any agent reaches the command routes (#173).
- `docs/development/credentials-and-permissions.md`, "Who made something", says the same.

## Alternatives

- **One yes hands the label over.** The person could not tell that approving one rename lets its sender rename and remove the label from then on.
- **Keeping it for an agent's change alone.** On a service that the desktop runs, an agent that reads the service record is `local`, gets the same dialog, and would hold the person's label after one yes.
- **Leaving the label's revision where it was on an approved change.** No record would be needed, but the revision of a label is also that of its resource's details, which would then not move.
- **A column on `labels`.** It needs a step of the store's schema. The command's record is never deleted and the revision already names the command.
