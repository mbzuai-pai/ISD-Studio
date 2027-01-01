// Where a view of many lines stands. A line can take several rows, and how many is known only of those that are here: so the place is a
// line, and not so many pixels from the beginning of the file. Pure.

/** The line at the head of the view, and how much of it is over the edge, in pixels. */
export type Top = { line: number; into: number };
/** Of each line, in pixels. */
export type HeightOf = (line: number) => number;

export const START: Top = { line: 0, into: 0 };
export const compared = (a: Top, b: Top) => a.line - b.line || a.into - b.into;
/** So many pixels further, or back; never over the beginning, nor past the last line. */
export function moved(
	{ line, into }: Top,
	by: number,
	total: number,
	heightOf: HeightOf,
): Top {
	let at = line;
	let left = into + by;
	while (left < 0 && at > 0) {
		at--;
		left += heightOf(at);
	}
	while (at < total - 1 && left >= heightOf(at)) {
		left -= heightOf(at);
		at++;
	}
	return { line: at, into: Math.max(left, 0) };
}
/** Where the view stands when the last line is at its foot. */
export function endOf(total: number, room: number, heightOf: HeightOf): Top {
	let left = room;
	for (let line = total - 1; line >= 0; line--) {
		left -= heightOf(line);
		if (left <= 0) return { line, into: 0 - left };
	}
	return START;
}
/** How many lines are in so much room from there on, parts of them too. */
export function linesIn(
	{ line, into }: Top,
	room: number,
	total: number,
	heightOf: HeightOf,
) {
	let lines = 0;
	let left = room;
	for (let at = line; at < total && left > 0; at++) {
		const height = heightOf(at);
		const seen = height - (at === line ? into : 0);
		lines += Math.min(seen, left) / height;
		left -= seen;
	}
	return lines;
}
/** So far below the head of the view a place in a line is; undefined where that is further than `most`. */
export function belowTop(
	top: Top,
	place: Top,
	most: number,
	heightOf: HeightOf,
) {
	if (compared(place, top) < 0) return undefined;
	let down = -top.into;
	for (let line = top.line; line < place.line; line++) {
		down += heightOf(line);
		if (down > most) return undefined;
	}
	return down + place.into > most ? undefined : down + place.into;
}
