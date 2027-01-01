// The wheel and a pinch over a view: a plain wheel, or two fingers on a trackpad, moves it, and with Ctrl or ⌘ the wheel zooms.
import { type RefObject, useEffect, useEffectEvent, useRef } from "react";

type At = { clientX: number; clientY: number };

export function useWheel(
	on: RefObject<Element | null>,
	{
		pans,
		zooms,
	}: {
		/** In pixels to the right and down. False where there is nowhere to go: then the page may scroll. */
		pans: (right: number, down: number, at: number) => boolean;
		zooms: (factor: number, at: At) => void;
	},
) {
	const onWheel = useEffectEvent((event: WheelEvent) => {
		const lines = event.deltaMode === 1 ? 16 : 1;
		// A pinch on a trackpad comes as the wheel with Ctrl, in every system.
		if (!event.ctrlKey && !event.metaKey) {
			const turned = [event.deltaX * lines, event.deltaY * lines];
			// A wheel of a mouse turns one way: with Shift it goes sideways, where the system has not done that itself.
			const [right, down] =
				event.shiftKey && !event.deltaX ? turned.reverse() : turned;
			if (pans(-right, -down, event.timeStamp)) event.preventDefault();
			return;
		}
		event.preventDefault();
		zooms(
			Math.exp(
				-Math.max(-60, Math.min(60, event.deltaY * lines)) *
					(Math.abs(event.deltaY) < 10 ? 0.01 : 0.004),
			),
			event,
		);
	});
	/** WebKit has events of its own for a pinch. */
	const pinched = useRef(1);
	const onPinch = useEffectEvent((event: Event) => {
		event.preventDefault();
		const { scale, clientX, clientY } = event as Event & At & { scale: number };
		if (event.type === "gesturestart") pinched.current = 1;
		zooms(scale / pinched.current, { clientX, clientY });
		pinched.current = scale;
	});
	useEffect(() => {
		const at = on.current;
		if (!at) return;
		// React listens to the wheel passively, and then the page would zoom too.
		const wheel = (event: Event) => onWheel(event as WheelEvent);
		const pinch = (event: Event) => onPinch(event);
		at.addEventListener("wheel", wheel, { passive: false });
		at.addEventListener("gesturestart", pinch);
		at.addEventListener("gesturechange", pinch);
		return () => {
			at.removeEventListener("wheel", wheel);
			at.removeEventListener("gesturestart", pinch);
			at.removeEventListener("gesturechange", pinch);
		};
	}, [on]);
}
