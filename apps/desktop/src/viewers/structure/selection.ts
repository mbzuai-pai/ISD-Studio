// What is selected in a record and where the keyboard is, for every view that shows it: the tracks, the 2D drawing and the 3D
// model share one of these (docs/design/workspace-interaction.md, sections 1 and 13). Positions are 1-based and ranges inclusive,
// as a person reads them.

import type { Range } from "./elements";

export type Picked = {
	/** What is selected: in order, and neither overlapping nor touching. */
	ranges: readonly Range[];
	/** Where the keyboard is: on one base, or on a whole run once a reference was followed. */
	cursor: Range;
	/** Where the run that Shift changes began. None once the cursor has moved by itself: Shift begins a new run at it. */
	anchor?: number;
	/** What was selected beside that run and stays as it is, also where the run grows over it and goes back. */
	beside: readonly Range[];
};

export const NOTHING: Picked = { ranges: [], cursor: [1, 1], beside: [] };

/** In order, with what overlaps or touches made one. */
export function joined(ranges: readonly Range[]): readonly Range[] {
	const out: [number, number][] = [];
	for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
		const last = out.at(-1);
		if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
		else out.push([from, to]);
	}
	return out;
}

export const has = (ranges: readonly Range[], position: number) =>
	ranges.some(([from, to]) => from <= position && position <= to);

export const positionsIn = (ranges: readonly Range[]) =>
	ranges.flatMap(([from, to]) =>
		Array.from({ length: to - from + 1 }, (_, i) => from + i),
	);

export const countOf = (ranges: readonly Range[]) =>
	ranges.reduce((sum, [from, to]) => sum + to - from + 1, 0);

/** Both are the same bases. */
export const isSame = (a: readonly Range[], b: readonly Range[]) =>
	a.length === b.length &&
	a.every(([from, to], i) => from === b[i][0] && to === b[i][1]);

const without = (
	ranges: readonly Range[],
	[first, last]: Range,
): readonly Range[] =>
	ranges.flatMap(([from, to]): Range[] =>
		last < from || to < first
			? [[from, to]]
			: ([
					[from, first - 1],
					[last + 1, to],
				].filter(([a, b]) => a <= b) as unknown as Range[]),
	);

/** The cursor alone moves. */
export const movedTo = (now: Picked, cursor: Range): Picked => ({
	ranges: now.ranges,
	cursor,
	beside: [],
});

/** This base alone, or the run that the cursor is on. */
export const picked = (run: Range): Picked => ({
	ranges: [run],
	cursor: run,
	anchor: run[0],
	beside: [],
});

/** The run goes from where it began to here. */
export function stretchedTo(now: Picked, position: number): Picked {
	const anchor = now.anchor ?? now.cursor[0];
	const run: Range = [Math.min(anchor, position), Math.max(anchor, position)];
	return {
		ranges: joined([...now.beside, run]),
		cursor: [position, position],
		anchor,
		beside: now.beside,
	};
}

/** What a press with Shift goes on from: where the run that it changes was taken out, from the nearest end of what is still selected. */
export function stillSelected(now: Picked): Picked {
	const { anchor, ranges } = now;
	if (anchor === undefined || ranges.length === 0 || has(ranges, anchor))
		return now;
	const nearest = ranges
		.flat()
		.reduce((best, end) =>
			Math.abs(end - anchor) < Math.abs(best - anchor) ? end : best,
		);
	return { ...now, anchor: nearest };
}

/** This base or run is added, or taken out where all of it was selected. */
export function toggled(now: Picked, run: Range): Picked {
	const [from, to] = run;
	const isIn = now.ranges.some(([a, b]) => a <= from && to <= b);
	const beside = isIn ? without(now.ranges, run) : now.ranges;
	return {
		ranges: isIn ? beside : joined([...beside, run]),
		cursor: run,
		anchor: from,
		beside,
	};
}

/** Whole parts: a stem with both strands, a loop, everything. The cursor stays where the person is, and Shift adds to them from there. */
export function taken(
	now: Picked,
	ranges: readonly Range[],
	cursor = now.cursor,
): Picked {
	const all = joined(ranges);
	return { ranges: all, cursor, anchor: cursor[0], beside: all };
}

/** Whole parts are added, or taken out where all of them were selected. */
export function toggledParts(
	now: Picked,
	ranges: readonly Range[],
	cursor: Range,
): Picked {
	const isIn = ranges.every(([from, to]) =>
		now.ranges.some(([a, b]) => a <= from && to <= b),
	);
	return taken(
		now,
		isIn ? ranges.reduce(without, now.ranges) : [...now.ranges, ...ranges],
		cursor,
	);
}

/**
 * Whether more than one base of what was selected is not any more. Not where Shift has made its run shorter, which makes it longer
 * again just as well.
 */
export function isLost(was: Picked, now: Picked): boolean {
	if (now.anchor === was.anchor && now.beside === was.beside) return false;
	const still = new Set(positionsIn(now.ranges));
	return positionsIn(was.ranges).filter((at) => !still.has(at)).length > 1;
}

export const cleared = (now: Picked): Picked => ({
	ranges: [],
	cursor: now.cursor,
	beside: [],
});
