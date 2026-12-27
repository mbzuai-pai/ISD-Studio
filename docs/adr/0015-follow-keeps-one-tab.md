# ADR 0015: Follow keeps one tab

- **Status:** Accepted
- **Date:** 2026-12-27
- **Issue:** C02 (#117), C05 (#120)
- **Supersedes:** one text of one accepted record. Everything not quoted stands.
  - [ADR 0012](0012-who-is-told-of-a-view-operation.md), Decision, point 2: "A `focus` that is shown gives the person an entry and adds none for the session." Below (1): it can also take an entry of the person's away.

## Context

Each followed `focus` on a resource that the person has no entry for gives them one more tab, and nothing bounds them: in review, 1,500 followed requests made 1,500 tabs. ADR 0012 lets no one but the person take an entry of the person's away.

## Decision

1. A `focus` that is shown gives the person an entry and adds none for the session. Where one shown for a session gives a new one, the entry that Follow gave before goes, unless the person has acted on it or changed whom they follow. They have acted on it when they have opened it or brought it to the front themselves, focused or selected in it, changed its viewer or version, or hidden or shown again a mark in it, and when a pause arrives while it is the focused tab. Such a pause says that their keyboard is in the canvas, so they are working in that tab, scrolling or reading, and the next request after they come back to the agent would take it from under them. A pause while another tab is focused changes nothing, and neither does ending a pause. A mark that a session makes in it is no act of the person's.
2. `follow_tab` in the workspace state names the entry that Follow gave and may still take away. Adding to ADR 0012, point 5: it is sent to the person and `local` only, whatever a session's grants. A session with `workspace.view` is sent that entry as any other of the person's.

## Consequences

- The person loses a tab that they only looked at while following, their keyboard elsewhere. The window has to show beforehand which tab is Follow's.
- Going into Follow's tab with the keyboard costs a tab more, now and then, and only as often as the person goes into one.
- Follow has at most one tab that the person has not acted on, however many requests it shows.
- `WorkspaceState` gains an optional field, `follow_tab`.
