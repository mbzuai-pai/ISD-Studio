// Where the bases of a record stand along the line of its tracks: how wide one is, and which of them are in the pane
// (docs/design/workspace-interaction.md, section 13). Pure, so that zooming and moving can be tried without a page.
import { isSigned, type Track, valueAt } from "../structure/paint";

/** `cell`: the pixels that one base takes. `before`: so many bases are beyond the left edge, the last of them perhaps in part. */
export type Along = { cell: number; before: number };
export type Room = { length: number; width: number };

/** From here on a base has its letter. */
export const LETTERS = 8;
/** A long record opens so that it can be read. */
const READABLE = 10;
/** A short one does not fill its pane with a few huge letters. */
const FITTED = 16;
const LARGEST = 28;

const within = (value: number, least: number, most: number) =>
	Math.min(Math.max(value, least), Math.max(least, most));

/** All of it, from edge to edge where it is long enough. */
export const allOf = ({ length, width }: Room): Along => ({
	cell: Math.min(width / Math.max(length, 1), FITTED),
	before: 0,
});
export const begun = (room: Room): Along => ({
	cell: allOf(room).cell >= LETTERS ? allOf(room).cell : READABLE,
	before: 0,
});
export const isPartly = ({ cell }: Along, { length, width }: Room) =>
	cell * length > width + 0.5;

/** All of it, whatever the pane comes to be: `atSize` makes it as large as that. */
const WHOLE: Along = { cell: 0, before: 0 };
/** What is kept of a view. One that shows all of the record goes on to do so when its pane gets wider or narrower. */
export const keptOf = (view: Along, room: Room): Along =>
	view.cell <= allOf(room).cell ? WHOLE : view;

/** Neither smaller than all of it nor beyond its ends. */
function held({ cell, before }: Along, room: Room): Along {
	const least = allOf(room).cell;
	const size = within(cell, least, LARGEST);
	return {
		cell: size,
		before: within(before, 0, room.length - room.width / size),
	};
}
export const atSize = held;

/** Larger or smaller, and the base `at` this pixel stays there. */
export function zoomed(
	view: Along,
	room: Room,
	factor: number,
	at = room.width / 2,
): Along {
	const { cell } = held({ ...view, cell: view.cell * factor }, room);
	return held({ cell, before: view.before + at / view.cell - at / cell }, room);
}
/** What is shown goes so many pixels to the right. */
export const moved = (view: Along, room: Room, right: number) =>
	held({ ...view, before: view.before - right / view.cell }, room);

export const leftOf = ({ cell, before }: Along, position: number) =>
	(position - 1 - before) * cell;
export const positionAt = (
	{ cell, before }: Along,
	{ length }: Room,
	x: number,
) => within(Math.floor(x / cell + before) + 1, 1, length);

/**
 * Of a place beyond an edge of the pane the base at that edge. Where many share a pixel it is the last of them at the right one: else
 * a drag would not come to the end of the record.
 */
export const positionInPane = (view: Along, room: Room, x: number) =>
	positionAt(view, room, within(x, 0, room.width - 0.001));

/** Moved as little as needed until this run is in sight, and what comes next to it; where it is too long for that, its beginning. What was far away comes to the middle. */
export function showing(
	view: Along,
	room: Room,
	[from, to]: readonly [number, number],
): Along {
	const margin = Math.min(48, room.width / 5);
	const [left, right] = [leftOf(view, from), leftOf(view, to + 1)];
	const isLong = right - left > room.width - 2 * margin;
	const over = right - (room.width - margin);
	if (left >= margin && over <= 0) return view;
	const by = left < margin || isLong ? margin - left : -over;
	const next =
		isLong || Math.abs(by) < room.width / 2
			? moved(view, room, by)
			: inMiddle(view, room, [from, to]);
	// At an end of it there is nowhere to go: then it is the same one.
	return next.cell === view.cell && next.before === view.before ? view : next;
}
const inMiddle = (
	view: Along,
	room: Room,
	[from, to]: readonly [number, number],
) =>
	held(
		{ ...view, before: (from - 1 + to) / 2 - room.width / 2 / view.cell },
		room,
	);
/** Where the person asked to go: all of it, and large enough to be read where it is short enough for that. */
export function goneTo(
	view: Along,
	room: Room,
	run: readonly [number, number],
): Along {
	const many = run[1] - run[0] + 1;
	const largest = (room.width * 0.8) / many;
	const cell = Math.min(Math.max(view.cell, READABLE), largest);
	if (Math.abs(cell - view.cell) < 0.01) return showing(view, room, run);
	return inMiddle(held({ cell, before: 0 }, room), room, run);
}
/** So many pixels further in the time between two steps, where a drag is held so far beyond an edge: the further away, the faster. */
export const hurried = (over: number) =>
	over === 0 ? 0 : -Math.sign(over) * 12 - 2 * over;

const STEPS = [10, 20, 50];
/** So far beyond the first and the last pixel of the line there is still room, as for the number of the first base. */
export const EDGE = 6;
/** The positions that have a number: every ten of them, or as many as there is room for. */
export function ticksOf(view: Along, room: Room): readonly number[] {
	// Without any room no step would ever be wide enough.
	if (!(view.cell > 0)) return [];
	const isWide = (step: number) => step * view.cell >= 46;
	let step = STEPS.find(isWide) ?? 100;
	while (!isWide(step)) step *= `${step}`.startsWith("2") ? 2.5 : 2;
	const first = positionAt(view, room, 0);
	const last = positionAt(view, room, room.width);
	const out: number[] = [];
	for (let at = Math.ceil(first / step) * step; at <= last; at += step) {
		// One that the edge would cut is another number.
		const middle = leftOf(view, at) + view.cell / 2;
		const half = 3.5 * `${at}`.length;
		if (middle > half - EDGE && middle < room.width - half + EDGE) out.push(at);
	}
	// The first base has its number too: the next one is far enough away.
	return first === 1 ? [1, ...out] : out;
}

/** One base, or as many neighbours as share a pixel. */
export type Column = {
	from: number;
	to: number;
	x: number;
	width: number;
	/** To where the next one begins. */
	next: number;
};
/** What is in the pane. Whole pixels, so that neighbours neither overlap nor leave a seam; wide ones stand a pixel apart. */
export function columnsOf(view: Along, room: Room): readonly Column[] {
	const { cell } = view;
	// Counted from the first base, and not from the edge: or a column would change while it is moved.
	const many = Math.max(1, Math.ceil(1 / cell - 1e-9));
	const gap = cell >= 4 ? 1 : 0;
	const first = Math.floor((positionAt(view, room, 0) - 1) / many);
	const last = Math.floor((positionAt(view, room, room.width) - 1) / many);
	const out: Column[] = [];
	for (let at = first; at <= last; at++) {
		const from = at * many + 1;
		const to = Math.min(from + many - 1, room.length);
		const x = Math.round(leftOf(view, from));
		const end = Math.round(leftOf(view, from + many));
		out.push({ from, to, x, width: Math.max(1, end - x - gap), next: end });
	}
	return out;
}

/** What a column shows of its bases: the value that is furthest from nothing, so that a narrow peak is not lost, and their mean, so that not every place looks high. None where none was measured, and `isWhole` where each of them was. */
export function peakOf(
	track: Track,
	{ from, to }: Pick<Column, "from" | "to">,
):
	| { value: number; position: number; mean: number; isWhole: boolean }
	| undefined {
	const isBelow = track.most <= 0 && track.least < 0;
	const far = (value: number) =>
		isSigned(track) ? Math.abs(value) : isBelow ? -value : value;
	let peak: { value: number; position: number } | undefined;
	let [sum, many] = [0, 0];
	for (let position = from; position <= to; position++) {
		const value = valueAt(track, position);
		if (value === undefined) continue;
		sum += value;
		many++;
		if (!peak || far(value) > far(peak.value)) peak = { value, position };
	}
	return peak && { ...peak, mean: sum / many, isWhole: many === to - from + 1 };
}
