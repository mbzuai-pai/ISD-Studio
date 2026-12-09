/**
 * Whether a page-level keyboard shortcut may act on this event. Not while a dialog or popover is open (New project,
 * the command palette, the project switcher: Radix marks them `[role="dialog"][data-state="open"]`), and not from the
 * shell around the page (sidebar, top bar). Keys pressed inside `<main>`, or with nothing focused (the event then
 * targets the body), still count.
 */
export function isPageShortcut(e: KeyboardEvent): boolean {
	if (document.querySelector('[role="dialog"][data-state="open"]'))
		return false;
	const target = e.target;
	if (target === document.body || target === document.documentElement)
		return true;
	return (
		target instanceof Node && !!document.querySelector("main")?.contains(target)
	);
}
