# Architecture decision records

An ADR records one decision that later work depends on: what was decided, why, and what follows from it. Read the accepted ADRs for an area before you change it.

## Conventions

- One file per decision, named `NNNN-short-title.md` and numbered in order from `0001`. A number is never reused. Take the next number not used on `main` or in an open pull request. A number named for a later decision in an ADR on `main`, or in an open issue or pull request, counts as used: search for "ADR NNNN" before taking one. If two pull requests take the same number, the one merged second renumbers.
- The file opens with its status, date and issue, and where useful Related, Supersedes or Evidence lines. The Date line is the date the ADR was proposed and, once it is accepted, the date it was accepted. A later change of status carries its own date in the status line: "Accepted; partly superseded by NNNN (YYYY-MM-DD)". Its sections are Context, Decision and Consequences, then Alternatives and Open questions where there are any.
- Keep it as short as the decision allows. An ADR may include the interface or schema it decides on; evidence, surveys and long analysis go in `docs/development/`, linked from the ADR.
- This folder is the index. Each file's first lines give its status.

## Status

| Status | Meaning |
| --- | --- |
| Proposed | Merged for discussion and prototyping; not yet binding. Only prototypes and other proposals build on it. |
| Accepted | Accepted after review. Work follows it. |
| Accepted; partly superseded by NNNN | A later ADR replaces the text it quotes. Work follows the rest, and the later ADR for what it replaced. |
| Superseded by NNNN | Replaced by a later ADR. Kept for the record. |
| Rejected | Not adopted. Kept so that the question is not reopened without new evidence. |

An ADR becomes Accepted in a pull request that sets its status line to Accepted. That pull request follows the review rule in [AGENTS.md](../../AGENTS.md) (rule 2): someone other than the author reviews it, and the maintainer, or whoever the maintainer has given that job, merges it. A Proposed ADR is changed in place.

## Changing an accepted ADR

The text of an accepted ADR is not rewritten. To change what it decides, write a new ADR. The old one is then edited only at its status line, and at its Provisional line as the last rule here says.

- **The whole of it.** The new ADR's **Supersedes** line names the old one. When the new one is accepted, the old one's status becomes "Superseded by NNNN", with the date.
- **Part of it.** The new ADR's **Supersedes** line has one item for each text it replaces: a link to the old ADR, the section by its number (or by its heading, if it has none), and the text. The text may be whole sentences, list items, table rows or code lines, from more than one section or ADR. Quote it as it stands in the file, Markdown included. Sentences and list items go in double quotes on the item's line; a table row, code lines, or a text that contains a double quote goes in a fenced block under the item. Everything the new ADR does not quote stands; if part of a quoted text still holds, the new ADR restates it.
- **The old one's status.** When the new ADR is accepted, and not before, it becomes "Accepted; partly superseded by NNNN (YYYY-MM-DD)", naming each such ADR with its date.
- **Until the new one is accepted,** the quoted text still binds. Code that departs from an accepted ADR does not merge before the ADR that changes that part is Accepted.
- **One pull request for both.** Where code needs part of an accepted ADR superseded, or a provisional part settled, its pull request may carry the new ADR and accept it. Its title says that it accepts ADR NNNN, its review says that it read the ADR as a decision, and its last commit, after that review, changes only the status, Date and Provisional lines; the reviewer confirms that against the commit the review names before the pull request merges. The new ADR decides only within the sections it supersedes or settles. One that decides anything else, or supersedes a whole ADR, merges as Proposed first.
- **Quote the text in force.** Once a text has been replaced, a later change supersedes the ADR that replaced it, not the original. An ADR that supersedes a partly superseded one as a whole says in its Supersedes line whether each earlier replacement still holds.
- **Provisional parts.** An ADR may be accepted with named parts left provisional: its header lists them in a **Provisional** line, work does not start from them, and a later ADR settles them. The pull request that accepts that later ADR also updates the old one's Provisional line to name it. Settling a provisional part needs no quote; changing anything else is a partial supersession.

## Template

```markdown
# ADR NNNN: Title

- **Status:** Proposed
- **Date:** YYYY-MM-DD
- **Issue:** plan ID or issue number
- **Supersedes:** only where it does.
  - [ADR NNNN](NNNN-short-title.md), section N: "The sentence it replaces, word for word." What replaces it, in a few words.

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
