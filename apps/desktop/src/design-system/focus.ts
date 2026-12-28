// Focus helpers (docs/design/design-system.md, section 8; docs/design/workspace-interaction.md, section 11). Plain
// functions of the DOM and of one another, with no module state and no import, so that a test can load their source into
// a page and run them there.

/**
 * Where focus goes when the focused item of a list goes away: the next item, else the previous one, else the list's
 * owner. `remaining` is how many items are left, `removedIndex` the place the removed one had. Returns the index of the
 * item to focus, or -1 for the owner.
 */
export function nextFocusIndex(
	remaining: number,
	removedIndex: number,
): number {
	if (remaining <= 0) return -1;
	return removedIndex < remaining ? removedIndex : remaining - 1;
}

/** What can take focus in a page: a plot's mark or its one focus stop is an SVG element. */
export type Focusable = HTMLElement | SVGElement;

/** Show the ring of the element that has focus, where the browser would not, until focus leaves it. */
export function showRing(element: Focusable): () => void {
	const clear = () => {
		element.removeEventListener("blur", clear);
		element.removeAttribute("data-focus-moved");
	};
	element.setAttribute("data-focus-moved", "");
	element.addEventListener("blur", clear);
	return clear;
}

/**
 * Focus an element that Studio moved focus to, and show its ring: a browser does not always match `:focus-visible` there.
 * After a press with a pointer the ring waits for the next key (`navigation-key.ts`), save in a dialog that asks, an
 * `alertdialog`, where it shows at once (`focus.css`). An element that cannot take focus (a heading, a line of text) is given
 * `tabindex="-1"`. Returns whether the element has focus; when it does not (it is disabled,
 * hidden or gone), the element is left as it was found, with no ring marker that a later pointer focus would show.
 */
export function focusWithRing(
	element: Focusable,
	options?: FocusOptions,
): boolean {
	const addTabindex =
		!element.hasAttribute("tabindex") &&
		!element.matches(
			'a[href], button, input, select, textarea, summary, [contenteditable]:not([contenteditable="false"])',
		);
	if (addTabindex) element.setAttribute("tabindex", "-1");
	const clear = showRing(element);
	element.focus(options);
	if (element.ownerDocument.activeElement === element) return true;
	clear();
	if (addTabindex) element.removeAttribute("tabindex");
	return false;
}

/**
 * For a dialog that has gone and is about to hand focus back: whether the person has gone on by then. A key or a press
 * took them somewhere, and the dialog does not take them back. A person who has not is nowhere: their button went with the dialog.
 */
export function hasGoneOn(): boolean {
	const at = document.activeElement;
	return at !== null && at !== document.body;
}

/**
 * Move focus after the person pressed Enter or Space on something (an answer given, a chip removed, a dialog
 * confirmed). It lands on what the document names, a heading or a line of text that does nothing on Enter, never in the
 * message field and never on a button, so that a second press does no harm. Anything else is refused, and so is
 * anything inside something a person can operate (a `span` in a button whose handler reacts to Enter). Focus then stays
 * where it is and the caller picks a heading. Returns whether focus moved.
 */
export function focusSettled(element: HTMLElement): boolean {
	const text =
		'h1, h2, h3, h4, h5, h6, [role="heading"], p, li, [role="status"], [role="note"]';
	const control =
		'a[href], button, input, select, textarea, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="listbox"], [role="option"], [role="treeitem"], [role="gridcell"], [role="row"], [role="slider"], [role="spinbutton"], [role="scrollbar"]';
	if (!element.matches(text) || element.closest(control)) return false;
	return focusWithRing(element);
}

/**
 * Where focus goes when an item goes, in the order it is tried: the item now in the removed one's place, the ones before it
 * in reverse order, the owner. A host whose removal waits for a dialog (the focus is in the dialog, not on the item) hands
 * the first of these to the dialog as the place to give focus back to.
 */
export function removalCandidates(
	remaining: readonly HTMLElement[],
	removedIndex: number,
	owner: HTMLElement,
): HTMLElement[] {
	const index = nextFocusIndex(remaining.length, removedIndex);
	const candidates: HTMLElement[] = [];
	if (index !== -1) {
		candidates.push(remaining[index]);
		for (let earlier = index - 1; earlier >= 0; earlier--)
			candidates.push(remaining[earlier]);
	}
	candidates.push(owner);
	return candidates;
}

/**
 * Move focus after the focused control went away: to the next item of the same kind, else the previous one, else the
 * control that owns the list (the tray's heading for chips, the tab strip for tabs). It never falls to the page: an item
 * that cannot take focus (disabled, hidden, gone in the same render) is skipped, the earlier ones are tried in reverse
 * order, and the owner last. `remaining` are the items left, in order; `removedIndex` is the place the removed one had.
 * Returns the element that has focus, which is `document.body` only when not even the owner could take it.
 */
export function focusAfterRemoval(
	remaining: readonly HTMLElement[],
	removedIndex: number,
	owner: HTMLElement,
): HTMLElement {
	for (const candidate of removalCandidates(remaining, removedIndex, owner))
		if (focusWithRing(candidate)) return candidate;
	return (
		(owner.ownerDocument.activeElement as HTMLElement | null) ??
		owner.ownerDocument.body
	);
}

/**
 * Show, Show again, Go to, Open in canvas and a click on a reference take the person to a viewer. The viewer then
 * ignores Enter and Space for a second, so that a second press of the key that brought the person there selects
 * nothing. In a field a space is written, so there it ignores Enter alone (`keys`). Returns a function that ends the guard early.
 */
export function ignoreActivationKeys(
	element: HTMLElement,
	milliseconds = 1000,
	keys: readonly string[] = ["Enter", " "],
): () => void {
	const until = performance.now() + milliseconds;
	const block = (event: KeyboardEvent) => {
		if (keys.includes(event.key) && performance.now() < until) {
			event.preventDefault();
			event.stopImmediatePropagation();
		}
	};
	element.addEventListener("keydown", block, true);
	element.addEventListener("keyup", block, true);
	const stop = () => {
		element.removeEventListener("keydown", block, true);
		element.removeEventListener("keyup", block, true);
		clearTimeout(timer);
	};
	const timer = setTimeout(stop, milliseconds);
	return stop;
}
