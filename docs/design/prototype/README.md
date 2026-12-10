# Workspace interaction prototype

- **Issue:** B02 (M0)
- **Tests:** the [design system for version 2.0](../design-system.md), in particular the questions in its section 10.

`workspace.html` is one self-contained page with no dependencies and no network access. Open it in a browser. It is a prototype to learn from and then throw away: none of it is application code, and the project, the data and the agent's turn are invented.

## What it shows

| Part of the design | In the prototype |
| --- | --- |
| The shell (section 3) | Top bar, rail, sidebar, canvas with tabs, inspector, dock, agent panel and status bar. The two vertical dividers drag, take the arrow keys and reset on a double click. |
| Window widths (section 3) | From 1280 px the three columns sit side by side. Below that the sidebar opens over the canvas. Below 960 px the top bar switches between Canvas and Agent. |
| Both themes (section 4) | The theme button switches between dark and light. The first paint follows the operating system. |
| Asking with context (6.1) | Drag across positions in the RNA-001 tab, or use Shift with the arrow keys. The selection bar appears, and a reference appears above the message field. Click a cluster in the embedding map for the same. Rows drag from Explorer into the message field. The dashed "Workspace view" chip stands for the open tabs and the focus; remove it to send a message without them. |
| Following a turn (6.2) | Send any message. The turn runs as a live line, then collapses to a summary that opens. Send becomes Stop while it runs. |
| Requests for a decision (6.3) | The scripted turn asks to run a command that needs the network. The request stays above the message field and in the status bar until answered, and the answer is recorded in the turn. All four answers work. |
| What the agent changes (6.4) | The turn creates Figure-2 as a background tab with the unseen dot, marks a region on the tracks with a dashed outline, and adds a row to History. The summary offers Review and Undo. |
| Starting points (6.6) | Close every tab to see Start. The Tools view opens each manual tool as a tab. |
| Keys (6.8) | `Mod+K`, `Mod+B`, `Mod+J`, `Mod+I`, `Mod+Shift+A`, `Mod+L`, `Mod+Enter` and `Mod+.`, where `Mod` is Command on macOS and Control elsewhere. |
| Chart colour (section 7) | The tracks use the project ramp with low values nearest the surface in both themes. The embedding map uses the first three chart colours with a shape each. Figure-2 is drawn on white in both themes. |

## What it leaves out

Splitting the canvas, reordering tabs, the `@` picker, naming a selection, search, sessions, questions from the agent, requests from Studio's own policy, "Follow the agent", a real terminal, comparing revisions and every real computation. Review, Compare and Restore are labels only.

## What to look for

Work through the seven questions in section 10 of the design system. Record what you find on issue B02; decisions that change the design go into the design system itself.
