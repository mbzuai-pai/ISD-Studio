// A double click is one act (docs/design/design-system.md, section 8, "Pointer"): its second click does nothing on a toggle or on
// the rail, or it would undo the first, and nothing where the first click opened or closed a sheet, because what is under the
// pointer then is not what the person aimed at. `event.detail` counts the clicks as the system does, with the time the person set
// there. The keyboard and assistive technology send 0 or 1, and two clicks further apart send 1 twice: those all count.
import { useEffect, useRef } from "react";

export const isSecondClick = (event: { detail: number }) => event.detail > 1;

/** From the moment `sheet` changes to the next press of its own, the rest of a double click reaches nothing. */
export function useOneClickPerSheet(sheet: string | null) {
	const was = useRef(sheet);
	useEffect(() => {
		if (was.current === sheet) return;
		was.current = sheet;
		// A menu opens at `pointerdown`, which has no count: that of a mouse waits for the `mousedown` that follows it at once.
		let held: PointerEvent | null = null;
		const onPointerDown = (event: PointerEvent) => {
			if (event.pointerType !== "mouse" || !event.isTrusted) return;
			held = event;
			event.stopImmediatePropagation();
		};
		const onMouse = (event: MouseEvent) => {
			if (isSecondClick(event)) {
				event.preventDefault();
				event.stopImmediatePropagation();
			} else if (event.type === "mousedown") {
				end();
				held?.target?.dispatchEvent(new PointerEvent("pointerdown", held));
			}
		};
		const mouse = ["mousedown", "mouseup", "click", "dblclick"] as const;
		window.addEventListener("pointerdown", onPointerDown, true);
		for (const type of mouse) window.addEventListener(type, onMouse, true);
		const end = () => {
			window.removeEventListener("pointerdown", onPointerDown, true);
			for (const type of mouse) window.removeEventListener(type, onMouse, true);
		};
		return end;
	}, [sheet]);
}
