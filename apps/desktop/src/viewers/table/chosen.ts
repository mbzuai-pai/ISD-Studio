// What is taken of a table while somebody works in it, and what each press, drag and key makes of that. Pure: a state goes in and
// another one comes out, so that it can be tried without a page.
import {
	type Block,
	blockOf,
	type Extent,
	isRows,
	isWithin,
	type Place,
	spanOf,
	takenOf,
	without,
} from "./blocks";

export type Chosen = {
	/** Of the rows that are shown. */
	extent: Extent;
	/** The cell with the keys, or the name. */
	place: Place;
	/** The last one is the one that goes on with Shift. */
	blocks: readonly Block[];
	/** Rows that are taken and are not among those that are shown, by their numbers in the file. */
	away: readonly number[];
	/**
	 * While not all rows are shown: what was taken before and cannot be told by the rows that are, which is cells. All else is in `blocks`
	 * and `away`.
	 */
	before?: readonly Block[];
	/** More rows were taken by then than can wait by their numbers: they are in `before` too. */
	isShort?: boolean;
	/** Of a whole row or column some cells were let go of among the rows that were found: the others are there no longer than these rows. */
	isCut?: boolean;
	/** Somebody has gone to one of the rows that were found. */
	isAt: boolean;
	/** With keys: the next block is taken beside the others, and not instead of them. */
	isAdding?: boolean;
	/** Something was let go of, rows or other cells: with Shift a new block begins there, and the others stay as they are. */
	anew?: "rows" | "cells";
	/** What is being drawn. */
	held?: {
		/** It was so before the press. */
		was: Chosen;
		/** This is let go of, and not taken. */
		hole?: Block;
	};
};

export const begun = (extent: Extent): Chosen => ({
	extent,
	place: { at: extent.total > 0 ? 0 : -1, column: 0 },
	blocks: [],
	away: [],
	isAt: false,
});

/** One cell alone is where somebody was last, and does not count where they take rows or columns. */
export function isLone({ blocks, extent }: Chosen) {
	const taken = takenOf(blocks, extent);
	return taken?.of === "cells" && taken.cells === 1 && !taken.isNamed;
}

/** All that is taken of the rows that are shown. */
function takes(now: Chosen, blocks: readonly Block[], to = now.place): Chosen {
	const { before } = now;
	const isLeft =
		before !== undefined &&
		blocks.some(({ of }) => of) &&
		now.away.length === 0 &&
		(now.blocks.length === 0 || isLone(now)) &&
		isLone({ ...now, blocks: before });
	return {
		...now,
		blocks,
		before: isLeft ? [] : before,
		place: to,
		isAt: to.at >= 0,
		isAdding: false,
		anew: undefined,
	};
}
/** What is not seen is let go of. */
const alone = (now: Chosen): Chosen => ({
	...now,
	away: [],
	before: now.before && [],
	isShort: undefined,
	isCut: undefined,
});
/** This alone. */
export const only = (now: Chosen, block: Block, to = block.to) =>
	takes(alone(now), [block], to);
/** One cell alone. */
export const at = (now: Chosen, to: Place) => only(now, { from: to, to });
/** Who comes with the keys is on a cell, as in a spreadsheet; but not where rows are waiting. */
export const comes = (now: Chosen) =>
	now.blocks.length > 0 ||
	now.away.length > 0 ||
	now.isAdding ||
	now.place.at < 0
		? now
		: { ...now, blocks: [{ from: now.place, to: now.place }] };
/** Nothing. Where somebody is does not change. */
export const nothing = (now: Chosen): Chosen => ({
	...takes(alone(now), []),
	isAt: now.isAt,
});
/** All rows. The keys go on from where they were. */
export const all = (now: Chosen) => {
	const { total, columns } = now.extent;
	const last = { at: total - 1, column: columns - 1 };
	return only(
		now,
		{ from: last, to: { at: 0, column: 0 }, of: "rows" },
		{ at: Math.max(now.place.at, 0), column: now.place.column },
	);
};
/** Somewhere else with the keys, and nothing else is taken. */
export const goes = (now: Chosen, place: Place): Chosen => ({
	...now,
	place,
	isAt: place.at >= 0,
});

/** The last block up to there; or, where something was let go of or is to be added, one from the cell with the keys. On the numbers of the rows it is whole rows. */
export function reaches(now: Chosen, to: Place, isOnNumbers = false): Chosen {
	const { blocks, place, isAdding, anew } = now;
	const last = isAdding || anew ? undefined : blocks.at(-1);
	const from = last?.from ?? (place.at < 0 && to.at >= 0 ? to : place);
	const isOfRows =
		isOnNumbers || last?.of === "rows" || (!isAdding && anew === "rows");
	return takes(
		now,
		[
			...(last ? blocks.slice(0, -1) : blocks),
			isOfRows ? rowsOf(from, to) : blockOf(from, to),
		],
		to,
	);
}
const rowsOf = (from: Place, to: Place): Block => ({
	from: { ...from, at: Math.max(from.at, 0) },
	to: { ...to, at: Math.max(to.at, 0) },
	of: "rows",
});
/** Whole columns: this one, or all from the last one that was taken. The keys are on its name, and go on to the next one from there. */
export function takesColumn(
	now: Chosen,
	column: number,
	isFurther: boolean,
): Chosen {
	const to = { at: -1, column };
	const isAnew = now.anew !== undefined || now.isAdding;
	const last = isAnew ? undefined : now.blocks.at(-1);
	if (!isFurther || !(last || isAnew))
		return now.isAdding
			? adds(now, blockOf(to, to))
			: toggles(now, blockOf(to, to));
	const from = { at: -1, column: (last?.from ?? now.place).column };
	return last
		? takes(now, [...now.blocks.slice(0, -1), blockOf(from, to)], to)
		: adds(now, blockOf(from, to));
}

/** Without these cells. */
const letsGo = (now: Chosen, from: readonly Block[], hole: Block): Chosen => {
	const { extent, before } = now;
	const isLooking = before !== undefined;
	const kindOf = (one: Block) =>
		one.of ?? (isRows(one, extent) ? "rows" : undefined);
	const begins = spanOf({ ...hole, to: hole.from }, extent);
	// Among the rows that were found a whole row or column is kept as one. So one that was added over others goes alone, and they stay.
	const isOver =
		isLooking &&
		hole.of !== undefined &&
		from.some(
			(one) => kindOf(one) === hole.of && isWithin(begins, spanOf(one, extent)),
		);
	const stays = (one: Block) =>
		isOver && kindOf(one) !== undefined && kindOf(one) !== hole.of;
	const cut = (blocks: readonly Block[]) =>
		without(blocks, spanOf(hole, extent), extent);
	const isCut =
		isLooking &&
		from.some(
			(one) =>
				!stays(one) &&
				kindOf(one) !== undefined &&
				kindOf(one) !== kindOf(hole) &&
				cut([one])[0] !== one,
		);
	return {
		...takes(
			now,
			[...from.filter(stays), ...cut(from.filter((one) => !stays(one)))],
			hole.to,
		),
		before: before?.filter((one) => kindOf(one) !== "rows"),
		isShort: undefined,
		isCut: (isCut && !now.isShort) || now.isCut,
		anew: hole.of === "rows" ? "rows" : "cells",
	};
};
/** All of it is in one of these. */
const isIn = (next: Block, blocks: readonly Block[], extent: Extent) =>
	blocks.some((one) => isWithin(spanOf(next, extent), spanOf(one, extent)));
/** Another block beside those there are, and beside those that were there before somebody looked for something. */
export function adds(now: Chosen, next: Block): Chosen {
	const all = next.of && isLone(now) ? [] : now.blocks;
	const isThere = isIn(next, all, now.extent);
	return takes(now, isThere ? all : [...all, next], next.to);
}
/** The same; or, where all of it is taken already, those without it. */
export const toggles = (now: Chosen, next: Block): Chosen =>
	isIn(next, now.blocks, now.extent)
		? letsGo(now, now.blocks, next)
		: adds(now, next);

/** With a press a drag begins. */
export function presses(
	now: Chosen,
	next: Block,
	how: "only" | "more" | "further",
): Chosen {
	const after =
		how === "further"
			? reaches(now, next.to, next.of === "rows")
			: how === "more"
				? toggles(now, next)
				: only(now, next);
	return { ...after, held: { was: now, hole: after.anew && next } };
}
/** What is drawn goes up to there. */
export function draws(now: Chosen, to: Place): Chosen {
	const { held, blocks } = now;
	const last = held?.hole ?? blocks.at(-1);
	if (!held || !last) return now;
	// Rows are drawn beside the cells, where no column is meant.
	const next =
		last.of === "rows"
			? { ...last, to: { at: to.at, column: last.to.column } }
			: blockOf(last.from, to);
	if (next.to.at === last.to.at && next.to.column === last.to.column)
		return now;
	return held.hole
		? {
				...letsGo(now, held.was.blocks, next),
				held: { ...held, hole: next },
			}
		: takes(now, [...blocks.slice(0, -1), next], next.to);
}
/** It began on a name, and can go along the names. */
export const isFromName = ({ held, blocks }: Chosen) =>
	held !== undefined && (held.hole ?? blocks.at(-1))?.from.at === -1;
/** What was drawn stays. */
export const lets = (now: Chosen): Chosen => ({ ...now, held: undefined });
/** It is as it was before the press. */
export const gaveUp = (now: Chosen): Chosen => now.held?.was ?? now;

/** Some rows are not selected any more, and nobody has let go of them: they were too many to wait. */
export const hasLost = (
	was: Chosen,
	now: Chosen,
	{ isTooMany, isBack }: { isTooMany: boolean; isBack: boolean },
) =>
	was.isShort
		? isTooMany || (!now.isShort && !isBack)
		: isTooMany && !now.isShort;

/** Other rows are shown: others were looked for, or the order is another one. */
export function lands(
	now: Chosen,
	{
		extent,
		at,
		rows,
		away,
		isTooMany,
		name,
		back,
		isBack,
		isLooking,
	}: {
		extent: Extent;
		/** Where the row with the keys is now, if somebody stays with it. */
		at: number | null;
		/** The rows that stay taken, and those of them that are not here. */
		rows: readonly Block[];
		away: readonly number[];
		/** There were more rows than can wait. */
		isTooMany: boolean;
		/** A column that was found by its name. */
		name: number | undefined;
		/** Where somebody was, in this same order. */
		back: Place | undefined;
		/** They have only looked for something: what was taken before is taken again. */
		isBack: boolean;
		/** Not all rows are shown. */
		isLooking: boolean;
	},
): Chosen {
	const { place } = now;
	const isFirst = now.before === undefined;
	const before =
		now.before ??
		now.blocks.filter(
			(one) => one.of !== "columns" && (isTooMany || !isRows(one, now.extent)),
		);
	const next = {
		...lets(now),
		extent,
		away,
		isAt: at !== null,
		anew: undefined,
		before: isLooking ? before : undefined,
		isShort: (isLooking && (isFirst ? isTooMany : now.isShort)) || undefined,
		isCut: undefined,
	};
	// Whole columns are the same columns, whichever rows are shown.
	const kept = [
		...now.blocks.filter(({ of }) => of === "columns"),
		...(extent.total > 0 ? rows : []),
	];
	const again = isBack ? (now.before ?? []) : [];
	const blocks = [...again, ...kept.filter((one) => !isIn(one, again, extent))];
	const isOnNames = extent.total === 0 || (place.at < 0 && name === undefined);
	const to = {
		at: at ?? (isOnNames ? -1 : (back?.at ?? 0)),
		column: name ?? (at === null && back ? back : place).column,
	};
	// One cell alone is where somebody is, and goes with them.
	const isAlone =
		blocks.length > 0
			? !now.isAdding && isLone({ ...next, place: to, blocks })
			: at !== null;
	return {
		...next,
		place: to,
		blocks: isAlone && to.at >= 0 ? [{ from: to, to }] : blocks,
	};
}
