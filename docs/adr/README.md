# Architecture decision records

An ADR records one decision that later work depends on: what was decided, why, and what follows from it. Read the accepted ADRs for an area before you change it.

## Conventions

- One file per decision, named `NNNN-short-title.md` and numbered in order from `0001`. A number is never reused. Take the next number not used on `main` or in an open pull request. A number that an accepted ADR names for a later decision counts as used: ADR 0002 names 0004. If two pull requests take the same number, the one merged second renumbers.
- The file opens with its status, date and issue, and where useful Related, Supersedes or Evidence lines. The date is that of the latest status change. Its sections are Context, Decision and Consequences, then Alternatives and Open questions where there are any.
- Keep it as short as the decision allows. An ADR may include the interface or schema it decides on; evidence, surveys and long analysis go in `docs/development/`, linked from the ADR.
- This folder is the index. Each file's first lines give its status.

## Status

| Status | Meaning |
| --- | --- |
| Proposed | Merged for discussion and prototyping; not yet binding. Only prototypes and other proposals build on it. |
| Accepted | Accepted after review. Work follows it. |
| Accepted; partly superseded by NNNN | A later ADR replaces the sentences it quotes. Work follows the rest. |
| Superseded by NNNN | Replaced by a later ADR. Kept for the record. |
| Rejected | Not adopted. Kept so that the question is not reopened without new evidence. |

An ADR becomes Accepted in a pull request that changes its status line. That pull request follows the review rule in [AGENTS.md](../../AGENTS.md) (rule 2): someone other than the author reviews it, and the maintainer, or whoever the maintainer has given that job, merges it. To change an accepted decision, write a new ADR that supersedes it, and edit the old one only to update its status line. A new ADR may supersede part of an accepted one. Its **Supersedes** line then names the old ADR and the section, and quotes word for word the sentences it replaces; everything it does not quote stands. The old ADR's body is not edited, and its status line changes to "Accepted; partly superseded by NNNN", naming each such ADR, in the pull request that accepts the new one and not before. An ADR may be accepted with named parts left provisional: its header lists them in a **Provisional** line, work does not start from them, and a later ADR settles them. The pull request that accepts that later ADR also updates the old one's Provisional line to name it; that is the one other edit an accepted ADR allows.

## Template

```markdown
# ADR NNNN: Title

- **Status:** Proposed
- **Date:** YYYY-MM-DD
- **Issue:** plan ID or issue number

## Context

What forces the decision: the requirement, the constraints, what exists today.

## Decision

What we will do, stated so that someone can tell whether a change follows it.

## Consequences

What becomes easier, what becomes harder, and what other work must now do.

## Alternatives

What else was considered and why it was not chosen.

## Open questions

What is not settled, and which issue will settle it.
```
