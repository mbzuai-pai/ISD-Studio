# ADR 0019: A person's no ends the approval that covers the request

- **Status:** Accepted
- **Date:** 2026-12-27
- **Issue:** #100
- **Supersedes:** one sentence of one accepted record. Everything not quoted stands.
  - [ADR 0017](0017-answers-and-approvals-for-a-session.md), Decision, point 4: "It also ends by the person's Revoke, at once, and, from the next turn, by a preset tighter than the one in force, for good: it stays listed with `suspended_by` until revoked." The decision below restates it and adds the refusal.

## Context

A request that an approval of the session covers can still be put to the person: the approval's answer could not be given to the runtime, or the request was asked before the approval was. Where the person then refuses it, the approval stayed in force, and the next request of the same command ran without a question, although the person's last word on exactly that command was no.

## Decision

An approval for the session also ends by the person's Revoke, at once, and, from the next turn, by a preset tighter than the one in force, for good: it stays listed with `suspended_by` until revoked.

**It ends as well when the person refuses a request that it covers**, with Deny or with Deny and stop. Every approval in force that covers the request ends, with that press, before the refusal is given to whoever asked, and whether or not they get it. It is told as a Revoke is: a `notice` `approval-revoked` for each, with the approval's ID in `session_approval_id`, before the request's `approval.answered` and `approval.resolved`. It also names the refused request in `approval_id`, which the notice of a Revoke does not. The approval is no longer listed.

**An earlier yes that is still being written loses to it.** "Allow for this session" makes its approval once the answer is on the disk, or once the wait for that is over (ADR 0017, point 1). An approval that an earlier one makes after the refusal ends with it as well. Its notice comes when it is made, so it can follow the refused request's `approval.resolved`, and it names an approval that was never listed.

"Allow once" leaves it as it is. A request that ends with no answer of the person's, because its turn ended or its session closed, ends none. A refusal that does not count, as one of a request that is answered already, ends none.

## Consequences

- To allow the command again for the session, the person says so again, on the next request of it.
- An approval of less than a request asks does not cover it, so a no to a change of two files leaves an approval for one of them in force.
- A panel shows the approval gone from the same event as after a Revoke, and can say on the refused request what it took back. Where the answer was then not given, the notice stands and the request waits again. It goes by the notice's `approval_id` and not by the order of the events.
- The request that such an earlier yes answered still reads as allowed for the session: the person did say that, and the notice says what became of it.
- A refusal that arrives while an approval is answering the request does not count and ends nothing: the request then says that the approval answered it, and Revoke takes the approval back.

## Alternatives

- **Keep the approval, and ask whether to revoke it.** A second question for one press, and until it is answered the command runs unasked.
- **Suspend it, so that it stays listed.** It never comes back into force, so the list would only hold what grants nothing.
