# Workspace interaction prototype

- **Issue:** B02 (M0)
- **Tests:** the [design system for version 2.0](../design-system.md), in particular the questions in its section 10.

`workspace.html` is one self-contained page with no dependencies and no network access. Open it in a browser. It is a prototype to learn from and then throw away: none of it is application code.

**Everything in it is invented.** The project, the sequence, the numbers, the secondary structure and the 3D coordinates are generated from a fixed seed, and the 3D model is the 2D drawing wound into helices, not a prediction. The agent is a script: it gives the same reply whatever is asked. The status bar says so on every screen.

## What it shows

| Part of the design | In the prototype |
| --- | --- |
| The shell (section 3) | Top bar, rail, sidebar, canvas with tabs, inspector, dock, agent panel and status bar. The two vertical dividers drag, take the arrow keys and reset on a double click. `F6` and `Shift+F6` move between regions. |
| Window widths (section 3) | From 1280 px the three columns sit side by side. Below that the sidebar opens over the canvas. Below 960 px the top bar switches between Canvas and Agent, and the Agent switch shows a dot while a request waits. |
| Both themes (section 4) | The theme button switches between dark and light. The first paint follows the operating system. |
| Sequence, 2D and 3D (6.10) | The RNA-001 tab shows the tracks, a 2D structure (a planar drawing or an arc diagram) and a 3D model. Drag in the tracks or the 2D drawing, or click a residue in the 3D model: the one selection shows in all three. Dragging the model turns it. "Colour structures by" paints both structure views with a track. |
| Asking with context (6.1) | A selection shows the selection bar and a chip above the message field that follows the selection. "Add to message" keeps it as its own chip. A cluster in the embedding map works the same, and replaces a region as the current selection. Rows drag from Explorer into the message field. The dashed "Workspace view" chip stands for the open tabs and the focus. |
| References (section 5) | Clicking a reference opens what it names and flashes the range. It does not change the selection. |
| Following a turn (6.2) | Send any message. The turn runs as a live line, then collapses to a summary that opens. Stop appears beside Send. A message sent during a turn is held, shown as held, and sent when the turn ends; it can be taken back. |
| Requests for a decision (6.3) | The scripted turn asks to run a command that needs the network. The request stays above the message field and in the status bar until answered, and the answer is recorded in the turn with its time. "Allow for this session" is remembered: the next turn does not ask. Stopping the turn makes the request void, and the record says so. |
| What the agent changes (6.4) | The turn creates Figure-2 as a background tab with the unseen dot, marks a region in the tracks and both structure views with a dashed outline, and adds a row to History. The mark's chip adds a reference to the message or dismisses the mark. Undo removes the figure and the mark, adds its own History row, and says what it did not reverse. |
| Who did it (4.2) | Figure-2 was registered by the agent through Studio, so it reads "Agent". The change to `analysis.py` was made outside Studio's tools, so History reads "Probably the agent". |
| Starting points (6.6) | Close every tab to see Start. The Tools view opens each manual tool as a tab; Structure opens the structure views. |
| Keys (6.8) | `Mod+K`, `Mod+B`, `Mod+J`, `Mod+I`, `Mod+Shift+A`, `Mod+L`, `Mod+1` to `Mod+9`, `F6`, and `Mod+Enter` and `Mod+.`, which act on the agent panel or on a tool tab by focus. `Mod` is Command on macOS and Control elsewhere. |
| Chart colour (section 7) | The tracks and the structure views use the heat tokens, with low values nearest the surface in both themes. The embedding map uses the first three chart colours with a shape each. Figure-2 is drawn on white in both themes. |

## What it leaves out

Splitting the canvas, reordering tabs, the `@` picker, naming a selection, the number fields of the selection bar, search, more than one session, questions from the agent, requests from Studio's own policy, "Follow the agent", changes that collide, a real terminal, a code editor, the base-pair matrix, stems and loops as selections, 3D representations other than balls and a backbone, and every real computation. Review, Compare, Restore and Copy reference are labels only. Below 720 px the layout is approximate.

## What it can and cannot answer

Of the questions in section 10 of the design system it can inform 1, 2, 3, 5, 7 and 8. For question 4 it shows only the default (a background tab, with nothing to follow). It cannot answer question 6: there is no code editor and no terminal in it.

Record what you find on issue B02; decisions that change the design go into the design system itself.
