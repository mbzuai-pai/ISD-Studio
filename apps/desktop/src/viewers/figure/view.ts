// How a figure lies in its pane, and an area of it: whole pixels of the figure, whatever its size on the screen. Pure, so that it can
// be tried without a page.
import {
	moved,
	type Size,
	toLayout,
	toPane,
	type View,
} from "../structure/view";

export type Point = { x: number; y: number };
/** In the figure's own pixels, from its upper left corner. */
export type Area = { x: number; y: number; width: number; height: number };

/** So many pixels of the screen for one of the figure: then one can be told from the next. */
const LARGEST = 32;
/** Round the whole figure, in pixels of the screen. */
const ROUND = 16;

/** All of it. A picture of pixels is never blown up, and a drawing of lines fills the pane. */
export function fitted(figure: Size, pane: Size, isDrawn: boolean): View {
	const room = (all: number) => Math.max(all - 2 * ROUND, all / 2, 1);
	const unit = Math.min(
		room(pane.width) / figure.width,
		room(pane.height) / figure.height,
		isDrawn ? LARGEST : 1,
	);
	return { unit, x: figure.width / 2, y: figure.height / 2 };
}

/** Where the figure is smaller than the pane it lies in the middle, and where it is larger it leaves no empty room at a side. */
export function held(view: View, figure: Size, pane: Size): View {
	const along = (at: number, all: number, room: number) => {
		const half = (room / 2 - ROUND) / view.unit;
		return 2 * half >= all ? all / 2 : Math.min(Math.max(at, half), all - half);
	};
	return {
		unit: view.unit,
		x: along(view.x, figure.width, pane.width),
		y: along(view.y, figure.height, pane.height),
	};
}

/** Larger or smaller, and what is at this point of the pane stays there. It gets no smaller than all of it in view. */
export function zoomed(
	view: View,
	pane: Size,
	factor: number,
	smallest: number,
	at: Point = { x: pane.width / 2, y: pane.height / 2 },
): View {
	const unit = Math.min(
		Math.max(view.unit * factor, smallest),
		Math.max(LARGEST, smallest),
	);
	const point = toLayout(view, pane, at);
	return {
		unit,
		x: point.x - (at.x - pane.width / 2) / unit,
		y: point.y - (at.y - pane.height / 2) / unit,
	};
}

/** How much larger or smaller a step makes it. None goes past the size in which a pixel of the figure is one of the screen. */
export const stepped = (unit: number, factor: number) => {
	const isPast =
		factor > 1 ? unit < 1 && unit * factor > 1 : unit > 1 && unit * factor < 1;
	return isPast ? 1 / unit : factor;
};

/** An area as large as the pane has room for. */
export function filled(area: Area, pane: Size): View {
	const { unit } = fitted(area, pane, true);
	return { unit, x: area.x + area.width / 2, y: area.y + area.height / 2 };
}

/** So much closer than all of it a figure is looked at: it fills the pane, and a tall one can be read along its width. */
const CLOSER = 3;
export const closerBy = (figure: Size, pane: Size, unit: number) =>
	Math.max(
		CLOSER,
		Math.min(1 / unit, (pane.width - 2 * ROUND) / (figure.width * unit)),
		Math.min(1 / unit, (pane.height - 2 * ROUND) / (figure.height * unit)),
	);

const within = (value: number, least: number, most: number) =>
	Math.min(Math.max(value, least), most);

/** The area between two points: each pixel of the figure that it touches. None where both lie on one side beside it. */
export function between(a: Point, b: Point, figure: Size): Area | undefined {
	const along = (one: number, other: number, all: number) => {
		const [from, to] = one < other ? [one, other] : [other, one];
		if (to <= 0 || from >= all) return undefined;
		const first = within(Math.floor(from), 0, all - 1);
		return [first, within(Math.ceil(to), first + 1, all) - first] as const;
	};
	const across = along(a.x, b.x, Math.round(figure.width));
	const down = along(a.y, b.y, Math.round(figure.height));
	if (!across || !down) return undefined;
	const [[x, width], [y, height]] = [across, down];
	return { x, y, width, height };
}

/** What of an area is taken hold of: its sides, one or two of them, or all of it. */
export type Hold = { right: -1 | 0 | 1; down: -1 | 0 | 1 };
/** Within so many pixels of the screen a side is taken. */
const NEAR = 6;

/** What the pointer is on, by a rectangle of the pane. */
export function holdAt(
	{ x, y, width, height }: Area,
	point: Point,
): Hold | undefined {
	const along = (at: number, from: number, length: number) => {
		if (at < from - NEAR || at > from + length + NEAR) return undefined;
		// A small one can be moved too.
		const near = Math.min(NEAR, length / 4);
		return at < from + near ? -1 : at > from + length - near ? 1 : 0;
	};
	const right = along(point.x, x, width);
	const down = along(point.y, y, height);
	return right === undefined || down === undefined
		? undefined
		: { right, down };
}

/** The area with what is held moved by so many pixels of the figure. It stays within the figure, and has one pixel at least. */
export function changed(
	area: Area,
	{ right, down }: Hold,
	by: Point,
	figure: Size,
): Area {
	const along = (
		from: number,
		length: number,
		side: -1 | 0 | 1,
		by: number,
		all: number,
	) => {
		const way = Math.round(by);
		if (side === 0) return [within(from + way, 0, all - length), length];
		const [stays, goes] =
			side === 1 ? [from, from + length] : [from + length, from];
		const to = within(goes + way, 0, all);
		// It can pass the one that stays, and then the area lies on the other side of that.
		if (to !== stays) return [Math.min(stays, to), Math.abs(to - stays)];
		return [side === 1 ? stays : stays - 1, 1];
	};
	const isAll = right === 0 && down === 0;
	const [x, width] =
		isAll || right !== 0
			? along(area.x, area.width, right, by.x, Math.round(figure.width))
			: [area.x, area.width];
	const [y, height] =
		isAll || down !== 0
			? along(area.y, area.height, down, by.y, Math.round(figure.height))
			: [area.y, area.height];
	return { x, y, width, height };
}

/** Where it is in the pane. */
export function inPane({ x, y, width, height }: Area, view: View, pane: Size) {
	const from = toPane(view, pane, { x, y });
	return {
		x: from.x,
		y: from.y,
		width: width * view.unit,
		height: height * view.unit,
	};
}

/** Half of what is in view, in its middle: for who takes an area with the keyboard, and moves it from there. */
export function middleOf(view: View, figure: Size, pane: Size): Area {
	const corner = (part: number) =>
		toLayout(view, pane, { x: pane.width * part, y: pane.height * part });
	return (
		between(corner(1 / 4), corner(3 / 4), figure) ?? { x: 0, y: 0, ...figure }
	);
}

/** Moved as little as needed until the area is in sight. */
export function showing(area: Area, view: View, pane: Size): View {
	const at = inPane(area, view, pane);
	const along = (from: number, length: number, all: number) => {
		const end = all - ROUND - from - length;
		return from < ROUND || length > all - 2 * ROUND
			? ROUND - from
			: Math.min(end, 0);
	};
	return moved(
		view,
		along(at.x, at.width, pane.width),
		along(at.y, at.height, pane.height),
	);
}

/** From the edges of the pane to the ends of a bar, and the corner that two of them leave free. */
const ENDS = 4;
const CORNER = 8;
/** So long a thumb is at least, in pixels. */
const THUMB = 24;

/** A bar at the edge of the pane, along one side of the figure. */
export type BarOf = {
	/** The length of all of it, in pixels. */
	room: number;
	thumb: { from: number; length: number };
	/** Where the middle of the pane is on that side of the figure, with the thumb moved there. */
	middleAt: (from: number) => number;
	/** And one look further. */
	next: (way: -1 | 1) => number;
	markOf: (from: number, length: number) => { from: number; length: number };
};
/** None where all of that side is in view. */
export function barOf(
	/** What of it is in the middle of the pane. */
	at: number,
	unit: number,
	all: number,
	pane: number,
): BarOf | undefined {
	const long = all * unit + 2 * ROUND;
	const hidden = long - pane;
	if (hidden < 1) return undefined;
	const room = pane - 2 * ENDS - CORNER;
	const length = Math.min(Math.max(THUMB, (room * pane) / long), room);
	const before = within(at * unit + ROUND - pane / 2, 0, hidden);
	const middleOf = (before: number) =>
		(within(before, 0, hidden) + pane / 2 - ROUND) / unit;
	return {
		room,
		thumb: { from: ((room - length) * before) / hidden, length },
		middleAt: (from) => middleOf((from * hidden) / Math.max(room - length, 1)),
		next: (way) => middleOf(before + way * pane * 0.9),
		markOf: (from, length) => ({
			from: ((from * unit + ROUND) / long) * room,
			length: Math.max(2, ((length * unit) / long) * room),
		}),
	};
}
