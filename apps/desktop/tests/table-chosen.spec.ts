// What is taken of a table, and what every press, drag and key makes of it (`src/viewers/table/chosen.ts`), without a page.
import { expect, test } from "@playwright/test";
import {
	type Block,
	blockOf,
	isRows,
	type Place,
	rowsAt,
	sizeText,
	takenOf,
} from "../src/viewers/table/blocks";
import * as chosen from "../src/viewers/table/chosen";

type Chosen = chosen.Chosen;
const extent = { total: 99, columns: 9 };
const start = chosen.begun(extent);
const cell = (at: number, column: number): Block => ({
	from: { at, column },
	to: { at, column },
});
const row = (at: number, column = 2): Block => ({
	...cell(at, column),
	of: "rows",
});
/** What is done one after the other. */
const after = (...all: ((now: Chosen) => Chosen)[]) =>
	all.reduce((now, does) => does(now), start);
const press = (next: Block, how: "only" | "more" | "further" = "only") =>
	[(now: Chosen) => chosen.presses(now, next, how), chosen.lets] as const;
const size = ({ blocks, extent }: Chosen) => {
	const taken = takenOf(blocks, extent);
	return taken && sizeText(taken);
};
const rowsOf = ({ blocks, extent }: Chosen) =>
	takenOf(blocks, extent)?.parts.flatMap(({ top, foot }) =>
		Array.from({ length: foot - top + 1 }, (_, i) => top + i),
	) ?? [];
const adds = (now: Chosen): Chosen => ({ ...now, isAdding: true });
const to =
	(at: number, column = 2) =>
	(now: Chosen) =>
		chosen.reaches(now, { at, column });

test("it begins on the first cell, or on a name where there are no rows, and nothing is taken", () => {
	expect(start).toMatchObject({ place: { at: 0, column: 0 }, blocks: [] });
	expect(chosen.begun({ total: 0, columns: 2 }).place.at).toBe(-1);
});

test("on the numbers of the rows Shift takes rows, also after one was let go of and beside cells", () => {
	const gone = after(
		...press(row(2)),
		...press(row(5), "further"),
		...press(row(3), "more"),
	);
	expect(size(gone)).toBe("3 rows");
	expect(rowsOf(gone)).toEqual([2, 4, 5]);
	// A new one begins where something was let go of.
	const further = chosen.presses(gone, row(8), "further");
	expect(size(further)).toBe("7 rows");
	expect(rowsOf(further)).toEqual([2, 3, 4, 5, 6, 7, 8]);
	// With the keys it is the same.
	expect(size(to(8)(gone))).toBe("7 rows");
	// Cells that were taken beside them stay, and where one was let go of they are not replaced.
	const cells = after(
		...press(cell(1, 1)),
		...press(cell(3, 1), "further"),
		...press(cell(2, 1), "more"),
	);
	expect(size(cells)).toBe("2 cells");
	const both = chosen.presses(cells, row(6), "further");
	expect(rowsOf(both)).toEqual([1, 2, 3, 4, 5, 6]);
	expect(size(both)).toBe("46 cells");
	// Where nothing was let go of, the last block becomes rows.
	const rows = after(...press(cell(4, 1)), ...press(row(6), "further"));
	expect(rowsOf(rows)).toEqual([4, 5, 6]);
	expect(size(rows)).toBe("3 rows");
});

test("with the keys a block, a row or a column is added to what is taken, and the next key is as always", () => {
	const taken = after(...press(row(2)), adds, (now) =>
		chosen.goes(now, { at: 6, column: 3 }),
	);
	expect(size(taken)).toBe("1 row");
	const more = chosen.toggles(taken, row(6, 3));
	expect(rowsOf(more)).toEqual([2, 6]);
	expect(more.isAdding).toBe(false);
	expect(size(chosen.at(more, { at: 7, column: 3 }))).toBe("1 cell");
	expect(size(to(7, 4)(taken))).toBe("13 cells");
	const column = chosen.takesColumn(
		chosen.goes(adds(chosen.takesColumn(start, 1, false)), {
			at: -1,
			column: 4,
		}),
		4,
		true,
	);
	expect(size(column)).toBe("2 columns");
	// What is taken already is not let go of by it.
	expect(chosen.adds(adds(taken), row(2)).blocks).toEqual(taken.blocks);
	expect(size(chosen.takesColumn(adds(column), 1, false))).toBe("2 columns");
	expect(size(chosen.takesColumn({ ...column }, 6, true))).toBe("4 columns");
});

test("rows that wait are not lost by who only comes to the table", () => {
	const waits: Chosen = { ...start, away: [7, 9] };
	expect(chosen.comes(waits)).toBe(waits);
	expect(chosen.comes(start).blocks).toHaveLength(1);
	expect(chosen.comes({ ...start, isAdding: true }).blocks).toHaveLength(0);
	// What is added is added to them too, and something else alone is instead of them.
	expect(chosen.toggles(waits, row(1)).away).toEqual([7, 9]);
	expect(chosen.only(waits, row(1)).away).toEqual([]);
	expect(chosen.nothing(waits).away).toEqual([]);
});

test("a drag that is given up leaves everything as it was before the press", () => {
	const before: Chosen = {
		...after(...press(row(2)), ...press(row(5), "more")),
		away: [50],
		before: [cell(1, 1)],
	};
	for (const how of ["only", "more", "further"] as const)
		for (const next of [row(2), cell(7, 3)]) {
			const drawn = [4, 9, 8].reduce(
				(now, at) => chosen.draws(now, { at, column: 5 }),
				chosen.presses(before, next, how),
			);
			// What was taken before is let go of by who takes something instead of it.
			expect(drawn.before).toEqual(how === "only" ? [] : before.before);
			expect(chosen.gaveUp(drawn)).toBe(before);
		}
});

test("rows are drawn beside the cells, and the keys stay in their column", () => {
	const drawn = chosen.draws(chosen.presses(start, row(2, 4), "only"), {
		at: 5,
		column: 0,
	});
	expect(size(drawn)).toBe("4 rows");
	expect(drawn.place).toEqual({ at: 5, column: 4 });
	// Nothing is done where nothing has moved.
	expect(chosen.draws(drawn, { at: 5, column: 1 })).toBe(drawn);
});

test("names that are taken are let go of in the same way, as far as it is drawn", () => {
	const name = (column: number): Block => ({
		...cell(-1, column),
		of: "columns",
	});
	const two = after(
		(now) => chosen.takesColumn(now, 1, false),
		(now) => chosen.takesColumn(now, 4, true),
	);
	expect(size(two)).toBe("4 columns");
	const held = chosen.presses(two, name(2), "more");
	expect(size(held)).toBe("3 columns");
	expect(size(chosen.draws(held, { at: -1, column: 3 }))).toBe("2 columns");
	expect(chosen.isFromName(held)).toBe(true);
	expect(chosen.isFromName(chosen.lets(held))).toBe(false);
});

/** All rows again, in the same order. */
const anew = {
	extent,
	at: null,
	rows: [],
	away: [],
	isTooMany: false,
	name: undefined,
	back: undefined,
	isBack: false,
	isLooking: false,
};
test("one cell alone goes where the keys go", () => {
	const alone = after(...press(cell(4, 2)));
	// The rows are the same ones.
	const named = (now: Chosen) =>
		chosen.lands(now, {
			...anew,
			rows: now.blocks,
			name: 6,
			back: { at: 4, column: 2 },
			isBack: true,
		});
	const found = named(alone);
	expect(found.place).toEqual({ at: 4, column: 6 });
	expect(found.blocks).toEqual([cell(4, 6)]);
	// Also to a row that was found and where somebody is.
	const there = chosen.lands(
		{ ...alone, before: alone.blocks },
		{ ...anew, at: 9, isBack: true },
	);
	expect(there.blocks).toEqual([cell(9, 2)]);
	// In their column, and not in the one they had before.
	const beside = chosen.lands(chosen.at(start, { at: 9, column: 3 }), {
		...anew,
		at: 30,
		back: { at: 4, column: 2 },
		isBack: true,
	});
	expect(beside.place).toEqual({ at: 30, column: 3 });
	expect(beside.blocks).toEqual([cell(30, 3)]);
	// Not where another is to be added to it, nor two of them, nor a row.
	for (const [now, blocks] of [
		[adds(alone), [cell(4, 2)]],
		[after(...press(cell(4, 2)), ...press(cell(7, 3), "more")), 2],
		[after(...press(row(4))), 1],
	] as const) {
		const next = named(now);
		if (typeof blocks === "number") {
			expect(next.blocks).toEqual(now.blocks);
			expect(next.blocks).toHaveLength(blocks);
		} else expect(next.blocks).toEqual(blocks);
		expect(next.place).toEqual({ at: 4, column: 6 });
	}
	// Nor onto the names.
	const onNames = chosen.lands(
		{ ...alone, before: alone.blocks, place: { at: -1, column: 2 } },
		{ ...anew, isBack: true },
	);
	expect(onNames.blocks).toEqual([cell(4, 2)]);
	expect(onNames.place.at).toBe(-1);
});

test("where other rows are shown, the rows that were taken are, and the rest of them waits", () => {
	const found = chosen.lands(
		{
			...after(...press(row(2))),
			before: [cell(1, 1), row(2)],
			anew: "rows",
		},
		{
			...anew,
			extent: { total: 5, columns: 9 },
			rows: rowsAt([0, 3], 2),
			away: [41],
			isLooking: true,
		},
	);
	expect(rowsOf(found)).toEqual([0, 3]);
	expect(found).toMatchObject({
		away: [41],
		before: [cell(1, 1), row(2)],
		anew: undefined,
		place: { at: 0, column: 2 },
		extent: { total: 5 },
	});
	// Whoever has only looked has again what they had.
	const back = chosen.lands(found, {
		...anew,
		rows: rowsAt([2], 2),
		back: { at: 1, column: 1 },
		isBack: true,
	});
	expect(back).toMatchObject({
		blocks: [cell(1, 1), row(2)],
		place: { at: 1, column: 1 },
		away: [],
		before: undefined,
	});
	// With what they have taken beside it meanwhile, and not where they have let go of some of it.
	const more = chosen.lands(chosen.adds(found, row(1)), {
		...anew,
		rows: rowsAt([2, 30], 2),
		isBack: true,
	});
	expect(more.blocks).toEqual([cell(1, 1), row(2), row(30)]);
	// Also where they are at one of the rows that they have added.
	const there = chosen.lands(chosen.adds(found, row(1)), {
		...anew,
		at: 30,
		rows: rowsAt([2, 30], 2),
		isBack: true,
	});
	expect(there.blocks).toEqual(more.blocks);
	expect(there.place.at).toBe(30);
	const less = chosen.lands(chosen.toggles(found, row(0)), {
		...anew,
		rows: rowsAt([7], 2),
		isBack: true,
	});
	// Cells from before are there again: nobody has meant them.
	expect(less.blocks).toEqual([cell(1, 1), ...rowsAt([7], 2)]);
	// Where only rows were taken they wait by their numbers alone.
	const rows = { ...found, before: [row(2), row(3)] };
	expect(chosen.toggles(chosen.adds(rows, row(1)), row(1)).before).toEqual([]);
	// One cell alone does not count beside them, as where nobody has looked for anything; beside nothing it does, and where it was taken
	// beside a row.
	const extentOfFive = { total: 5, columns: 9 };
	const looks = { ...anew, extent: extentOfFive, isLooking: true };
	const lone = chosen.lands(after(...press(cell(5, 1))), looks);
	const two = after(...press(row(9)), ...press(cell(5, 1), "more"));
	const beside = chosen.lands(two, { ...looks, away: [10] });
	const among = chosen.lands(two, { ...looks, rows: rowsAt([3], 2) });
	const cells = after(...press(cell(5, 1)), ...press(cell(6, 3), "more"));
	const several = chosen.lands(cells, looks);
	for (const [now, rows, blocks] of [
		[chosen.adds(lone, row(1)), rowsAt([30], 2), rowsAt([30], 2)],
		[
			chosen.reaches(lone, { at: 1, column: 0 }, true),
			rowsAt([30], 2),
			rowsAt([30], 2),
		],
		[lone, [], [cell(2, 1)]],
		[chosen.adds(lone, cell(1, 3)), [], [cell(2, 1)]],
		// Nor where somebody was on another one in between.
		[chosen.adds(chosen.comes(lone), row(1)), rowsAt([30], 2), rowsAt([30], 2)],
		[
			chosen.adds(several, row(1)),
			rowsAt([30], 2),
			[cell(5, 1), cell(6, 3), ...rowsAt([30], 2)],
		],
		[
			chosen.adds(among, row(1)),
			rowsAt([9, 30], 2),
			[cell(5, 1), ...rowsAt([9, 30], 2)],
		],
		[beside, [row(9)], [cell(5, 1), row(9)]],
		[
			chosen.adds(beside, row(1)),
			rowsAt([9, 30], 2),
			[cell(5, 1), ...rowsAt([9, 30], 2)],
		],
	] as const)
		expect(
			chosen.lands(now, {
				...anew,
				rows,
				back: { at: 2, column: 1 },
				isBack: true,
			}).blocks,
		).toEqual(blocks);
	// And whoever has taken something else has that.
	const other = chosen.lands(chosen.at(found, { at: 1, column: 1 }), {
		...anew,
		rows: rowsAt([2], 2),
		isBack: true,
	});
	expect(rowsOf(other)).toEqual([2]);
});

test("a row that is added among those that were found, and let go of again, has changed nothing", () => {
	const looks = { ...anew, extent: { total: 5, columns: 9 }, isLooking: true };
	const [name, other] = [1, 4].map((column) =>
		blockOf({ at: -1, column }, { at: -1, column }),
	);
	const addsAndNot = (now: Chosen) =>
		chosen.toggles(chosen.adds(now, row(1)), row(1));
	const backs = (now: Chosen, rows: readonly Block[] = []) =>
		chosen.lands(now, { ...anew, rows, isBack: true }).blocks;
	// Whole columns, over which it lay.
	const taken = after(...press(name));
	const found = chosen.lands(taken, looks);
	expect(backs(addsAndNot(found))).toEqual([name]);
	// Of cells it takes its own out, and of all that there is where nobody looks for anything.
	expect(addsAndNot(chosen.adds(found, cell(1, 5))).blocks).toEqual([name]);
	expect(size(addsAndNot(taken))).toBe(`${extent.total - 1} cells`);
	// Also where they were taken while somebody looked, after something else.
	const there = chosen.at(found, { at: 2, column: 2 });
	expect(backs(addsAndNot(chosen.adds(there, name)))).toEqual([name]);
	// But who lets go of a cell of one of them means that one.
	const two = after(...press(name), ...press(other, "more"));
	const both = chosen.lands(two, looks);
	expect(backs(chosen.toggles(both, cell(1, 4)))).toEqual([name]);
	expect(backs(chosen.toggles(addsAndNot(both), cell(0, 4)))).toEqual([name]);
	// Rows that were drawn as cells are rows: what was let go of does not come back.
	const drawn = blockOf({ at: 2, column: 0 }, { at: 4, column: 8 });
	const rows = chosen.lands(after(...press(drawn)), {
		...looks,
		rows: rowsAt([0, 1, 2], 0),
	});
	expect(backs(chosen.toggles(rows, row(1)), rowsAt([2, 4], 0))).toEqual(
		rowsAt([2, 4], 0),
	);
	// So is what somebody takes back with Shift, here and in another order.
	const fewer = chosen.reaches(rows, { at: 1, column: 8 }, true);
	expect(rowsOf(fewer)).toEqual([0, 1]);
	expect(backs(fewer, rowsAt([2, 3], 0))).toEqual(rowsAt([2, 3], 0));
	const columns = after(
		(now) => chosen.takesColumn(now, 1, false),
		(now) => chosen.takesColumn(now, 4, true),
	);
	const one = chosen.takesColumn(chosen.lands(columns, looks), 2, true);
	for (const isBack of [true, false])
		expect(size(chosen.lands(one, { ...anew, isBack }))).toBe("2 columns");
	expect(chosen.lands(addsAndNot(found), anew).blocks).toEqual([name]);
	// What is cut out of a whole row or column among them is known as long as these rows are shown.
	const cut = chosen.toggles(chosen.adds(both, row(1)), cell(1, 4));
	expect(cut.isCut).toBe(true);
	expect(chosen.toggles(chosen.adds(cut, row(0)), row(0)).isCut).toBe(true);
	// Also where one row was found, in which a cell is as high as its column.
	const single = { ...looks, extent: { total: 1, columns: 9 } };
	const gone = chosen.toggles(chosen.lands(two, single), cell(0, 4));
	expect(gone.isCut).toBe(true);
	expect(backs(gone)).toEqual([name]);
	expect(chosen.lands(cut, looks).isCut).toBeUndefined();
	expect(chosen.only(cut, row(0)).isCut).toBeUndefined();
	for (const now of [
		addsAndNot(both),
		addsAndNot(chosen.adds(found, cell(1, 5))),
		chosen.toggles(chosen.adds(both, row(1)), name),
		chosen.toggles(two, cell(1, 4)),
		chosen.toggles(
			chosen.adds(found, blockOf({ at: 0, column: 5 }, { at: 2, column: 6 })),
			cell(1, 5),
		),
	])
		expect(now.isCut).toBeFalsy();
	// So is a column that was not added over the rows, but is a part of them; also beside another one that was.
	const five = { ...row(0), to: { at: 4, column: 2 } };
	for (const now of [chosen.adds(there, five), chosen.adds(found, five)]) {
		const less = chosen.toggles(now, other);
		expect(less.isCut).toBe(true);
		expect(size(less)).toBe("8 columns");
	}
	// Where all columns are taken by their names a row lies in them, and not over them.
	const all = after(
		(now) => chosen.takesColumn(now, 0, false),
		(now) => chosen.takesColumn(now, 8, true),
	);
	const without = chosen.toggles(chosen.lands(all, looks), row(1));
	expect(size(without)).toBe("4 rows");
	expect(without.isCut).toBe(true);
	// One of them goes as it came.
	const less = chosen.toggles(chosen.lands(all, looks), name);
	expect(size(less)).toBe("8 columns");
	expect(less.isCut).toBeFalsy();
	expect(size({ ...start, blocks: backs(less) })).toBe("8 columns");
	// Of more rows than can wait it is said at once, and not again.
	const many = after(...press(row(0)), ...press(row(80), "further"));
	const short = chosen.lands(many, { ...looks, isTooMany: true });
	const again = chosen.adds(short, row(1));
	expect(chosen.toggles(again, cell(1, 2)).isCut).toBeFalsy();
	expect(backs(without)).toEqual([]);
});

test("more rows than can wait are known as long as what was taken before is", () => {
	const all = after(...press(row(0)), ...press(row(80), "further"));
	const looking = { ...anew, isTooMany: true, isLooking: true };
	const found = chosen.lands(all, looking);
	expect(found.isShort).toBe(true);
	expect(chosen.hasLost(all, found, looking)).toBe(false);
	// Those that are taken among the ones that were found are in nothing else.
	const many = chosen.adds(found, { ...row(0), to: { at: 90, column: 2 } });
	const gone = chosen.lands(many, looking);
	expect(gone.isShort).toBe(true);
	expect(chosen.hasLost(many, gone, looking)).toBe(true);
	const one = chosen.lands(start, { ...looking, isTooMany: false });
	const alone = chosen.adds(one, { ...row(0), to: { at: 90, column: 2 } });
	expect(chosen.hasLost(alone, chosen.lands(alone, looking), looking)).toBe(
		true,
	);
	const back = { ...anew, isTooMany: true, isBack: true };
	expect(chosen.hasLost(many, chosen.lands(many, back), back)).toBe(true);
	const none = { ...anew, isBack: true };
	expect(chosen.hasLost(found, chosen.lands(found, none), none)).toBe(false);
	// In another order what was there before does not come back.
	expect(chosen.hasLost(found, chosen.lands(found, anew), anew)).toBe(true);
	// Another word, or another order.
	const other = chosen.lands(found, { ...looking, isTooMany: false });
	expect(other.isShort).toBe(true);
	expect(chosen.adds(other, row(1)).isShort).toBe(true);
	expect(chosen.toggles(chosen.adds(other, row(1)), row(1)).isShort).toBe(
		undefined,
	);
	expect(chosen.only(other, row(1)).isShort).toBeUndefined();
	expect(chosen.lands(other, { ...anew, isBack: true })).toMatchObject({
		blocks: all.blocks,
		isShort: undefined,
	});
	// In another order they are gone at once.
	const sorted = { ...anew, isTooMany: true };
	expect(chosen.hasLost(all, chosen.lands(all, sorted), sorted)).toBe(true);
});

test("with Shift+F8 somebody goes on, looks for other rows and goes to what they have found, and it is still on", () => {
	const on = adds(after(...press(row(2))));
	expect(chosen.lands(on, { ...anew, isLooking: true }).isAdding).toBe(true);
	const there = chosen.goes(on, { at: 4, column: 1 });
	expect(there).toMatchObject({ isAdding: true, isAt: true });
	expect(chosen.goes(on, { at: -1, column: 1 }).isAt).toBe(false);
});

test("with Shift from a name into the rows they are taken without the names, and along the names from where one was let go of", () => {
	const name = chosen.goes(start, { at: -1, column: 3 });
	expect(size(chosen.reaches(name, { at: 4, column: 5 }))).toBe("1 cell");
	const columns = after(
		(now) => chosen.takesColumn(now, 1, false),
		(now) => chosen.takesColumn(now, 4, true),
		(now) => chosen.takesColumn(now, 2, false),
	);
	expect(size(columns)).toBe("3 columns");
	expect(size(chosen.takesColumn(columns, 4, true))).toBe("4 columns");
	expect(size(chosen.takesColumn(columns, 6, true))).toBe("6 columns");
	expect(size(chosen.takesColumn(start, 6, true))).toBe("1 column");
	// To be added is never to be let go of.
	const on = adds(chosen.goes(columns, { at: -1, column: 3 }));
	expect(size(chosen.takesColumn(on, 4, true))).toBe("3 columns");
});

test("where everything is taken the keys stay where they are", () => {
	const all = chosen.all(chosen.goes(start, { at: 7, column: 3 }));
	expect(size(all)).toBe("99 rows");
	expect(all.place).toEqual({ at: 7, column: 3 });
	expect(chosen.all(chosen.goes(start, { at: -1, column: 3 })).place).toEqual({
		at: 0,
		column: 3,
	});
});

test("a drag ends where other rows come, and whoever gives up later does not get the old ones", () => {
	const drawn = chosen.presses(start, cell(2, 1), "only");
	const landed = chosen.lands(drawn, anew);
	expect(landed.held).toBeUndefined();
	expect(chosen.gaveUp(landed)).toBe(landed);
	expect(chosen.draws(landed, { at: 9, column: 1 })).toBe(landed);
});

test("without a row the keys are on a name, and whole columns stay", () => {
	const columns = chosen.takesColumn(start, 3, false);
	const none = chosen.lands(columns, {
		...anew,
		extent: { total: 0, columns: 9 },
		rows: rowsAt([1], 0),
		isLooking: true,
	});
	expect(none).toMatchObject({ place: { at: -1, column: 3 } });
	expect(none.blocks).toEqual(columns.blocks);
	// With a column that was found by its name the keys go to it.
	expect(
		chosen.lands(start, { ...anew, name: 7, isLooking: true }).place,
	).toEqual({ at: 0, column: 7 });
});

test("presses and drags at random take and let go of exactly the cells that they cover", () => {
	const places = { total: 7, columns: 5 };
	let seed = 20270101;
	const chance = (n: number) => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return Math.floor((seed / 0x7fffffff) * n) % n;
	};
	const covers = (from: Place, to: Place, isRow: boolean) => {
		const all: string[] = [];
		for (let at = 0; at < places.total; at++)
			for (let column = 0; column < places.columns; column++) {
				const isIn = (one: number, a: number, b: number) =>
					one >= Math.min(a, b) && one <= Math.max(a, b);
				if (
					isIn(at, from.at, to.at) &&
					(isRow || isIn(column, from.column, to.column))
				)
					all.push(`${at} ${column}`);
			}
		return all;
	};
	let now = chosen.begun(places);
	let model = new Set<string>();
	const has = (now: Chosen) =>
		(takenOf(now.blocks, places)?.parts ?? [])
			.flatMap(({ top, foot, columns }) =>
				Array.from({ length: foot - top + 1 }, (_, i) =>
					columns.map((column) => `${top + i} ${column}`),
				).flat(),
			)
			.sort();
	for (let i = 0; i < 4000; i++) {
		const from = { at: chance(places.total), column: chance(places.columns) };
		const to = { at: chance(places.total), column: chance(places.columns) };
		const isRow = chance(3) === 0;
		const next: Block = { from, to: from, of: isRow ? "rows" : undefined };
		const isMore = chance(4) > 0;
		const was = model;
		const first = covers(from, from, isRow);
		// It is let go of where all of it lies in one of the blocks.
		const isTaken =
			isMore && chosen.presses(now, next, "more").held?.hole !== undefined;
		if (isTaken) expect(first.every((one) => model.has(one))).toBe(true);
		const isAlone = isRow && model.size === 1;
		now = chosen.presses(now, next, isMore ? "more" : "only");
		now = chosen.draws(now, to);
		const all = covers(from, to, isRow);
		if (!isMore) model = new Set(all);
		else if (isTaken)
			model = new Set([...was].filter((one) => !all.includes(one)));
		else model = new Set([...(isAlone ? [] : was), ...all]);
		if (chance(6) === 0) {
			now = chosen.gaveUp(now);
			model = was;
		} else now = chosen.lets(now);
		expect(has(now), `act ${i}`).toEqual([...model].sort());
	}
});

test("rows and columns that are taken and let go of at random are the same ones after each search", () => {
	const columns = 5;
	const all = Array.from({ length: 12 }, (_, at) => at);
	let seed = 7;
	const random = (below: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % below;
	};
	const column = (n: number) =>
		blockOf({ at: -1, column: n }, { at: -1, column: n });
	for (let play = 0; play < 400; play++) {
		const [rows, names] = [new Set<number>(), new Set<number>()];
		let now = chosen.begun({ total: all.length, columns });
		let shown: readonly number[] = all;
		/** As the view does it: by the numbers of the rows. */
		const shows = (next: readonly number[]) => {
			const own = now.blocks.filter(
				(one) => one.of !== "columns" && isRows(one, now.extent),
			);
			const taken = [
				...now.away,
				...(takenOf(own, now.extent)?.parts ?? []).flatMap(({ top, foot }) =>
					shown.slice(top, foot + 1),
				),
			];
			const extent = { total: next.length, columns };
			now = chosen.lands(now, {
				...anew,
				extent,
				rows: rowsAt(
					taken.map((row) => next.indexOf(row)).filter((at) => at >= 0),
					0,
				),
				away: taken.filter((row) => !next.includes(row)),
				back: next === all ? was : undefined,
				isBack: next === all,
				isLooking: next !== all,
			});
			shown = next;
		};
		// Two cells that were taken before, or one.
		const cells = [
			[0, 1],
			[11, 3],
		].slice(random(3));
		for (const [at, n] of cells) now = chosen.adds(now, cell(at, n));
		const was = now.place;
		const acts: string[] = [];
		for (let search = 0; search < 3; search++) {
			shows(all.filter(() => random(3) > 0));
			for (let n = random(5); n > 0 && shown.length > 0; n--) {
				const [set, one, block] =
					random(2) === 0
						? ([rows, random(shown.length), undefined] as const)
						: ([names, random(columns), column] as const);
				const is = block ? one : shown[one];
				// A column that lies in rows as a whole is taken out of them.
				if (block && !set.has(is) && shown.every((row) => rows.has(row)))
					continue;
				acts.push(`${block ? "column" : "row"} ${is}`);
				now = chosen.toggles(now, block ? block(one) : row(one, 0));
				if (!set.delete(is)) set.add(is);
			}
		}
		shows(all);
		const isAlone = cells.length === 1 && acts.length > 0;
		const wanted = all.flatMap((at) =>
			Array.from({ length: columns }, (_, n) => n)
				.filter(
					(n) =>
						rows.has(at) ||
						names.has(n) ||
						(!isAlone && cells.some(([a, b]) => a === at && b === n)),
				)
				.map((n) => `${at} ${n}`),
		);
		const has = (takenOf(now.blocks, now.extent)?.parts ?? []).flatMap(
			({ top, foot, columns }) =>
				all
					.slice(top, foot + 1)
					.flatMap((at) => columns.map((n) => `${at} ${n}`)),
		);
		expect(has, `play ${play}: ${acts.join(", ")}`).toEqual(wanted);
	}
});
