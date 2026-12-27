// What the person did last (docs/design/design-system.md, section 8). Two things hang on it. A tooltip or a peek shows itself to
// a person who went to its control with a key, and not where a closing menu, dialog or sheet handed focus back or Studio moved it.
// And the focus ring shows while the last act was a key: after a press with a pointer it shows again from the next key.
import { showRing } from "./focus";

/** A key that moves focus counts for 400 ms: focus that arrives later was put there by script (a menu closing). */
const NAVIGATION_WINDOW = 400;

const navigationKeys = new Set([
	"Tab",
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"Home",
	"End",
	"PageUp",
	"PageDown",
	"F6",
]);
const modifierKeys = new Set(["Shift", "Control", "Alt", "Meta"]);

/** A modifier alone is not an act: it may be held for a click. */
export const isModifierAlone = (event: { key: string }) =>
	modifierKeys.has(event.key);

/** Marking all and copying it go nowhere: the hand is still on the pointer, and no ring comes for that. */
const isCopying = (event: KeyboardEvent) =>
	(event.metaKey || event.ctrlKey) &&
	// With Shift it is another key's work: the agent panel's.
	!event.shiftKey &&
	!event.altKey &&
	/^[ac]$/i.test(event.key);

/** On the root element while the last act was a press with a pointer. `focus.css` draws no ring then. */
const POINTER = "data-pointer";

let last = Number.NEGATIVE_INFINITY;
/** When a key or a press last came. */
let acted = Number.NEGATIVE_INFINITY;
let watchers = 0;

function onKey(event: KeyboardEvent) {
	if (isModifierAlone(event)) return;
	acted = performance.now();
	last = navigationKeys.has(event.key)
		? performance.now()
		: Number.NEGATIVE_INFINITY;
	if (!byPointer() || isCopying(event)) return;
	document.documentElement.removeAttribute(POINTER);
	// What the pointer gave focus to: the browser would go on showing no ring there.
	const active = document.activeElement;
	if (
		(active instanceof HTMLElement || active instanceof SVGElement) &&
		active !== document.body &&
		!active.matches(":focus-visible")
	)
		showRing(active);
}

function onPointer() {
	acted = performance.now();
	document.documentElement.setAttribute(POINTER, "");
}

/** Watch what the person does while something needs to know; returns the function that ends it. */
export function watchNavigationKeys(): () => void {
	if (watchers++ === 0) {
		window.addEventListener("keydown", onKey, true);
		window.addEventListener("pointerdown", onPointer, true);
	}
	return () => {
		if (--watchers > 0) return;
		window.removeEventListener("keydown", onKey, true);
		window.removeEventListener("pointerdown", onPointer, true);
		document.documentElement.removeAttribute(POINTER);
	};
}

/** In a focus handler: whether a key of the person's brought focus here. */
export const movedByKey = () => performance.now() - last < NAVIGATION_WINDOW;

/** Whether a key or a press has come since then, a time of `performance.now()`. */
export const actedSince = (time: number) => acted >= time;

/** Whether the person's last act was a press with a pointer. */
export const byPointer = () => document.documentElement.hasAttribute(POINTER);
