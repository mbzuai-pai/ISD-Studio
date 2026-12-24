// Whether the person has just moved focus with a key. What hangs on a control, a tooltip or a peek, shows itself to a person who
// went to the control with a key. Focus that a closing menu, dialog or sheet hands back, or that Studio moved, was not the
// person's step to that control, and opens nothing (docs/design/design-system.md, section 8).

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

let last = Number.NEGATIVE_INFINITY;
let watchers = 0;

function onKey(event: KeyboardEvent) {
	if (modifierKeys.has(event.key)) return;
	last = navigationKeys.has(event.key)
		? performance.now()
		: Number.NEGATIVE_INFINITY;
}

/** Watch the keys while something needs to know; returns the function that ends it. */
export function watchNavigationKeys(): () => void {
	if (watchers++ === 0) window.addEventListener("keydown", onKey, true);
	return () => {
		if (--watchers === 0) window.removeEventListener("keydown", onKey, true);
	};
}

/** In a focus handler: whether a key of the person's brought focus here. */
export const movedByKey = () => performance.now() - last < NAVIGATION_WINDOW;
