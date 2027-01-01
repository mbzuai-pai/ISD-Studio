// How high each row of the tracks' view is, and how many of the tracks there is room for. Pure, as along.ts is.

/** From the top, in pixels. */
const TOP = 6;
export const STRIP = 18;
/** Under the last one. */
const END = 8;
const RULER = 18;
const SEQUENCE = 18;
const PARTS = 14;
export const GAP = 6;
/** How high a track is: as it opens, and where the person gives it less room or more. */
const FIRST = 32;
const LEAST = 24;
const MOST = 240;
/** For the button under them: how many more there are, or fewer again. */
const MORE = 28;
/** From here on a name has room for a second line. */
export const TWO_LINES = 32;

export type Row = { top: number; height: number };
export type Rows = {
	strip: Row;
	ruler: Row;
	sequence: Row;
	parts?: Row;
	/** What of the pane is for the tracks. */
	room: Row;
	/** From the top of that room. */
	values: readonly Row[];
	/** All of the tracks, which can be higher than their room. */
	all: number;
};
export function rowsOf(
	height: number,
	count: number,
	withParts: boolean,
	withButton = false,
): Rows {
	let top = TOP;
	const next = (high: number, gap: number): Row => {
		const row = { top, height: high };
		top += high + gap;
		return row;
	};
	const strip = next(STRIP, 0);
	const ruler = next(RULER, 0);
	const sequence = next(SEQUENCE, GAP);
	const parts = withParts ? next(PARTS, GAP) : undefined;
	const left = Math.max(0, height - top - (withButton ? MORE : 0));
	/** So high each of so many rows is that they fill a room. */
	const filled = (room: number, many: number) =>
		Math.floor(Math.min((room + GAP) / many - GAP, MOST));
	const isCut = count * (LEAST + GAP) - GAP + END > left;
	// Where they do not all fit it is said below them, and not over the last one. No row is cut in two: that would show half a number.
	const space = isCut && !withButton ? left - MORE : left - (isCut ? 0 : END);
	const many = isCut
		? Math.max(0, Math.floor((space + GAP) / (LEAST + GAP)))
		: count;
	const high = many > 0 ? filled(space, many) : LEAST;
	const values = Array.from({ length: count }, (_, i) => ({
		top: i * (high + GAP),
		height: high,
	}));
	const heightOf = (rows: number) => Math.max(0, rows * (high + GAP) - GAP);
	const all = heightOf(count);
	const room = { top, height: heightOf(many) };
	return { strip, ruler, sequence, parts, room, values, all };
}
/** As high as it opens, where there is room for that. */
export function naturalHeight(count: number, withParts: boolean) {
	const { room } = rowsOf(0, count, withParts);
	return room.top + count * (FIRST + GAP) + END - GAP;
}
/** And with all tracks, where they did not fit at first. */
export const openedHeight = (count: number, withParts: boolean) =>
	naturalHeight(count, withParts) + MORE;
