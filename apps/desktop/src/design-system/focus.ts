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

/**
 * Focus an element that Studio moved focus to, and show its ring: after a pointer press a browser would not match
 * `:focus-visible`, and "focus that Studio moved always shows its ring". An element that cannot take focus (a heading,
 * a line of text) is given `tabindex="-1"`.
 */
export function focusWithRing(
	element: HTMLElement,
	options?: FocusOptions,
): boolean {
	if (
		!element.hasAttribute("tabindex") &&
		!element.matches(
			'a[href], button, input, select, textarea, summary, [contenteditable]:not([contenteditable="false"])',
		)
	)
		element.setAttribute("tabindex", "-1");
	element.setAttribute("data-focus-moved", "");
	element.addEventListener(
		"blur",
		() => element.removeAttribute("data-focus-moved"),
		{ once: true },
	);
	element.focus(options);
	return element.ownerDocument.activeElement === element;
}

/**
 * Move focus after the person pressed Enter or Space on something (an answer given, a chip removed, a dialog
 * confirmed). It lands on a heading or a line of text that does nothing on Enter, never in the message field and never
 * on a button, so that a second press does no harm. Anything a person can operate is refused and focus stays where it
 * is; the caller then picks a heading. Returns whether focus moved.
 */
export function focusSettled(element: HTMLElement): boolean {
	if (
		element.matches(
			'a[href], button, input, select, textarea, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="tab"], [role="textbox"], [role="combobox"]',
		)
	)
		return false;
	return focusWithRing(element);
}

/**
 * Move focus after the focused control went away: to the next item of the same kind, else the previous one, else the
 * control that owns the list (the tray's heading for chips, the tab strip for tabs). It never falls to the page.
 * `remaining` are the items left, in order; `removedIndex` is the place the removed one had.
 */
export function focusAfterRemoval(
	remaining: readonly HTMLElement[],
	removedIndex: number,
	owner: HTMLElement,
): HTMLElement {
	const index = nextFocusIndex(remaining.length, removedIndex);
	const target = index === -1 ? owner : remaining[index];
	focusWithRing(target);
	return target;
}

/**
 * Show, Show again, Go to, Open in canvas and a click on a reference take the person to a viewer. The viewer then
 * ignores Enter and Space for a second, so that a second press of the key that brought the person there selects
 * nothing. Returns a function that ends the guard early.
 */
export function ignoreActivationKeys(
	element: HTMLElement,
	milliseconds = 1000,
): () => void {
	const until = performance.now() + milliseconds;
	const block = (event: KeyboardEvent) => {
		if (
			(event.key === "Enter" || event.key === " ") &&
			performance.now() < until
		) {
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
