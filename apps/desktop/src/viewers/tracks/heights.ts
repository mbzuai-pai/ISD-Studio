// How high each row of the tracks' view is, and which of the tracks there is room for. Pure, as along.ts is.

/** From the top, in pixels. */
const TOP = 6;
export const STRIP = 18;
/** Under the last one. */
const END = 8;
const RULER = 18;
const SEQUENCE = 18;
const PARTS = 14;
const GAP = 6;
/** Between two tracks, where the number at the upper end of a scale has its place. */
export const APART = 12;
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
	/** What of the pane is for the tracks: for so many of them, each of them so high. */
	room: Row;
	many: number;
	high: number;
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
	const strip = next(STRIP, 3);
	const ruler = next(RULER, 0);
	const sequence = next(SEQUENCE, GAP);
	const parts = withParts ? next(PARTS, GAP + 2) : undefined;
	const left = Math.max(0, height - top - (withButton ? MORE : 0));
	const isCut = count * (LEAST + APART) - APART + END > left;
	// Where they do not all fit it is said below them, and not over the last one. No row is cut in two: that would show half a number.
	const space = isCut && !withButton ? left - MORE : left - (isCut ? 0 : END);
	const many = isCut
		? Math.max(0, Math.floor((space + APART) / (LEAST + APART)))
		: count;
	/** So high that they fill the room. */
	const high =
		many > 0
			? Math.floor(Math.min((space + APART) / many - APART, MOST))
			: LEAST;
	const room = { top, height: Math.max(0, many * (high + APART) - APART) };
	return { strip, ruler, sequence, parts, room, many, high };
}
/** Where the track stands that is shown in this place. */
export const rowAt = (
	{ room, high }: Pick<Rows, "room" | "high">,
	place: number,
): Row => ({
	top: room.top + place * (high + APART),
	height: high,
});
/** As high as it opens, where there is room for that. */
export function naturalHeight(count: number, withParts: boolean) {
	const { room } = rowsOf(0, count, withParts);
	return room.top + count * (FIRST + APART) + END - APART;
}
/** And with all tracks, where they did not fit at first. */
export const openedHeight = (count: number, withParts: boolean) =>
	naturalHeight(count, withParts) + MORE;
/** With less than this none of the tracks is shown. */
export function firstHeight(count: number, withParts: boolean) {
	const { room } = rowsOf(0, count, withParts);
	return room.top + LEAST + (count > 1 ? MORE : END);
}

const within = (first: number, many: number, count: number) =>
	Math.min(Math.max(first, 0), Math.max(count - many, 0));
/**
 * Which of the tracks are shown, by their places in the list: as many as there is room for, from the first of them on. The one that
 * paints the bases is always there, for what is seen of it is what the colours mean: passed by it stays at the top, and as long as it
 * is still to come, at the bottom. All of them keep their order, so that one that is pressed stays under the pointer.
 */
export function shownOf(
	first: number,
	many: number,
	count: number,
	always = -1,
): readonly number[] {
	const from = within(first, many, count);
	const out = Array.from({ length: Math.min(many, count) }, (_, i) => from + i);
	if (out.length < 2 || always < 0) return out;
	if (always < from) out[0] = always;
	else if (always > out[out.length - 1]) out[out.length - 1] = always;
	return out;
}
/** How many are not shown, before those that are and after them. The one that is always there counts for neither. */
export function hiddenBy(
	shown: readonly number[],
	count: number,
	always = -1,
): { above: number; below: readonly number[] } {
	const at = shown.find((i) => i !== always) ?? shown[0] ?? -1;
	const hidden = Array.from({ length: count }, (_, i) => i).filter(
		(i) => !shown.includes(i),
	);
	return {
		above: hidden.filter((i) => i < at).length,
		below: hidden.filter((i) => i > at),
	};
}
/** From where on they are shown, moved as little as needed, so that this one is among them. */
export function broughtIn(
	first: number,
	many: number,
	count: number,
	always: number,
	one: number,
): number {
	const from = within(first, many, count);
	for (let by = 0; by < count; by++)
		for (const to of [from - by, from + by])
			if (
				to === within(to, many, count) &&
				shownOf(to, many, count, always).includes(one)
			)
				return to;
	return from;
}
