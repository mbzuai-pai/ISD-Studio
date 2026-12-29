// The arc diagram of a secondary structure: the sequence as one straight line, and an arc over it for every pair, those that cross
// others included (docs/design/workspace-interaction.md, section 13). It gives the same shapes as the planar layout does, so the
// drawing, its keys and its words are the same for both.
import type { Box } from "./cells";
import { type Curve, type Drawn, pointOn } from "./crossing";
import type {
	Pair,
	Range,
	StructureElement,
	StructureElements,
} from "./elements";
import type { ElementShape, Point } from "./layout";
import type { Size } from "./view";

/** Up to so many bases wide an arc is half a circle, however low the pane is: a hairpin stays a hairpin. */
const ROUND = 8;
/**
 * How high an arc of this width is. A low pane has no room for half circles over a long sequence, and its width would stay empty: so
 * the wider ones get flatter, by at most the square root of their width, for which `bend` is a half. Up to there an arc never crosses
 * one that lies in it. From there to 1 all of them are pressed down alike, to half their height, and so do not cross either.
 */
const heightOf = (width: number, bend: number): number =>
	bend > 0.5
		? heightOf(width, 0.5) * (1.5 - bend)
		: width <= ROUND
			? width / 2
			: (ROUND / 2) * (width / ROUND) ** (1 - bend);
const longestOf = (list: readonly StructureElement[]) =>
	list.reduce(
		(most, element) =>
			"pairs" in element
				? Math.max(most, element.pairs[0][1] - element.pairs[0][0])
				: most,
		0,
	);
/** Of a short RNA the line is no longer than it has to be: the arcs need the height. */
const LARGEST_FITTED = 30;
/** The least bend with which the arcs are no higher than the pane where they are as wide as it: 0 for half circles, at most 1. */
export function bendFor(
	{ length, list }: Pick<StructureElements, "length" | "list">,
	{ width, height }: Size,
): number {
	const longest = longestOf(list);
	const unit = Math.min(LARGEST_FITTED, Math.max(1, width - BESIDES) / length);
	const room = Math.max(40, height - ABOVE_AND_UNDER) / unit;
	if (longest <= ROUND || longest / 2 <= room) return 0;
	const root = Math.log(longest / 2 / room) / Math.log(longest / ROUND);
	const bend = root <= 0.5 ? root : 1.5 - room / heightOf(longest, 0.5);
	// In steps, so that the arcs do not change with every pixel of the pane.
	return Math.min(1, Math.ceil(bend * 20) / 20);
}
/** What the words take of a pane, in pixels. */
const BESIDES = 72;
const ABOVE_AND_UNDER = 100;

type Pencil = {
	arcOver: (from: number, to: number) => Curve;
	/** The same as corners, enough of them for its size. */
	cornersOver: (from: number, to: number) => Point[];
};
const pencilWith = (bend: number): Pencil => {
	const arcOver = (from: number, to: number): Curve => {
		// Halfway a curve is at three quarters of the height of the two points that bend it.
		const top = -heightOf(to - from, bend) / 0.75;
		return [
			{ x: from, y: 0 },
			{ x: from, y: top },
			{ x: to, y: top },
			{ x: to, y: 0 },
		];
	};
	const cornersOver = (from: number, to: number) => {
		const curve = arcOver(from, to);
		const steps = Math.min(48, Math.max(8, Math.ceil((to - from) * 1.5)));
		return Array.from({ length: steps + 1 }, (_, i) =>
			pointOn(curve, i / steps),
		);
	};
	return { arcOver, cornersOver };
};

/** How high above the line this arc is here; 0 beside it. */
export function heightAt([from, bent, , to]: Curve, x: number): number {
	const share = (x - from.x) / (to.x - from.x);
	if (!(share > 0 && share < 1)) return 0;
	// Along such an arc `x` goes as 3t² - 2t³ does, and the height as t(1 - t).
	const t = 0.5 - Math.sin(Math.asin(1 - 2 * share) / 3);
	return -3 * bent.y * t * (1 - t);
}
/** How far along this arc it is this high for the first time; for the last time it is as far from its other end. */
export function shareAt(curve: Curve, height: number): number | undefined {
	const most = -0.75 * curve[1].y;
	return height >= 0 && height <= most
		? (1 - Math.sqrt(1 - height / most)) / 2
		: undefined;
}
/** Whether this arc goes through a box over the line. */
export function isThrough(curve: Curve, { x, y, width, height }: Box): boolean {
	const [from, , , to] = curve;
	const [low, high] = [-(y + height), -y];
	if (high < 0 || x > to.x || x + width < from.x) return false;
	const middle = (from.x + to.x) / 2;
	if (low > heightAt(curve, middle)) return false;
	const [left, right] = [heightAt(curve, x), heightAt(curve, x + width)];
	const isOverTop = x <= middle && x + width >= middle;
	const most = isOverTop ? heightAt(curve, middle) : Math.max(left, right);
	return most >= low && Math.min(left, right) <= high;
}

/** How far an outline stands outside its bases. */
const OUT = 0.5;
/** Under the arc of `outer`, over those of `inner`, and round the bases on the line between them. */
function between(
	{ cornersOver }: Pencil,
	[from, to]: Pair,
	inner: readonly Pair[],
): Point[] {
	return [
		{ x: from - OUT, y: OUT },
		...cornersOver(from - OUT, to + OUT),
		{ x: to + OUT, y: OUT },
		// Back along the line, and over each arc that stands on it.
		...[...inner]
			.reverse()
			.flatMap(([k, l]) => [
				{ x: l - OUT, y: OUT },
				...cornersOver(k + OUT, l - OUT).reverse(),
				{ x: k + OUT, y: OUT },
			]),
	];
}
const round = ([from, to]: Range): Point[] => [
	{ x: from - OUT, y: -OUT },
	{ x: to + OUT, y: -OUT },
	{ x: to + OUT, y: OUT },
	{ x: from - OUT, y: OUT },
];

function shapeOf(element: StructureElement, pencil: Pencil): ElementShape {
	if ("pairs" in element) {
		const { pairs } = element;
		const [outer, inner] = [pairs[0], pairs[pairs.length - 1]];
		return {
			element,
			outlines: [between(pencil, outer, [inner])],
			label: {
				x: (outer[0] + outer[1]) / 2,
				y: pointOn(pencil.arcOver(...outer), 0.5).y - 1,
			},
		};
	}
	const isClosed = ["hairpin", "bulge", "internal", "multiloop"].includes(
		element.kind,
	);
	// Its bases can stand in several runs: the name belongs to the longest.
	const [from, to] = element.ranges.reduce(
		(longest: Range, one) =>
			one[1] - one[0] > longest[1] - longest[0] ? one : longest,
		element.ranges[0] ?? element.closing[0] ?? [1, 1],
	);
	const middle = (from + to) / 2;
	return {
		element,
		outlines: isClosed
			? [between(pencil, element.closing[0], element.closing.slice(1))]
			: element.ranges.map(round),
		label: { x: middle, y: 1 },
		stands: { x: middle, y: 0 },
	};
}

export function arcsOf(
	{ length, list }: Pick<StructureElements, "length" | "list">,
	/** How much flatter the wide arcs are than half circles. */
	bend = 0,
): Drawn {
	const pencil = pencilWith(bend);
	const lines = list.map((element) =>
		"pairs" in element
			? element.pairs.map(([i, j]) => pencil.arcOver(i, j))
			: [],
	);
	const height = heightOf(longestOf(list), bend);
	return {
		bases: Array.from({ length }, (_, i) => ({ x: i + 1, y: 0 })),
		// The numbers stand under the line, and the ends beside it.
		outward: Array.from({ length }, (_, i) =>
			length > 1 && i === 0
				? { x: -1, y: 0 }
				: length > 1 && i === length - 1
					? { x: 1, y: 0 }
					: { x: 0, y: 1 },
		),
		box: { x: 1, y: -height, width: Math.max(0, length - 1), height },
		parts: list.map((element) => shapeOf(element, pencil)),
		lines,
		isLine: true,
	};
}
