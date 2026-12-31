import { useLayoutEffect, useRef } from "react";

/** So long a press on what has just gone was still meant for it, and so is the second one of a double press. */
const GONE = 500;

/**
 * In a card that comes and goes over other things. When it goes, by itself, with a key or with a press on it, the next press can be on
 * its way already, and would be on what lay under it, which can be "Deny and stop". For a moment it is on nothing.
 */
export function KeepsPlace({
	of,
}: {
	/** With another one of these the card has gone to another place. */
	of?: unknown;
}) {
	const at = useRef<HTMLSpanElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: it is another card then
	useLayoutEffect(() => {
		const card = at.current?.parentElement;
		let last: PointerEvent | undefined;
		const presses = (event: PointerEvent) => {
			last = event;
		};
		card?.addEventListener("pointerdown", presses);
		return () => {
			card?.removeEventListener("pointerdown", presses);
			const box = card?.getBoundingClientRect();
			if (box) keepPresses(box, last);
		};
	}, [of]);
	return <span ref={at} hidden />;
}

const KINDS = [
	"pointerdown",
	"mousedown",
	"pointerup",
	"pointercancel",
	"mouseup",
	"click",
	"dblclick",
] as const;
function keepPresses(
	{ left, right, top, bottom }: DOMRect,
	/** What it went with, where that was a press on it. */
	last?: PointerEvent,
) {
	/** A press that began on nothing is on nothing to its end, wherever and whenever that is. */
	let isPressed = false;
	let isLate = false;
	let ends: ReturnType<typeof setTimeout>;
	const keep = (event: Event) => {
		const { type, clientX: x, clientY: y, target } = event as PointerEvent;
		if (type === "pointerdown") {
			// The end of the last one never came, as where a menu took it.
			isPressed = false;
			if (isLate) return isOver();
			if ((event as PointerEvent).button > 0) return;
			if (x < left || x > right || y < top || y > bottom) return;
			const isSecond =
				last && Math.hypot(x - last.clientX, y - last.clientY) < 8;
			// A list that has come there was asked for. The second press of a double one was not for its rows.
			if (
				!isSecond &&
				target instanceof Element &&
				target.closest('[data-slot="mention-list"]')
			)
				return;
			isPressed = true;
		}
		// Nor is a click one of the pointer that a key makes.
		if (!isPressed || (type === "click" && (event as PointerEvent).detail < 1))
			return;
		event.preventDefault();
		event.stopPropagation();
		const isUp = type === "pointerup";
		if (!isUp && type !== "pointercancel") return;
		// The click comes right behind it, and that of a finger later. No "mouseup" does: with its "pointerdown" that is off too.
		clearTimeout(ends);
		ends = setTimeout(
			() => {
				isPressed = false;
				if (isLate) isOver();
			},
			isUp && (event as PointerEvent).pointerType !== "mouse" ? GONE : 0,
		);
	};
	const isOver = () => {
		isLate = true;
		if (isPressed) return;
		clearTimeout(wait);
		for (const kind of KINDS) window.removeEventListener(kind, keep, true);
		window.removeEventListener("keydown", isOver, true);
	};
	const wait = setTimeout(isOver, GONE);
	for (const kind of KINDS) window.addEventListener(kind, keep, true);
	// Whoever has gone on with the keyboard has no press on its way.
	window.addEventListener("keydown", isOver, true);
}
