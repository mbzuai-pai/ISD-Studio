// How a planar drawing lies in its pane: how large one unit of the layout is, and which point of it is in the middle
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
/** A small hairpin does not fill a large pane with a few large disks. */
const LARGEST_FITTED = 30;
export const LARGEST = 60;
/** Letters stand in bases from here on: they are 10 px high (design system, section 5.3). */
export const LETTER = 0.62;
export const hasLetters = (unit: number) => unit * LETTER >= 10;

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

/** Clear of the buttons in the corner. */
const marginOf = (all: number) => Math.min(48, all / 5);
/** Moved as little as needed until these points are in sight; where they need more room than there is, the first of them. */
export function showing(
	view: View,
	size: Size,
	points: readonly Point[],
): View {
	if (points.length === 0) return view;
	const by = (all: number, places: number[]) => {
		const margin = marginOf(all);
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
		),
		by(
			size.height,
			there.map(({ y }) => y),
		),
	);
}

/** From here on a base can be told from its neighbours, and pointed at. */
const CLEAR = 9;
/**
 * Where the person asked to go, all of it. What can be made out as the drawing stands is only brought into sight; anything else comes
 * to the middle, and so large that its letters can be read, as far as all of it fits.
 */
export function goneTo(view: View, size: Size, points: readonly Point[]): View {
	if (points.length === 0) return view;
	const length = (of: (point: Point) => number) =>
		Math.max(...points.map(of)) - Math.min(...points.map(of));
	const hasRoom = (all: number, length: number) =>
		length * view.unit <= all - 2 * marginOf(all);
	const fits =
		hasRoom(
			size.width,
			length(({ x }) => x),
		) &&
		hasRoom(
			size.height,
			length(({ y }) => y),
		);
	if (fits && view.unit >= CLEAR) {
		const there = showing(view, size, points);
		if (there.x === view.x && there.y === view.y) return view;
	}
	const xs = points.map(({ x }) => x);
	const ys = points.map(({ y }) => y);
	const [left, right] = [Math.min(...xs), Math.max(...xs)];
	const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
	const room = Math.min(
		(size.width - 2 * marginOf(size.width)) / (right - left + 1),
		(size.height - 2 * marginOf(size.height)) / (bottom - top + 1),
	);
	return {
		unit: fits
			? Math.max(view.unit, Math.min(room, 10.5 / LETTER))
			: Math.min(view.unit, room),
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
