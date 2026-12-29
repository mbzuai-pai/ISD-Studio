// How a drawing lies in its pane: how large one unit of the layout is, and which point of it is in the middle
// (docs/design/workspace-interaction.md, section 13). Pure, so that zooming and moving can be tried without a page.
import type { Layout, Point } from "./layout";

export type Size = { width: number; height: number };
/** `unit`: the pixels between two neighbours of the chain. `x` and `y`: the layout's point in the middle of the pane. */
export type View = { unit: number; x: number; y: number };
export type Margins = {
	left: number;
	right: number;
	top: number;
	bottom: number;
};

/** The radius of a base in units: neighbours do not touch. */
export const RADIUS = 0.42;
/**
 * How far a base reaches from its middle, in pixels. On a straight line there is room above and below: a base of a long RNA is
 * still high enough there to be seen.
 */
export const radiusAt = (unit: number, isLine = false) =>
	Math.max(
		RADIUS * unit,
		isLine ? (hasLetters(unit, true) ? HIGH_ENOUGH : 3.5) : 0,
	);
/** A small hairpin fills a pane as well as it can, but not with a few huge disks. */
export const LARGEST_FITTED = 44;
export const LARGEST = 60;
/** Letters stand in bases from here on: they are 10 px high (design system, section 5.3). */
export const LETTER = 0.62;
const SMALLEST_LETTER = 10;
/** On a line a letter needs its own width only, which is less than its height. */
export const hasLetters = (unit: number, isLine = false) =>
	isLine ? unit >= 8 : unit * LETTER >= SMALLEST_LETTER;
/** In units. */
export const letterAt = (unit: number) =>
	Math.max(LETTER, SMALLEST_LETTER / unit);
/** Round a letter of that size, in pixels. */
const HIGH_ENOUGH = 6.5;

export const toPane = (view: View, size: Size, { x, y }: Point): Point => ({
	x: size.width / 2 + (x - view.x) * view.unit,
	y: size.height / 2 + (y - view.y) * view.unit,
});
export const toLayout = (view: View, size: Size, { x, y }: Point): Point => ({
	x: view.x + (x - size.width / 2) / view.unit,
	y: view.y + (y - size.height / 2) / view.unit,
});

/** All of it, as large as it can be with this much room around it in pixels, which is never more than a part of a small pane. */
export function fitted(
	{ box }: Pick<Layout, "box">,
	size: Size,
	{ left, right, top, bottom }: Margins,
): View {
	const room = (all: number, taken: number, length: number) =>
		Math.max(all - taken, all * 0.62, 1) / (length + 2 * RADIUS);
	const unit = Math.min(
		room(size.width, left + right, box.width),
		room(size.height, top + bottom, box.height),
		LARGEST_FITTED,
	);
	return {
		unit,
		x: box.x + box.width / 2 + (right - left) / 2 / unit,
		y: box.y + box.height / 2 + (bottom - top) / 2 / unit,
	};
}

/** Under the line there are the numbers and the names of the loops. */
const UNDER = 60;
/**
 * How low the line of an arc diagram is at this size: as when all of it is in view, and lower the higher the arcs are, so that nothing
 * is empty under it while they are cut off above.
 */
export function heightOfLine(
	{ box }: Pick<Layout, "box">,
	fit: View,
	size: Size,
	unit: number,
): number {
	const first = toPane(fit, size, { x: 0, y: 0 }).y;
	const lowest = Math.max(first, size.height - UNDER);
	return Math.min(lowest, Math.max(first, box.height * unit + 28));
}

/** Its middle stays on the drawing, so that nobody moves it out of sight. */
export const heldBy = ({ box }: Pick<Layout, "box">, view: View): View => ({
	...view,
	x: Math.min(Math.max(view.x, box.x), box.x + box.width),
	y: Math.min(Math.max(view.y, box.y), box.y + box.height),
});

/** Larger or smaller, and what is `at` this point of the pane stays there. */
export function zoomed(
	view: View,
	size: Size,
	factor: number,
	smallest: number,
	at: Point = { x: size.width / 2, y: size.height / 2 },
): View {
	const unit = Math.min(
		Math.max(view.unit * factor, smallest),
		Math.max(LARGEST, view.unit),
	);
	const point = toLayout(view, size, at);
	return {
		unit,
		x: point.x - (at.x - size.width / 2) / unit,
		y: point.y - (at.y - size.height / 2) / unit,
	};
}

/** The drawing goes this many pixels to the right and down. */
export const moved = (view: View, right: number, down: number): View => ({
	...view,
	x: view.x - right / view.unit,
	y: view.y - down / view.unit,
});

/** Clear of the edge, and with what comes next in sight. */
const marginOf = (all: number, unit = 0) =>
	Math.max(Math.min(48, all / 5), Math.min(2.5 * unit, all / 3));
/** Moved as little as needed until these points are in sight; where they need more room than there is, the first of them. */
export function showing(
	view: View,
	size: Size,
	points: readonly Point[],
	/** On one line nothing comes next above or below. */
	isLine = false,
): View {
	if (points.length === 0) return view;
	const by = (all: number, places: number[], isAlong: boolean) => {
		const margin = marginOf(all, points.length > 1 || !isAlong ? 0 : view.unit);
		let low = Math.min(...places);
		let high = Math.max(...places);
		if (high - low > all - 2 * margin) low = high = places[0];
		if (low < margin) return margin - low;
		return high > all - margin ? all - margin - high : 0;
	};
	const there = points.map((point) => toPane(view, size, point));
	return moved(
		view,
		by(
			size.width,
			there.map(({ x }) => x),
			true,
		),
		by(
			size.height,
			there.map(({ y }) => y),
			!isLine,
		),
	);
}

/** From here on a base can be told from its neighbours, and pointed at. */
export const CLEAR = 9;
/**
 * Where the person asked to go, all of it. What can be made out as the drawing stands is only brought into sight; anything else comes
 * to the middle, and so large that its letters can be read, as far as all of it fits.
 */
export function goneTo(
	view: View,
	size: Size,
	points: readonly Point[],
	/** All bases stand on one line, and everything else is above it. */
	isLine = false,
	/** So high above the line are the arcs that belong to them. */
	high = 0,
): View {
	if (points.length === 0) return view;
	const length = (of: (point: Point) => number) =>
		Math.max(...points.map(of)) - Math.min(...points.map(of));
	const hasRoom = (all: number, length: number) =>
		length * view.unit <= all - 2 * marginOf(all);
	/** So large the arcs are all in sight, with the name over them. */
	const highest =
		isLine && high > 0 ? (size.height - UNDER - 28) / high : Infinity;
	const isCut = highest >= CLEAR && view.unit > highest;
	const fits =
		!isCut &&
		hasRoom(
			size.width,
			length(({ x }) => x),
		) &&
		hasRoom(
			size.height,
			length(({ y }) => y),
		);
	if (fits && view.unit >= CLEAR) {
		const there = showing(view, size, points, isLine);
		const isOver = isLine && toPane(view, size, { x: 0, y: -high }).y < 0;
		if (there.x === view.x && there.y === view.y && !isOver) return view;
	}
	const xs = points.map(({ x }) => x);
	const ys = points.map(({ y }) => y);
	const [left, right] = [Math.min(...xs), Math.max(...xs)];
	const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
	const room = Math.min(
		(size.width - 2 * marginOf(size.width)) / (right - left + 1),
		(size.height - 2 * marginOf(size.height)) / (bottom - top + 1),
		// Where they would be too small to read, the arcs may be cut off.
		highest >= CLEAR ? highest : Infinity,
	);
	const unit = fits
		? Math.max(view.unit, Math.min(room, 10.5 / LETTER))
		: Math.min(view.unit, room);
	return {
		unit,
		x: (left + right) / 2,
		y: (top + bottom) / 2,
	};
}

/** Whether this point is inside the polygon. */
export function isWithin(polygon: readonly Point[], { x, y }: Point): boolean {
	let isIn = false;
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const a = polygon[i];
		const b = polygon[j];
		if (
			a.y > y !== b.y > y &&
			x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x
		)
			isIn = !isIn;
	}
	return isIn;
}
