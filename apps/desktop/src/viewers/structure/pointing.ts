// The buttons in the corner of a view that move or turn it. They are for the pointer: with the keyboard they would lie over the cursor,
// and `Alt` with the arrows does the same (docs/design/workspace-interaction.md, section 13, "2D").
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** A key that is held for the wheel or a click is no use of the keyboard. */
const MODIFIERS: readonly string[] = ["Alt", "Control", "Meta", "Shift"];

/** For the view, which is a `group/pane`, and for the row of its buttons. */
export function usePointing() {
	/** The pointer was used after the keyboard: it can also lie still over the view. */
	const [isPointing, setPointing] = useState(true);
	return {
		isPointing,
		handlers: {
			onKeyDownCapture: ({ key }: { key: string }) => {
				if (!MODIFIERS.includes(key)) setPointing(false);
			},
			onPointerMoveCapture: () => setPointing(true),
			onWheelCapture: () => setPointing(true),
		},
		className: cn(
			"absolute right-2 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 pointer-coarse:opacity-100",
			isPointing && "group-hover/pane:opacity-100",
		),
	};
}

/** For the menu that says how a view is drawn: once something is chosen there, and it was not only closed, the person goes to the view. */
export function useChosen(goes: () => void) {
	const isChosen = useRef(false);
	return {
		chooses: () => {
			isChosen.current = true;
		},
		onCloseAutoFocus: (event: Event) => {
			if (!isChosen.current) return;
			isChosen.current = false;
			event.preventDefault();
			goes();
		},
	};
}
