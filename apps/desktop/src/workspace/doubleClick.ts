// A double click is one act (docs/design/design-system.md, section 8, "Pointer"). Its second click counts only on the control
// that the first one hit: what the first one opened, uncovered or moved under the pointer is not what the person aimed at. On a
// toggle and on the rail it does not count at all, or it would undo the first. `event.detail` counts the clicks as the system
// does, with the time the person set there. The keyboard and assistive technology send 0 or 1, and two clicks further apart send
// 1 twice: those all count.
import { useEffect } from "react";

export const isSecondClick = (event: { detail: number }) => event.detail > 1;

const CONTROL = [
	"a[href], button, input, select, textarea, summary, label, [tabindex], [contenteditable]",
	...[
		"button",
		"checkbox",
		"gridcell",
		"link",
		"menuitem",
		"menuitemcheckbox",
		"menuitemradio",
		"option",
		"radio",
		"row",
		"slider",
		"switch",
		"tab",
		"treeitem",
	].map((role) => `[role="${role}"]`),
].join(", ");

/** The innermost control under the pointer; null on what is none, such as text or a sheet's scrim. */
const hit = (event: Event) =>
	event.target instanceof Element ? event.target.closest(CONTROL) : null;

/** How far, in px, the two clicks of a double click can be apart. No system allows more. */
const REACH = 8;

/** While the frame is there, the second click of a double click reaches only what the first one hit. */
export function useOneThingPerDoubleClick() {
	useEffect(() => {
		let first: { on: Element | null; x: number; y: number } | null = null;
		let blocked = false;
		// A menu opens at `pointerdown`, which has no count: where a mouse presses something else at the same place, it waits for the
		// `mousedown` that follows it at once.
		let held: PointerEvent | null = null;
		const onPointerDown = (event: PointerEvent) => {
			if (event.pointerType !== "mouse" || !event.isTrusted || !first) return;
			const apart = Math.hypot(
				event.clientX - first.x,
				event.clientY - first.y,
			);
			if (apart > REACH || hit(event) === first.on) return;
			held = event;
			event.stopImmediatePropagation();
		};
		const onMouse = (event: MouseEvent) => {
			if (event.type === "mousedown") {
				const on = hit(event);
				const waiting = held;
				held = null;
				blocked = isSecondClick(event) && first !== null && on !== first.on;
				if (!isSecondClick(event)) {
					first = { on, x: event.clientX, y: event.clientY };
					waiting?.target?.dispatchEvent(
						new PointerEvent("pointerdown", waiting),
					);
				}
			}
			if (!blocked || !isSecondClick(event)) return;
			event.preventDefault();
			event.stopImmediatePropagation();
		};
		const mouse = ["mousedown", "mouseup", "click", "dblclick"] as const;
		window.addEventListener("pointerdown", onPointerDown, true);
		for (const type of mouse) window.addEventListener(type, onMouse, true);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown, true);
			for (const type of mouse) window.removeEventListener(type, onMouse, true);
		};
	}, []);
}
