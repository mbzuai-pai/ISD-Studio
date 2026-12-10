# Workspace interaction prototype

- **Issue:** B02 (M0)
- **Implements:** [the design system](../design-system.md) (DS) and [the workspace interaction](../workspace-interaction.md) (WI), as revised after the first review.

`workspace.html` is one self-contained page: no dependencies, no network requests, no external fonts or images. Open it in a browser. It is a prototype to learn from and then throw away; none of it is application code.

**Everything in it is invented.** The project, the 72-nt record RNA-001 (and a second record, RNA-014, so that references can be followed), its three stems, the numbers and the 3D coordinates come from a fixed seed. The 3D model is the 2D drawing wound into helices, not a prediction. The agent is a script that answers every message the same way. A strip under the status bar says "Prototype: invented data, scripted agent" on every screen.

## What it shows

- **The shell (DS 3, WI 11).** The window never scrolls; each region has one scrolling part. Dividers take focus, move 16 px per arrow key, and answer Home and End. Breakpoints at 1180, 868 and 720 px: below 868 the Canvas | Agent switch (with dots), a composer strip at the foot of the canvas, and sheets with a scrim for the sidebar, inspector and dock. The status bar moves items into "More". `F6`, `Ctrl/⌘+K`, `Ctrl/⌘+Shift+R` and `Ctrl/⌘+.` work as in WI 11; Escape follows its order.
- **One selection in three views (WI 1, 13).** Drag along the tracks to select; in 2D, drag pans and double-click selects a stem or loop; in 3D, drag turns. `Ctrl/⌘`-click toggles a base, `Shift`-click extends, `P` adds partners. The position cursor and the keys work in all three views. Two-tone outline, ruler bracket, cursor ring, dashed agent marks, names and numbers every ten, and a Table view of the record and of the 3D residues.
- **Context tray (WI 2).** The selection chip follows the selection until a draft begins, then offers Replace or Add. "Your view · N tabs", the View shared switch, and chip peeks that show exactly what is sent. The `@` picker makes a chip only when you pick. Enter sends, Shift+Enter breaks the line. The first message shows the notice and "Send to Codex".
- **A turn (WI 3–6).** Send a message: the turn runs, asks to install a package, and waits. Answer once, for the session, deny, or deny and stop. A later request in the same turn is allowed by your grant. The turn creates a figure (background tab, unseen dot), marks a region, and ends as Done with Review and Undo. A second message changes the figure; if you edited it in between, Studio asks first. Undo lists its steps, says what it cannot undo, and offers Redo. A message sent during a turn is held, and returned to the composer if you stop.
- **References and history.** A reference chip in the conversation shows the resource with the cursor on its range and never changes your selection. History lists everything; Restore says what it will do.
- **Both themes**, from the operating system at first, then the theme button.

## Using it

`Ctrl/⌘+K` lists every command. Adding `#fast` to the address makes the scripted agent about ten times quicker, for testing. Only the sizes of the regions are kept in the browser; the conversation starts afresh on every load.

## What it leaves out

Anything not listed above shows the toast "Not part of this prototype". In particular: the arc diagram and base-pair matrix, 2D and 3D as their own tabs, pinch, the CSV and code editors (they are read-only views), splits, Settings, the project switcher, other sessions, dragging Explorer items into the composer, "From this computer…", other runtimes and presets, the Interrupted and Failed turn states, and every real computation.

## What it can answer (DS 10)

It can inform questions 1, 2, 3, 5, 7, 8 and 9. For question 4 it shows only the Follow switch on and off with one background tab. It cannot answer question 6: there is no code editor and no terminal in it, so B03 and B07 answer that one.

Record what you find on issue B02. Decisions that change the design go into the two documents themselves.
