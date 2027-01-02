// The cells in which a large array is seen: which ones are asked for, that none is missing, and where a value of one stands. Without a page.
import { expect, test } from "@playwright/test";
import { numberIn } from "../src/viewers/array/array";
import {
	Cells,
	type Level,
	levelOfLine,
	levelOfPicture,
} from "../src/viewers/array/cells";
import { ALONG, Tiles } from "../src/viewers/array/tiles";

type Ask = Parameters<ConstructorParameters<typeof Cells>[1]>[0];
/** What the service would answer, in the plainest way, and what it was asked. */
function serves(
	rows: number,
	columns: number,
	valueAt: (row: number, column: number) => number,
) {
	const asked: Ask[] = [];
	const held: (() => void)[] = [];
	const state = { isHeld: false, fails: false };
	const text = (value: number) =>
		Number.isNaN(value)
			? "nan"
			: Number.isFinite(value)
				? String(value)
				: "inf";
	const reads = async (ask: Ask) => {
		asked.push(ask);
		const { from, limit, left, across, down = 1, along = 1 } = ask;
		if (state.isHeld) await new Promise<void>((done) => held.push(done));
		if (state.fails) throw new Error("No.");
		const [foot, right] = [
			Math.min(from + limit, rows),
			Math.min(left + across, columns),
		];
		const steps = (from: number, to: number, by: number) =>
			Array.from(
				{ length: Math.ceil((to - from) / by) },
				(_, i) => from + i * by,
			);
		const isCells = down * along > 1;
		const cells = steps(from, foot, down).map((row) =>
			steps(left, right, along).map((column) => {
				const all: number[] = [];
				for (let y = row; y < Math.min(row + down, foot); y++)
					for (let x = column; x < Math.min(column + along, right); x++)
						all.push(valueAt(y, x));
				return all;
			}),
		);
		const end = (of: (...all: number[]) => number) =>
			cells.map((row) =>
				row.map((all) => {
					const some = all.filter(Number.isFinite);
					return some.length ? text(some.reduce((a, b) => of(a, b))) : null;
				}),
			);
		return {
			from,
			left,
			texts_cut_at: null,
			values: isCells ? [] : cells.map((row) => row.map(([one]) => text(one))),
			cells: isCells
				? {
						down,
						along,
						least: end(Math.min),
						greatest: end(Math.max),
						mean: cells.map((row) =>
							row.map((all) => {
								const some = all.filter(Number.isFinite);
								return some.length
									? some.reduce((a, b) => a + b) / some.length
									: null;
							}),
						),
						odd: cells.map((row) =>
							row.map((all) => all.filter((n) => !Number.isFinite(n)).length),
						),
					}
				: null,
		} as unknown as Awaited<ReturnType<ConstructorParameters<typeof Cells>[1]>>;
	};
	return {
		asked,
		state,
		reads,
		lets: () => {
			state.isHeld = false;
			for (const done of held.splice(0)) done();
		},
	};
}
const isIn = (n: number, list: readonly number[]) => list.includes(n);

test("a line has at least two cells in a pixel, and a picture a pixel for each", () => {
	for (const shared of [25, 60, 1000, 3333, 333_333, 5_000_000]) {
		const { down, along } = levelOfLine(shared);
		expect(along).toBe(1);
		expect(shared / down).toBeGreaterThanOrEqual(2);
		expect(shared / down).toBeLessThan(8);
		expect(Math.log2(down) % 2).toBe(0);
	}
	for (const [wide, high] of [
		[0.9, 0.3],
		[1, 0.004],
		[0.5, 0.51],
		[12, 1e-5],
	]) {
		const { down, along } = levelOfPicture(wide, high);
		expect(down * high).toBeGreaterThanOrEqual(1);
		expect(down * high).toBeLessThan(2);
		expect(along * wide).toBeGreaterThanOrEqual(1);
		if (wide < 1) expect(along * wide).toBeLessThan(2);
		else expect(along).toBe(1);
	}
	// A screen with two pixels of its own for each has room for cells that are a little less than one.
	expect(levelOfPicture(0.8, 0.8)).toEqual({ down: 2, along: 2 });
	expect(levelOfPicture(0.8, 0.8, 2)).toEqual({ down: 1, along: 1 });
	expect(levelOfPicture(0.7, 0.7, 2)).toEqual({ down: 2, along: 2 });
});

test("no answer has more cells, or goes through more values, than the service gives", () => {
	for (const [rows, columns, level] of [
		[300_000_000, 1, { down: 65_536, along: 1 }],
		[3_000_000, 1, { down: 1024, along: 1 }],
		[40_000_000, 768, { down: 2048, along: 1 }],
		[40_000_000, 8, { down: 131_072, along: 1 }],
		[20_000, 20_000, { down: 64, along: 64 }],
		[3, 5_000_000, { down: 1, along: 8192 }],
		[2, 90_000, { down: 1, along: 128 }],
	] as [number, number, Level][]) {
		const cells = new Cells(
			{ rows, columns },
			async () => {
				throw new Error("Nobody asks.");
			},
			() => {},
		);
		const cut = cells.cutOf(level);
		const [high, wide] = [
			Math.min(cut.rows, rows),
			Math.min(cut.columns, columns),
		];
		expect(high * wide).toBeLessThanOrEqual(2 ** 24);
		expect(
			Math.ceil(high / level.down) * Math.ceil(wide / level.along),
		).toBeLessThanOrEqual(20_000);
		expect(cut.rows % level.down).toBe(0);
		expect(cut.columns % level.along).toBe(0);
	}
});

test("a line is drawn by all of its values, each once, also where it ends within a cell", async () => {
	const rows = 40_037;
	const { reads, asked } = serves(rows, 1, (n) => Math.sin(n) * n);
	const cells = new Cells({ rows, columns: 1 }, reads, () => {});
	const level = { down: 16, along: 1 };
	cells.wants(level, { top: 0, foot: rows - 1, left: 0, right: 0 });
	await expect.poll(cells.isWhole).toBe(true);
	expect(asked).toHaveLength(3);
	let next = 0;
	for (const one of cells.over(level, 0, rows - 1)) {
		expect(one.from).toBe(next);
		for (let i = 0; one.row + i * one.each <= one.to; i++) {
			const all = Array.from(
				{ length: Math.min(one.each, rows - one.row - i * one.each) },
				(_, n) => one.row + i * one.each + n,
			).map((n) => Math.sin(n) * n);
			expect(one.least[i]).toBe(Math.min(...all));
			expect(one.greatest[i]).toBe(Math.max(...all));
		}
		next = one.to + 1;
	}
	expect(next).toBe(rows);
});

test("until smaller cells have come the larger ones stand in for them, and for the values too", async () => {
	const rows = 600_000;
	const { reads, state, lets } = serves(rows, 1, (n) => n);
	const tiles = new Tiles(ALONG, reads, { rows, columns: 1 });
	const all = { top: 0, foot: rows - 1, left: 0, right: 0 };
	const [large, small] = [256, 64].map((down) => ({ down, along: 1 }));
	tiles.wantsCells(large, all);
	// Nothing is here yet, and that is seen.
	expect(tiles.gaps(large, 0, rows - 1)).toEqual([[0, rows - 1]]);
	await expect.poll(tiles.isWhole).toBe(true);
	expect(tiles.gaps(large, 0, rows - 1)).toEqual([]);
	state.isHeld = true;
	let told = 0;
	tiles.subscribe(() => void told++);
	tiles.wantsCells(small, { ...all, top: 300_000, foot: 400_000 });
	expect(tiles.isWhole()).toBe(false);
	// Whoever shows it sees that by what is here, and is not told of it: with each step of a wheel it would be drawn twice.
	expect(tiles.isHere(small, { ...all, top: 300_000, foot: 400_000 })).toBe(
		false,
	);
	expect(tiles.isHere(large, all)).toBe(true);
	tiles.wantsCells(large, all);
	tiles.wantsCells(small, { ...all, top: 300_000, foot: 400_000 });
	expect(told).toBe(0);
	expect(tiles.gaps(small, 300_000, 400_000)).toEqual([]);
	expect(tiles.over(small, 300_000, 400_000)[0].each).toBe(256);
	tiles.wants({ ...all, top: 350_000, foot: 353_999 });
	expect(tiles.isWhole()).toBe(false);
	expect(tiles.gaps(undefined, 350_000, 353_999)).toEqual([]);
	expect(tiles.over(undefined, 350_000, 353_999)[0].each).toBe(256);
	// But none that is larger than what somebody would still see as a line.
	expect(tiles.gaps(undefined, 350_000, 353_999, 255)).toEqual([
		[350_000, 353_999],
	]);
	expect(tiles.gaps(small, 300_000, 400_000, 255)).toEqual([
		[300_000, 400_000],
	]);
	lets();
	await expect.poll(tiles.isWhole).toBe(true);
	expect(
		tiles.over(undefined, 350_000, 353_999).map(({ each }) => each),
	).toEqual([1, 1, 1, 1]);
	// The ends that are known are those of all that has come, in cells too.
	expect(tiles.ends).toEqual(["0", "599999"]);
});

test("of two larger ones the finer stands in, in whatever order they came", async () => {
	const rows = 600_000;
	const all = { top: 0, foot: rows - 1, left: 0, right: 0 };
	for (const levels of [
		[1024, 256],
		[256, 1024],
	]) {
		const { reads, state } = serves(rows, 1, (n) => n);
		const tiles = new Tiles(ALONG, reads, { rows, columns: 1 });
		for (const down of levels) {
			tiles.wantsCells({ down, along: 1 }, all);
			await expect.poll(tiles.isWhole).toBe(true);
		}
		state.isHeld = true;
		const level = { down: 16, along: 1 };
		tiles.wantsCells(level, { ...all, top: 300_000, foot: 310_000 });
		expect(tiles.over(level, 300_000, 310_000).map(({ each }) => each)).toEqual(
			[256],
		);
	}
});

test("of a picture the largest cells lie at the bottom, and what is wanted on top", async () => {
	const all = { top: 0, foot: 999, left: 0, right: 999 };
	for (const sides of [
		[16, 4],
		[4, 16],
	]) {
		const { reads, state } = serves(1000, 1000, (row) => row);
		const cells = new Cells({ rows: 1000, columns: 1000 }, reads, () => {});
		for (const side of sides) {
			cells.wants({ down: side, along: side }, all);
			await expect.poll(cells.isWhole).toBe(true);
		}
		state.isHeld = true;
		const level = { down: 2, along: 2 };
		cells.wants(level, all);
		expect([
			...new Set(cells.within(level, all).map(({ level }) => level.down)),
		]).toEqual([16, 4]);
	}
});

test("where a value of a cell stands is found among millions in a few answers", async () => {
	const rows = 2 ** 24;
	const odd = [4_000_001, 4_000_900];
	// Only the few that are looked through are worked out: the service here would take minutes for all of them.
	const { reads, asked } = serves(rows, 1, (n) =>
		isIn(n, odd) ? Number.NaN : n === 5_000_123 ? 9 : n === 4_800_001 ? -9 : 0,
	);
	const cells = new Cells({ rows, columns: 1 }, reads, () => {});
	const box = { top: 2 ** 22, foot: 2 ** 22 + 2 ** 20 - 1, left: 0, right: 0 };
	expect(await cells.finds(box, "greatest")).toEqual({
		place: { row: 5_000_123, column: 0 },
		text: "9",
	});
	expect(asked.length).toBeLessThan(4);
	expect(cells.found(box, "greatest")?.place.row).toBe(5_000_123);
	expect(cells.found(box, "least")).toBeUndefined();
	expect((await cells.finds(box, "least"))?.place.row).toBe(4_800_001);
	const first = { top: 3_997_696, foot: 4_063_231, left: 0, right: 0 };
	expect(await cells.finds(first, "odd")).toEqual({
		place: { row: 4_000_001, column: 0 },
		text: "nan",
	});
	const before = asked.length;
	await cells.finds(box, "greatest");
	expect(asked).toHaveLength(before);
});

test("whole numbers with more digits than a number tells apart are told apart", async () => {
	const rows = 30_000;
	const all = Array.from({ length: rows }, (_, n) =>
		String(2n ** 62n + BigInt((n * 7919) % rows)),
	);
	const ends = (from: number, to: number) => {
		const some = all
			.slice(from, to)
			.map(BigInt)
			.sort((a, b) => (a < b ? -1 : 1));
		return [some[0], some[some.length - 1]].map(String);
	};
	const reads = async ({ from, limit, down = 1 }: Ask) => {
		const starts = Array.from(
			{ length: Math.ceil(Math.min(limit, rows - from) / down) },
			(_, i) => from + i * down,
		);
		const cells = starts.map((n) => ends(n, Math.min(n + down, from + limit)));
		return {
			from,
			left: 0,
			texts_cut_at: null,
			values: down > 1 ? [] : all.slice(from, from + limit).map((one) => [one]),
			cells:
				down > 1
					? {
							down,
							along: 1,
							least: cells.map(([least]) => [least]),
							greatest: cells.map(([, greatest]) => [greatest]),
							odd: cells.map(() => [0]),
						}
					: null,
		} as unknown as Awaited<ReturnType<ConstructorParameters<typeof Cells>[1]>>;
	};
	const cells = new Cells({ rows, columns: 1 }, reads, () => {});
	const box = { top: 0, foot: rows - 1, left: 0, right: 0 };
	for (const [i, what] of (["least", "greatest"] as const).entries()) {
		const text = ends(0, rows)[i];
		expect(await cells.finds(box, what)).toEqual({
			place: { row: all.indexOf(text), column: 0 },
			text,
		});
	}
});

test("nothing more is asked for where nobody waits for a place any more", async () => {
	const rows = 2 ** 20;
	const { reads, asked, state, lets } = serves(rows, 1, (n) => n);
	const cells = new Cells({ rows, columns: 1 }, reads, () => {});
	state.isHeld = true;
	let isWanted = true;
	const box = { top: 0, foot: rows - 1, left: 0, right: 0 };
	const found = cells.finds(box, "greatest", () => isWanted);
	expect(asked).toHaveLength(1);
	isWanted = false;
	lets();
	expect(await found).toBeUndefined();
	expect(asked).toHaveLength(1);
});

test("of a matrix too, at the edges where a cell has fewer values", async () => {
	const [rows, columns] = [1003, 777];
	const valueAt = (row: number, column: number) =>
		row === 1001 && column === 775 ? 7 : row === 64 && column === 3 ? -7 : 0.5;
	const { reads } = serves(rows, columns, valueAt);
	const cells = new Cells({ rows, columns }, reads, () => {});
	const level = { down: 4, along: 2 };
	cells.wants(level, { top: 0, foot: 1002, left: 0, right: 776 });
	await expect.poll(cells.isWhole).toBe(true);
	const at = cells.at(level, { row: 1002, column: 776 });
	expect(at?.box).toEqual({ top: 1000, foot: 1002, left: 776, right: 776 });
	expect(at?.greatest).toBe("0.5");
	const last = cells.at(level, { row: 1002, column: 774 });
	expect(numberIn(last?.greatest ?? "")).toBe(7);
	if (!last) throw new Error("It is not here.");
	expect((await cells.finds(last.box, "greatest"))?.place).toEqual({
		row: 1001,
		column: 775,
	});
	const all = { top: 0, foot: 1002, left: 0, right: 776 };
	expect((await cells.finds(all, "least"))?.place).toEqual({
		row: 64,
		column: 3,
	});
});

test("what did not come is asked for again, and whoever has gone on does not hear of it", async () => {
	const rows = 1_000_000;
	const { reads, state, asked } = serves(rows, 1, (n) => n);
	const tiles = new Tiles(ALONG, reads, { rows, columns: 1 });
	const level = { down: 16, along: 1 };
	state.fails = true;
	tiles.wantsCells(level, { top: 0, foot: 16_383, left: 0, right: 0 });
	await expect.poll(tiles.why).toBe("No.");
	const before = asked.length;
	state.fails = false;
	tiles.again();
	await expect.poll(tiles.isWhole).toBe(true);
	expect(tiles.why()).toBeUndefined();
	expect(asked.length).toBe(before + 1);
	state.fails = true;
	tiles.wantsCells(level, { top: 500_000, foot: 510_000, left: 0, right: 0 });
	tiles.wantsCells(level, { top: 0, foot: 10_000, left: 0, right: 0 });
	await new Promise((done) => setTimeout(done, 20));
	expect(tiles.why()).toBeUndefined();
	// And whoever goes on from what did not come does not take that along.
	tiles.wantsCells(level, { top: 700_000, foot: 710_000, left: 0, right: 0 });
	await expect.poll(tiles.why).toBe("No.");
	let told = 0;
	tiles.subscribe(() => void told++);
	tiles.wantsCells(level, { top: 0, foot: 10_000, left: 0, right: 0 });
	expect(tiles.why()).toBeUndefined();
	// Nothing comes that would say that it is over.
	expect(told).toBe(1);
	// Values that did not come are of no interest to who is back where cells are enough.
	tiles.wants({ top: 600_000, foot: 600_100, left: 0, right: 0 });
	await expect.poll(tiles.why).toBe("No.");
	tiles.wantsCells(level, { top: 0, foot: 10_000, left: 0, right: 0 });
	expect(tiles.why()).toBeUndefined();
});

test("one is asked for at a time, and whoever has gone on has what they want next", async () => {
	const rows = 2 ** 26;
	const { reads, asked, state, lets } = serves(rows, 1, () => 1);
	// The answers are not looked at here: they would take long to make.
	const quick: typeof reads = async (ask) => {
		const { cells } = await reads({ ...ask, limit: 16, down: 16 });
		return { cells: { ...cells, down: ask.down } } as Awaited<
			ReturnType<typeof reads>
		>;
	};
	const cells = new Cells({ rows, columns: 1 }, quick, () => {});
	state.isHeld = true;
	const level = { down: 65_536, along: 1 };
	cells.wants(level, { top: 0, foot: rows - 1, left: 0, right: 0 });
	const near = 2 ** 25;
	cells.wants(
		{ down: 16, along: 1 },
		{ top: near, foot: near + 1000, left: 0, right: 0 },
	);
	expect(asked).toHaveLength(1);
	lets();
	await expect.poll(cells.isWhole).toBe(true);
	expect(asked.map(({ from }) => from)).toEqual([0, near]);
});

test("once all cells are here it is known about what all values come to, and their ends are right", async () => {
	const chances = Array.from({ length: 300 * 400 }, (_, n) => {
		const sine = Math.sin(n * 12.9898) * 43758.5453;
		return sine - Math.floor(sine);
	});
	// Two evenly spread ones make one that is spread like noise, nearly.
	const valueAt = (row: number, column: number) => {
		const n = row * 400 + column;
		if (n === 77_777) return 25;
		if (n === 5) return Number.NaN;
		return (
			2 +
			chances
				.slice((n * 7) % 119_000, ((n * 7) % 119_000) + 12)
				.reduce((a, b) => a + b, -6)
		);
	};
	const { reads } = serves(300, 400, valueAt);
	const cells = new Cells({ rows: 300, columns: 400 }, reads, () => {});
	cells.wants({ down: 2, along: 2 }, { top: 0, foot: 9, left: 0, right: 9 });
	await expect.poll(cells.isWhole).toBe(true);
	expect(cells.sums()).toBeUndefined();
	cells.wants(
		{ down: 2, along: 2 },
		{ top: 0, foot: 299, left: 0, right: 399 },
	);
	await expect.poll(cells.isWhole).toBe(true);
	const sums = cells.sums();
	expect(sums?.greatest).toBe("25");
	expect(Number(sums?.least)).toBeLessThan(-1);
	expect(sums?.nan).toBe(1);
	expect(sums?.mean).toBeGreaterThan(1.8);
	expect(sums?.mean).toBeLessThan(2.2);
	expect(sums?.spread).toBeGreaterThan(0.6);
	expect(sums?.spread).toBeLessThan(1.4);
	expect(sums?.bins).toHaveLength(40);
});

test("the cells in which all of it is seen stay, however far somebody goes in others", async () => {
	const rows = 4_000_000;
	const { reads, asked } = serves(rows, 1, () => 1);
	const cells = new Cells({ rows, columns: 1 }, reads, () => {});
	const whole = { down: 4096, along: 1 };
	const all = { top: 0, foot: rows - 1, left: 0, right: 0 };
	cells.wants(whole, all);
	await expect.poll(cells.isWhole).toBe(true);
	const small = { down: 16, along: 1 };
	for (let n = 0; n < 80; n++) {
		const top = n * 16_384;
		cells.wants(small, { ...all, top, foot: top + 16_383 });
		await expect.poll(cells.isWhole, { intervals: [1] }).toBe(true);
	}
	const before = asked.length;
	cells.wants(whole, all);
	expect(cells.isWhole()).toBe(true);
	expect(asked).toHaveLength(before);
	// The first of the others have gone.
	cells.wants(small, { ...all, foot: 10 });
	expect(cells.isWhole()).toBe(false);
});

/** What each cell of a whole picture looks like: its value, and which one of its own that is. */
async function looks(
	rows: number,
	columns: number,
	level: Level,
	valueAt: (row: number, column: number) => number,
	oddShare = 1,
	few = 0,
) {
	const { reads } = serves(rows, columns, valueAt);
	const all = { top: 0, foot: rows - 1, left: 0, right: columns - 1 };
	const cells = await new Promise<Cells>((done) => {
		const cells: Cells = new Cells({ rows, columns }, reads, () => {
			if (cells.isWhole()) done(cells);
		});
		cells.wants(level, all);
	});
	const seen = new Map<string, { value: number; what?: string }>();
	for (const { pieces } of cells.within(level, all))
		for (const piece of pieces) {
			const { value, what } = cells.looks(piece, { odd: oddShare, few });
			for (const [i, one] of value.entries()) {
				const y = piece.row / level.down + Math.floor(i / piece.columns);
				const x = piece.column / level.along + (i % piece.columns);
				seen.set(`${y} ${x}`, { value: one, what: what[i] });
			}
		}
	return {
		cells,
		at: (y: number, x: number) => seen.get(`${y} ${x}`),
		all: [...seen.values()],
	};
}
/** Values that only stray, the same ones each time. */
function strays(seed = 1) {
	const at = (row: number, column: number) => {
		let n =
			Math.imul(row + 1, 73_856_093) ^ Math.imul(column + seed, 19_349_663);
		const next = () => {
			n = Math.imul(n ^ (n >>> 15), 2_246_822_519);
			n = Math.imul(n ^ (n >>> 13), 3_266_489_917);
			n ^= n >>> 16;
			return ((n >>> 0) + 0.5) / 2 ** 32;
		};
		return Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
	};
	return at;
}

test("noise looks like its mean, however many values share a pixel", async () => {
	for (const [down, along] of [
		[2, 2],
		[4, 4],
		[8, 16],
		[64, 1],
		[32, 32],
	]) {
		const noise = strays(down);
		const { all } = await looks(
			down * 100,
			along * 100,
			{ down, along },
			noise,
		);
		expect(all).toHaveLength(10_000);
		expect(all.filter(({ what }) => what).length, `${down}`).toBeLessThan(5);
		const far = Math.sqrt(
			all.reduce((sum, { value }) => sum + value ** 2, 0) / all.length,
		);
		expect(far * Math.sqrt(down * along)).toBeCloseTo(1, 1);
	}
	// Also where one column strays ten times as much as those beside it.
	const noise = strays(7);
	const { all } = await looks(
		6400,
		50,
		{ down: 64, along: 1 },
		(row, column) =>
			column === 20 ? noise(row, column) * 10 : noise(row, column),
	);
	expect(all.filter(({ what }) => what).length).toBeLessThan(3);
});

test("values that stray to one side have no peaks, also where few of them share a pixel", async () => {
	const [one, other] = [strays(11), strays(12)];
	const level = { down: 4, along: 2 };
	// Most are small, and some are large, as what is counted or waited for.
	const { all } = await looks(
		800,
		400,
		level,
		(y, x) => (one(y, x) ** 2 + other(y, x) ** 2) / 2,
	);
	expect(all).toHaveLength(40_000);
	expect(all.filter(({ what }) => what).length).toBeLessThan(5);
});

test("one of two values that share a pixel is seen as it is, whichever of them it is", async () => {
	for (const [down, along] of [
		[2, 1],
		[1, 2],
	])
		for (const value of [1, -1])
			for (const by of [0, 1]) {
				const [row, column] = [
					40 * down + by * (down - 1),
					40 * along + by * (along - 1),
				];
				const { at, all } = await looks(
					100 * down,
					100 * along,
					{ down, along },
					(y, x) => (y === row && x === column ? value : 0),
				);
				expect(at(40, 40), `${down} ${by}`).toEqual({
					value,
					what: value > 0 ? "greatest" : "least",
				});
				expect(all.filter(({ what }) => what)).toHaveLength(1);
			}
	// A line of them has half of each of its pixels, and that all along.
	const { at } = await looks(
		200,
		100,
		{ down: 2, along: 1 },
		(y) => +(y === 101),
	);
	for (let x = 0; x < 100; x++) expect(at(50, x)?.value).toBe(0.5);
});

test("one value that stands out keeps its strength, also in noise and where pieces meet", async () => {
	const level = { down: 8, along: 8 };
	const noise = strays(3);
	for (const quiet of [() => 0, (y: number, x: number) => noise(y, x) * 0.05])
		for (const [row, column, value] of [
			[100, 100, 1],
			[100, 100, -1],
			// The last cell of one piece, and the first of the next.
			[1023, 1023, 1],
			[1024, 1024, 1],
			// In the corners of it all.
			[0, 0, 1],
			[1602, 1602, 1],
		]) {
			const { at, all } = await looks(1603, 1603, level, (y, x) =>
				y === row && x === column ? value : quiet(y, x),
			);
			const own = at(Math.floor(row / 8), Math.floor(column / 8));
			expect(own, `${row}, ${column}`).toEqual({
				value,
				what: value > 0 ? "greatest" : "least",
			});
			expect(all.filter(({ what }) => what)).toHaveLength(1);
		}
});

test("what is thin is as thin as it can be, and what is wide has its own edge", async () => {
	const level = { down: 32, along: 32 };
	// Along the middle, much thinner than a cell: one cell wide, and strong.
	for (const half of [0, 1, 11]) {
		const { at } = await looks(3200, 3200, level, (y, x) =>
			Math.abs(y - x) <= half ? 1 : 0,
		);
		for (let n = 1; n < 99; n++) {
			expect(at(n, n)?.value, `${half}: ${n}`).toBeGreaterThan(0.55);
			// It only touches the corner of the one beside it.
			expect(at(n, n + 1)?.value).toBeLessThan(0.1);
			expect(at(n + 1, n)?.value).toBeLessThan(0.1);
		}
	}
	// Where a field ends within a cell, that has its part of it.
	const field = await looks(3200, 3200, level, (y, x) =>
		y >= 1600 + 24 && x >= 800 ? 1 : 0,
	);
	expect(field.at(49, 60)).toEqual({ value: 0, what: undefined });
	expect(field.at(50, 60)).toEqual({ value: 0.25, what: undefined });
	expect(field.at(51, 60)).toEqual({ value: 1, what: undefined });
	expect(field.all.filter(({ what }) => what)).toHaveLength(0);
});

test("a thin line has no gaps, whichever way it goes and wherever it begins", async () => {
	const level = { down: 4, along: 4 };
	for (const isDown of [true, false])
		for (let begins = 0; begins < 4; begins++) {
			const { all, at } = await looks(400, 400, level, (y, x) =>
				y >= 180 &&
				y < 220 &&
				(isDown ? y - x : y + x) === begins + 400 * +!isDown
					? 0.95
					: 0.02,
			);
			for (let n = 45; n < 55; n++) {
				const own = Array.from({ length: 100 }, (_, x) => at(n, x));
				const strong = own.filter((one) => one?.value === 0.95);
				expect(strong.length, `${isDown} ${begins}: ${n}`).toBeGreaterThan(0);
				expect(strong.length).toBeLessThan(3);
			}
			expect(all.filter(({ what }) => what).length).toBeLessThan(21);
		}
});

test("a line is as strong all along, also where it goes over from one cell to the next", async () => {
	const level = { down: 8, along: 8 };
	for (const wide of [1, 2, 4, 6])
		for (const slope of [0.01, 0.2, 0.37, 0.95]) {
			const { at } = await looks(480, 560, level, (y, x) => {
				const from = Math.floor(slope * y + 40.6);
				return x >= from && x < from + wide ? 1 : 0;
			});
			const own = Array.from({ length: 50 }, (_, y) =>
				Array.from({ length: 70 }, (_, x) => at(y + 5, x)?.value ?? 0),
			);
			const ink = own.map((row) => row.reduce((sum, one) => sum + one, 0));
			// Where it lies half in each of two both can have its colour, and never neither of them.
			expect(
				Math.max(...ink) / Math.min(...ink),
				`${wide} wide, ${slope}`,
			).toBeLessThan(2.2);
			// What is only touched by it has not.
			if (wide === 1 && slope === 0.2)
				expect(own.flat().filter((one) => one === 1)).toHaveLength(50);
		}
});

test("where a line ends it has no bright dot", async () => {
	const { at, all } = await looks(200, 200, { down: 2, along: 2 }, (y, x) =>
		x === 100 && y >= 101 && y < 150 ? 1 : 0,
	);
	// Of the first cell it has one value, and of all others two.
	expect(at(50, 50)).toEqual({ value: 0.25, what: undefined });
	expect(at(51, 50)).toEqual({ value: 0.5, what: undefined });
	expect(all.filter(({ what }) => what)).toHaveLength(0);
});

test("what a cell looks like is seen anew once those beside it are here", async () => {
	const level = { down: 8, along: 8 };
	const all = { rows: 256, columns: 2048 };
	// It begins two columns before the second piece.
	const { reads } = serves(all.rows, all.columns, (_, x) => (x < 1022 ? 0 : 1));
	const cells = new Cells(all, reads, () => {});
	const comes = async (right: number) => {
		cells.wants(level, { top: 0, foot: 255, left: 0, right });
		await expect.poll(cells.isWhole).toBe(true);
	};
	const last = () => {
		const box = { top: 0, foot: 255, left: 0, right: 1023 };
		const [{ pieces }] = cells.within(level, box);
		return cells.looks(pieces[0], { odd: 1, few: 0 }).value[10 * 128 + 127];
	};
	await comes(1023);
	// As far as anybody knows then it is a thin line.
	expect(last()).toBe(1);
	await comes(2047);
	expect(last()).toBe(0.25);
});

test("of many that lie everywhere the share is seen, and not that there is one in each pixel", async () => {
	const noise = strays(5);
	// Of sixteen in each cell about every third is true, every tenth, and every twentieth, as most cells have none then.
	for (const [out, part, most] of [
		[0.43, 1 / 3, 0.01],
		[1.28, 0.1, 0.02],
		[1.645, 0.05, 0.15],
	]) {
		const { all } = await looks(1600, 1600, { down: 4, along: 4 }, (y, x) =>
			noise(y, x) > out ? 1 : 0,
		);
		const share = all.reduce((sum, { value }) => sum + value, 0) / all.length;
		const lone = all.filter(({ what }) => what).length / all.length;
		expect(lone, `${part}`).toBeLessThan(most);
		expect(share - lone).toBeLessThan(part * 1.2);
	}
	// Where somebody has counted them it is so with a few in each cell too, and a line of them is still one.
	const mask = (out: number) => (y: number, x: number) => +(noise(y, x) < out);
	const level = { down: 8, along: 1 };
	const many = await looks(1600, 100, level, mask(2), 0, 0.023);
	expect(many.all.filter(({ what }) => what).length).toBeGreaterThan(200);
	const more = await looks(1600, 100, level, mask(1.28), 0, 0.1);
	expect(more.all.filter(({ what }) => what)).toHaveLength(0);
	const alike = (y: number, x: number) => +(y === x);
	const line = await looks(
		3200,
		3200,
		{ down: 16, along: 16 },
		alike,
		0,
		1 / 3200,
	);
	expect(line.at(50, 50)).toEqual({ value: 1, what: "greatest" });
});

test("what is no number is seen where there is little of it, or where there is nothing else", async () => {
	const level = { down: 4, along: 4 };
	const value = (y: number, x: number) =>
		(y === 5 && x === 6) || (y >= 100 && y < 104 && x < 8) ? Number.NaN : 2;
	const few = await looks(400, 400, level, value, 0.0002);
	expect(few.at(1, 1)).toEqual({ value: Number.NaN, what: "odd" });
	expect(few.at(25, 1)).toEqual({ value: Number.NaN, what: "odd" });
	expect(few.all.filter(({ what }) => what)).toHaveLength(3);
	const many = await looks(400, 400, level, value, 0.3);
	expect(many.at(1, 1)).toEqual({ value: 2, what: undefined });
	expect(many.at(25, 1)).toEqual({ value: Number.NaN, what: "odd" });
	// A row without values is seen, however thin it is, and what lies here and there is not.
	const noise = strays(9);
	const lost = (y: number, x: number) => y === 777 || noise(y, x) > 3.1;
	const rows = await looks(
		1600,
		1600,
		{ down: 16, along: 16 },
		(y, x) => (lost(y, x) ? Number.NaN : 2),
		1 / 1600 + 0.001,
	);
	expect(rows.all.filter(({ what }) => what === "odd")).toHaveLength(100);
	expect(rows.at(48, 30)).toEqual({ value: Number.NaN, what: "odd" });
	// Also where there are several, whatever the size of a cell; and as many that lie here and there are still not.
	for (const size of [4, 8, 16])
		for (const [isLost, most, least] of [
			[(y: number) => y % 100 === 33, 2400 / size, 2400 / size],
			[(y: number, x: number) => noise(y, x) > 2.326, 20, 0],
		] as const) {
			const { all } = await looks(
				800,
				300 - (300 % size),
				{ down: size, along: size },
				(y, x) => (isLost(y, x) ? Number.NaN : 2),
				0.01,
			);
			const seen = all.filter(({ what }) => what === "odd").length;
			expect(seen, `${size}`).toBeLessThanOrEqual(most);
			expect(seen, `${size}`).toBeGreaterThanOrEqual(Math.floor(least / 8) * 8);
		}
	// Three that share a cell by chance are not much: of so many cells about twenty have them.
	const chance = await looks(
		1600,
		1600,
		level,
		(y, x) => (noise(y, x) > 2.512 ? Number.NaN : 2),
		0.006,
	);
	expect(chance.all.filter(({ what }) => what === "odd").length).toBeLessThan(
		5,
	);
});

test("all that is in sight is kept, however many pieces that are, and then what somebody was at last", async () => {
	const rows = 80 * 16_384;
	const { reads, asked, state, lets } = serves(rows, 1, () => 1);
	const cells = new Cells(
		{ rows, columns: 1 },
		async (ask) => {
			// As from the service, and not at once: who asked for the same again and again would never come to an end here.
			await new Promise((done) => setTimeout(done, 0));
			return reads(ask);
		},
		() => {},
	);
	const [whole, small] = [4096, 16].map((down) => ({ down, along: 1 }));
	const all = { top: 0, foot: rows - 1, left: 0, right: 0 };
	const nth = (n: number) => ({
		...all,
		top: n * 16_384,
		foot: (n + 1) * 16_384 - 1,
	});
	cells.wants(whole, all);
	await expect.poll(cells.isWhole).toBe(true);
	state.isHeld = true;
	const before = asked.length;
	cells.wants(small, { ...all, foot: 75 * 16_384 - 1 });
	// What somebody only passes by is not asked for: few at once, and the others after these.
	expect(asked.length - before).toBeLessThan(5);
	lets();
	await expect.poll(cells.isWhole).toBe(true);
	expect(asked.length - before).toBe(75);
	cells.wants(small, nth(10));
	for (let n = 75; n < 80; n++) {
		cells.wants(small, nth(n));
		await expect.poll(cells.isWhole, { intervals: [1] }).toBe(true);
	}
	expect(cells.isHere(small, nth(10))).toBe(true);
	expect(cells.isHere(small, nth(9))).toBe(false);
});

test("the smallest of the larger ones stand in, and over the large ones lie the small", async () => {
	const rows = 1_000_000;
	const { reads, state } = serves(rows, 1, (n) => n);
	const cells = new Cells({ rows, columns: 1 }, reads, () => {});
	const [large, middle, small] = [1024, 256, 64].map((down) => ({
		down,
		along: 1,
	}));
	const all = { top: 0, foot: rows - 1, left: 0, right: 0 };
	const part = { ...all, foot: 200_000 };
	for (const [level, box] of [
		[middle, all],
		[large, all],
		[small, { ...all, foot: 10 }],
	] as const) {
		cells.wants(level, box);
		await expect.poll(cells.isWhole).toBe(true);
	}
	state.isHeld = true;
	expect(cells.over(small, 100_000, 200_000)[0].each).toBe(256);
	const downs = (level: Level) =>
		cells
			.within(level, part)
			.flatMap(({ pieces }) => pieces.map((piece) => piece.cells.down));
	expect(new Set(downs(small))).toEqual(new Set([1024, 256, 64]));
	expect(downs(small)).toEqual(downs(small).sort((a, b) => b - a));
	// Where all that is in sight is here nothing else is painted under it, nor anything smaller over it.
	expect(new Set(downs(middle))).toEqual(new Set([256]));
});

test("whoever goes on from the cells to the values no longer waits for cells", async () => {
	const rows = 4_000_000;
	const { reads, asked, state, lets } = serves(rows, 1, (n) => n);
	const tiles = new Tiles(ALONG, reads, { rows, columns: 1 });
	state.isHeld = true;
	tiles.wantsCells(
		{ down: 64, along: 1 },
		{ top: 0, foot: rows - 1, left: 0, right: 0 },
	);
	tiles.wants({ top: 5000, foot: 5100, left: 0, right: 0 });
	const cells = () => asked.filter(({ down = 1 }) => down > 1).length;
	const before = cells();
	lets();
	await expect.poll(tiles.isWhole).toBe(true);
	await new Promise((done) => setTimeout(done, 20));
	expect(cells()).toBe(before);
});

test("the first of the same values is the one that is told", async () => {
	const { reads } = serves(100_000, 1, (n) => (n % 1000 === 77 ? 5 : 0));
	const cells = new Cells({ rows: 100_000, columns: 1 }, reads, () => {});
	const box = { top: 65_536, foot: 99_999, left: 0, right: 0 };
	expect((await cells.finds(box, "greatest"))?.place.row).toBe(66_077);
	expect((await cells.finds(box, "least"))?.place.row).toBe(65_536);
});

test("who begins in smaller ones keeps those that all of it is seen in, and not these", async () => {
	const rows = 4_000_000;
	const { reads } = serves(rows, 1, () => 1);
	const cells = new Cells({ rows, columns: 1 }, reads, () => {});
	const [whole, small] = [4096, 16].map((down) => ({ down, along: 1 }));
	const all = { top: 0, foot: rows - 1, left: 0, right: 0 };
	cells.wants(small, { ...all, foot: 16_383 });
	await expect.poll(cells.isWhole).toBe(true);
	cells.wants(whole, all);
	await expect.poll(cells.isWhole).toBe(true);
	for (let n = 1; n < 80; n++) {
		const top = n * 16_384;
		cells.wants(small, { ...all, top, foot: top + 16_383 });
		await expect.poll(cells.isWhole, { intervals: [1] }).toBe(true);
	}
	expect(cells.isHere(whole, all)).toBe(true);
	expect(cells.isHere(small, { ...all, foot: 16_383 })).toBe(false);
});
