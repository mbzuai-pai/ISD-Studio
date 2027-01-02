// The colours of letters, and how rows of them are painted.
import { over, parseColour, type Rgb } from "@/design-system/colour";
import type { Theme } from "@/design-system/theme";
import { coloursOf, type Kind } from "./sequence";

/**
 * Four that are told apart by who sees no red, no green or no blue too, since under a certain size there is only the colour: A, C, G, and
 * U or T. And six for what the side chains of a protein do. They were searched for as they are drawn there: any two are further apart than
 * 10 (OKLab, times 100) for each of these eyes.
 */
const SHADES: Record<Theme, Record<"bases" | "residues", readonly string[]>> = {
	dark: {
		bases: ["#50fed8", "#1aa2eb", "#faab3f", "#ac536f"],
		residues: [
			"#15abff",
			"#64fef9",
			"#147d0a",
			"#ed7d9e",
			"#844bb3",
			"#f4c527",
		],
	},
	light: {
		bases: ["#369356", "#6fb4f2", "#e5ad3b", "#7f294e"],
		residues: [
			"#1d6fde",
			"#00bfae",
			"#1a5501",
			"#b54972",
			"#4d0c6f",
			"#d99c00",
		],
	},
};
/** Behind a letter its colour is only a tint, and one that is masked has half of that. */
const TINT = { dark: 0.3, light: 0.26 };
const MASKED = 0.42;
/** Of those that somebody has taken, and of those beside what they look for. */
const TAKEN = { dark: 0.4, light: 0.5 };
const FAINT = { dark: 0.12, light: 0.1 };
/** Without a letter it is stronger. */
const STRONG = 0.85;

export type Paints = {
	/** By the code of a letter, as the pixels of an image have them: behind the letters, and where there are none. */
	tints: Uint32Array;
	taken: Uint32Array;
	faint: Uint32Array;
	strong: Uint32Array;
};
const packed = ([r, g, b]: Rgb) =>
	((255 << 24) |
		(Math.round(b) << 16) |
		(Math.round(g) << 8) |
		Math.round(r)) >>>
	0;

/** What the cells of a file's letters are painted with. One without a colour is clear: the ground is seen. */
export function paintsOf(kind: Kind, theme: Theme, ground: Rgb): Paints {
	const shades = SHADES[theme][kind === "protein" ? "residues" : "bases"];
	const colours = coloursOf(kind);
	const all = (strength: number) =>
		Uint32Array.from({ length: 128 }, (_, code) => {
			const at = colours[code];
			if (at < 0) return 0;
			const isMasked = code >= 97 && kind !== "protein";
			return packed(
				over(
					{
						rgb: parseColour(shades[at]).rgb,
						alpha: strength * (isMasked ? MASKED : 1),
					},
					ground,
				),
			);
		});
	return {
		tints: all(TINT[theme]),
		taken: all(TAKEN[theme]),
		faint: all(FAINT[theme]),
		strong: all(STRONG),
	};
}

/** An image with a pixel for each letter. */
export function imageOf(
	rows: readonly string[],
	columns: number,
	paints: Uint32Array,
): ImageData {
	const image = new ImageData(Math.max(columns, 1), Math.max(rows.length, 1));
	const pixels = new Uint32Array(image.data.buffer);
	rows.forEach((letters, y) => {
		for (let x = 0; x < letters.length && x < columns; x++)
			pixels[y * image.width + x] = paints[letters.charCodeAt(x)] ?? 0;
	});
	return image;
}

/** A rectangle in the pane. */
export type Frame = { x: number; y: number; width: number; height: number };
/** One whose end runs out in a tip, `tip` pixels long: to the right, or to the left where that is less than nothing. */
export const arrowOf = ({ x, y, width, height }: Frame, tip: number) => {
	const [end, foot, middle] = [x + width, y + height, y + height / 2];
	return tip > 0
		? `M${x} ${y}H${end - tip}L${end} ${middle}L${end - tip} ${foot}H${x}Z`
		: `M${end} ${y}H${x - tip}L${x} ${middle}L${x - tip} ${foot}H${end}Z`;
};
/** So far outside of the letters the line is. */
const [BESIDE, OVER] = [0.75, 0.25];
/** One line round lines of letters that belong together, as round marked words: the first and the last one can be shorter. */
export function outlineOf(lines: readonly Frame[]): string {
	const round = ({ x, y, width, height }: Frame) => ({
		left: x - BESIDE,
		right: x + width + BESIDE,
		top: y - OVER,
		foot: y + height + OVER,
	});
	const all = lines.map(round);
	const [first, last] = [all[0], all[all.length - 1]];
	if (!first) return "";
	const boxed = ({ left, right, top, foot }: typeof first) =>
		`M${left} ${top}H${right}V${foot}H${left}Z`;
	if (all.length === 1) return boxed(first);
	// Two that do not meet are two.
	if (all.length === 2 && last.right < first.left)
		return `${boxed(first)} ${boxed(last)}`;
	const [next, before] = [all[1], all[all.length - 2]];
	return `M${first.left} ${first.top}H${first.right}V${before.foot}H${last.right}V${last.foot}H${last.left}V${next.top}H${first.left}Z`;
}
