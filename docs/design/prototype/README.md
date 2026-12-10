# Workspace interaction prototype

- **Issue:** B02 (M0)
- **Implements:** [the design system](../design-system.md) (DS) and [the workspace interaction](../workspace-interaction.md) (WI), as revised after the second review.

`workspace.html` is one self-contained page: no dependencies, no network requests, no external fonts or images. Open it in a browser. It is a prototype to learn from and then throw away; none of it is application code.

**Everything in it is invented.** The project, the 72-nt record RNA-001 (and a second record, RNA-014, so that references can be followed), its three stems, the numbers and the 3D coordinates come from a fixed seed. The 3D model is the 2D drawing wound into helices, not a prediction. The agent is a script. A strip under the status bar says "Prototype: invented data, scripted agent" on every screen.

## What it shows

- **The shell (DS 3, 4; WI 11).** The window never scrolls; each region has one scrolling part. Dividers take focus, move 16 px per arrow key, and answer Home and End. Below 868 px the Canvas | Agent switch, a composer strip that counts every chip ("1 chip", then "2 chips · Added"), and sheets for the sidebar, inspector and dock. The agent panel under 480 px high scrolls its header, request and tray with the turns; only the composer stays. The theme follows the system until you press the theme button.
- **Viewer bars (DS 4).** The toolbar and the selection bar are one row each. What does not fit goes into "···", last item first; the inspector toggle, 2D and 3D, and "In message" never move. The tracks take at most 40 % of the viewer (a divider moves it, they scroll beyond that) and the structure keeps 220 px. 2D and 3D are two toggle buttons: side by side while each gets 320 px, otherwise one "2D | 3D" switch above the view, never stacked.
- **One selection in three views (WI 1, 13; DS 5.3).** A run of neighbours is one shape: a rectangle in the tracks, a capsule along the backbone in 2D and 3D, two lines (chalk inside, ink outside). The cursor is a ring of the same two lines. A plain click selects at once on screen; the announcement, the tray offer and the other views follow after about 300 ms. Up and Down move to the paired base, Left and Right along the sequence, Alt+arrows pan 2D or turn 3D (2D also has arrow buttons), and in the tracks Up and Down move between tracks. Clearing more than one item offers "Cleared · Restore".
- **Agent marks.** The same outline, dashed, with a chip kept outside the structure (leader line) and above the ruler. Dismiss toasts "Mark dismissed · Undo"; out of sight, the readout says "Agent mark at 35–52 · Go to".
- **Context tray (WI 2).** The selection chip follows the selection until a draft begins. "+N more" expands the tray in place; sending returns it to its defaults. While a turn runs the composer says "Will be held until this turn ends".
- **A turn (WI 3–6, 14).** Send a message. The agent installs nothing without asking: the request card (heading "Agent · s1 (Codex) asks to run a command", `⌘⇧R` and `F6` focus it) offers Allow once, Allow for this session (covering this exact command, in this folder), Deny, Deny and stop. The retry is allowed by your session approval. The agent then writes `umap.py` with its own tools and registers only Figure-2; the summary and the Undo list say what was not registered and not undone, with Register…. Every ended turn has Review and Undo. The session header says "Permissions", listing "Approved for this session" and "Workspace access".
- **Second turn (WI 14).** The agent changes Figure-2 with its own tools: "Probably Agent · s1" in the toolbar, History and, if you have an unsaved caption, the collision bar (Compare, Keep mine, Take theirs). A change through Studio's tools instead raises a request. A look request is a row in the conversation ("asks you to look at Figure-2 · Show"); with Follow on it is applied unless focus is in the canvas.
- **Seen and dots.** A changed part counts as seen after 2 s on screen, with the window focused and its tab in front. The unseen dot and the 3 px change marker (trailing edge) take the actor's colour; the person's glyph is a person icon.
- **Waiting while away.** A request that waits while the page is hidden or unfocused prefixes the page title with "(1) ". Toasts use one fixed slot at the left of the canvas.

## Using it

`Ctrl/⌘+K` lists every command. Adding `#fast` to the address makes the scripted agent about ten times quicker. Only the sizes of the regions are kept in the browser.

## What it leaves out

Anything not listed shows "Not part of this prototype". In particular: the arc diagram and base-pair matrix, 2D and 3D as their own tabs, pinch, the CSV and code editors (read-only), splits, Settings, the project switcher, other sessions, dragging Explorer items into the composer, "From this computer…", other runtimes and presets, the Interrupted and Failed turn states, folders that collapse, and every real computation. "Deny and stop" is hidden once a turn has ended, but no script reaches that state.

## What it can answer (DS 10)

Questions 1, 2, 3, 5, 7, 8 and 9. For 4 it shows only the Follow switch with one background tab. It cannot answer 6: there is no code editor or terminal, so B03 and B07 answer that one.

Record what you find on issue B02. Decisions that change the design go into the two documents themselves.
