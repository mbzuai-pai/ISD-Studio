# Architecture decision records

An ADR records one decision that later work depends on: what was decided, why, and what follows from it. Read the accepted ADRs for an area before you change it.

## Conventions

- One file per decision, named `NNNN-short-title.md` and numbered in order from `0001`. A number is never reused.
- The file opens with its status, date and issue. Its sections are Context, Decision and Consequences, then Alternatives and Open questions where there are any.
- Keep it short enough to review in one sitting. Evidence and long analysis go in `docs/development/`, linked from the ADR.
- This folder is the index. Each file's first lines give its status.

## Status

| Status | Meaning |
| --- | --- |
| Proposed | Under review. Only prototypes meant to test the proposal build on it. |
| Accepted | Accepted after review. Work follows it. |
| Superseded by NNNN | Replaced by a later ADR. Kept for the record. |
| Rejected | Not adopted. Kept so that the question is not reopened without new evidence. |

An ADR is marked Accepted by the maintainer, or by the lead the maintainer has put in charge of the release, never by its author alone. To change an accepted decision, write a new ADR that supersedes it, and edit the old one only to update its status line.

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
