// Escape takes back what the pointer is dragging, wherever the keyboard is: and nothing else then, such as what is selected.
import { useEffect, useEffectEvent } from "react";

export function useEscape(isHeld: boolean, givesUp: () => void) {
	const stops = useEffectEvent(givesUp);
	useEffect(() => {
		if (!isHeld) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			stops();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [isHeld]);
}
