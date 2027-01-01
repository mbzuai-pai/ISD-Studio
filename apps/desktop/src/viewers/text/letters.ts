// How wide the letters of the code are on this page.
import type { Letters } from "./lay";

/** As they are drawn in an element that has the font. */
export function lettersOf(at: HTMLElement, isCode: boolean): Letters {
	const probe = document.createElement("span");
	probe.textContent = "0".repeat(100);
	probe.style.cssText =
		"position:absolute;visibility:hidden;white-space:pre;left:0";
	at.append(probe);
	// One alone would be rounded.
	const cell = probe.getBoundingClientRect().width / 100;
	const { fontSize, fontFamily } = getComputedStyle(probe);
	probe.remove();
	const canvas = document.createElement("canvas").getContext("2d");
	if (canvas) canvas.font = `${fontSize} ${fontFamily}`;
	const known = new Map<string, number>();
	const widthOf = (letter: string) => {
		const width = known.get(letter) ?? canvas?.measureText(letter).width;
		if (width === undefined) return cell;
		known.set(letter, width);
		return width;
	};
	return { cell, widthOf, isCode };
}
