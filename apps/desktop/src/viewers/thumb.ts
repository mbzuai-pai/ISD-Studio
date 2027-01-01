// Where the thumb of a bar stands, and what it brings into view. Pure, so that it can be tried without a page.
const within = (value: number, least: number, most: number) =>
	Math.min(Math.max(value, least), most);

/** From the edges of the pane to the ends of a bar, and the corner that two of them leave free. */
const ENDS = 4;
const CORNER = 8;
/** So long a thumb is at least, in pixels. */
const THUMB = 24;

/** A bar at the edge of a pane, along one side of what is shown there. */
export type BarOf = {
	/** The length of all of it, in pixels. */
	room: number;
	thumb: { from: number; length: number };
	/** What is in the middle of the pane with the thumb moved there. */
	middleAt: (from: number) => number;
	/** And one look further. */
	next: (way: -1 | 1) => number;
	markOf: (from: number, length: number) => { from: number; length: number };
};
/** None where all of that side is in view. */
export function barOf(
	/** What of it is in the middle of the pane. */
	at: number,
	/** So many pixels one of it takes, and so many there are. */
	unit: number,
	all: number,
	pane: number,
	/** The room left before it and after it, in pixels. */
	round = 0,
): BarOf | undefined {
	const long = all * unit + 2 * round;
	const hidden = long - pane;
	if (hidden < 1) return undefined;
	const room = pane - 2 * ENDS - CORNER;
	const length = Math.min(Math.max(THUMB, (room * pane) / long), room);
	const before = within(at * unit + round - pane / 2, 0, hidden);
	const middleOf = (before: number) =>
		(within(before, 0, hidden) + pane / 2 - round) / unit;
	return {
		room,
		thumb: { from: ((room - length) * before) / hidden, length },
		middleAt: (from) => middleOf((from * hidden) / Math.max(room - length, 1)),
		next: (way) => middleOf(before + way * pane * 0.9),
		markOf: (from, length) => ({
			from: ((from * unit + round) / long) * room,
			length: Math.max(2, ((length * unit) / long) * room),
		}),
	};
}
